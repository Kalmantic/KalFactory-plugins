import { readFileSync } from "node:fs";
import { renderStationPrompt } from "../harness/skill-renderer.server";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { initEmptyGitDirectory } from "../factory-prepare.server";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import type { StationExecutor, StationRunRequest, StationRunResult } from "../ports.shared";
import {
  createBoundStationExecutor,
  type HostBrowserVerificationService,
} from "./bound-executor.server";
import { createGitArtifactStore } from "./git-artifact.server";
import { HOST_BROWSER_PHASE_1_BLOCKER } from "./host-browser-verification.shared";
import { intentContractDigest } from "./approved-intent.server";
import { ensureBriefHasStagedDocumentProvenance } from "../intake/brief-provenance.shared";
import { stagedDocumentProvenanceExpectation } from "../intake/brief-provenance.server";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const HOST_REQUEST = {
  schemaVersion: 1 as const,
  kind: "host_browser_request" as const,
  scenarios: [
    {
      id: "sum-wide",
      outcomeId: "sum",
      title: "Wide sum",
      viewport: "wide" as const,
      steps: [
        {
          action: "expect_visible" as const,
          target: { by: "role" as const, role: "button" as const, name: "Calculate" },
        },
      ],
    },
    {
      id: "sum-compact",
      outcomeId: "sum",
      title: "Compact sum",
      viewport: "compact" as const,
      steps: [
        {
          action: "expect_visible" as const,
          target: { by: "role" as const, role: "button" as const, name: "Calculate" },
        },
      ],
    },
  ],
};

class SequencedExecutor implements StationExecutor {
  readonly calls: StationRunRequest[] = [];
  finalCheckerVerificationPage: string | null = null;

  constructor(
    private readonly checkerResults: StationRunResult[],
    private readonly mutateChecker = false,
    private readonly mutateFinalChecker = false,
    private readonly mutateCheckerDocs = false,
    private readonly writeFinalRuntimeEvidence = false,
    private readonly designBody?: string,
  ) {}

  async run(request: StationRunRequest): Promise<StationRunResult> {
    this.calls.push(request);
    if (request.authority === "write") {
      await writeFile(path.join(request.cwd ?? "", "server.mjs"), "export const app = true;\n");
      if (this.designBody) {
        await mkdir(path.join(request.cwd ?? "", "docs"), { recursive: true });
        await mkdir(path.join(request.cwd ?? "", "openwiki"), { recursive: true });
        await writeFile(path.join(request.cwd ?? "", "docs", "design.md"), this.designBody);
        await writeFile(
          path.join(request.cwd ?? "", "README.md"),
          "# Calculator\n\nRun and test the captured calculator locally.\n",
        );
        await writeFile(
          path.join(request.cwd ?? "", "docs", "test-cases.md"),
          "# Test cases\n\nThe primary calculation journey is verified.\n",
        );
        await writeFile(
          path.join(request.cwd ?? "", "openwiki", "overview.md"),
          "# Overview\n\nThe calculator supports the approved sum journey.\n",
        );
        await writeFile(
          path.join(request.cwd ?? "", "openwiki", "tech.md"),
          "# Technical design\n\nThe local server renders the calculator.\n",
        );
      }
      return {
        stationId: request.stationId,
        rawText: '{"ok":true}',
        exitStatus: "completed",
        outcome: "completed",
        generation: 1,
      };
    }
    const result = this.checkerResults.shift();
    if (!result) throw new Error("Missing checker result");
    const checkerCall = this.calls.filter((call) => call.authority === "verify").length;
    if (
      (this.mutateChecker && checkerCall === 1) ||
      (this.mutateFinalChecker && checkerCall === 2)
    ) {
      await writeFile(path.join(request.cwd ?? "", "server.mjs"), "export const changed = true;\n");
    }
    if (this.mutateCheckerDocs && checkerCall === 1) {
      const docs = path.join(request.cwd ?? "", "docs");
      await mkdir(docs, { recursive: true });
      await writeFile(
        path.join(docs, "verification.md"),
        "# Verification summary\n\n## Checklist\n\n- [x] Product behavior inspected\n- [ ] Host receipt covers the primary page\n",
      );
    }
    if (this.mutateCheckerDocs && checkerCall === 2) {
      const verification = path.join(request.cwd ?? "", "docs", "verification.md");
      this.finalCheckerVerificationPage = await readFile(verification, "utf8");
      await writeFile(
        verification,
        this.finalCheckerVerificationPage.replace(
          "- [ ] Host receipt covers the primary page",
          "- [x] Host receipt covers the primary page",
        ),
      );
    }
    if (this.writeFinalRuntimeEvidence && checkerCall === 2) {
      await mkdir(path.join(request.cwd ?? "", ".playwright-mcp"), { recursive: true });
      await writeFile(
        path.join(request.cwd ?? "", ".playwright-mcp", "phase-2.log"),
        "browser trace\n",
      );
      await writeFile(path.join(request.cwd ?? "", "phase-2.png"), "png\n");
      await mkdir(path.join(request.cwd ?? "", "tests"), { recursive: true });
      await writeFile(path.join(request.cwd ?? "", "tests", "phase-2.json"), '{"passed":true}\n');
    }
    return { ...result, stationId: request.stationId };
  }

  async steer() {
    return { commandId: "unused", accepted: false };
  }
}

function hostService(input: {
  status: "passed" | "failed" | "unavailable";
  reuse?: boolean;
  artifactUnchanged?: boolean;
  evidenceValid?: boolean;
  provenanceDigestOverride?: string;
}) {
  let runs = 0;
  let loads = 0;
  let validations = 0;
  const runCitations: Array<readonly string[] | undefined> = [];
  const loadCitations: Array<readonly string[] | undefined> = [];
  const runProvenanceDigests: Array<string | undefined> = [];
  const loadProvenanceDigests: Array<string | undefined> = [];
  const service: HostBrowserVerificationService = {
    async parse({ rawText }) {
      if (rawText.includes('"needs_host_verification"')) {
        return {
          ok: true,
          request: HOST_REQUEST,
          requestDigest: "b".repeat(64),
          blocker: HOST_BROWSER_PHASE_1_BLOCKER,
        };
      }
      return {
        ok: false,
        code: "not_requested",
        message: "Checker did not request host browser verification.",
      };
    },
    async load(load) {
      loads += 1;
      loadCitations.push(load.requiredDesignCitations);
      loadProvenanceDigests.push(load.provenanceDigest);
      if (!input.reuse) return null;
      return receipt(input.status, input.artifactUnchanged, {
        ...load,
        provenanceDigest: input.provenanceDigestOverride ?? load.provenanceDigest,
      });
    },
    async run(run) {
      runs += 1;
      runCitations.push(run.requiredDesignCitations);
      runProvenanceDigests.push(run.provenanceDigest);
      expect(await run.verifyUnchanged()).toBe(true);
      return receipt(input.status, input.artifactUnchanged, {
        ...run,
        provenanceDigest: input.provenanceDigestOverride ?? run.provenanceDigest,
      });
    },
    async validate() {
      validations += 1;
      return input.evidenceValid ?? true;
    },
  };
  return {
    service,
    runs: () => runs,
    loads: () => loads,
    validations: () => validations,
    runCitations: () => runCitations,
    loadCitations: () => loadCitations,
    runProvenanceDigests: () => runProvenanceDigests,
    loadProvenanceDigests: () => loadProvenanceDigests,
  };
}

function receipt(
  status: "passed" | "failed" | "unavailable",
  artifactUnchanged = true,
  identity?: {
    factoryId: string;
    stationId: string;
    captureDigest: string;
    requestDigest: string;
    provenanceDigest?: string;
  },
) {
  return {
    receipt: {
      schemaVersion: 1 as const,
      kind: "host_browser_receipt" as const,
      factoryId: identity?.factoryId ?? "factory_hostbound",
      stationId: identity?.stationId ?? "station_checking",
      captureDigest: identity?.captureDigest ?? "a".repeat(40),
      requestDigest: identity?.requestDigest ?? "b".repeat(64),
      runner: "chrome-cdp" as const,
      status,
      start: { command: ["node", "server.mjs"], readyPath: "/", httpStatus: 200 },
      scenarios: [
        {
          id: "sum-wide",
          outcomeId: "sum",
          viewport: { width: 1280, height: 800 },
          status: status === "passed" ? ("passed" as const) : ("failed" as const),
          observations: [{ step: 0, passed: status === "passed", detail: "Observed sum." }],
          screenshot: {
            path: "/tmp/factory-host-evidence/sum-wide.png",
            width: 1280,
            height: 800,
            bytes: 1024,
            sha256: "c".repeat(64),
          },
        },
        {
          id: "sum-compact",
          outcomeId: "sum",
          viewport: { width: 390, height: 844 },
          status: status === "passed" ? ("passed" as const) : ("failed" as const),
          observations: [{ step: 0, passed: status === "passed", detail: "Observed sum." }],
          screenshot: {
            path: "/tmp/factory-host-evidence/sum-compact.png",
            width: 390,
            height: 844,
            bytes: 1024,
            sha256: "a".repeat(64),
          },
        },
      ],
      artifactUnchanged,
      findings: status === "passed" ? [] : ["Host browser did not complete the scenario."],
      appBaseline: {
        profile: "app-maker-checker.v1" as const,
        status: status === "passed" ? ("passed" as const) : ("failed" as const),
        tests: {
          status: status === "passed" ? ("passed" as const) : ("failed" as const),
          command: ["npm", "test"] as ["npm", "test"],
          detail: "Host npm test passed.",
        },
        docs: {
          status: status === "passed" ? ("passed" as const) : ("failed" as const),
          paths: ["README.md", "openwiki/overview.md"],
          findings: [],
          ...(identity?.provenanceDigest ? { provenanceDigest: identity.provenanceDigest } : {}),
        },
        productLook: {
          status: status === "passed" ? ("passed" as const) : ("failed" as const),
          detail: "Host product look passed.",
        },
      },
    },
    receiptPath: "/tmp/factory-host-evidence/receipt.v1.json",
    evidence: {
      schemaVersion: 1 as const,
      storeKey: "d".repeat(64),
      request: {
        path: "/tmp/factory-host-evidence/request.v1.json",
        bytes: 256,
        sha256: "e".repeat(64),
      },
      receipt: {
        path: "/tmp/factory-host-evidence/receipt.v1.json",
        bytes: 512,
        sha256: "f".repeat(64),
      },
      screenshots: [
        {
          scenarioId: "sum-wide",
          path: "/tmp/factory-host-evidence/sum-wide.png",
          width: 1280,
          height: 800,
          bytes: 1024,
          sha256: "c".repeat(64),
        },
        {
          scenarioId: "sum-compact",
          path: "/tmp/factory-host-evidence/sum-compact.png",
          width: 390,
          height: 844,
          bytes: 1024,
          sha256: "a".repeat(64),
        },
      ],
    },
  };
}

async function fixture(input: {
  checkerResults: StationRunResult[];
  host: HostBrowserVerificationService;
  mutateChecker?: boolean;
  mutateFinalChecker?: boolean;
  mutateCheckerDocs?: boolean;
  writeFinalRuntimeEvidence?: boolean;
  designBody?: string;
  appProfile?: boolean;
  requiredHostBrowser?: boolean;
  timeoutMs?: number;
  now?: () => number;
}) {
  const repo = await mkdtemp(path.join(tmpdir(), "factory-host-bound-"));
  directories.push(repo);
  await initEmptyGitDirectory(repo);
  await execFileAsync("git", ["config", "user.email", "factory@test"], { cwd: repo });
  await execFileAsync("git", ["config", "user.name", "Factory"], { cwd: repo });
  const pack = await loadPackFromDir(
    bundledPackRoot(input.appProfile ? "app-maker-checker.v1" : "software-application.v1"),
  );
  const artifacts = await createGitArtifactStore({ repoRoot: repo });
  const inner = new SequencedExecutor(
    input.checkerResults,
    input.mutateChecker,
    input.mutateFinalChecker,
    input.mutateCheckerDocs,
    input.writeFinalRuntimeEvidence,
    input.designBody,
  );
  const bound = createBoundStationExecutor({
    inner,
    artifacts,
    knowledge: {
      async generate() {
        return { revision: "1" };
      },
      async list() {
        return [];
      },
      async read() {
        return { body: "" };
      },
    },
    pack: pack.pack,
    packRoot: pack.root,
    factoryId: "factory_hostbound",
    repoRoot: repo,
    hostBrowserVerification: input.host,
    ...(input.requiredHostBrowser ? { requiredHostBrowserStationId: "station_checking" } : {}),
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.now ? { now: input.now } : {}),
    ...(input.appProfile || input.requiredHostBrowser
      ? {
          approvedIntent: {
            schemaVersion: 1 as const,
            factoryId: "factory_hostbound",
            digest: intentContractDigest(APP_INTENT),
            intent: APP_INTENT,
          },
        }
      : {}),
  });
  await bound.run(
    {
      stationId: "station_implementation",
      skillId: input.appProfile ? "app-maker" : "implementation",
      provider: "codex/gpt-5.4",
      prompt: "write",
      outputSchema: { type: "object" },
      role: "implementation",
      authority: "write",
    },
    new AbortController().signal,
  );
  return { artifacts, bound, inner, repo };
}

function checkerRequest(appProfile = false): StationRunRequest {
  return {
    stationId: "station_checking",
    skillId: appProfile ? "app-checker" : "product-checker",
    provider: "claude/opus",
    prompt: "check",
    outputSchema: { type: "object" },
    role: "checking",
    authority: "verify",
    freshSession: true,
    authorIndependenceClass: "openai-codex",
  };
}

const HOST_REQUEST_RESULT: StationRunResult = {
  stationId: "station_checking",
  rawText: JSON.stringify({
    verdict: "needs_host_verification",
    blocking: [{ id: "visual_inspection_unavailable", issue: "No browser in this checker." }],
    findings: [],
    hostVerificationRequest: HOST_REQUEST,
  }),
  exitStatus: "completed",
  outcome: "completed",
};

const APP_INTENT = {
  revision: 1,
  originalGoal: "Calculate a sum.",
  outcomes: [
    {
      id: "sum",
      statement: "Calculate a sum.",
      observableEvidence: "The Calculate action shows the result.",
    },
  ],
};

const ATTACHED_REQUIREMENTS = [
  {
    fileName: "teacher-observations.md",
    relativePath:
      ".openfactory/intake/intake_aaaaaaaaaaaaaaaaaaaaaaaa/uploads/teacher-observations.md",
    sha256: "1".repeat(64),
    size: 123,
  },
  {
    fileName: "category-notes.md",
    relativePath: ".openfactory/intake/intake_aaaaaaaaaaaaaaaaaaaaaaaa/uploads/category-notes.md",
    sha256: "2".repeat(64),
    size: 456,
  },
] as const;

const GOAL_WITH_ATTACHED_REQUIREMENTS = ensureBriefHasStagedDocumentProvenance(
  "# Factory brief\n\n## Constraints and source material\n\nUse the supplied research.\n",
  ATTACHED_REQUIREMENTS,
);

describe("BoundExecutor host browser assistance", () => {
  test.each(["accept", "reject"])(
    "actual product-checker prompt routes host once and preserves fresh %s verdict",
    async (verdict) => {
      const skill = readFileSync(
        new URL("../packs/software-application.v1/skills/product-checker.md", import.meta.url),
        "utf8",
      );
      const prompt = renderStationPrompt({
        skill,
        goal: "Calculate a sum",
        structuredOutput: "strict-json",
        authority: "verify",
        role: "checking",
      });
      expect(skill.slice(skill.lastIndexOf("When the work is done"))).toContain(
        '"needs_host_verification"',
      );
      const host = hostService({ status: "passed" });
      const { artifacts, bound, inner } = await fixture({
        checkerResults: [
          HOST_REQUEST_RESULT,
          {
            stationId: "station_checking",
            rawText: JSON.stringify({
              verdict,
              blocking: verdict === "reject" ? [{ issue: "The error state is missing." }] : [],
            }),
            exitStatus: "completed",
            outcome: "completed",
          },
        ],
        host: host.service,
      });
      const result = await bound.run({ ...checkerRequest(), prompt }, new AbortController().signal);
      const checks = inner.calls.filter((call) => call.authority === "verify");
      expect(checks[0]?.prompt).toContain(skill);
      expect(host.runs()).toBe(1);
      expect(checks).toHaveLength(2);
      expect(checks[1]?.freshSession).toBe(true);
      expect(checks[1]?.resumeNote).toContain("Host browser evidence is available");
      expect(JSON.parse(result.rawText).verdict).toBe(verdict);
      await artifacts.disposeFactory("factory_host_bound");
    },
  );

  test("a required generic Checker direct accept enters the bounded Host phase", async () => {
    const binding = {
      provider: "claude/opus",
      independenceClass: "anthropic",
      agentId: "agent_required_checker",
      generation: 1,
    };
    const host = hostService({ status: "passed" });
    const { artifacts, bound, inner } = await fixture({
      checkerResults: [
        {
          stationId: "station_checking",
          rawText: '{"verdict":"accept","blocking":[]}',
          exitStatus: "completed",
          outcome: "completed",
          binding: binding.provider,
          agentId: binding.agentId,
          generation: binding.generation,
          resolvedBinding: binding,
        },
        {
          ...HOST_REQUEST_RESULT,
          binding: binding.provider,
          agentId: binding.agentId,
          generation: binding.generation,
          resolvedBinding: binding,
        },
        {
          stationId: "station_checking",
          rawText: '{"verdict":"accept","blocking":[]}',
          exitStatus: "completed",
          outcome: "completed",
        },
      ],
      host: host.service,
      requiredHostBrowser: true,
    });

    const result = await bound.run(checkerRequest(), new AbortController().signal);

    expect(JSON.parse(result.rawText)).toMatchObject({
      verdict: "accept",
      hostVerificationEvidence: {
        receiptPath: "/tmp/factory-host-evidence/receipt.v1.json",
      },
    });
    expect(host.runs()).toBe(1);
    expect(inner.calls.filter((call) => call.authority === "verify")).toMatchObject([
      { goalScope: "app_checker_phase_1" },
      { goalScope: "app_checker_phase_1", freshSession: false },
      { goalScope: "app_checker_phase_2", freshSession: true },
    ]);
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("a required generic Checker can reject before Host verification", async () => {
    const host = hostService({ status: "passed" });
    const { artifacts, bound, inner } = await fixture({
      checkerResults: [
        {
          stationId: "station_checking",
          rawText: '{"verdict":"reject","blocking":[{"issue":"The saved note is missing."}]}',
          exitStatus: "completed",
          outcome: "completed",
        },
      ],
      host: host.service,
      requiredHostBrowser: true,
    });

    const result = await bound.run(checkerRequest(), new AbortController().signal);

    expect(result.rawText).toContain("The saved note is missing.");
    expect(host.runs()).toBe(0);
    expect(inner.calls.filter((call) => call.authority === "verify")).toHaveLength(1);
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("an optional generic Checker can still accept without Host verification", async () => {
    const host = hostService({ status: "passed" });
    const { artifacts, bound, inner } = await fixture({
      checkerResults: [
        {
          stationId: "station_checking",
          rawText: '{"verdict":"accept","blocking":[]}',
          exitStatus: "completed",
          outcome: "completed",
        },
      ],
      host: host.service,
    });

    const result = await bound.run(checkerRequest(), new AbortController().signal);

    expect(result).toMatchObject({ exitStatus: "completed" });
    expect(host.runs()).toBe(0);
    expect(inner.calls.filter((call) => call.authority === "verify")).toHaveLength(1);
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("a Simple app Checker cannot accept without the required host-verification phase", async () => {
    const host = hostService({ status: "passed" });
    const { artifacts, bound, inner } = await fixture({
      checkerResults: [
        {
          stationId: "station_checking",
          rawText: '{"verdict":"accept","blocking":[]}',
          exitStatus: "completed",
          outcome: "completed",
        },
      ],
      host: host.service,
      appProfile: true,
    });

    expect(inner.calls.find((call) => call.role === "implementation")?.goalScope).toBe("app_maker");
    const result = await bound.run(checkerRequest(true), new AbortController().signal);
    expect(inner.calls.find((call) => call.authority === "write")).toMatchObject({
      goalScope: "app_maker",
    });
    expect(result.rawText).toContain("host_verification_required");
    expect(result).toMatchObject({ exitStatus: "failed", failureCategory: "protocol" });
    expect(host.runs()).toBe(0);
    expect(inner.calls.filter((call) => call.authority === "verify")).toHaveLength(1);
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("a Simple app Checker can reject before requesting host verification", async () => {
    const host = hostService({ status: "passed" });
    const { artifacts, bound, inner } = await fixture({
      checkerResults: [
        {
          stationId: "station_checking",
          rawText: '{"verdict":"reject","blocking":[{"issue":"The primary journey is broken."}]}',
          exitStatus: "completed",
          outcome: "completed",
        },
      ],
      host: host.service,
      appProfile: true,
    });

    const result = await bound.run(checkerRequest(true), new AbortController().signal);
    expect(result).toMatchObject({ exitStatus: "completed" });
    expect(result.rawText).toContain("The primary journey is broken.");
    expect(host.runs()).toBe(0);
    expect(inner.calls.filter((call) => call.authority === "verify")).toHaveLength(1);
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("a Simple app final verdict is stamped with its trusted host receipt", async () => {
    const host = hostService({ status: "passed" });
    const { artifacts, bound, inner } = await fixture({
      checkerResults: [
        HOST_REQUEST_RESULT,
        {
          stationId: "station_checking",
          rawText: '{"verdict":"accept","blocking":[],"findings":[]}',
          exitStatus: "completed",
          outcome: "completed",
        },
      ],
      host: host.service,
      appProfile: true,
    });

    const result = await bound.run(checkerRequest(true), new AbortController().signal);
    expect(JSON.parse(result.rawText)).toMatchObject({
      verdict: "accept",
      hostVerificationEvidence: {
        receipt: { status: "passed", appBaseline: { status: "passed" } },
      },
    });
    expect(inner.calls.filter((call) => call.authority === "verify")).toMatchObject([
      { goalScope: "app_checker_phase_1" },
      { goalScope: "app_checker_phase_2", freshSession: true },
    ]);
    expect(host.runCitations()).toEqual([undefined]);
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("passes immutable attached requirement paths into the app host gate", async () => {
    const host = hostService({ status: "passed" });
    const { artifacts, bound } = await fixture({
      checkerResults: [
        HOST_REQUEST_RESULT,
        {
          stationId: "station_checking",
          rawText: '{"verdict":"accept","blocking":[],"findings":[]}',
          exitStatus: "completed",
          outcome: "completed",
        },
      ],
      host: host.service,
      appProfile: true,
      designBody: `# Design\n\nUse \`${ATTACHED_REQUIREMENTS[0].relativePath}\` and [category evidence](${ATTACHED_REQUIREMENTS[1].relativePath}).\n`,
    });

    const result = await bound.run(
      { ...checkerRequest(true), goal: GOAL_WITH_ATTACHED_REQUIREMENTS },
      new AbortController().signal,
    );

    expect(JSON.parse(result.rawText)).toMatchObject({ verdict: "accept" });
    expect(host.runCitations()).toEqual([
      ATTACHED_REQUIREMENTS.map((document) => document.relativePath),
    ]);
    expect(host.runProvenanceDigests()).toEqual([
      stagedDocumentProvenanceExpectation(GOAL_WITH_ATTACHED_REQUIREMENTS)!.digest,
    ]);
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("a Phase 2 accept cannot override missing attached requirement citations", async () => {
    const host = hostService({ status: "passed" });
    const { artifacts, bound } = await fixture({
      checkerResults: [
        HOST_REQUEST_RESULT,
        {
          stationId: "station_checking",
          rawText: '{"verdict":"accept","blocking":[],"findings":[]}',
          exitStatus: "completed",
          outcome: "completed",
        },
      ],
      host: host.service,
      appProfile: true,
      designBody: `# Design\n\nOnly \`${ATTACHED_REQUIREMENTS[0].relativePath}\` is cited.\n`,
    });

    const result = await bound.run(
      { ...checkerRequest(true), goal: GOAL_WITH_ATTACHED_REQUIREMENTS },
      new AbortController().signal,
    );

    expect(JSON.parse(result.rawText)).toMatchObject({
      verdict: "reject",
      blocking: [{ id: "host_verification_failed" }],
    });
    expect(host.runCitations()).toEqual([
      ATTACHED_REQUIREMENTS.map((document) => document.relativePath),
    ]);
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("rejects host evidence whose provenance digest does not match its citation inputs", async () => {
    const host = hostService({ status: "passed", provenanceDigestOverride: "f".repeat(64) });
    const { artifacts, bound } = await fixture({
      checkerResults: [HOST_REQUEST_RESULT],
      host: host.service,
      appProfile: true,
      designBody: `# Design\n\nUse \`${ATTACHED_REQUIREMENTS[0].relativePath}\` and \`${ATTACHED_REQUIREMENTS[1].relativePath}\`.\n`,
    });

    const result = await bound.run(
      { ...checkerRequest(true), goal: GOAL_WITH_ATTACHED_REQUIREMENTS },
      new AbortController().signal,
    );

    expect(result).toMatchObject({ exitStatus: "completed" });
    expect(JSON.parse(result.rawText)).toMatchObject({
      verdict: "reject",
      blocking: [{ id: "visual_inspection_unavailable" }],
    });
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("app Checker request correction stays in Phase 1 before the fresh Phase 2 review", async () => {
    const binding = {
      provider: "claude/opus",
      independenceClass: "anthropic",
      agentId: "agent_checker",
      generation: 1,
    };
    const host = hostService({ status: "passed" });
    const { artifacts, bound, inner } = await fixture({
      checkerResults: [
        {
          stationId: "station_checking",
          rawText: '{"verdict":"accept","blocking":[]}',
          exitStatus: "completed",
          outcome: "completed",
          binding: binding.provider,
          agentId: binding.agentId,
          generation: binding.generation,
          resolvedBinding: binding,
        },
        {
          ...HOST_REQUEST_RESULT,
          binding: binding.provider,
          agentId: binding.agentId,
          generation: binding.generation,
          resolvedBinding: binding,
        },
        {
          stationId: "station_checking",
          rawText: '{"verdict":"accept","blocking":[],"findings":[]}',
          exitStatus: "completed",
          outcome: "completed",
        },
      ],
      host: host.service,
      appProfile: true,
    });

    const result = await bound.run(checkerRequest(true), new AbortController().signal);
    expect(result.exitStatus).toBe("completed");
    expect(inner.calls.filter((call) => call.authority === "verify")).toMatchObject([
      { goalScope: "app_checker_phase_1" },
      { goalScope: "app_checker_phase_1", freshSession: false },
      { goalScope: "app_checker_phase_2", freshSession: true },
    ]);
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("a normal Checker reject does not run host verification", async () => {
    const host = hostService({ status: "passed" });
    const { artifacts, bound, inner } = await fixture({
      checkerResults: [
        {
          stationId: "station_checking",
          rawText: '{"verdict":"reject","blocking":[]}',
          exitStatus: "completed",
          outcome: "completed",
        },
      ],
      host: host.service,
    });

    const result = await bound.run(checkerRequest(), new AbortController().signal);
    expect(result.rawText).toContain('"verdict":"reject"');
    expect(host.runs()).toBe(0);
    expect(inner.calls.filter((call) => call.authority === "verify")).toHaveLength(1);
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("a passed host receipt runs one fresh final Checker that can still reject", async () => {
    const host = hostService({ status: "passed" });
    const { artifacts, bound, inner } = await fixture({
      checkerResults: [
        HOST_REQUEST_RESULT,
        {
          stationId: "station_checking",
          rawText: '{"verdict":"reject","blocking":[{"issue":"The error state is missing."}]}',
          exitStatus: "completed",
          outcome: "completed",
        },
      ],
      host: host.service,
    });

    const result = await bound.run(checkerRequest(), new AbortController().signal);
    const checks = inner.calls.filter((call) => call.authority === "verify");
    expect(host.runs()).toBe(1);
    expect(checks).toHaveLength(2);
    expect(checks[1]).toMatchObject({ freshSession: true, repairAgentId: undefined });
    expect(checks[1]?.resumeNote).toContain("Host browser evidence is available");
    expect(checks[1]?.resumeNote).toContain("/tmp/factory-host-evidence/sum-wide.png");
    expect(result.rawText).toContain("The error state is missing.");
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("a generic Checker final verdict is stamped with its trusted host receipt", async () => {
    const host = hostService({ status: "passed" });
    const { artifacts, bound } = await fixture({
      checkerResults: [
        HOST_REQUEST_RESULT,
        {
          stationId: "station_checking",
          rawText: '{"verdict":"accept","blocking":[],"findings":[]}',
          exitStatus: "completed",
          outcome: "completed",
        },
      ],
      host: host.service,
    });

    const result = await bound.run(checkerRequest(), new AbortController().signal);
    expect(JSON.parse(result.rawText)).toMatchObject({
      verdict: "accept",
      hostVerificationEvidence: {
        receiptPath: "/tmp/factory-host-evidence/receipt.v1.json",
        evidence: { receipt: { path: "/tmp/factory-host-evidence/receipt.v1.json" } },
      },
    });
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("charges the fresh final Checker to the remaining station deadline", async () => {
    let elapsed = 0;
    const host = hostService({ status: "passed" });
    const run = host.service.run;
    host.service.run = async (request) => {
      const result = await run(request);
      elapsed = 250;
      return result;
    };
    const { artifacts, bound, inner } = await fixture({
      checkerResults: [
        HOST_REQUEST_RESULT,
        {
          stationId: "station_checking",
          rawText: '{"verdict":"accept","blocking":[]}',
          exitStatus: "completed",
          outcome: "completed",
        },
      ],
      host: host.service,
      timeoutMs: 1_000,
      now: () => elapsed,
    });

    await bound.run(checkerRequest(), new AbortController().signal);
    const checks = inner.calls.filter((call) => call.authority === "verify");
    expect(checks[0]?.timeoutMs).toBe(1_000);
    expect(checks[1]?.timeoutMs).toBe(750);
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("does not start a fresh final Checker after the station deadline", async () => {
    let elapsed = 0;
    const host = hostService({ status: "passed" });
    const run = host.service.run;
    host.service.run = async (request) => {
      const result = await run(request);
      elapsed = 1001;
      return result;
    };
    const { artifacts, bound, inner } = await fixture({
      checkerResults: [HOST_REQUEST_RESULT],
      host: host.service,
      timeoutMs: 1_000,
      now: () => elapsed,
    });

    const result = await bound.run(checkerRequest(), new AbortController().signal);
    expect(inner.calls.filter((call) => call.authority === "verify")).toHaveLength(1);
    expect(result).toMatchObject({ exitStatus: "failed", failureCategory: "protocol" });
    expect(JSON.parse(result.rawText)).toMatchObject({
      code: "host_verification_required",
      message: expect.stringContaining("time budget"),
    });
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("a failed host receipt also requires a fresh Checker verdict", async () => {
    const host = hostService({ status: "failed" });
    const { artifacts, bound, inner } = await fixture({
      checkerResults: [
        HOST_REQUEST_RESULT,
        {
          stationId: "station_checking",
          rawText:
            '{"verdict":"reject","blocking":[{"id":"sum_failed","issue":"The host scenario failed after clicking Calculate."}],"findings":["Compact evidence shows the failed state."],"nonBlocking":["Polish the spacing later."]}',
          exitStatus: "completed",
          outcome: "completed",
        },
      ],
      host: host.service,
      appProfile: true,
    });

    const result = await bound.run(checkerRequest(true), new AbortController().signal);
    expect(host.runs()).toBe(1);
    expect(inner.calls.filter((call) => call.authority === "verify")).toHaveLength(2);
    expect(JSON.parse(result.rawText)).toMatchObject({
      verdict: "reject",
      blocking: [
        {
          id: "sum_failed",
          issue: expect.stringContaining("The host scenario failed after clicking Calculate."),
        },
      ],
      findings: [expect.stringContaining("Compact evidence shows the failed state.")],
      nonBlocking: ["Polish the spacing later."],
      hostVerificationEvidence: { receipt: { status: "failed" } },
    });
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("a Simple app Checker accept on a failed host receipt becomes a stamped host failure", async () => {
    const host = hostService({ status: "failed" });
    const { artifacts, bound } = await fixture({
      checkerResults: [
        HOST_REQUEST_RESULT,
        {
          stationId: "station_checking",
          rawText: '{"verdict":"accept","blocking":[],"findings":[]}',
          exitStatus: "completed",
          outcome: "completed",
        },
      ],
      host: host.service,
      appProfile: true,
    });

    const result = await bound.run(checkerRequest(true), new AbortController().signal);
    expect(JSON.parse(result.rawText)).toMatchObject({
      verdict: "reject",
      blocking: [{ id: "host_verification_failed" }],
      hostVerificationEvidence: { receipt: { status: "failed" } },
    });
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("an unavailable host returns the exact environment blocker without a second Checker", async () => {
    const host = hostService({ status: "unavailable" });
    const { artifacts, bound, inner } = await fixture({
      checkerResults: [HOST_REQUEST_RESULT],
      host: host.service,
    });

    const result = await bound.run(checkerRequest(), new AbortController().signal);
    expect(host.runs()).toBe(1);
    expect(inner.calls.filter((call) => call.authority === "verify")).toHaveLength(1);
    expect(JSON.parse(result.rawText)).toEqual({
      verdict: "reject",
      blocking: [
        {
          id: "visual_inspection_unavailable",
          issue:
            "Bounded host browser verification was unavailable (Host browser did not complete the scenario.); Install Google Chrome or Chromium on this Mac (or set CHROME_PATH), then Retry the Checker.",
        },
      ],
      findings: ["Host browser did not complete the scenario."],
    });
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("a host receipt for changed bytes restores the capture and blocks without a final Checker", async () => {
    const host = hostService({ status: "failed", artifactUnchanged: false });
    const { artifacts, bound, inner } = await fixture({
      checkerResults: [HOST_REQUEST_RESULT],
      host: host.service,
    });

    const result = await bound.run(checkerRequest(), new AbortController().signal);
    expect(host.runs()).toBe(1);
    expect(inner.calls.filter((call) => call.authority === "verify")).toHaveLength(1);
    expect(JSON.parse(result.rawText).blocking[0]?.id).toBe("visual_inspection_unavailable");
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("a stored passed receipt is reused before the fresh final Checker", async () => {
    const host = hostService({ status: "passed", reuse: true });
    const { artifacts, bound, inner } = await fixture({
      checkerResults: [
        HOST_REQUEST_RESULT,
        {
          stationId: "station_checking",
          rawText: '{"verdict":"reject","blocking":[]}',
          exitStatus: "completed",
          outcome: "completed",
        },
      ],
      host: host.service,
    });

    await bound.run(checkerRequest(), new AbortController().signal);
    expect(host.runs()).toBe(0);
    expect(inner.calls.filter((call) => call.authority === "verify")).toHaveLength(2);
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("invalid host evidence after the final Checker restores the capture and blocks", async () => {
    const host = hostService({ status: "passed", evidenceValid: false });
    const { artifacts, bound, inner } = await fixture({
      checkerResults: [
        HOST_REQUEST_RESULT,
        {
          stationId: "station_checking",
          rawText: '{"verdict":"accept","blocking":[]}',
          exitStatus: "completed",
          outcome: "completed",
        },
      ],
      host: host.service,
    });

    const result = await bound.run(checkerRequest(), new AbortController().signal);
    expect(host.validations()).toBe(1);
    expect(inner.calls.filter((call) => call.authority === "verify")).toHaveLength(2);
    expect(JSON.parse(result.rawText).blocking[0]?.id).toBe("visual_inspection_unavailable");
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("a final Checker mutation restores the capture and blocks even with valid evidence", async () => {
    const host = hostService({ status: "passed" });
    const { artifacts, bound, inner } = await fixture({
      checkerResults: [
        HOST_REQUEST_RESULT,
        {
          stationId: "station_checking",
          rawText: '{"verdict":"accept","blocking":[]}',
          exitStatus: "completed",
          outcome: "completed",
        },
      ],
      host: host.service,
      mutateFinalChecker: true,
    });

    const result = await bound.run(checkerRequest(), new AbortController().signal);
    expect(host.validations()).toBe(1);
    expect(inner.calls.filter((call) => call.authority === "verify")).toHaveLength(2);
    expect(result).toMatchObject({ exitStatus: "failed", failureCategory: "protocol" });
    expect(JSON.parse(result.rawText)).toMatchObject({
      code: "host_verification_required",
      message: expect.stringContaining("modified the captured Maker product"),
    });
    await artifacts.disposeFactory("factory_host_bound");
  });

  test.each([
    ["accept", '{"verdict":"accept","blocking":[],"findings":[]}'],
    [
      "reject",
      '{"verdict":"reject","blocking":[{"id":"sum_missing","issue":"The sum is missing."}],"findings":[]}',
    ],
  ])(
    "Phase 2 %s survives verification checklist and runtime evidence writes",
    async (verdict, finalRawText) => {
      const host = hostService({ status: "passed", reuse: true });
      const { artifacts, bound, inner } = await fixture({
        checkerResults: [
          HOST_REQUEST_RESULT,
          {
            stationId: "station_checking",
            rawText: finalRawText,
            exitStatus: "completed",
            outcome: "completed",
          },
        ],
        host: host.service,
        mutateCheckerDocs: true,
        writeFinalRuntimeEvidence: true,
        appProfile: true,
      });

      const result = await bound.run(checkerRequest(true), new AbortController().signal);
      expect(JSON.parse(result.rawText)).toMatchObject({
        verdict,
        hostVerificationEvidence: { receipt: { status: "passed" } },
      });
      expect(inner.finalCheckerVerificationPage).toContain(
        "- [ ] Host receipt covers the primary page",
      );
      await artifacts.disposeFactory("factory_host_bound");
    },
  );

  test("a repeated host request cannot bypass final Checker mutation restoration", async () => {
    const host = hostService({ status: "passed" });
    const { artifacts, bound, inner } = await fixture({
      checkerResults: [HOST_REQUEST_RESULT, HOST_REQUEST_RESULT],
      host: host.service,
      mutateFinalChecker: true,
    });

    const result = await bound.run(checkerRequest(), new AbortController().signal);
    const finalCall = inner.calls.filter((call) => call.authority === "verify")[1]!;
    expect(host.validations()).toBe(1);
    expect(result).toMatchObject({ exitStatus: "failed", failureCategory: "protocol" });
    expect(JSON.parse(result.rawText).message).toContain("modified the captured Maker product");
    await expect(readFile(path.join(finalCall.cwd!, "server.mjs"), "utf8")).resolves.toBe(
      "export const app = true;\n",
    );
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("Checker checklist state crosses the host boundary and final ticks return to Factory", async () => {
    const host = hostService({ status: "passed", reuse: true });
    const { artifacts, bound, inner, repo } = await fixture({
      checkerResults: [
        HOST_REQUEST_RESULT,
        {
          stationId: "station_checking",
          rawText: '{"verdict":"accept","blocking":[]}',
          exitStatus: "completed",
          outcome: "completed",
        },
      ],
      host: host.service,
      mutateCheckerDocs: true,
      appProfile: true,
    });

    const result = await bound.run(checkerRequest(true), new AbortController().signal);
    expect(host.loads()).toBe(1);
    expect(host.runs()).toBe(0);
    expect(inner.calls.filter((call) => call.authority === "verify")).toHaveLength(2);
    expect(JSON.parse(result.rawText)).toMatchObject({ verdict: "accept", blocking: [] });
    expect(inner.finalCheckerVerificationPage).toContain("- [x] Product behavior inspected");
    expect(inner.finalCheckerVerificationPage).toContain(
      "- [ ] Host receipt covers the primary page",
    );
    await expect(readFile(path.join(repo, "docs", "verification.md"), "utf8")).resolves.toContain(
      "- [x] Host receipt covers the primary page",
    );
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("a changed Checker worktree is restored so a stored receipt can be reused", async () => {
    const host = hostService({ status: "passed", reuse: true });
    const { artifacts, bound, inner } = await fixture({
      checkerResults: [
        HOST_REQUEST_RESULT,
        {
          stationId: "station_checking",
          rawText: '{"verdict":"accept","blocking":[]}',
          exitStatus: "completed",
          outcome: "completed",
        },
      ],
      host: host.service,
      mutateChecker: true,
    });

    const result = await bound.run(checkerRequest(), new AbortController().signal);
    expect(host.loads()).toBe(1);
    expect(host.runs()).toBe(0);
    expect(inner.calls.filter((call) => call.authority === "verify")).toHaveLength(2);
    expect(JSON.parse(result.rawText)).toMatchObject({ verdict: "accept", blocking: [] });
    const checkerCwd = inner.calls.filter((call) => call.authority === "verify")[0]?.cwd;
    await expect(readFile(path.join(checkerCwd!, "server.mjs"), "utf8")).resolves.toBe(
      "export const app = true;\n",
    );
    await artifacts.disposeFactory("factory_host_bound");
  });

  test("Stop aborts host verification before a fresh Checker can start", async () => {
    let hostStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      hostStarted = resolve;
    });
    const host: HostBrowserVerificationService = {
      async parse({ rawText }) {
        return rawText.includes('"needs_host_verification"')
          ? {
              ok: true as const,
              request: HOST_REQUEST,
              requestDigest: "b".repeat(64),
              blocker: HOST_BROWSER_PHASE_1_BLOCKER,
            }
          : {
              ok: false as const,
              code: "not_requested" as const,
              message: "Checker did not request host browser verification.",
            };
      },
      async load() {
        return null;
      },
      async run(input) {
        hostStarted();
        await new Promise<void>((_resolve, reject) => {
          input.signal.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
        });
        throw new Error("unreachable");
      },
      async validate() {
        return true;
      },
    };
    const { artifacts, bound, inner } = await fixture({
      checkerResults: [HOST_REQUEST_RESULT],
      host,
    });
    const controller = new AbortController();
    const running = bound.run(checkerRequest(), controller.signal);
    await started;
    controller.abort();
    await expect(running).resolves.toMatchObject({ exitStatus: "canceled" });
    expect(inner.calls.filter((call) => call.authority === "verify")).toHaveLength(1);
    await artifacts.disposeFactory("factory_host_bound");
  });
});
