import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { softwarePrPreset } from "./assemblies/presets.shared";
import type { FactoryPlan } from "./contracts.shared";
import { persistNativeCheckpointSync } from "./engine/native-checkpoint-io.server";
import type { NativeCheckpoint } from "./engine/native-engine.server";
import { createGitArtifactStore } from "./execution/git-artifact.server";
import {
  prepareHostReproof,
  readHostReproofContext,
  readHostReproofDecision,
  readStrictHostReproofDecision,
  startCommandDigest,
} from "./readiness-recovery.server";
import type { FactoryHostReproofInput } from "./readiness-recovery.shared";

const execFileAsync = promisify(execFile);
const directories: string[] = [];
const factoryId = "factory_reproof01";
const plan: FactoryPlan = {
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
    },
    {
      stationId: "station_checking",
      role: "checking",
      skillId: "checking",
      provider: "codex/gpt-5.4",
      independenceClass: "openai-codex",
      providerPin: "preferred",
      authority: "verify",
      parallelizable: false,
      reviewsOutput: "implementation",
    },
  ],
};

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("host readiness recovery", () => {
  test("reads the real trusted capture without writing, then persists only an unchanged explicit decision", async () => {
    const fixture = await sealedFixture();
    const context = await contextFor(fixture);
    await expect(access(decisionPath(fixture))).rejects.toThrow();

    const prepared = await prepareHostReproof({
      request: requestFor(fixture, context),
      revision: fixture.revision,
      factoryRoot: fixture.factoryRoot,
      plan,
    });

    expect(prepared.decision).toMatchObject({
      factoryId,
      captureDigest: fixture.capture.digest,
      artifactCommit: fixture.capture.commit,
      readyPath: "/",
      source: "host_explicit",
    });
    expect(await readHostReproofDecision(fixture.factoryRoot)).toEqual(prepared.decision);
  });

  test("rejects a stale ledger revision before persisting a decision", async () => {
    const fixture = await sealedFixture();
    const context = await contextFor(fixture);
    await expect(
      prepareHostReproof({
        request: { ...requestFor(fixture, context), expectedRevision: fixture.revision - 1 },
        revision: fixture.revision,
        factoryRoot: fixture.factoryRoot,
        plan,
      }),
    ).rejects.toMatchObject({ code: "stale_revision" });
    await expect(access(decisionPath(fixture))).rejects.toThrow();
  });

  test("rejects a stale capture digest before persisting a decision", async () => {
    const fixture = await sealedFixture();
    const context = await contextFor(fixture);
    await expect(
      prepareHostReproof({
        request: {
          ...requestFor(fixture, context),
          expectedCaptureDigest: "f".repeat(40),
        },
        revision: fixture.revision,
        factoryRoot: fixture.factoryRoot,
        plan,
      }),
    ).rejects.toMatchObject({ code: "capture_changed" });
    await expect(access(decisionPath(fixture))).rejects.toThrow();
  });

  test("rejects a changed start command before persisting a decision", async () => {
    const fixture = await sealedFixture();
    const context = await contextFor(fixture);
    await unlink(path.join(fixture.cwd, "server.mjs"));
    await writeFile(path.join(fixture.cwd, "app.py"), "print('ready')\n");

    await expect(
      prepareHostReproof({
        request: requestFor(fixture, context),
        revision: fixture.revision,
        factoryRoot: fixture.factoryRoot,
        plan,
      }),
    ).rejects.toMatchObject({ code: "start_command_changed" });
    await expect(access(decisionPath(fixture))).rejects.toThrow();
  });

  test("rejects a dirty product tree before persisting a decision", async () => {
    const fixture = await sealedFixture();
    const context = await contextFor(fixture);
    await writeFile(path.join(fixture.cwd, "src", "app.ts"), "export const version = 2;\n");

    await expect(
      prepareHostReproof({
        request: requestFor(fixture, context),
        revision: fixture.revision,
        factoryRoot: fixture.factoryRoot,
        plan,
      }),
    ).rejects.toMatchObject({ code: "capture_changed" });
    await expect(access(decisionPath(fixture))).rejects.toThrow();
  });

  test("reuses an identical request but rejects a conflicting payload with its request ID", async () => {
    const fixture = await sealedFixture();
    const context = await contextFor(fixture);
    const request = requestFor(fixture, context);
    const first = await prepareHostReproof({
      request,
      revision: fixture.revision,
      factoryRoot: fixture.factoryRoot,
      plan,
    });
    const second = await prepareHostReproof({
      request,
      revision: fixture.revision,
      factoryRoot: fixture.factoryRoot,
      plan,
    });
    expect(second.decision).toEqual(first.decision);

    await expect(
      prepareHostReproof({
        request: { ...request, readyPath: "/ready" },
        revision: fixture.revision,
        factoryRoot: fixture.factoryRoot,
        plan,
      }),
    ).rejects.toMatchObject({ code: "request_conflict" });
  });

  test("treats malformed persisted host metadata as a recovery error, not an absent decision", async () => {
    const fixture = await sealedFixture();
    await writeFile(decisionPath(fixture), "{not-json\n");

    await expect(readHostReproofDecision(fixture.factoryRoot)).resolves.toBeNull();
    await expect(readStrictHostReproofDecision(fixture.factoryRoot)).rejects.toMatchObject({
      code: "invalid_decision",
    });
  });
});

async function sealedFixture(): Promise<{
  cwd: string;
  factoryRoot: string;
  revision: number;
  capture: { commit: string; digest: string };
}> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-readiness-recovery-"));
  const factoryRoot = await mkdtemp(path.join(tmpdir(), "factory-readiness-checkpoint-"));
  directories.push(cwd, factoryRoot);
  await execFileAsync("git", ["init", "-q"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "fixture\n");
  await mkdir(path.join(cwd, "src"), { recursive: true });
  await writeFile(path.join(cwd, "server.mjs"), "export {};\n");
  await writeFile(path.join(cwd, "src", "app.ts"), "export const version = 1;\n");
  await execFileAsync("git", ["add", "."], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.name=Factory Test", "-c", "user.email=factory@test", "commit", "-qm", "init"],
    { cwd },
  );
  const artifacts = await createGitArtifactStore({ repoRoot: cwd });
  const capture = await artifacts.capture({
    cwd,
    factoryId,
    revision: "station_implementation-1",
  });
  await artifacts.syncWorkingTree({ cwd, commit: capture.commit });
  await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
  await writeFile(
    path.join(cwd, ".openfactory", "module-captures.json"),
    `${JSON.stringify({
      $productCapture: {
        stationId: "station_implementation",
        commit: capture.commit,
        digest: capture.digest,
      },
    })}\n`,
  );
  persistNativeCheckpointSync(factoryRoot, checkpoint(cwd));
  return { cwd, factoryRoot, revision: 7, capture };
}

function checkpoint(cwd: string): NativeCheckpoint {
  return {
    factoryId,
    epoch: 1,
    revision: 7,
    assembly: softwarePrPreset({
      packDigest: `sha256:${"ab".repeat(32)}`,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4"],
      resolvedProviderClasses: { codex: "openai-codex" },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    }),
    plan,
    goal: "Fix the prepared pull request",
    cwd,
    tasks: [
      {
        id: "station_implementation",
        role: "implementation",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        authority: "write",
        parallelizable: false,
        dependsOn: [],
        status: "completed",
        generation: 1,
        attempts: 1,
      },
      {
        id: "station_checking",
        role: "checking",
        skillId: "checking",
        provider: "codex/gpt-5.4",
        authority: "verify",
        parallelizable: false,
        dependsOn: ["station_implementation"],
        status: "failed",
        generation: 1,
        attempts: 1,
      },
    ],
    commandIds: [],
    engineFacts: ["accepted", "queued", "started", "checkpointed", "completed"],
  };
}

async function contextFor(fixture: { cwd: string; factoryRoot: string; revision: number }) {
  const context = await readHostReproofContext({ ...fixture, factoryId, plan });
  expect(context).toMatchObject({
    available: true,
    revision: fixture.revision,
    startCommand: [process.execPath, "server.mjs"],
    startCommandDigest: startCommandDigest([process.execPath, "server.mjs"]),
  });
  return context;
}

function requestFor(
  fixture: { cwd: string; revision: number },
  context: Awaited<ReturnType<typeof contextFor>>,
): FactoryHostReproofInput {
  if (!context.captureDigest || !context.startCommandDigest)
    throw new Error("Fixture has no context");
  return {
    requestId: "host-reproof-request-1",
    cwd: fixture.cwd,
    workspaceId: "wks_reproof01",
    factoryId,
    expectedRevision: fixture.revision,
    expectedCaptureDigest: context.captureDigest,
    expectedStartCommandDigest: context.startCommandDigest,
    readyPath: "/",
  };
}

function decisionPath(fixture: { factoryRoot: string }): string {
  return path.join(fixture.factoryRoot, "host-reproof.v1.json");
}
