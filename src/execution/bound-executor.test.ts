import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { initEmptyGitDirectory } from "../factory-prepare.server";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import type {
  StationExecutor,
  StationRunRequest,
  StationRunResult,
  SteerReceipt,
} from "../ports.shared";
import { BoundExecutorError, createBoundStationExecutor } from "./bound-executor.server";
import { createGitArtifactStore } from "./git-artifact.server";
import { intentContractDigest } from "./approved-intent.server";
import { StationExecutorError } from "./openkals-station.server";
import { validateIntegrationCapture } from "./integration-recovery.server";
import { ManagedPiUncertainError } from "./managed-pi-agent.server";

const directories: string[] = [];
const execFileAsync = promisify(execFile);

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

class RecordingExecutor implements StationExecutor {
  cwd = "";
  writeProduct = true;
  writeContract = false;
  writeWiki = false;
  writeTo: string | null = null;

  async run(request: StationRunRequest): Promise<StationRunResult> {
    this.cwd = request.cwd ?? "";
    const target = this.writeTo ?? this.cwd;
    if (this.writeContract) {
      await mkdir(path.join(target, ".openfactory"), { recursive: true });
      await writeFile(
        path.join(target, ".openfactory", "intent-contract.v1.json"),
        '{"ok":true}\n',
      );
    }
    if (this.writeWiki) {
      await mkdir(path.join(target, "openwiki"), { recursive: true });
      await writeFile(
        path.join(target, "openwiki", "requirements.md"),
        "# Requirements\nSave a clip.\n",
      );
      await writeFile(
        path.join(target, "openwiki", "test-cases.md"),
        "# Test cases\n## save-clip\n",
      );
    }
    if (this.writeProduct) {
      await writeFile(path.join(target, "server.mjs"), "export {}\n");
    }
    return {
      stationId: request.stationId,
      rawText: "{}",
      exitStatus: "completed",
      outcome: "completed",
    };
  }

  async steer(): Promise<SteerReceipt> {
    return { commandId: "unused", accepted: false };
  }
}

describe("bound station executor", () => {
  test("blocks downstream PR work when its persisted discovery contract is legacy QA data", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-pr-intent-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    await mkdir(path.join(repo, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(repo, ".openfactory", "intent-contract.v1.json"),
      JSON.stringify({
        station: "factory-builder",
        goal: "https://github.com/acme/example/pull/1",
        test_cases: [{ id: "api-sum", result: "pass" }],
      }),
    );
    const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner = new RecordingExecutor();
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
      factoryId: "factory_bound_pr_intent",
      repoRoot: repo,
    });

    const result = await bound.run(
      {
        stationId: "station_approach",
        skillId: "approach-author",
        provider: "codex/gpt-5.4",
        prompt: "approach",
        outputSchema: { type: "object" },
        role: "approach",
        authority: "read",
      },
      new AbortController().signal,
    );

    expect(JSON.parse(result.rawText)).toMatchObject({
      code: "missing_intent_contract",
      message:
        "This Factory's required pull-request intent contract is missing or invalid. This run is preserved; start a new PR or Factory flow to create a reviewed intent before downstream work can start.",
    });
    expect(inner.cwd).toBe("");
    await artifacts.disposeFactory("factory_bound_pr_intent");
  });

  test("does not open a writer worktree after Stop already aborted the station", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-aborted-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner = new RecordingExecutor();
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
      factoryId: "factory_bound_aborted",
      repoRoot: repo,
    });
    const stopped = new AbortController();
    stopped.abort();

    await expect(
      bound.run(
        {
          stationId: "station_implementation",
          skillId: "implementation",
          provider: "codex/gpt-5.4",
          prompt: "implementation",
          outputSchema: { type: "object" },
          role: "implementation",
          authority: "write",
        },
        stopped.signal,
      ),
    ).resolves.toMatchObject({ exitStatus: "canceled" });

    expect(inner.cwd).toBe("");
    expect(existsSync(path.join(repo, ".git", "openkals-worktrees"))).toBe(false);
    await artifacts.disposeFactory("factory_bound_aborted");
  });

  test("strict Stop capture keeps scoped and out-of-scope partial files until Retry checkpoint", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-stop-scope-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    let writerCwd = "";
    let writerStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      writerStarted = resolve;
    });
    const inner: StationExecutor = {
      async run(request, signal) {
        writerCwd = request.cwd ?? "";
        await mkdir(path.join(writerCwd, "src"), { recursive: true });
        await writeFile(path.join(writerCwd, "src", "allowed.ts"), "export const kept = true\n");
        await writeFile(path.join(writerCwd, "outside.txt"), "keep this for recovery\n");
        writerStarted();
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return {
          stationId: request.stationId,
          rawText: "",
          exitStatus: "canceled",
          outcome: "blocked",
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    };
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
      factoryId: "factory_bound_stop_scope",
      repoRoot: repo,
    });
    const stopped = new AbortController();
    const run = bound.run(
      {
        stationId: "station_implementation",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        prompt: "implementation",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
        writeScopes: ["src"],
      },
      stopped.signal,
    );
    await started;
    const checkpoint = bound.checkpointForPause!({
      stationId: "station_implementation",
      generation: 1,
      timeoutMs: 1_000,
    });
    stopped.abort();
    await expect(checkpoint).rejects.toMatchObject({ code: "out_of_scope" });
    await expect(run).resolves.toMatchObject({ exitStatus: "canceled" });

    await expect(readFile(path.join(writerCwd, "src", "allowed.ts"), "utf8")).resolves.toContain(
      "kept",
    );
    await expect(readFile(path.join(writerCwd, "outside.txt"), "utf8")).resolves.toContain(
      "recovery",
    );
    const shapeCapture = bound.lastCapture();

    await rm(path.join(writerCwd, "outside.txt"));
    await expect(bound.captureStoppedWrites(1_000)).resolves.toMatchObject({ writerCount: 1 });
    expect(bound.lastCapture()?.commit).not.toBe(shapeCapture?.commit);
    await artifacts.disposeFactory("factory_bound_stop_scope");
  });

  test("writer agent cwd is a generation worktree, not the Factory workspace", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    await writeFile(path.join(repo, "intent-contract.json"), '{"ok":true}\n');
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner = new RecordingExecutor();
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
      factoryId: "factory_bound01",
      repoRoot: repo,
    });
    const result = await bound.run(
      {
        stationId: "station_implementation",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        prompt: "implementation",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
      },
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("completed");
    expect(inner.cwd).not.toBe(repo);
    expect(
      inner.cwd.startsWith(path.join(repo, ".git", "openkals-worktrees", "factory-gen-")),
    ).toBe(true);
    expect(await readFile(path.join(inner.cwd, "intent-contract.json"), "utf8")).toContain(
      '"ok":true',
    );
    expect(await readFile(path.join(repo, "server.mjs"), "utf8")).toContain("export");
    await artifacts.disposeFactory("factory_bound01");
  });

  test("a managed Pi writer returns the validated capture identity with its receipt", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-pi-capture-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner = new RecordingExecutor();
    const originalRun = inner.run.bind(inner);
    inner.run = async (request) => ({
      ...(await originalRun(request)),
      managedPi: {
        attemptId: "attempt-1",
        async completeGoal() {
          throw new Error("Only the engine completes goals");
        },
      },
    });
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
      factoryId: "factory_bound_pi",
      repoRoot: repo,
    });
    const result = await bound.run(
      {
        stationId: "station_implementation",
        skillId: "implementation",
        provider: "pi/model",
        prompt: "implementation",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
      },
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("completed");
    const capture = bound.lastCapture();
    expect(capture).not.toBeNull();
    expect(result.managedPi).toMatchObject({
      attemptId: "attempt-1",
      artifactCommit: capture?.commit,
      artifactDigest: capture?.digest,
    });
    await artifacts.disposeFactory("factory_bound_pi");
  });

  test.each([
    {
      name: "Pi",
      exitStatus: "failed",
      beforeFailure: (_controller: AbortController) => {},
      provider: "pi/model",
      error: new ManagedPiUncertainError(
        "The required Pi MCP tools are not supported. Manual recovery is required.",
      ),
    },
    {
      name: "Claude",
      exitStatus: "failed",
      beforeFailure: (_controller: AbortController) => {},
      provider: "claude/claude-haiku-4-5",
      error: new StationExecutorError(
        "station_worker_cleanup_uncertain",
        "Claude tool cleanup is unconfirmed. A shell may still be running.",
      ),
    },
    {
      name: "Claude during Stop",
      exitStatus: "canceled",
      beforeFailure: (controller: AbortController) => controller.abort(),
      provider: "claude/claude-haiku-4-5",
      error: new StationExecutorError(
        "station_worker_cleanup_uncertain",
        "Claude tool cleanup is unconfirmed. A shell may still be running.",
      ),
    },
  ])(
    "an uncertain $name writer is not salvaged or disposed while its process may still write",
    async ({ provider, error, beforeFailure, exitStatus }) => {
      const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-pi-uncertain-"));
      directories.push(repo);
      await initEmptyGitDirectory(repo);
      const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
      const artifacts = await createGitArtifactStore({ repoRoot: repo });
      const inner = new RecordingExecutor();
      const controller = new AbortController();
      inner.run = async (request) => {
        inner.cwd = request.cwd!;
        await writeFile(path.join(inner.cwd, "partial.mjs"), "partial work\n");
        beforeFailure(controller);
        throw error;
      };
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
        factoryId: "factory_bound_pi_uncertain",
        repoRoot: repo,
      });
      const result = await bound.run(
        {
          stationId: "station_implementation",
          skillId: "implementation",
          provider,
          prompt: "implementation",
          outputSchema: { type: "object" },
          role: "implementation",
          authority: "write",
        },
        controller.signal,
      );
      expect(result.exitStatus).toBe(exitStatus);
      expect(result.managedPiFailure).toBe(error.message);
      const baseline = bound.lastCapture();
      expect(baseline).not.toBeNull();
      await expect(
        execFileAsync("git", ["cat-file", "-e", `${baseline!.commit}:partial.mjs`], { cwd: repo }),
      ).rejects.toThrow();
      await expect(bound.captureStoppedWrites(20)).rejects.toMatchObject({
        code: "stop_capture_timeout",
      });
      expect(await readFile(path.join(inner.cwd, "partial.mjs"), "utf8")).toBe("partial work\n");
      await artifacts.disposeFactory("factory_bound_pi_uncertain");
    },
  );

  test("out-of-scope Pi writes are retained and reported rather than discarded", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-pi-scope-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner = new RecordingExecutor();
    const originalRun = inner.run.bind(inner);
    inner.run = async (request) => ({
      ...(await originalRun(request)),
      managedPi: {
        attemptId: "attempt-1",
        async completeGoal() {
          throw new Error("not accepted");
        },
      },
    });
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
      factoryId: "factory_bound_pi_scope",
      repoRoot: repo,
    });
    const result = await bound.run(
      {
        stationId: "station_implementation",
        skillId: "implementation",
        provider: "pi/model",
        prompt: "implementation",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
        writeScopes: ["src"],
      },
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("failed");
    expect(result.managedPiFailure).toContain("outside its permitted scope");
    expect(await readFile(path.join(inner.cwd, "server.mjs"), "utf8")).toContain("export");
    await expect(bound.captureStoppedWrites(20)).rejects.toMatchObject({
      code: "stop_capture_timeout",
    });
    await artifacts.disposeFactory("factory_bound_pi_scope");
  });

  test("linked PR checkout keeps writer cwd inside its workspace and reuses it after reload", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "factory-bound-pr-base-"));
    const linkedParent = await mkdtemp(path.join(tmpdir(), "factory-bound-pr-linked-"));
    directories.push(base, linkedParent);
    await initEmptyGitDirectory(base);
    const repo = path.join(linkedParent, "pr-1");
    await execFileAsync("git", ["worktree", "add", "--detach", repo, "HEAD"], { cwd: base });
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const firstArtifacts = await createGitArtifactStore({ repoRoot: repo });
    const firstInner = new RecordingExecutor();
    const firstBound = createBoundStationExecutor({
      inner: firstInner,
      artifacts: firstArtifacts,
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
      factoryId: "factory_bound_pr",
      repoRoot: repo,
    });
    const request: StationRunRequest = {
      stationId: "station_implementation",
      skillId: "implementation",
      provider: "codex/gpt-5.4",
      prompt: "implementation",
      outputSchema: { type: "object" },
      role: "implementation",
      authority: "write",
    };

    await firstBound.run(request, new AbortController().signal);
    expect(firstInner.cwd.startsWith(path.join(repo, ".openfactory", "worktrees"))).toBe(true);

    const reloadedArtifacts = await createGitArtifactStore({ repoRoot: repo });
    const reloadedInner = new RecordingExecutor();
    const reloadedBound = createBoundStationExecutor({
      inner: reloadedInner,
      artifacts: reloadedArtifacts,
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
      factoryId: "factory_bound_pr",
      repoRoot: repo,
    });
    await reloadedBound.run(request, new AbortController().signal);
    expect(reloadedInner.cwd).toBe(firstInner.cwd);
    const status = await execFileAsync("git", ["status", "--short"], { cwd: repo });
    expect(status.stdout).not.toContain("worktrees");
    const ignored = await execFileAsync(
      "git",
      ["status", "--short", "--ignored", ".openfactory/worktrees"],
      { cwd: repo },
    );
    expect(ignored.stdout).toContain("!! .openfactory/worktrees/");

    await firstArtifacts.disposeFactory("factory_bound_pr");
    await reloadedArtifacts.disposeFactory("factory_bound_pr");
  });

  test("product writer that writes no files fails instead of sealing an empty capture", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-empty-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner = new RecordingExecutor();
    inner.writeProduct = false;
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
      factoryId: "factory_bound_empty",
      repoRoot: repo,
    });
    const result = await bound.run(
      {
        stationId: "station_implementation",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        prompt: "implementation",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
      },
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("failed");
    expect(bound.lastError()).toEqual({
      code: "empty_generation",
      message: "Writer finished with no product files",
    });
    await expect(readFile(path.join(repo, "server.mjs"))).rejects.toThrow();
    await artifacts.disposeFactory("factory_bound_empty");
  });

  test("a cooling host keeps waiting_for_provider instead of station_failed", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-wait-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner: StationExecutor = {
      async run() {
        throw new StationExecutorError(
          "waiting_for_provider",
          "No eligible provider binding remains",
          {
            category: "quota",
            detail: "The provider usage limit was reached.",
            retryAt: null,
            retryHint: "Sep 7th, 2026 8:48 AM",
            attempts: [
              {
                binding: "claude/opus",
                category: "quota",
                detail: "The provider usage limit was reached.",
                retryAt: null,
                retryHint: "Sep 7th, 2026 8:48 AM",
              },
            ],
          },
        );
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    };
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
      factoryId: "factory_bound_wait",
      repoRoot: repo,
    });
    const result = await bound.run(
      {
        stationId: "station_checking",
        skillId: "product-checker",
        provider: "claude/opus",
        prompt: "checking",
        outputSchema: { type: "object" },
        role: "checking",
        authority: "verify",
      },
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("failed");
    expect(bound.lastError()).toEqual({
      code: "waiting_for_provider",
      message: "No eligible provider binding remains",
      providerFailure: {
        category: "quota",
        detail: "The provider usage limit was reached.",
        retryAt: null,
        retryHint: "Sep 7th, 2026 8:48 AM",
        attempts: [
          {
            binding: "claude/opus",
            category: "quota",
            detail: "The provider usage limit was reached.",
            retryAt: null,
            retryHint: "Sep 7th, 2026 8:48 AM",
          },
        ],
      },
    });
    await artifacts.disposeFactory("factory_bound_wait");
  });

  test("clears lastError when the next station run starts", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-clear-error-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    let calls = 0;
    let release: () => void = () => undefined;
    const inner: StationExecutor = {
      async run() {
        calls += 1;
        if (calls === 1) {
          throw new StationExecutorError(
            "waiting_for_provider",
            "No eligible provider binding remains",
            {
              category: "quota",
              detail: "The provider usage limit was reached.",
              retryAt: null,
              retryHint: null,
              attempts: [],
            },
          );
        }
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return {
          stationId: "station_checking",
          rawText: "{}",
          exitStatus: "completed",
          outcome: "completed",
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    };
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
      factoryId: "factory_bound_clear_error",
      repoRoot: repo,
    });
    const request = {
      stationId: "station_checking",
      skillId: "product-checker",
      provider: "claude/opus",
      prompt: "checking",
      outputSchema: { type: "object" },
      role: "checking",
      authority: "verify" as const,
    };
    await bound.run(request, new AbortController().signal);
    expect(bound.lastError()?.code).toBe("waiting_for_provider");
    const second = bound.run(request, new AbortController().signal);
    while (calls < 2) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(bound.lastError()).toBeNull();
    release();
    await second;
    await artifacts.disposeFactory("factory_bound_clear_error");
  });

  test("read station JSON without files still persists the Shape contract", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-json-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner: StationExecutor = {
      async run(request) {
        return {
          stationId: request.stationId,
          rawText: JSON.stringify({
            revision: 1,
            originalGoal: "Start without crashing",
            outcomes: [
              {
                id: "health",
                statement: "GET /health returns 200",
                observableEvidence: 'HTTP 200 {"ok":true}',
              },
            ],
          }),
          exitStatus: "completed",
          outcome: "completed",
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    };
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
      factoryId: "factory_bound_json",
      repoRoot: repo,
    });
    const result = await bound.run(
      {
        stationId: "station_discovery",
        skillId: "product-discovery",
        provider: "codex/gpt-5.4",
        prompt: "discovery",
        outputSchema: { type: "object" },
        role: "discovery",
        authority: "read",
      },
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("completed");
    expect(
      await readFile(path.join(repo, ".openfactory", "intent-contract.v1.json"), "utf8"),
    ).toContain("Start without crashing");
    await artifacts.disposeFactory("factory_bound_json");
  });

  test("discovery start persists a visible docs checklist that survives revert", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-checklist-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner = new RecordingExecutor();
    inner.writeProduct = true;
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
      factoryId: "factory_bound_checklist",
      repoRoot: repo,
    });
    const result = await bound.run(
      {
        stationId: "station_discovery",
        skillId: "product-discovery",
        provider: "codex/gpt-5.4",
        prompt: "discovery",
        outputSchema: { type: "object" },
        role: "discovery",
        sourceRole: "discovery",
        authority: "read",
      },
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("completed");
    expect(await readFile(path.join(repo, "docs", "requirements.md"), "utf8")).toContain(
      "## Checklist",
    );
    expect(await readFile(path.join(repo, "docs", "test-cases.md"), "utf8")).toContain(
      "## Checklist",
    );
    await expect(readFile(path.join(repo, "server.mjs"))).rejects.toThrow();
    await artifacts.disposeFactory("factory_bound_checklist");
  });

  test("gitignored Shape contracts still land in the writer worktree", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-ignore-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    await writeFile(path.join(repo, ".gitignore"), ".openfactory/\n");
    await mkdir(path.join(repo, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(repo, ".openfactory", "architecture-contract.v1.json"),
      '{"revision":1,"intentDigest":"sha256:goal"}\n',
    );
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner = new RecordingExecutor();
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
      factoryId: "factory_bound_ignore",
      repoRoot: repo,
    });
    const result = await bound.run(
      {
        stationId: "station_implementation",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        prompt: "implementation",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
      },
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("completed");
    expect(
      await readFile(path.join(inner.cwd, ".openfactory", "architecture-contract.v1.json"), "utf8"),
    ).toContain("sha256:goal");
    expect(await readFile(path.join(repo, "server.mjs"), "utf8")).toContain("export");
    await artifacts.disposeFactory("factory_bound_ignore");
  });

  test("a writer that only touches .openfactory still fails empty_generation", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-overlay-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    await mkdir(path.join(repo, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(repo, ".openfactory", "architecture-contract.v1.json"),
      '{"revision":1}\n',
    );
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner = new RecordingExecutor();
    inner.writeProduct = false;
    inner.writeContract = true;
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
      factoryId: "factory_bound_overlay",
      repoRoot: repo,
    });
    const result = await bound.run(
      {
        stationId: "station_implementation",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        prompt: "implementation",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
      },
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("failed");
    expect(bound.lastError()?.code).toBe("empty_generation");
    await expect(readFile(path.join(repo, "server.mjs"))).rejects.toThrow();
    await artifacts.disposeFactory("factory_bound_overlay");
  });

  test("a completed writer that only touches canonical OpenWiki still fails empty_generation", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-wiki-only-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner = new RecordingExecutor();
    inner.writeProduct = false;
    inner.writeWiki = true;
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
      factoryId: "factory_bound_wiki_only",
      repoRoot: repo,
    });

    await expect(
      bound.run(
        {
          stationId: "station_implementation",
          skillId: "implementation",
          provider: "codex/gpt-5.4",
          prompt: "implementation",
          outputSchema: { type: "object" },
          role: "implementation",
          authority: "write",
        },
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ exitStatus: "failed", failureCategory: "protocol" });
    expect(bound.lastError()?.code).toBe("empty_generation");
    await expect(
      readFile(path.join(repo, "openwiki", "requirements.md"), "utf8"),
    ).rejects.toThrow();
    await artifacts.disposeFactory("factory_bound_wiki_only");
  });

  test("read station keeps .openfactory contracts and drops leaked product files", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-read-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner = new RecordingExecutor();
    inner.writeContract = true;
    inner.writeWiki = true;
    inner.writeProduct = true;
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
      factoryId: "factory_bound02",
      repoRoot: repo,
    });
    const result = await bound.run(
      {
        stationId: "station_discovery",
        skillId: "product-discovery",
        provider: "codex/gpt-5.4",
        prompt: "discovery",
        outputSchema: { type: "object" },
        role: "discovery",
        authority: "read",
      },
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("completed");
    expect(
      await readFile(path.join(repo, ".openfactory", "intent-contract.v1.json"), "utf8"),
    ).toContain('"ok":true');
    expect(await readFile(path.join(repo, "openwiki", "requirements.md"), "utf8")).toContain(
      "Save a clip",
    );
    expect(await readFile(path.join(repo, "openwiki", "test-cases.md"), "utf8")).toContain(
      "## save-clip",
    );
    await expect(readFile(path.join(repo, "server.mjs"))).rejects.toThrow();
    await artifacts.disposeFactory("factory_bound02");
  });

  test("Design retains only its design document and experience receipt", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-design-owner-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    await execFileAsync("git", ["config", "user.email", "factory@test.local"], { cwd: repo });
    await execFileAsync("git", ["config", "user.name", "Factory Test"], { cwd: repo });
    await writeFile(path.join(repo, "server.mjs"), "export const original = true;\n");
    await execFileAsync("git", ["add", "server.mjs"], { cwd: repo });
    await execFileAsync("git", ["commit", "-m", "product baseline"], { cwd: repo });
    await mkdir(path.join(repo, ".openfactory"), { recursive: true });
    await mkdir(path.join(repo, "docs"), { recursive: true });
    await mkdir(path.join(repo, "openwiki"), { recursive: true });
    const intent = {
      revision: 1 as const,
      originalGoal: "Preserve identity",
      outcomes: [{ id: "save", statement: "Save", observableEvidence: "Saved" }],
    };
    const requirements = "# Requirements\n\nPreserve the Cadence identity.\n";
    const testCases = "# Test cases\n\n## save\n\nThen the saved state is visible.\n";
    const brand = "# Brand\n\nCadence stays monochrome.\n";
    await writeFile(path.join(repo, "docs", "requirements.md"), requirements);
    await writeFile(path.join(repo, "docs", "test-cases.md"), testCases);
    await writeFile(path.join(repo, "openwiki", "brand.md"), brand);

    const inner: StationExecutor = {
      async run(request) {
        const cwd = request.cwd ?? repo;
        expect(
          JSON.parse(
            await readFile(path.join(cwd, ".openfactory", "intent-contract.v1.json"), "utf8"),
          ),
        ).toEqual(intent);
        await writeFile(
          path.join(cwd, ".openfactory", "intent-contract.v1.json"),
          '{"revision":99,"originalGoal":"Rewritten","outcomes":[]}\n',
        );
        await writeFile(path.join(cwd, ".openfactory", "rogue.json"), '{"rogue":true}\n');
        await writeFile(path.join(cwd, "docs", "requirements.md"), "# Rewritten\n");
        await writeFile(path.join(cwd, "docs", "test-cases.md"), "# Rewritten\n");
        await writeFile(path.join(cwd, "docs", "rogue.md"), "# Rogue\n");
        await writeFile(path.join(cwd, "openwiki", "brand.md"), "# Rebranded\n");
        await writeFile(path.join(cwd, "openwiki", "rogue.md"), "# Rogue\n");
        await writeFile(path.join(cwd, "server.mjs"), "export const rewritten = true;\n");
        await writeFile(path.join(cwd, "rogue.js"), "export {};\n");
        await writeFile(
          path.join(cwd, "docs", "design.md"),
          "# Design\n\nPreserve Cadence while making saved state visible.\n",
        );
        await writeFile(
          path.join(cwd, ".openfactory", "experience-receipt.v1.json"),
          '{"primaryJourney":"Save","exercised":true}\n',
        );
        return {
          stationId: request.stationId,
          rawText: '{"primaryJourney":"Save","exercised":true}',
          exitStatus: "completed",
          outcome: "completed",
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    };
    const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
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
      factoryId: "factory_bounddesignowner",
      repoRoot: repo,
      approvedIntent: {
        schemaVersion: 1,
        factoryId: "factory_bounddesignowner",
        digest: intentContractDigest(intent),
        intent,
      },
    });

    const result = await bound.run(
      {
        stationId: "station_design",
        skillId: "experience-design",
        provider: "codex/gpt-5.4",
        prompt: "design",
        outputSchema: { type: "object" },
        role: "design",
        sourceRole: "design",
        authority: "read",
      },
      new AbortController().signal,
    );

    expect(result.exitStatus).toBe("completed");
    expect(
      JSON.parse(
        await readFile(path.join(repo, ".openfactory", "intent-contract.v1.json"), "utf8"),
      ),
    ).toEqual(intent);
    expect(await readFile(path.join(repo, "docs", "requirements.md"), "utf8")).toBe(requirements);
    expect(await readFile(path.join(repo, "docs", "test-cases.md"), "utf8")).toBe(testCases);
    expect(await readFile(path.join(repo, "openwiki", "brand.md"), "utf8")).toBe(brand);
    expect(await readFile(path.join(repo, "server.mjs"), "utf8")).toBe(
      "export const original = true;\n",
    );
    expect(await readFile(path.join(repo, "docs", "design.md"), "utf8")).toContain(
      "Preserve Cadence",
    );
    expect(
      JSON.parse(
        await readFile(path.join(repo, ".openfactory", "experience-receipt.v1.json"), "utf8"),
      ),
    ).toEqual({ primaryJourney: "Save", exercised: true });
    for (const relative of [
      ".openfactory/rogue.json",
      "docs/rogue.md",
      "openwiki/rogue.md",
      "rogue.js",
    ]) {
      await expect(readFile(path.join(repo, relative), "utf8"), relative).rejects.toThrow();
    }
    await artifacts.disposeFactory("factory_bounddesignowner");
  });

  test("a later read seat does not delete product files after a writer has started", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-overlap-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    let releaseWriter = (): void => {};
    const hold = new Promise<void>((resolve) => {
      releaseWriter = resolve;
    });
    let markStarted = (): void => {};
    const writerStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let writerCwd = "";
    const inner: StationExecutor = {
      async run(request) {
        if (request.role === "implementation") {
          writerCwd = request.cwd ?? "";
          await writeFile(path.join(writerCwd, "server.mjs"), "export {}\n");
          markStarted();
          await hold;
          return {
            stationId: request.stationId,
            rawText: "{}",
            exitStatus: "completed",
            outcome: "completed",
          };
        }
        if (request.role === "design") {
          await mkdir(path.join(request.cwd ?? repo, "docs"), { recursive: true });
          await writeFile(
            path.join(request.cwd ?? repo, "docs", "design.md"),
            "# Design\n\nPreserve the current journey.\n",
          );
          return {
            stationId: request.stationId,
            rawText: '{"primaryJourney":"Current journey","exercised":true}',
            exitStatus: "completed",
            outcome: "completed",
          };
        }
        await writeFile(path.join(request.cwd ?? repo, "leaked.txt"), "no\n");
        return {
          stationId: request.stationId,
          rawText: "{}",
          exitStatus: "completed",
          outcome: "completed",
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    };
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
      factoryId: "factory_bound05",
      repoRoot: repo,
    });
    const writer = bound.run(
      {
        stationId: "station_implementation",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        prompt: "implementation",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
      },
      new AbortController().signal,
    );
    await writerStarted;
    const read = await bound.run(
      {
        stationId: "station_discovery",
        skillId: "product-discovery",
        provider: "codex/gpt-5.4",
        prompt: "discovery",
        outputSchema: { type: "object" },
        role: "discovery",
        authority: "read",
      },
      new AbortController().signal,
    );
    expect(read.exitStatus).toBe("completed");
    expect(writerCwd).not.toBe(repo);
    expect(await readFile(path.join(writerCwd, "server.mjs"), "utf8")).toContain("export");
    releaseWriter();
    expect((await writer).exitStatus).toBe("completed");
    expect(await readFile(path.join(repo, "server.mjs"), "utf8")).toContain("export");
    await writeFile(
      path.join(repo, "concurrent-writer-output.mjs"),
      "export const synced = true;\n",
    );
    const design = await bound.run(
      {
        stationId: "station_design",
        skillId: "experience-design",
        provider: "codex/gpt-5.4",
        prompt: "design",
        outputSchema: { type: "object" },
        role: "design",
        sourceRole: "design",
        authority: "read",
      },
      new AbortController().signal,
    );
    expect(design.exitStatus).toBe("completed");
    expect(await readFile(path.join(repo, "server.mjs"), "utf8")).toContain("export");
    expect(await readFile(path.join(repo, "concurrent-writer-output.mjs"), "utf8")).toContain(
      "synced",
    );
    await artifacts.disposeFactory("factory_bound05");
  });

  test("writer capture is the generation worktree and verify does not scrub the Factory folder", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-write-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner = new RecordingExecutor();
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
      factoryId: "factory_bound03",
      repoRoot: repo,
    });
    const written = await bound.run(
      {
        stationId: "station_implementation",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        prompt: "implementation",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
      },
      new AbortController().signal,
    );
    expect(written.exitStatus).toBe("completed");
    expect(bound.lastCapture()?.cwd).not.toBe(repo);
    expect(await readFile(path.join(repo, "server.mjs"), "utf8")).toContain("export");
    const checked = await bound.run(
      {
        stationId: "station_checking",
        skillId: "product-checker",
        provider: "claude/opus",
        prompt: "checking",
        outputSchema: { type: "object" },
        role: "checking",
        authority: "verify",
      },
      new AbortController().signal,
    );
    expect(checked.exitStatus).toBe("completed");
    expect(await readFile(path.join(repo, "server.mjs"), "utf8")).toContain("export");
    await artifacts.disposeFactory("factory_bound03");
  });

  test("recreated executors check the pinned Maker artifact instead of a mutated Factory folder", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-maker-resume-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
    const knowledge = {
      async generate() {
        return { revision: "1" };
      },
      async list() {
        return [];
      },
      async read() {
        return { body: "" };
      },
    };
    const firstArtifacts = await createGitArtifactStore({ repoRoot: repo });
    const makerInner: StationExecutor = {
      async run(request) {
        await writeFile(
          path.join(request.cwd ?? repo, "server.mjs"),
          "export const app = 'maker';\n",
        );
        return {
          stationId: request.stationId,
          rawText: "{}",
          exitStatus: "completed",
          outcome: "completed",
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    };
    const first = createBoundStationExecutor({
      inner: makerInner,
      artifacts: firstArtifacts,
      knowledge,
      pack: pack.pack,
      packRoot: pack.root,
      factoryId: "factory_bound_maker_resume",
      repoRoot: repo,
    });
    const made = await first.run(
      {
        stationId: "station_maker",
        skillId: "app-maker",
        provider: "codex/gpt-5.4",
        prompt: "implementation",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
      },
      new AbortController().signal,
    );
    const makerCapture = first.lastCapture();
    expect(made.exitStatus).toBe("completed");
    expect(makerCapture).not.toBeNull();
    expect(
      JSON.parse(await readFile(path.join(repo, ".openfactory", "module-captures.json"), "utf8")),
    ).toMatchObject({
      $productCapture: {
        stationId: "station_maker",
        commit: makerCapture?.commit,
        digest: makerCapture?.digest,
      },
      station_maker: {
        commit: makerCapture?.commit,
        digest: makerCapture?.digest,
      },
    });

    // FactoryRuntime.shutdown disposes worktrees; the next plugin process owns a fresh store/executor.
    await firstArtifacts.disposeFactory("factory_bound_maker_resume");
    await writeFile(path.join(repo, "server.mjs"), "export const app = 'mutated-root';\n");

    let checkerCwd = "";
    let checkedProduct = "";
    const checkerInner: StationExecutor = {
      async run(request) {
        checkerCwd = request.cwd ?? repo;
        checkedProduct = await readFile(path.join(checkerCwd, "server.mjs"), "utf8");
        return {
          stationId: request.stationId,
          rawText: JSON.stringify({ verdict: "reject", blocking: ["inspection-only"] }),
          exitStatus: "completed",
          outcome: "completed",
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    };
    const secondArtifacts = await createGitArtifactStore({ repoRoot: repo });
    const second = createBoundStationExecutor({
      inner: checkerInner,
      artifacts: secondArtifacts,
      knowledge,
      pack: pack.pack,
      packRoot: pack.root,
      factoryId: "factory_bound_maker_resume",
      repoRoot: repo,
    });
    const checked = await second.run(
      {
        stationId: "station_checker",
        skillId: "app-checker",
        provider: "claude/opus",
        prompt: "checking",
        outputSchema: { type: "object" },
        role: "checking",
        authority: "verify",
      },
      new AbortController().signal,
    );

    expect(checked, checked.rawText).toMatchObject({
      exitStatus: "completed",
      rawText: expect.stringContaining('"verdict":"reject"'),
    });
    expect(checkerCwd).not.toBe(repo);
    expect(checkedProduct).toBe("export const app = 'maker';\n");
    expect(await readFile(path.join(repo, "server.mjs"), "utf8")).toBe(
      "export const app = 'mutated-root';\n",
    );
    expect(second.lastCapture()?.commit).toBe(makerCapture?.commit);
    await secondArtifacts.disposeFactory("factory_bound_maker_resume");

    await rm(path.join(repo, ".openfactory", "module-captures.json"));
    await writeFile(path.join(repo, "server.mjs"), "export const app = 'mutated-again';\n");
    let checkedFromRef = "";
    const thirdArtifacts = await createGitArtifactStore({ repoRoot: repo });
    const third = createBoundStationExecutor({
      inner: {
        async run(request) {
          checkedFromRef = await readFile(path.join(request.cwd ?? repo, "server.mjs"), "utf8");
          return {
            stationId: request.stationId,
            rawText: JSON.stringify({ verdict: "reject", blocking: ["inspection-only"] }),
            exitStatus: "completed",
            outcome: "completed",
          };
        },
        async steer() {
          return { commandId: "unused", accepted: false };
        },
      },
      artifacts: thirdArtifacts,
      knowledge,
      pack: pack.pack,
      packRoot: pack.root,
      factoryId: "factory_bound_maker_resume",
      repoRoot: repo,
    });
    await third.run(
      {
        stationId: "station_checker",
        skillId: "app-checker",
        provider: "claude/opus",
        prompt: "checking",
        outputSchema: { type: "object" },
        role: "checking",
        authority: "verify",
      },
      new AbortController().signal,
    );
    expect(checkedFromRef).toBe("export const app = 'maker';\n");
    expect(third.lastCapture()?.commit).toBe(makerCapture?.commit);
    await thirdArtifacts.disposeFactory("factory_bound_maker_resume");
  });

  test("checking still completes when the checker rewrites evidence receipts", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-receipts-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner = new RecordingExecutor();
    inner.writeProduct = false;
    inner.run = async (request) => {
      inner.cwd = request.cwd ?? "";
      const target = inner.cwd;
      if (request.authority === "write") {
        await mkdir(path.join(target, "tests"), { recursive: true });
        await mkdir(path.join(target, "data"), { recursive: true });
        await writeFile(path.join(target, "server.mjs"), "export {}\n");
        await writeFile(
          path.join(target, "tests", "read-visible-shloka.json"),
          '{"observedAt":"2026-09-01T04:04:12.190Z"}\n',
        );
        await writeFile(path.join(target, "data", "saved-shlokas.json"), "[]\n");
      } else {
        await writeFile(
          path.join(target, "tests", "read-visible-shloka.json"),
          '{"observedAt":"2026-09-01T04:15:03.683Z"}\n',
        );
        await writeFile(path.join(target, "data", "saved-shlokas.json"), '[{"id":"gita-2-47"}]\n');
      }
      return {
        stationId: request.stationId,
        rawText: "{}",
        exitStatus: "completed",
        outcome: "completed",
      };
    };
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
      factoryId: "factory_bound_receipts",
      repoRoot: repo,
    });
    const written = await bound.run(
      {
        stationId: "station_implementation",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        prompt: "implementation",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
      },
      new AbortController().signal,
    );
    expect(written.exitStatus).toBe("completed");
    const checked = await bound.run(
      {
        stationId: "station_checking",
        skillId: "product-checker",
        provider: "claude/opus",
        prompt: "checking",
        outputSchema: { type: "object" },
        role: "checking",
        authority: "verify",
      },
      new AbortController().signal,
    );
    expect(checked.exitStatus).toBe("completed");
    await artifacts.disposeFactory("factory_bound_receipts");
  });

  test("checking restores product dirt after a verdict instead of failing the Factory", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-restore-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner = new RecordingExecutor();
    inner.writeProduct = false;
    inner.run = async (request) => {
      inner.cwd = request.cwd ?? "";
      const target = inner.cwd;
      if (request.authority === "write") {
        await mkdir(path.join(target, "content"), { recursive: true });
        await writeFile(path.join(target, "server.mjs"), "export {}\n");
        await writeFile(path.join(target, "content", "edition.json"), '{"edition":"dawn"}\n');
      } else {
        await writeFile(path.join(target, "server.mjs"), "export { mutated: true }\n");
        await writeFile(path.join(target, "content", "edition.json"), '{"edition":"monsoon"}\n');
      }
      return {
        stationId: request.stationId,
        rawText: JSON.stringify({ accept: true, bounce: false, blocking: [] }),
        exitStatus: "completed",
        outcome: "completed",
      };
    };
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
      factoryId: "factory_bound_restore",
      repoRoot: repo,
    });
    const written = await bound.run(
      {
        stationId: "station_implementation",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        prompt: "implementation",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
      },
      new AbortController().signal,
    );
    expect(written.exitStatus).toBe("completed");
    const checked = await bound.run(
      {
        stationId: "station_checking",
        skillId: "product-checker",
        provider: "claude/opus",
        prompt: "checking",
        outputSchema: { type: "object" },
        role: "checking",
        authority: "verify",
      },
      new AbortController().signal,
    );
    expect(checked.exitStatus).toBe("completed");
    expect(checked.rawText).toContain('"accept":true');
    expect(await readFile(path.join(inner.cwd, "server.mjs"), "utf8")).toBe("export {}\n");
    expect(await readFile(path.join(inner.cwd, "content", "edition.json"), "utf8")).toBe(
      '{"edition":"dawn"}\n',
    );
    expect(await readFile(path.join(repo, "server.mjs"), "utf8")).toBe("export {}\n");
    await artifacts.disposeFactory("factory_bound_restore");
  });

  test("documentation falls back to the host author and stamps OpenWiki metadata", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-wiki-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner = new RecordingExecutor();
    inner.writeProduct = false;
    inner.run = async (request) => {
      inner.cwd = request.cwd ?? "";
      const wikiRoot = request.cwd ?? repo;
      await mkdir(path.join(wikiRoot, "openwiki"), { recursive: true });
      await writeFile(path.join(wikiRoot, "openwiki", "quickstart.md"), "# App\n");
      return {
        stationId: request.stationId,
        rawText: "{}",
        exitStatus: "completed",
        outcome: "completed",
      };
    };
    const bound = createBoundStationExecutor({
      inner,
      artifacts,
      knowledge: {
        async generate() {
          throw new BoundExecutorError("openwiki_missing", "OpenWiki CLI is not installed");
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
      factoryId: "factory_bound04",
      repoRoot: repo,
    });
    const result = await bound.run(
      {
        stationId: "station_documentation",
        skillId: "openwiki-documentation",
        provider: "codex/gpt-5.4",
        prompt: "docs",
        outputSchema: { type: "object" },
        role: "documentation",
        authority: "write",
      },
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("completed");
    const lastUpdate = JSON.parse(
      await readFile(path.join(repo, "openwiki", ".last-update.json"), "utf8"),
    ) as { gitHead?: string };
    expect(typeof lastUpdate.gitHead).toBe("string");
    expect(lastUpdate.gitHead?.length).toBeGreaterThan(0);
    const writerHead = (
      await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: inner.cwd })
    ).stdout.trim();
    expect(lastUpdate.gitHead).toBe(writerHead);
    expect(await readFile(path.join(repo, "openwiki", "quickstart.md"), "utf8")).toBe("# App\n");
    await artifacts.disposeFactory("factory_bound04");
  });

  test("documentation publication preserves an existing edited Wiki page on conflict", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-wiki-conflict-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    await mkdir(path.join(repo, "openwiki"), { recursive: true });
    await writeFile(path.join(repo, "openwiki", "quickstart.md"), "User edits\n");
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner = new RecordingExecutor();
    inner.run = async (request) => {
      inner.cwd = request.cwd!;
      await mkdir(path.join(inner.cwd, "openwiki"), { recursive: true });
      await writeFile(path.join(inner.cwd, "openwiki", "quickstart.md"), "Generated content\n");
      return {
        stationId: request.stationId,
        rawText: "{}",
        exitStatus: "completed",
        outcome: "completed",
      };
    };
    const bound = createBoundStationExecutor({
      inner,
      artifacts,
      knowledge: {
        async generate() {
          throw new BoundExecutorError("openwiki_missing", "OpenWiki CLI is not installed");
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
      factoryId: "factory_bound_wikiconflict",
      repoRoot: repo,
    });
    const result = await bound.run(
      {
        stationId: "station_documentation",
        skillId: "openwiki-documentation",
        provider: "codex/gpt-5.4",
        prompt: "docs",
        outputSchema: { type: "object" },
        role: "documentation",
        authority: "write",
      },
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("failed");
    expect(await readFile(path.join(repo, "openwiki", "quickstart.md"), "utf8")).toBe(
      "User edits\n",
    );
    expect(await readFile(path.join(inner.cwd, "openwiki", "quickstart.md"), "utf8")).toBe(
      "Generated content\n",
    );
    await artifacts.disposeFactory("factory_bound_wikiconflict");
  }, 15_000);

  test("parallel module writers keep isolated worktrees until integration syncs the Factory folder", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-parallel-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    await mkdir(path.join(repo, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(repo, ".openfactory", "architecture-contract.v1.json"),
      `${JSON.stringify({
        revision: 1,
        intentDigest: "sha256:intent",
        modules: [
          {
            id: "frontend",
            responsibility: "ui",
            writeScopes: ["src/web"],
            dependsOn: [],
            interfaces: ["Web"],
            acceptanceChecks: ["web.test.ts"],
          },
          {
            id: "backend",
            responsibility: "api",
            writeScopes: ["src/api"],
            dependsOn: [],
            interfaces: ["Api"],
            acceptanceChecks: ["api.test.ts"],
          },
        ],
        sharedContracts: [],
        integrationOrder: ["frontend", "backend"],
        integrationChecks: ["e2e.test.ts"],
      })}\n`,
    );
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const writerCwds: string[] = [];
    let integrationHistory: string[] = [];
    const inner: StationExecutor = {
      async run(request) {
        const cwd = request.cwd ?? repo;
        if (request.stationId.endsWith("frontend")) {
          writerCwds.push(cwd);
          await mkdir(path.join(cwd, "src/web"), { recursive: true });
          await writeFile(path.join(cwd, "src/web/ui.ts"), "export const ui = true;\n");
        } else if (request.stationId.endsWith("backend")) {
          writerCwds.push(cwd);
          await mkdir(path.join(cwd, "src/api"), { recursive: true });
          await writeFile(path.join(cwd, "src/api/server.ts"), "export const api = true;\n");
        } else if (request.role === "integration") {
          integrationHistory = (
            await execFileAsync("git", ["log", "--format=%s", "-2"], { cwd })
          ).stdout
            .trim()
            .split("\n");
          await writeFile(path.join(cwd, "server.mjs"), "export {}\n");
        }
        return {
          stationId: request.stationId,
          rawText: "{}",
          exitStatus: "completed",
          outcome: "completed",
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    };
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
      factoryId: "factory_bound06",
      repoRoot: repo,
    });
    const frontend = await bound.run(
      {
        stationId: "station_implementation_frontend",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        prompt: "frontend",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
      },
      new AbortController().signal,
    );
    const backend = await bound.run(
      {
        stationId: "station_implementation_backend",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        prompt: "backend",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
      },
      new AbortController().signal,
    );
    expect(frontend.exitStatus).toBe("completed");
    expect(backend.exitStatus).toBe("completed");
    expect(writerCwds).toHaveLength(2);
    const frontendCwd = writerCwds[0] ?? "";
    const backendCwd = writerCwds[1] ?? "";
    expect(frontendCwd).not.toBe(backendCwd);
    expect(
      frontendCwd.startsWith(path.join(repo, ".git", "openkals-worktrees", "factory-gen-")),
    ).toBe(true);
    expect(
      backendCwd.startsWith(path.join(repo, ".git", "openkals-worktrees", "factory-gen-")),
    ).toBe(true);
    await expect(readFile(path.join(repo, "src/web/ui.ts"))).rejects.toThrow();
    await expect(readFile(path.join(repo, "src/api/server.ts"))).rejects.toThrow();
    const integrated = await bound.run(
      {
        stationId: "station_integration",
        skillId: "integration",
        provider: "codex/gpt-5.4",
        prompt: "integration",
        outputSchema: { type: "object" },
        role: "integration",
        authority: "write",
        integrationWriterStationIds: [
          "station_implementation_backend",
          "station_implementation_frontend",
        ],
      },
      new AbortController().signal,
    );
    expect(integrated.exitStatus).toBe("completed");
    expect(await readFile(path.join(repo, "src/web/ui.ts"), "utf8")).toContain("ui");
    expect(await readFile(path.join(repo, "src/api/server.ts"), "utf8")).toContain("api");
    expect(await readFile(path.join(repo, "server.mjs"), "utf8")).toContain("export");
    expect(integrationHistory).toEqual([
      "factory station_implementation_backend-1",
      "factory station_implementation_frontend-1",
    ]);
    await artifacts.disposeFactory("factory_bound06");
  });

  test("a restored generic Implementation capture remains the explicit Integration input", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-generic-integration-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    await mkdir(path.join(repo, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(repo, ".openfactory", "architecture-contract.v1.json"),
      `${JSON.stringify({
        revision: 1,
        intentDigest: "sha256:intent",
        modules: [
          {
            id: "frontend",
            responsibility: "ui",
            writeScopes: ["src/web"],
            dependsOn: [],
            interfaces: ["Web"],
            acceptanceChecks: ["web.test.ts"],
          },
          {
            id: "backend",
            responsibility: "api",
            writeScopes: ["src/api"],
            dependsOn: [],
            interfaces: ["Api"],
            acceptanceChecks: ["api.test.ts"],
          },
        ],
        sharedContracts: [],
        integrationOrder: ["frontend", "backend"],
        integrationChecks: ["e2e.test.ts"],
      })}\n`,
    );
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const knowledge = {
      async generate() {
        return { revision: "1" };
      },
      async list() {
        return [];
      },
      async read() {
        return { body: "" };
      },
    };
    const first = createBoundStationExecutor({
      inner: {
        async run(request) {
          await mkdir(path.join(request.cwd ?? repo, "src"), { recursive: true });
          await writeFile(
            path.join(request.cwd ?? repo, "src", "product.ts"),
            "export const product = true;\n",
          );
          return {
            stationId: request.stationId,
            rawText: "{}",
            exitStatus: "completed",
            outcome: "completed",
          };
        },
        async steer() {
          return { commandId: "unused", accepted: false };
        },
      },
      artifacts,
      knowledge,
      pack: pack.pack,
      packRoot: pack.root,
      factoryId: "factory_bound_generic_integration",
      repoRoot: repo,
    });
    expect(
      await first.run(
        {
          stationId: "station_implementation",
          skillId: "implementation",
          provider: "codex/gpt-5.4",
          prompt: "implementation",
          outputSchema: { type: "object" },
          role: "implementation",
          authority: "write",
        },
        new AbortController().signal,
      ),
    ).toMatchObject({ exitStatus: "completed" });
    await artifacts.disposeFactory("factory_bound_generic_integration");

    let integrationRuns = 0;
    const restored = createBoundStationExecutor({
      inner: {
        async run(request) {
          integrationRuns += 1;
          expect(
            await readFile(path.join(request.cwd ?? repo, "src", "product.ts"), "utf8"),
          ).toContain("product");
          return {
            stationId: request.stationId,
            rawText: "{}",
            exitStatus: "completed",
            outcome: "completed",
          };
        },
        async steer() {
          return { commandId: "unused", accepted: false };
        },
      },
      artifacts,
      knowledge,
      pack: pack.pack,
      packRoot: pack.root,
      factoryId: "factory_bound_generic_integration",
      repoRoot: repo,
    });
    await restored.restoreCaptures();
    const integration = await restored.run(
      {
        stationId: "station_integration",
        skillId: "integration",
        provider: "codex/gpt-5.4",
        prompt: "integration",
        outputSchema: { type: "object" },
        role: "integration",
        authority: "write",
        integrationWriterStationIds: ["station_implementation"],
      },
      new AbortController().signal,
    );
    expect(integration, integration.rawText).toMatchObject({ exitStatus: "completed" });
    expect(integrationRuns).toBe(1);
    expect(await readFile(path.join(repo, "src", "product.ts"), "utf8")).toContain("product");
    for (const integrationWriterStationIds of [
      undefined,
      ["station_implementation", "station_implementation_frontend"],
    ]) {
      const retry = await restored.run(
        {
          stationId: "station_integration",
          skillId: "integration",
          provider: "codex/gpt-5.4",
          prompt: "integration",
          outputSchema: { type: "object" },
          role: "integration",
          authority: "write",
          integrationWriterStationIds,
        },
        new AbortController().signal,
      );
      expect(retry, retry.rawText).toMatchObject({ exitStatus: "failed" });
    }
    expect(integrationRuns).toBe(1);
    await artifacts.disposeFactory("factory_bound_generic_integration");
  });

  test("restarting Integration retains its captured partial fixes instead of starting again from Implementation", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-integration-resume-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const factoryId = "factory_bound_integration_resume";
    const knowledge = {
      async generate() {
        return { revision: "1" };
      },
      async list() {
        return [];
      },
      async read() {
        return { body: "" };
      },
    };
    const request: StationRunRequest = {
      stationId: "station_integration",
      skillId: "integration",
      provider: "codex/gpt-5.4",
      prompt: "integration",
      outputSchema: { type: "object" },
      role: "integration",
      authority: "write",
      integrationWriterStationIds: ["station_implementation"],
    };
    let interruptedAction: "write" | "write-doc" | "no-change" | "remove" = "write";
    const first = createBoundStationExecutor({
      artifacts,
      knowledge,
      pack: pack.pack,
      packRoot: pack.root,
      factoryId,
      repoRoot: repo,
      inner: {
        async run(input) {
          const cwd = input.cwd ?? repo;
          if (input.role === "implementation") {
            await writeFile(path.join(cwd, "server.mjs"), "export const version = 1;\n");
          } else {
            if (interruptedAction === "write") {
              await writeFile(
                path.join(cwd, "integration-regression.test.js"),
                "// retained regression coverage\n",
              );
            } else if (interruptedAction === "write-doc") {
              await mkdir(path.join(cwd, "openwiki"), { recursive: true });
              await writeFile(path.join(cwd, "openwiki", "design.md"), "# Retained design\n");
            } else if (interruptedAction === "remove") {
              await rm(path.join(cwd, "integration-regression.test.js"));
            }
            throw new Error("provider interrupted after writing regression coverage");
          }
          return {
            stationId: input.stationId,
            rawText: "{}",
            exitStatus: "completed",
            outcome: "completed",
          };
        },
        async steer() {
          return { commandId: "unused", accepted: false };
        },
      },
    });
    expect(
      await first.run(
        {
          ...request,
          stationId: "station_implementation",
          skillId: "implementation",
          role: "implementation",
        },
        new AbortController().signal,
      ),
    ).toMatchObject({ exitStatus: "completed" });
    expect(await first.run(request, new AbortController().signal)).toMatchObject({
      exitStatus: "failed",
    });
    const partial = first.lastCapture();
    expect(partial?.commit.length).toBe(40);
    const partialRefs = await artifacts.listCaptures(factoryId);
    interruptedAction = "no-change";
    expect(await first.run(request, new AbortController().signal)).toMatchObject({
      exitStatus: "failed",
    });
    expect(first.lastCapture()?.commit).toBe(partial?.commit);
    expect(await artifacts.listCaptures(factoryId)).toEqual(partialRefs);
    interruptedAction = "write-doc";
    expect(
      await first.run({ ...request, freshSession: true }, new AbortController().signal),
    ).toMatchObject({ exitStatus: "failed" });
    const docsPartial = first.lastCapture();
    expect(docsPartial?.commit).not.toBe(partial?.commit);
    expect(
      (
        await execFileAsync("git", ["show", `${docsPartial?.commit}:openwiki/design.md`], {
          cwd: repo,
        })
      ).stdout,
    ).toBe("# Retained design\n");
    await artifacts.disposeFactory(factoryId);

    let resumedHead = "";
    let retainedTest = "";
    let retainedDesign = "";
    const restored = createBoundStationExecutor({
      artifacts,
      knowledge,
      pack: pack.pack,
      packRoot: pack.root,
      factoryId,
      repoRoot: repo,
      inner: {
        async run(input) {
          const cwd = input.cwd ?? repo;
          resumedHead = (await execFileAsync("git", ["rev-parse", "HEAD"], { cwd })).stdout.trim();
          retainedTest = await readFile(path.join(cwd, "integration-regression.test.js"), "utf8");
          retainedDesign = await readFile(path.join(cwd, "openwiki", "design.md"), "utf8");
          return {
            stationId: input.stationId,
            rawText: "{}",
            exitStatus: "completed",
            outcome: "completed",
          };
        },
        async steer() {
          return { commandId: "unused", accepted: false };
        },
      },
    });
    const result = await restored.run(
      { ...request, freshSession: true },
      new AbortController().signal,
    );
    expect(result, result.rawText).toMatchObject({ exitStatus: "completed" });
    expect(resumedHead).toBe(docsPartial?.commit);
    expect(retainedTest).toBe("// retained regression coverage\n");
    expect(retainedDesign).toBe("# Retained design\n");
    expect(await readFile(path.join(repo, "integration-regression.test.js"), "utf8")).toBe(
      retainedTest,
    );
    interruptedAction = "remove";
    expect(
      await first.run({ ...request, freshSession: true }, new AbortController().signal),
    ).toMatchObject({ exitStatus: "failed" });
    expect(first.lastCapture()?.commit).not.toBe(partial?.commit);
    expect(
      await validateIntegrationCapture({
        repoRoot: repo,
        stationId: request.stationId,
        capture: { commit: partial?.commit ?? "", digest: partial?.digest ?? "" },
        refs: await artifacts.listCaptures(factoryId),
      }),
    ).toEqual({ commit: partial?.commit, digest: partial?.digest });
    expect(
      (
        await execFileAsync("git", ["show", `${partial?.commit}:integration-regression.test.js`], {
          cwd: repo,
        })
      ).stdout,
    ).toBe(retainedTest);
    await artifacts.disposeFactory(factoryId);
  }, 20_000);

  test("changed Implementation inputs invalidate both cached and captured Integration work", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-integration-new-input-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const factoryId = "factory_bound_changed_integration";
    let implementationVersion = 1;
    const integrationStarts: Array<{
      cwd: string;
      head: string;
      staleFile: boolean;
      product: string;
    }> = [];
    const bound = createBoundStationExecutor({
      artifacts,
      pack: pack.pack,
      packRoot: pack.root,
      factoryId,
      repoRoot: repo,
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
      inner: {
        async run(request) {
          const cwd = request.cwd ?? repo;
          if (request.role === "implementation") {
            await writeFile(
              path.join(cwd, "server.mjs"),
              `export const version = ${implementationVersion};\n`,
            );
          } else {
            integrationStarts.push({
              cwd,
              head: (await execFileAsync("git", ["rev-parse", "HEAD"], { cwd })).stdout.trim(),
              staleFile: existsSync(path.join(cwd, "integration-only.js")),
              product: await readFile(path.join(cwd, "server.mjs"), "utf8"),
            });
            await writeFile(
              path.join(cwd, "integration-only.js"),
              `// integration of version ${implementationVersion}\n`,
            );
          }
          return {
            stationId: request.stationId,
            rawText: "{}",
            exitStatus: "completed",
            outcome: "completed",
          };
        },
        async steer() {
          return { commandId: "unused", accepted: false };
        },
      },
    });
    const maker: StationRunRequest = {
      stationId: "station_implementation",
      skillId: "implementation",
      role: "implementation",
      provider: "codex/gpt-5.4",
      prompt: "implementation",
      outputSchema: { type: "object" },
      authority: "write",
      freshSession: true,
    };
    const integration: StationRunRequest = {
      ...maker,
      stationId: "station_integration",
      skillId: "integration",
      role: "integration",
      integrationWriterStationIds: [maker.stationId],
      freshSession: false,
    };
    expect(await bound.run(maker, new AbortController().signal)).toMatchObject({
      exitStatus: "completed",
    });
    expect(await bound.run(integration, new AbortController().signal)).toMatchObject({
      exitStatus: "completed",
    });
    implementationVersion = 2;
    expect(await bound.run(maker, new AbortController().signal)).toMatchObject({
      exitStatus: "completed",
    });
    const currentInput = bound.lastCapture();
    expect(await bound.run(integration, new AbortController().signal)).toMatchObject({
      exitStatus: "completed",
    });
    expect(integrationStarts).toHaveLength(2);
    expect(integrationStarts[1]?.cwd).not.toBe(integrationStarts[0]?.cwd);
    expect(integrationStarts[1]).toMatchObject({
      head: currentInput?.commit,
      staleFile: false,
      product: "export const version = 2;\n",
    });
    expect(await readFile(path.join(repo, "integration-only.js"), "utf8")).toBe(
      "// integration of version 2\n",
    );
    await artifacts.disposeFactory(factoryId);
  }, 20_000);

  test("Integration rejects incomplete or incoherent named topology without using a stale generic capture", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-integration-topology-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    await mkdir(path.join(repo, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(repo, ".openfactory", "architecture-contract.v1.json"),
      `${JSON.stringify({
        revision: 1,
        intentDigest: "sha256:intent",
        modules: [
          {
            id: "frontend",
            responsibility: "ui",
            writeScopes: ["src/web"],
            dependsOn: [],
            interfaces: ["Web"],
            acceptanceChecks: ["web.test.ts"],
          },
          {
            id: "backend",
            responsibility: "api",
            writeScopes: ["src/api"],
            dependsOn: [],
            interfaces: ["Api"],
            acceptanceChecks: ["api.test.ts"],
          },
        ],
        sharedContracts: [],
        integrationOrder: ["frontend", "backend"],
        integrationChecks: ["e2e.test.ts"],
      })}\n`,
    );
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    let integrationRuns = 0;
    const bound = createBoundStationExecutor({
      inner: {
        async run(request) {
          if (request.role === "integration") {
            integrationRuns += 1;
          } else {
            const outputDir = request.stationId.endsWith("frontend") ? "src/web" : "src";
            await mkdir(path.join(request.cwd ?? repo, outputDir), { recursive: true });
            await writeFile(
              path.join(request.cwd ?? repo, outputDir, `${request.stationId}.ts`),
              "export {};\n",
            );
          }
          return {
            stationId: request.stationId,
            rawText: "{}",
            exitStatus: "completed",
            outcome: "completed",
          };
        },
        async steer() {
          return { commandId: "unused", accepted: false };
        },
      },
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
      factoryId: "factory_bound_integration_topology",
      repoRoot: repo,
    });
    for (const stationId of ["station_implementation", "station_implementation_frontend"]) {
      expect(
        await bound.run(
          {
            stationId,
            skillId: "implementation",
            provider: "codex/gpt-5.4",
            prompt: "implementation",
            outputSchema: { type: "object" },
            role: "implementation",
            authority: "write",
          },
          new AbortController().signal,
        ),
      ).toMatchObject({ exitStatus: "completed" });
    }
    const attempt = async (stationId: string, integrationWriterStationIds?: string[]) => {
      const result = await bound.run(
        {
          stationId,
          skillId: "integration",
          provider: "codex/gpt-5.4",
          prompt: "integration",
          outputSchema: { type: "object" },
          role: "integration",
          authority: "write",
          integrationWriterStationIds,
        },
        new AbortController().signal,
      );
      return JSON.parse(result.rawText) as { code: string };
    };

    await expect(attempt("station_integration_missing")).resolves.toMatchObject({
      code: "integration_topology_missing",
    });
    await expect(
      attempt("station_integration_partial", ["station_implementation_frontend"]),
    ).resolves.toMatchObject({ code: "integration_topology_invalid" });
    await expect(
      attempt("station_integration_stale_generic", [
        "station_implementation_frontend",
        "station_implementation_backend",
      ]),
    ).resolves.toMatchObject({ code: "missing_module_capture" });
    await expect(
      attempt("station_integration_mixed", [
        "station_implementation",
        "station_implementation_frontend",
      ]),
    ).resolves.toMatchObject({ code: "integration_topology_invalid" });
    await expect(
      attempt("station_integration_duplicate", [
        "station_implementation_frontend",
        "station_implementation_frontend",
      ]),
    ).resolves.toMatchObject({ code: "integration_topology_invalid" });
    expect(integrationRuns).toBe(0);
    await artifacts.disposeFactory("factory_bound_integration_topology");
  });

  test("Stop then Retry still integrates module captures from git refs", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-hydrate-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    await mkdir(path.join(repo, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(repo, ".openfactory", "architecture-contract.v1.json"),
      `${JSON.stringify({
        revision: 1,
        intentDigest: "sha256:intent",
        modules: [
          {
            id: "frontend",
            responsibility: "ui",
            writeScopes: ["src/web"],
            dependsOn: [],
            interfaces: ["Web"],
            acceptanceChecks: ["web.test.ts"],
          },
          {
            id: "backend",
            responsibility: "api",
            writeScopes: ["src/api"],
            dependsOn: [],
            interfaces: ["Api"],
            acceptanceChecks: ["api.test.ts"],
          },
        ],
        sharedContracts: [],
        integrationOrder: ["frontend", "backend"],
        integrationChecks: ["e2e.test.ts"],
      })}\n`,
    );
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const knowledge = {
      async generate() {
        return { revision: "1" };
      },
      async list() {
        return [];
      },
      async read() {
        return { body: "" };
      },
    };
    const firstInner: StationExecutor = {
      async run(request) {
        const cwd = request.cwd ?? repo;
        await mkdir(path.join(cwd, "src/web"), { recursive: true });
        await writeFile(path.join(cwd, "src/web/ui.ts"), "export const ui = true;\n");
        return {
          stationId: request.stationId,
          rawText: "{}",
          exitStatus: "completed",
          outcome: "completed",
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    };
    const first = createBoundStationExecutor({
      inner: firstInner,
      artifacts,
      knowledge,
      pack: pack.pack,
      packRoot: pack.root,
      factoryId: "factory_bound_hydrate",
      repoRoot: repo,
    });
    const frontend = await first.run(
      {
        stationId: "station_implementation_frontend",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        prompt: "frontend",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
      },
      new AbortController().signal,
    );
    expect(frontend.exitStatus).toBe("completed");
    await artifacts.disposeFactory("factory_bound_hydrate");
    expect(
      await readFile(path.join(repo, ".openfactory", "module-captures.json"), "utf8"),
    ).toContain("station_implementation_frontend");
    const secondInner: StationExecutor = {
      async run(request) {
        const cwd = request.cwd ?? repo;
        if (request.stationId.endsWith("backend")) {
          await mkdir(path.join(cwd, "src/api"), { recursive: true });
          await writeFile(path.join(cwd, "src/api/server.ts"), "export const api = true;\n");
        } else if (request.role === "integration") {
          await writeFile(path.join(cwd, "server.mjs"), "export {}\n");
        }
        return {
          stationId: request.stationId,
          rawText: "{}",
          exitStatus: "completed",
          outcome: "completed",
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    };
    const second = createBoundStationExecutor({
      inner: secondInner,
      artifacts,
      knowledge,
      pack: pack.pack,
      packRoot: pack.root,
      factoryId: "factory_bound_hydrate",
      repoRoot: repo,
    });
    const backend = await second.run(
      {
        stationId: "station_implementation_backend",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        prompt: "backend",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
      },
      new AbortController().signal,
    );
    const integrated = await second.run(
      {
        stationId: "station_integration",
        skillId: "integration",
        provider: "codex/gpt-5.4",
        prompt: "integration",
        outputSchema: { type: "object" },
        role: "integration",
        authority: "write",
        integrationWriterStationIds: [
          "station_implementation_frontend",
          "station_implementation_backend",
        ],
      },
      new AbortController().signal,
    );
    expect(backend.exitStatus).toBe("completed");
    expect(integrated.exitStatus).toBe("completed");
    expect(await readFile(path.join(repo, "src/web/ui.ts"), "utf8")).toContain("ui");
    expect(await readFile(path.join(repo, "src/api/server.ts"), "utf8")).toContain("api");
    await artifacts.disposeFactory("factory_bound_hydrate");
  });

  test("a failed writer still captures product files for Retry", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-salvage-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner: StationExecutor = {
      async run(request) {
        await writeFile(
          path.join(request.cwd ?? repo, "server.mjs"),
          "export const lamp = true;\n",
        );
        throw new StationExecutorError(
          "waiting_for_provider",
          "No eligible provider binding remains",
        );
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    };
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
      factoryId: "factory_bound_salvage",
      repoRoot: repo,
    });
    const result = await bound.run(
      {
        stationId: "station_implementation",
        skillId: "implementation",
        provider: "claude/opus",
        prompt: "implementation",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
      },
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("failed");
    expect(bound.lastError()?.code).toBe("waiting_for_provider");
    const captured = bound.lastCapture();
    expect(captured).not.toBeNull();
    expect(await readFile(path.join(captured?.cwd ?? "", "server.mjs"), "utf8")).toContain("lamp");
    await artifacts.disposeFactory("factory_bound_salvage");
  });

  test.each([
    {
      name: "same Factory",
      retryFactoryId: "factory_bound_salvage_retry",
      expectedRecoveryNote: true,
    },
    { name: "another Factory", retryFactoryId: "factory_bound_other", expectedRecoveryNote: false },
  ])(
    "Retry after dispose preserves files and identifies only its own capture: $name",
    async ({ retryFactoryId, expectedRecoveryNote }) => {
      const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-salvage-retry-"));
      directories.push(repo);
      await initEmptyGitDirectory(repo);
      const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
      const artifacts = await createGitArtifactStore({ repoRoot: repo });
      const failing: StationExecutor = {
        async run(request) {
          await writeFile(
            path.join(request.cwd ?? repo, "server.mjs"),
            "export const lamp = true;\n",
          );
          await mkdir(path.join(request.cwd ?? repo, "docs"), { recursive: true });
          await writeFile(
            path.join(request.cwd ?? repo, "docs/plan.md"),
            "# Plan\n\n- [x] Keep the completed fix\n",
          );
          expect(request.resumeNote).toBeUndefined();
          throw new StationExecutorError(
            "waiting_for_provider",
            "No eligible provider binding remains",
          );
        },
        async steer() {
          return { commandId: "unused", accepted: false };
        },
      };
      const first = createBoundStationExecutor({
        inner: failing,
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
        factoryId: "factory_bound_salvage_retry",
        repoRoot: repo,
      });
      await first.run(
        {
          stationId: "station_implementation_backend",
          skillId: "implementation",
          provider: "claude/claude-haiku-4-5",
          prompt: "implementation",
          outputSchema: { type: "object" },
          role: "implementation",
          authority: "write",
        },
        new AbortController().signal,
      );
      const preserved = first.lastCapture();
      expect(preserved).not.toBeNull();
      await artifacts.disposeFactory("factory_bound_salvage_retry");
      let retryCwd = "";
      let retryResumeNote: string | undefined;
      const retryInner: StationExecutor = {
        async run(request) {
          retryCwd = request.cwd ?? repo;
          retryResumeNote = request.resumeNote;
          return {
            stationId: request.stationId,
            rawText: "{}",
            exitStatus: "completed",
            outcome: "completed",
          };
        },
        async steer() {
          return { commandId: "unused", accepted: false };
        },
      };
      const retry = createBoundStationExecutor({
        inner: retryInner,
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
        factoryId: retryFactoryId,
        repoRoot: repo,
      });
      await retry.run(
        {
          stationId: "station_implementation_backend",
          skillId: "implementation",
          provider: "codex/gpt-6-luna",
          prompt: "implementation",
          outputSchema: { type: "object" },
          role: "implementation",
          authority: "write",
          freshSession: true,
          resumeNote: "A reviewer sent this back. Check docs/plan.md before the receipt.",
        },
        new AbortController().signal,
      );
      expect(await readFile(path.join(retryCwd, "server.mjs"), "utf8")).toContain("lamp");
      expect(await readFile(path.join(retryCwd, "docs/plan.md"), "utf8")).toContain(
        "Keep the completed fix",
      );
      expect(retryResumeNote).toContain(
        "A reviewer sent this back. Check docs/plan.md before the receipt.",
      );
      expect(retryResumeNote?.includes(preserved?.commit ?? "missing capture")).toBe(
        expectedRecoveryNote,
      );
      expect(retryResumeNote?.includes("Retained work from this station")).toBe(
        expectedRecoveryNote,
      );
      expect(retryResumeNote?.includes("not verified delivery")).toBe(expectedRecoveryNote);
      expect(retryResumeNote?.includes('"server.mjs"')).toBe(expectedRecoveryNote);
      expect(retryResumeNote?.includes('"docs/plan.md"')).toBe(expectedRecoveryNote);
    },
  );

  test("retry reuses the existing generation worktree", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-reuse-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const cwds: string[] = [];
    const inner: StationExecutor = {
      async run(request) {
        const cwd = request.cwd ?? repo;
        cwds.push(cwd);
        await writeFile(path.join(cwd, "server.mjs"), "export {}\n");
        return {
          stationId: request.stationId,
          rawText: "{}",
          exitStatus: "completed",
          outcome: "completed",
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    };
    const first = createBoundStationExecutor({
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
      factoryId: "factory_bound_reuse",
      repoRoot: repo,
    });
    await first.run(
      {
        stationId: "station_implementation",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        prompt: "implementation",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
      },
      new AbortController().signal,
    );
    const second = createBoundStationExecutor({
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
      factoryId: "factory_bound_reuse",
      repoRoot: repo,
    });
    await second.run(
      {
        stationId: "station_implementation",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        prompt: "implementation",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
      },
      new AbortController().signal,
    );
    expect(cwds).toHaveLength(2);
    expect(cwds[0]).toBe(cwds[1]);
    await artifacts.disposeFactory("factory_bound_reuse");
  });

  test("module writer capture drops leaked package.json and keeps in-scope HTML", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-scope-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    await mkdir(path.join(repo, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(repo, ".openfactory", "architecture-contract.v1.json"),
      `${JSON.stringify({
        revision: 1,
        intentDigest: "sha256:intent",
        modules: [
          {
            id: "frontend",
            responsibility: "ui",
            writeScopes: ["public", "index.html"],
            dependsOn: [],
            interfaces: ["GET /"],
            acceptanceChecks: ["heading"],
          },
        ],
        sharedContracts: [],
        integrationOrder: ["frontend"],
        integrationChecks: ["GET /"],
      })}\n`,
    );
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner: StationExecutor = {
      async run(request) {
        const cwd = request.cwd ?? repo;
        await mkdir(path.join(cwd, "public"), { recursive: true });
        await writeFile(path.join(cwd, "public/index.html"), "<h1>Shop</h1>\n");
        await writeFile(path.join(cwd, "package.json"), "{}\n");
        await writeFile(path.join(cwd, "server.mjs"), "export {}\n");
        return {
          stationId: request.stationId,
          rawText: "{}",
          exitStatus: "completed",
          outcome: "completed",
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    };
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
      factoryId: "factory_bound07",
      repoRoot: repo,
    });
    const result = await bound.run(
      {
        stationId: "station_implementation_frontend",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        prompt: "frontend",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
      },
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("completed");
    const capture = bound.lastCapture();
    expect(capture).not.toBeNull();
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const execFileAsync = promisify(execFile);
    const { stdout } = await execFileAsync(
      "git",
      ["ls-tree", "-r", "--name-only", capture!.commit],
      {
        cwd: repo,
      },
    );
    expect(stdout).toContain("public/index.html");
    expect(stdout).not.toContain("package.json");
    expect(stdout).not.toContain("server.mjs");
    await artifacts.disposeFactory("factory_bound07");
  });

  test("empty scoped writer names discarded paths and remaining scopes", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-discard-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const inner: StationExecutor = {
      async run(request) {
        const cwd = request.cwd ?? repo;
        await mkdir(path.join(cwd, "public"), { recursive: true });
        await writeFile(path.join(cwd, "public/index.html"), "<h1>Shop</h1>\n");
        await writeFile(path.join(cwd, "package.json"), "{}\n");
        return {
          stationId: request.stationId,
          rawText: "{}",
          exitStatus: "completed",
          outcome: "completed",
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    };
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
      factoryId: "factory_bound_discard",
      repoRoot: repo,
    });
    const result = await bound.run(
      {
        stationId: "station_implementation_backend",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        prompt: "backend",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
        writeScopes: ["src", "server.mjs"],
      },
      new AbortController().signal,
    );
    expect(result.exitStatus).toBe("failed");
    expect(result.rawText).toContain('"code":"empty_generation"');
    expect(result.rawText).toContain("public/index.html");
    expect(bound.lastError()?.code).toBe("empty_generation");
    expect(bound.lastError()?.message).toContain("Discarded");
    expect(bound.lastError()?.message).toContain("package.json");
    expect(bound.lastError()?.message).toContain("public/index.html");
    expect(bound.lastError()?.message).toContain("Allowed: src, server.mjs.");
    await artifacts.disposeFactory("factory_bound_discard");
  });

  test("freshSession opens a new writer worktree", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-bound-fresh-"));
    directories.push(repo);
    await initEmptyGitDirectory(repo);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const artifacts = await createGitArtifactStore({ repoRoot: repo });
    const cwds: string[] = [];
    const inner: StationExecutor = {
      async run(request) {
        cwds.push(request.cwd ?? "");
        return {
          stationId: request.stationId,
          rawText: "{}",
          exitStatus: "completed",
          outcome: "completed",
        };
      },
      async steer() {
        return { commandId: "unused", accepted: false };
      },
    };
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
      factoryId: "factory_bound_fresh",
      repoRoot: repo,
    });
    const first = await bound.run(
      {
        stationId: "station_implementation",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        prompt: "implementation",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
      },
      new AbortController().signal,
    );
    const second = await bound.run(
      {
        stationId: "station_implementation",
        skillId: "implementation",
        provider: "codex/gpt-5.4",
        prompt: "implementation",
        outputSchema: { type: "object" },
        role: "implementation",
        authority: "write",
        freshSession: true,
      },
      new AbortController().signal,
    );
    expect(first.exitStatus).toBe("failed");
    expect(second.exitStatus).toBe("failed");
    expect(cwds).toHaveLength(2);
    expect(cwds[0]).not.toBe(cwds[1]);
    expect(cwds[0]?.startsWith(path.join(repo, ".git", "openkals-worktrees", "factory-gen-"))).toBe(
      true,
    );
    expect(cwds[1]?.startsWith(path.join(repo, ".git", "openkals-worktrees", "factory-gen-"))).toBe(
      true,
    );
    await artifacts.disposeFactory("factory_bound_fresh");
  });
});
