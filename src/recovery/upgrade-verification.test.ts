import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { softwareApplicationPreset } from "../assemblies/presets.shared";
import type { FactoryPlan } from "../contracts.shared";
import { persistNativeCheckpointSync } from "../engine/native-checkpoint-io.server";
import type { NativeCheckpointFile } from "../engine/native-checkpoint.shared";
import { createGitArtifactStore } from "../execution/git-artifact.server";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import type {
  ResolvedStationBinding,
  StationExecutor,
  StationRunRequest,
  StationRunResult,
  SteerReceipt,
} from "../ports.shared";
import {
  buildRunReport,
  FactoryRunReportSchema,
  RUN_REPORT_RELATIVE,
} from "../projections/run-report.shared";
import { factoryRoot } from "./git-common-dir.server";
import {
  resolveCompletedProductAuthors,
  runUpgradeVerification,
} from "./upgrade-verification.server";

const execFileAsync = promisify(execFile);
const directories: string[] = [];
const FACTORY_ID = "factory_upgrade01";
const AUTHOR: ResolvedStationBinding = {
  provider: "codex/gpt-5.4",
  independenceClass: "openai-codex",
  agentId: "maker_recorded",
  generation: 3,
};
const PLAN: FactoryPlan = {
  revision: 1,
  resolvedAssurance: "single_path",
  stations: [
    {
      stationId: "station_implementation",
      role: "implementation",
      skillId: "implementation",
      provider: "codex/gpt-5.4",
      independenceClass: "openai-codex",
      providerPin: "preferred",
      authority: "write",
      parallelizable: false,
      reviewsOutput: null,
      dependsOn: [],
    },
    {
      stationId: "station_checking",
      role: "checking",
      skillId: "product-checker",
      provider: "codex/gpt-5.4",
      independenceClass: "openai-codex",
      providerPin: "preferred",
      authority: "verify",
      parallelizable: false,
      reviewsOutput: "implementation",
      dependsOn: ["station_implementation"],
    },
  ],
};

afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

class FakeChecker implements StationExecutor {
  secondPass = false;
  rawText = '{"verdict":"accept","blocking":[]}';
  binding: ResolvedStationBinding | undefined = {
    provider: "claude/opus",
    independenceClass: "anthropic-claude",
    agentId: "checker_new",
    generation: 1,
  };
  request: StationRunRequest | null = null;
  onRun?: () => Promise<void>;
  async run(request: StationRunRequest): Promise<StationRunResult> {
    this.request = request;
    await this.onRun?.();
    return {
      stationId: request.stationId,
      rawText: this.rawText,
      exitStatus: "completed",
      outcome: "completed",
      secondPass: this.secondPass,
      resolvedBinding: this.binding,
      agentId: this.binding?.agentId,
      generation: this.binding?.generation,
    };
  }
  async steer(): Promise<SteerReceipt> {
    return { commandId: "unused", accepted: false };
  }
}

async function fixture() {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-upgrade-"));
  directories.push(cwd);
  await execFileAsync("git", ["init", "-q"], { cwd });
  await writeFile(path.join(cwd, "server.mjs"), "export {}\n");
  await execFileAsync("git", ["add", "server.mjs"], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.email=factory@test", "-c", "user.name=Factory Test", "commit", "-qm", "app"],
    { cwd },
  );
  const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
  const artifacts = await createGitArtifactStore({ repoRoot: cwd });
  const capture = await artifacts.capture({
    cwd,
    revision: "station_implementation-3",
    factoryId: FACTORY_ID,
  });
  await artifacts.syncWorkingTree({ cwd, commit: capture.commit });
  const checkpoint: NativeCheckpointFile = {
    factoryId: FACTORY_ID,
    epoch: 1,
    revision: 8,
    cwd,
    goal: "Build an app",
    assembly: softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    }),
    plan: structuredClone(PLAN),
    tasks: PLAN.stations.map((station) => ({
      id: station.stationId,
      role: station.role,
      skillId: station.skillId,
      provider: station.provider,
      authority: station.authority,
      parallelizable: false,
      dependsOn: station.dependsOn ?? [],
      status: "completed",
      generation: 7,
      attempts: 1,
      resolvedBinding: { ...AUTHOR, agentId: station.stationId },
      lastRawText: '{"verdict":"accept","blocking":[]}',
    })),
    commandIds: [],
    engineFacts: ["completed"],
  };
  const checkpointRoot = factoryRoot(path.join(cwd, ".git"), FACTORY_ID);
  persistNativeCheckpointSync(checkpointRoot, checkpoint);
  await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
  const capturePath = path.join(cwd, ".openfactory", "module-captures.json");
  await writeFile(
    capturePath,
    JSON.stringify({ $productCapture: { stationId: "station_implementation", ...capture } }),
  );
  const report = buildRunReport({
    plan: checkpoint.plan,
    engineTasks: checkpoint.tasks,
    events: [],
    cwd,
  });
  await writeFile(path.join(cwd, RUN_REPORT_RELATIVE), JSON.stringify(report));
  const inner = new FakeChecker();
  const input = {
    cwd,
    factoryId: FACTORY_ID,
    status: "delivered_single_path" as const,
    artifactCommit: capture.commit,
    plan: PLAN,
    pack,
    inner,
    artifacts,
    goal: "Build an app",
  };
  return {
    cwd,
    capture,
    capturePath,
    checkpoint,
    checkpointRoot,
    inner,
    input,
    async dispose() {
      await artifacts.disposeFactory(FACTORY_ID);
    },
  };
}

describe("upgrade verification", () => {
  test.each([
    [
      "rejected review",
      '{"verdict":"reject","blocking":[{"issue":"Primary action fails"}]}',
      "upgrade_review_unaccepted",
    ],
    [
      "accepted review with blockers",
      '{"verdict":"accept","blocking":["Still broken"]}',
      "upgrade_review_unaccepted",
    ],
    [
      "pending host verification",
      '{"verdict":"needs_host_verification","blocking":[]}',
      "upgrade_host_verification_required",
    ],
    ["missing verdict", '{"ok":true}', "upgrade_review_unaccepted"],
    ["malformed review", "not a review receipt", "upgrade_review_unaccepted"],
  ])("does not promote a completed Checker with %s", async (_label, rawText, code) => {
    const f = await fixture();
    const originalReport = await readFile(path.join(f.cwd, RUN_REPORT_RELATIVE), "utf8");
    f.inner.rawText = rawText;
    try {
      await expect(runUpgradeVerification(f.input)).rejects.toMatchObject({ code });
      expect(await readFile(path.join(f.cwd, RUN_REPORT_RELATIVE), "utf8")).toBe(originalReport);
    } finally {
      await f.dispose();
    }
  });

  test("refuses unless the Factory is delivered_single_path", async () => {
    const f = await fixture();
    try {
      await expect(
        runUpgradeVerification({ ...f.input, status: "verified" }),
      ).rejects.toMatchObject({ code: "not_single_path" });
    } finally {
      await f.dispose();
    }
  });

  test("a recorded independent accepted Checker on the unchanged sealed artifact becomes verified", async () => {
    const f = await fixture();
    f.inner.secondPass = true; // This legacy hint cannot override the actual execution identities.
    try {
      expect(await runUpgradeVerification(f.input)).toEqual({
        status: "verified",
        secondPass: false,
        unchanged: true,
      });
      expect(f.inner.request?.cwd).not.toBe(f.cwd);
      expect(f.inner.request?.authorIndependenceClass).toBe("openai-codex");
      const report = FactoryRunReportSchema.parse(
        JSON.parse(await readFile(path.join(f.cwd, RUN_REPORT_RELATIVE), "utf8")),
      );
      expect(report.verificationUpgrades).toHaveLength(1);
      expect(report.verificationUpgrades![0]).toMatchObject({
        factoryId: FACTORY_ID,
        capture: { stationId: "station_implementation", ...f.capture },
        reviewedOutputs: [
          { checkerStationId: "station_checking", authorStationId: "station_implementation" },
        ],
        checker: f.inner.binding,
        verdict: "accept",
        blocking: [],
      });
      expect(report.chains.find((chain) => chain.id === "station_checking")).toMatchObject({
        makerProvider: "codex/gpt-5.4",
        checkerProvider: "claude/opus",
        independence: "independent",
        bindingEvidence: "resolved",
        verdict: "accept",
      });
    } finally {
      await f.dispose();
    }
  });

  test.each(["missing", "malformed"])(
    "does not promote when the existing report is %s",
    async (kind) => {
      const f = await fixture();
      const target = path.join(f.cwd, RUN_REPORT_RELATIVE);
      if (kind === "missing") await rm(target);
      else await writeFile(target, "{damaged-report");
      try {
        await expect(runUpgradeVerification(f.input)).rejects.toMatchObject({
          code: "upgrade_report_unavailable",
        });
        expect(f.inner.request?.stationId).toBe("station_checking");
        if (kind === "malformed") expect(await readFile(target, "utf8")).toBe("{damaged-report");
        else await expect(readFile(target, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      } finally {
        await f.dispose();
      }
    },
  );

  test("same-class actual identity stays single-path despite a claimed independent secondPass flag", async () => {
    const f = await fixture();
    f.inner.binding = { ...AUTHOR, agentId: "new_same_class_checker", generation: 1 };
    f.inner.secondPass = false;
    try {
      expect(await runUpgradeVerification(f.input)).toEqual({
        status: "delivered_single_path",
        secondPass: true,
        unchanged: true,
      });
    } finally {
      await f.dispose();
    }
  });

  test.each(["missing", "unknown", "same-agent"])(
    "fails closed for %s Checker identity",
    async (kind) => {
      const f = await fixture();
      if (kind === "missing") f.inner.binding = undefined;
      if (kind === "unknown") f.inner.binding!.independenceClass = "unknown";
      if (kind === "same-agent") f.inner.binding!.agentId = "station_implementation";
      try {
        await expect(runUpgradeVerification(f.input)).rejects.toMatchObject({
          code: "upgrade_identity_required",
        });
      } finally {
        await f.dispose();
      }
    },
  );

  test("does not use planned classes when the completed Maker ran on another provider", async () => {
    const f = await fixture();
    f.checkpoint.tasks[0]!.resolvedBinding = {
      ...f.inner.binding!,
      agentId: "actual_claude_maker",
      generation: 3,
    };
    persistNativeCheckpointSync(f.checkpointRoot, f.checkpoint);
    try {
      expect((await runUpgradeVerification(f.input)).status).toBe("delivered_single_path");
      expect(f.inner.request?.authorIndependenceClass).toBe("anthropic-claude");
    } finally {
      await f.dispose();
    }
  });

  test("refuses an unbound capture or missing completed author before creating a Checker", async () => {
    const f = await fixture();
    f.checkpoint.tasks[0]!.resolvedBinding = undefined;
    persistNativeCheckpointSync(f.checkpointRoot, f.checkpoint);
    try {
      await expect(runUpgradeVerification(f.input)).rejects.toMatchObject({
        code: "upgrade_identity_required",
      });
      expect(f.inner.request).toBeNull();
    } finally {
      await f.dispose();
    }
  });

  test("rejects artifact edits during the Checker turn", async () => {
    const f = await fixture();
    f.inner.onRun = async () => {
      await writeFile(path.join(f.inner.request!.cwd!, "server.mjs"), "changed by Checker\n");
    };
    try {
      await expect(runUpgradeVerification(f.input)).rejects.toMatchObject({
        code: "artifact_changed",
      });
    } finally {
      await f.dispose();
    }
  });

  test("rejects changed author evidence during the Checker turn", async () => {
    const f = await fixture();
    f.inner.onRun = async () => {
      f.checkpoint.tasks[0]!.resolvedBinding!.agentId = "substituted_author";
      persistNativeCheckpointSync(f.checkpointRoot, f.checkpoint);
    };
    try {
      await expect(runUpgradeVerification(f.input)).rejects.toMatchObject({
        code: "artifact_changed",
      });
    } finally {
      await f.dispose();
    }
  });

  test("author ancestry includes parallel product Makers and excludes unrelated Documentation", async () => {
    const f = await fixture();
    const first = f.checkpoint.tasks[0]!;
    f.checkpoint.tasks.push({
      ...first,
      id: "station_module",
      resolvedBinding: { ...AUTHOR, agentId: "module_maker" },
    });
    f.checkpoint.tasks.push({
      ...first,
      id: "station_docs",
      role: "documentation",
      dependsOn: [first.id],
      resolvedBinding: { ...f.inner.binding!, agentId: "docs_writer" },
    });
    first.dependsOn = ["station_module"];
    expect(resolveCompletedProductAuthors(f.checkpoint).map((author) => author.stationId)).toEqual([
      "station_implementation",
      "station_module",
    ]);
    await f.dispose();
  });

  test("a host-generated documentation capture keeps the recorded product Makers as authors", async () => {
    const f = await fixture();
    const docs = {
      ...f.checkpoint.plan.stations[0]!,
      stationId: "station_documentation",
      role: "documentation",
      skillId: "openwiki-documentation",
      dependsOn: ["station_checking"],
    };
    f.checkpoint.plan.stations.push(docs);
    f.checkpoint.tasks.push({
      ...f.checkpoint.tasks[0]!,
      id: docs.stationId,
      role: docs.role,
      skillId: docs.skillId,
      dependsOn: docs.dependsOn,
      resolvedBinding: undefined,
      lastRawText: '{"ok":true,"knowledge":true}',
    });
    persistNativeCheckpointSync(f.checkpointRoot, f.checkpoint);
    const capture = await f.input.artifacts.capture({
      cwd: f.cwd,
      revision: "station_documentation-1",
      factoryId: FACTORY_ID,
    });
    await f.input.artifacts.syncWorkingTree({ cwd: f.cwd, commit: capture.commit });
    await writeFile(
      f.capturePath,
      JSON.stringify({ $productCapture: { stationId: docs.stationId, ...capture } }),
    );
    try {
      expect(
        await runUpgradeVerification({ ...f.input, artifactCommit: capture.commit }),
      ).toMatchObject({ status: "verified", secondPass: false });
      const report = FactoryRunReportSchema.parse(
        JSON.parse(await readFile(path.join(f.cwd, RUN_REPORT_RELATIVE), "utf8")),
      );
      expect(report.verificationUpgrades![0]!.authors.map((author) => author.stationId)).toEqual([
        "station_implementation",
      ]);
      expect(report.verificationUpgrades![0]!.capture.stationId).toBe(docs.stationId);
    } finally {
      await f.dispose();
    }
  });

  test("missing dependencies and dependency cycles cannot supply author evidence", async () => {
    const f = await fixture();
    f.checkpoint.tasks[0]!.dependsOn = ["missing_station"];
    expect(() => resolveCompletedProductAuthors(f.checkpoint)).toThrow("dependency is missing");
    f.checkpoint.tasks[0]!.dependsOn = ["station_implementation"];
    expect(() => resolveCompletedProductAuthors(f.checkpoint)).toThrow("contain a cycle");
    await f.dispose();
  });
});
