import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { createOpenWikiProvider } from "../knowledge/openwiki.server";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import { FACTORY_LABEL_ROLE } from "../recovery/ledger-state.shared";
import { createFactoryRuntime } from "../factory-runtime.server";
import { APP_MAKER_CHECKER_TEMPLATE } from "../templates/catalog.shared";
import { writePendingFactoryTemplate } from "../templates/snapshot.server";
import { intentContractDigest, pinApprovedIntent } from "./approved-intent.server";
import { createBoundStationExecutor } from "./bound-executor.server";
import type { StationExecutor, StationRunRequest } from "../ports.shared";
import { createGitArtifactStore } from "./git-artifact.server";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./agent-host.shared";

const execFileAsync = promisify(execFile);
const fixtureCli = fileURLToPath(new URL("../fixtures/openwiki-cli.mjs", import.meta.url));
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-stop-preserve-"));
  directories.push(cwd);
  await execFileAsync("git", ["init"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "app\n");
  await execFileAsync("git", ["add", "README.md"], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.email=factory@test", "-c", "user.name=factory", "commit", "-m", "init"],
    { cwd },
  );
  return cwd;
}

async function waitForSnapshot(
  runtime: ReturnType<typeof createFactoryRuntime>,
  cwd: string,
  factoryId: string,
  isDone: (snapshot: Awaited<ReturnType<typeof runtime.snapshot>>) => boolean,
  timeoutMs = 10_000,
): Promise<Awaited<ReturnType<typeof runtime.snapshot>>> {
  const deadline = Date.now() + timeoutMs;
  let snapshot: Awaited<ReturnType<typeof runtime.snapshot>> | null = null;
  while (Date.now() < deadline) {
    snapshot = await runtime.snapshot({ cwd, factoryId });
    if (isDone(snapshot)) {
      return snapshot;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Factory did not reach expected state: ${JSON.stringify(snapshot)}`);
}

const request: StationRunRequest = {
  stationId: "station_maker",
  skillId: "app-maker",
  provider: "codex/gpt-5.4",
  prompt: "Build the app",
  outputSchema: { type: "object" },
  factoryId: "factory_stop_preserve",
  role: "implementation",
  sourceRole: "implementation",
  authority: "write",
};

describe("in-flight Maker Stop recovery", () => {
  test("captures a canceled partial worktree before disposal and restores it for Retry", async () => {
    const repo = await gitRepo();
    const pack = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
    const firstArtifacts = await createGitArtifactStore({ repoRoot: repo });
    const seenCwds: string[] = [];
    let runs = 0;
    let firstStarted!: () => void;
    const firstStartedSignal = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    const inner: StationExecutor = {
      async run(input, signal) {
        const cwd = input.cwd ?? "";
        seenCwds.push(cwd);
        if (runs++ === 0) {
          await mkdir(path.join(cwd, "public"), { recursive: true });
          await writeFile(path.join(cwd, "server.mjs"), "// written before Stop\n");
          await writeFile(path.join(cwd, "public", "index.html"), "<h1>partial</h1>\n");
          firstStarted();
          await new Promise<void>((resolve) => {
            if (signal.aborted) {
              resolve();
              return;
            }
            signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return {
            stationId: input.stationId,
            rawText: "",
            exitStatus: "canceled",
            outcome: "blocked",
          };
        }
        return {
          stationId: input.stationId,
          rawText: '{"ok":true}',
          exitStatus: "completed",
          outcome: "completed",
          generation: 1,
        };
      },
      async steer() {
        return { commandId: "unused", accepted: true };
      },
    };
    const first = createBoundStationExecutor({
      inner,
      artifacts: firstArtifacts,
      knowledge: createOpenWikiProvider({ cliPath: fixtureCli }),
      pack: pack.pack,
      packRoot: pack.root,
      factoryId: request.factoryId ?? "factory_stop_preserve",
      repoRoot: repo,
    });

    const stopped = new AbortController();
    const runPromise = first.run(request, stopped.signal);
    // Start the stop checkpoint immediately. The Bound executor must register
    // this writer before its hydration/worktree awaits, or the partial tree
    // can be disposed without ever being captured.
    const capturePromise = first.captureStoppedWrites(10_000);
    await firstStartedSignal;
    stopped.abort();
    const [stoppedCapture] = await Promise.all([capturePromise, runPromise]);
    await expect(runPromise).resolves.toMatchObject({
      stationId: "station_maker",
      exitStatus: "canceled",
    });
    expect(stoppedCapture).toMatchObject({ writerCount: 1 });
    await firstArtifacts.disposeFactory(request.factoryId ?? "factory_stop_preserve");

    const captureFile = path.join(repo, ".openfactory", "module-captures.json");
    const captures = JSON.parse(await readFile(captureFile, "utf8")) as {
      $productCapture?: { stationId?: string; commit?: string };
    };
    expect(captures.$productCapture).toMatchObject({ stationId: "station_maker" });
    expect(captures.$productCapture?.commit).toMatch(/^[a-f0-9]{40}$/);

    const secondArtifacts = await createGitArtifactStore({ repoRoot: repo });
    const second = createBoundStationExecutor({
      inner,
      artifacts: secondArtifacts,
      knowledge: createOpenWikiProvider({ cliPath: fixtureCli }),
      pack: pack.pack,
      packRoot: pack.root,
      factoryId: request.factoryId ?? "factory_stop_preserve",
      repoRoot: repo,
    });
    await second.restoreCaptures();
    await expect(second.run(request, new AbortController().signal)).resolves.toMatchObject({
      stationId: "station_maker",
      exitStatus: "completed",
    });
    expect(seenCwds).toHaveLength(2);
    await expect(access(path.join(seenCwds[1] ?? "", "server.mjs"))).resolves.toBeUndefined();
    await secondArtifacts.disposeFactory(request.factoryId ?? "factory_stop_preserve");
  }, 20_000);

  test("captures a canonical OpenWiki-only partial for Restart without syncing it to the root", async () => {
    const repo = await gitRepo();
    const pack = await loadPackFromDir(bundledPackRoot("app-maker-checker.v1"));
    const firstArtifacts = await createGitArtifactStore({ repoRoot: repo });
    const seenCwds: string[] = [];
    let runs = 0;
    let firstStarted!: () => void;
    const firstStartedSignal = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    const inner: StationExecutor = {
      async run(input, signal) {
        const cwd = input.cwd ?? "";
        seenCwds.push(cwd);
        if (runs++ === 0) {
          await mkdir(path.join(cwd, "openwiki"), { recursive: true });
          await writeFile(path.join(cwd, "openwiki", "design.md"), "# Night Sky Ledger\n");
          firstStarted();
          await new Promise<void>((resolve) => {
            if (signal.aborted) {
              resolve();
              return;
            }
            signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return {
            stationId: input.stationId,
            rawText: "",
            exitStatus: "canceled",
            outcome: "blocked",
          };
        }
        expect(await readFile(path.join(cwd, "openwiki", "design.md"), "utf8")).toBe(
          "# Night Sky Ledger\n",
        );
        return {
          stationId: input.stationId,
          rawText: "{}",
          exitStatus: "completed",
          outcome: "completed",
        };
      },
      async steer() {
        return { commandId: "unused", accepted: true };
      },
    };
    const first = createBoundStationExecutor({
      inner,
      artifacts: firstArtifacts,
      knowledge: createOpenWikiProvider({ cliPath: fixtureCli }),
      pack: pack.pack,
      packRoot: pack.root,
      factoryId: request.factoryId ?? "factory_stop_preserve",
      repoRoot: repo,
    });

    const stopped = new AbortController();
    const runPromise = first.run(request, stopped.signal);
    const capturePromise = first.captureStoppedWrites(10_000);
    await firstStartedSignal;
    stopped.abort();
    await Promise.all([capturePromise, runPromise]);

    const captures = JSON.parse(
      await readFile(path.join(repo, ".openfactory", "module-captures.json"), "utf8"),
    ) as { $productCapture?: { stationId?: string; commit?: string } };
    expect(captures.$productCapture).toMatchObject({ stationId: "station_maker" });
    expect(await firstArtifacts.listCaptures(request.factoryId ?? "factory_stop_preserve")).toEqual(
      expect.arrayContaining([expect.objectContaining({ revision: "station_maker-salvage" })]),
    );
    await expect(readFile(path.join(repo, "openwiki", "design.md"), "utf8")).rejects.toThrow();
    await firstArtifacts.disposeFactory(request.factoryId ?? "factory_stop_preserve");

    const secondArtifacts = await createGitArtifactStore({ repoRoot: repo });
    const second = createBoundStationExecutor({
      inner,
      artifacts: secondArtifacts,
      knowledge: createOpenWikiProvider({ cliPath: fixtureCli }),
      pack: pack.pack,
      packRoot: pack.root,
      factoryId: request.factoryId ?? "factory_stop_preserve",
      repoRoot: repo,
    });
    await second.restoreCaptures();
    await expect(second.run(request, new AbortController().signal)).resolves.toMatchObject({
      exitStatus: "failed",
      rawText: expect.stringContaining('"code":"empty_generation"'),
    });
    expect(seenCwds).toHaveLength(2);
    await secondArtifacts.disposeFactory(request.factoryId ?? "factory_stop_preserve");
  }, 20_000);

  test("Factory archive then Restart restores the partial Maker artifact", async () => {
    const repo = await gitRepo();
    // Pin the app-maker/checker template so this contract exercises the
    // runtime's Maker archive/restart path, not the pack's governor planner.
    await writePendingFactoryTemplate(repo, APP_MAKER_CHECKER_TEMPLATE);
    const host = new RuntimePartialHost();
    const runtime = createFactoryRuntime({
      host,
      knowledge: createOpenWikiProvider({ cliPath: fixtureCli }),
      stationTimeoutMs: 8_000,
      skipLiveModes: true,
    });

    try {
      const started = await runtime.start({
        cwd: repo,
        goal: "Build a small HTTP app that starts without crashing",
        packId: "app-maker-checker.v1",
      });
      const reviewedIntent = {
        revision: 1,
        originalGoal: "Build a small HTTP app that starts without crashing",
        outcomes: [
          {
            id: "working_app",
            statement: "The app starts and serves its primary page.",
            observableEvidence: "A successful local browser check and runnable receipt.",
          },
        ],
      };
      await pinApprovedIntent({
        cwd: repo,
        factoryId: started.factoryId,
        intent: reviewedIntent,
        digest: intentContractDigest(reviewedIntent),
      });
      const approved = await runtime.command({
        cwd: repo,
        factoryId: started.factoryId,
        command: {
          id: `cmd_accept_plan_${started.factoryId}`,
          expectedRevision: started.revision,
          kind: "accept_plan",
        },
      });
      expect(approved.factoryId).toBe(started.factoryId);
      const makers = () =>
        host.requests.filter((request) => request.labels[FACTORY_LABEL_ROLE] === "implementation");
      await host.makerStarted;
      expect(makers()).toHaveLength(1);
      await access(path.join(makers()[0]?.cwd ?? "", "server.mjs"));
      const maker = (await host.list()).find(
        (agent) => agent.labels[FACTORY_LABEL_ROLE] === "implementation",
      );
      expect(maker).toBeDefined();
      const steered = await runtime.command({
        cwd: repo,
        factoryId: started.factoryId,
        command: {
          id: `cmd_steer_${started.factoryId}`,
          expectedRevision: approved.revision,
          kind: "steer",
          text: "Keep the current partial work and continue.",
        },
      });
      expect(steered.status).toBe("running");
      expect(host.sends.at(-1)).toMatchObject({
        agentId: maker?.id,
        messageId: `cmd_steer_${started.factoryId}`,
        activeTurnBehavior: "steer",
        text: "Keep the current partial work and continue.",
      });
      await waitForSnapshot(
        runtime,
        repo,
        started.factoryId,
        (snapshot) => snapshot.status === "running" && snapshot.activeStationId === "station_maker",
      );

      const archivePromise = runtime.command({
        cwd: repo,
        factoryId: started.factoryId,
        command: {
          id: `cmd_archive_${started.factoryId}`,
          expectedRevision: steered.revision,
          kind: "archive",
        },
      });
      // preserveAndDisposeSession marks the session as preservation-failed
      // before waiting for the writer checkpoint. A reload must stay blocked
      // during this held cancellation window, rather than unloading the
      // runtime and deleting the only copy of the partial worktree.
      await host.cancelRequested;
      await expect(runtime.reloadGuard()).resolves.toMatchObject({
        ok: false,
        message: "A Factory is running. Stop it or wait until it finishes, then reload.",
      });
      const archived = await archivePromise;
      expect(archived.status).toBe("archived");
      expect(archived.pendingDecision?.id).toBe("archived_restart");

      const restarted = await runtime.command({
        cwd: repo,
        factoryId: started.factoryId,
        command: {
          id: `cmd_restart_${started.factoryId}`,
          expectedRevision: archived.revision,
          kind: "accept_plan",
        },
      });
      expect(restarted.status).toBe("running");
      await waitForSnapshot(runtime, repo, started.factoryId, () => makers().length >= 2);
      expect(makers()).toHaveLength(2);
      await expect(
        access(path.join(makers()[1]?.cwd ?? "", "server.mjs")),
      ).resolves.toBeUndefined();
    } finally {
      await runtime.shutdown();
    }
  }, 20_000);
});

class RuntimePartialAgent implements HostedAgent {
  snapshot: HostedAgentSnapshot;
  private readonly waiters: Array<(result: AgentTurnResult) => void> = [];
  private governorPlan = "{}";

  constructor(
    readonly id: string,
    readonly request: AgentCreateRequest,
    private readonly onCancel: () => void,
    private readonly onSend: (input: {
      agentId: string;
      text: string;
      options: AgentSendOptions;
      role: string | undefined;
    }) => void,
  ) {
    this.snapshot = {
      id,
      status: "idle",
      labels: request.labels,
      provider: request.provider,
      attentionReason: null,
    };
  }

  async send(text: string, options: AgentSendOptions): Promise<void> {
    const role = this.request.labels[FACTORY_LABEL_ROLE];
    if (role === "governor") {
      this.governorPlan = text.slice(text.lastIndexOf("\n\n") + 2);
    } else if (role === "implementation") {
      await mkdir(path.join(this.request.cwd, "public"), { recursive: true });
      await writeFile(path.join(this.request.cwd, "server.mjs"), "// written before Stop\n");
      await writeFile(path.join(this.request.cwd, "public", "index.html"), "<h1>partial</h1>\n");
    }
    this.snapshot.status = "running";
    this.onSend({ agentId: this.id, text, options, role });
  }

  async waitForFinish(): Promise<AgentTurnResult> {
    if (this.request.labels[FACTORY_LABEL_ROLE] === "governor") {
      this.snapshot.status = "idle";
      return { status: "idle", error: null, lastMessage: this.governorPlan, usage: null };
    }
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  async cancel(): Promise<void> {
    this.onCancel();
    this.snapshot.status = "closed";
    for (const resolve of this.waiters.splice(0)) {
      resolve({ status: "error", error: "aborted", lastMessage: null, usage: null });
    }
  }

  async archive(): Promise<void> {
    await this.cancel();
  }

  async refresh(): Promise<HostedAgentSnapshot | null> {
    return this.snapshot;
  }

  current(): HostedAgentSnapshot | null {
    return this.snapshot;
  }
}

class RuntimePartialHost implements AgentHost {
  private nextId = 1;
  readonly requests: AgentCreateRequest[] = [];
  readonly sends: Array<{
    agentId: string;
    text: string;
    messageId: string;
    activeTurnBehavior?: "interrupt" | "steer";
  }> = [];
  private resolveMakerStarted!: () => void;
  readonly makerStarted = new Promise<void>((resolve) => {
    this.resolveMakerStarted = resolve;
  });
  private resolveCancel!: () => void;
  readonly cancelRequested = new Promise<void>((resolve) => {
    this.resolveCancel = resolve;
  });
  private readonly agents = new Map<string, RuntimePartialAgent>();

  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    this.requests.push(request);
    const id = `agent_${this.nextId++}`;
    const agent = new RuntimePartialAgent(
      id,
      request,
      () => this.resolveCancel(),
      (sent) => {
        this.sends.push({
          agentId: sent.agentId,
          text: sent.text,
          messageId: sent.options.messageId,
          activeTurnBehavior: sent.options.activeTurnBehavior,
        });
        if (sent.role === "implementation") this.resolveMakerStarted();
      },
    );
    this.agents.set(id, agent);
    return agent;
  }

  async list(): Promise<HostedAgentSnapshot[]> {
    return [...this.agents.values()].map((agent) => agent.snapshot);
  }

  ref(id: string): HostedAgent {
    const agent = this.agents.get(id);
    if (!agent) {
      throw new Error(`Unknown agent ${id}`);
    }
    return agent;
  }
}
