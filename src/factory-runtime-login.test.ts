import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { createFactoryRuntime, overlayDecisions } from "./factory-runtime.server";
import { knowledgeGapDecision, waitingForProviderDecision } from "./governor/decisions.shared";
import type { openKalsApi } from "@openkals/client";
import { floorOverlayRelative } from "./projections/floor-overlay.shared";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./execution/agent-host.shared";
import { FACTORY_LABEL_ROLE } from "./recovery/ledger-state.shared";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-login-"));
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

class PresentationRaceAgent implements HostedAgent {
  private readonly snapshot: HostedAgentSnapshot;
  private governorPlan: string | null = null;
  private releaseStation!: (result: AgentTurnResult) => void;
  private readonly stationFinished = new Promise<AgentTurnResult>((resolve) => {
    this.releaseStation = resolve;
  });

  constructor(
    readonly id: string,
    private readonly request: AgentCreateRequest,
    private readonly host: PresentationRaceHost,
  ) {
    this.snapshot = {
      id,
      status: "initializing",
      labels: request.labels,
      provider: request.provider,
      attentionReason: null,
    };
  }

  async send(text: string, _options: AgentSendOptions): Promise<void> {
    this.snapshot.status = "running";
    if (this.request.labels[FACTORY_LABEL_ROLE] === "governor") {
      this.governorPlan = text.slice(text.lastIndexOf("\n\n") + 2);
    }
  }

  async waitForFinish(): Promise<AgentTurnResult> {
    if (this.request.labels[FACTORY_LABEL_ROLE] === "governor") {
      await this.host.waitForGovernorRelease();
      this.snapshot.status = "idle";
      return { status: "idle", error: null, lastMessage: this.governorPlan, usage: null };
    }
    return this.stationFinished;
  }

  async cancel(): Promise<void> {
    this.snapshot.status = "closed";
    this.host.releaseGovernor();
    this.releaseStation({ status: "error", error: "canceled", lastMessage: null, usage: null });
  }

  async archive(): Promise<void> {
    await this.cancel();
  }

  async refresh(): Promise<HostedAgentSnapshot> {
    return this.snapshot;
  }

  current(): HostedAgentSnapshot {
    return this.snapshot;
  }
}

class PresentationRaceHost implements AgentHost {
  private readonly agents = new Map<string, PresentationRaceAgent>();
  private nextId = 1;
  private releaseGovernorGate!: () => void;
  private readonly governorGate = new Promise<void>((resolve) => {
    this.releaseGovernorGate = resolve;
  });
  private signalGovernorCreated!: () => void;
  readonly governorCreated = new Promise<void>((resolve) => {
    this.signalGovernorCreated = resolve;
  });
  private signalStationCreated!: () => void;
  readonly stationCreated = new Promise<void>((resolve) => {
    this.signalStationCreated = resolve;
  });

  releaseGovernor(): void {
    this.releaseGovernorGate();
  }

  async waitForGovernorRelease(): Promise<void> {
    await this.governorGate;
  }

  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    const agent = new PresentationRaceAgent(`agent_${this.nextId}`, request, this);
    this.nextId += 1;
    this.agents.set(agent.id, agent);
    if (request.labels[FACTORY_LABEL_ROLE] === "governor") {
      this.signalGovernorCreated();
    } else {
      this.signalStationCreated();
    }
    return agent;
  }

  async list(): Promise<HostedAgentSnapshot[]> {
    return [...this.agents.values()].map((agent) => agent.current());
  }

  ref(id: string): HostedAgent {
    const agent = this.agents.get(id);
    if (!agent) throw new Error(`Unknown agent ${id}`);
    return agent;
  }
}

describe("waiting_for_provider Floor", () => {
  test("rejects a workspace binding whose directory does not own the Factory", async () => {
    const cwd = await gitRepo();
    const other = await gitRepo();
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] }).withHost({
      workspaces: {
        ref() {
          return {
            async refresh() {
              return { workspaceDirectory: other };
            },
          };
        },
      },
    } as unknown as openKalsApi);

    try {
      await expect(
        runtime.start({
          cwd,
          workspaceId: "wks_other",
          goal: "Build a small HTTP app",
          packId: "software-application.v1",
        }),
      ).rejects.toMatchObject({ code: "execution_workspace_mismatch" });
    } finally {
      await runtime.shutdown();
    }
  });

  test("start with no hosts shows /login and Retry", async () => {
    const cwd = await gitRepo();
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    const started = await runtime.start({
      cwd,
      goal: "Build a small HTTP app",
      packId: "software-application.v1",
    });
    const decision = waitingForProviderDecision();
    expect(started.status).toBe("waiting_for_provider");
    expect(started.pendingDecision).toEqual(decision);
    expect(started.pendingDecision?.whyNow).toContain("Settings");
    expect(started.pendingDecision?.options.map((option) => option.id)).toEqual(["retry", "stop"]);
    expect(started.watch.tasks[0]?.status).toBe("waiting");
    await runtime.shutdown();
  });

  test("offline snapshot exposes an inferred runnable without rewriting its overlay", async () => {
    const cwd = await gitRepo();
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    try {
      const started = await runtime.start({
        cwd,
        goal: "Build a small HTTP app",
        packId: "software-application.v1",
      });
      const overlayPath = path.join(cwd, floorOverlayRelative(started.factoryId));
      const before = await readFile(overlayPath, "utf8");
      await writeFile(
        path.join(cwd, "package.json"),
        JSON.stringify({ scripts: { start: "node server.mjs" } }),
      );

      const snapshot = await runtime.snapshot({ cwd, factoryId: started.factoryId });

      expect(snapshot.runnable).toMatchObject({
        startCommand: ["npm", "start"],
        cwd,
        ready: false,
        crashed: false,
      });
      expect(await readFile(overlayPath, "utf8")).toBe(before);
    } finally {
      await runtime.shutdown();
    }
  });

  test("snapshot during background dispatch retains runnable instructions", async () => {
    const cwd = await gitRepo();
    const host = new PresentationRaceHost();
    let releaseReconstruction!: () => void;
    const reconstructionReleased = new Promise<void>((resolve) => {
      releaseReconstruction = resolve;
    });
    let signalReconstructionStarted!: () => void;
    const reconstructionStarted = new Promise<void>((resolve) => {
      signalReconstructionStarted = resolve;
    });
    let blockReconstruction = false;
    const runtime = createFactoryRuntime({
      host,
      skipLiveModes: true,
      bindings: [{ provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true }],
      reconstructFloorOverlay: async () => {
        if (!blockReconstruction) return {};
        blockReconstruction = false;
        signalReconstructionStarted();
        await reconstructionReleased;
        return {
          error: waitingForProviderDecision().question,
          pendingDecision: waitingForProviderDecision(),
          runnable: {
            startCommand: ["node", "server.mjs"],
            cwd,
            crashed: false,
            ready: false,
            exitCode: null,
            signal: null,
            httpStatus: null,
            primaryPath: "/",
          },
        };
      },
    });
    try {
      const started = await runtime.start({
        cwd,
        goal: "Build a small HTTP app",
        packId: "software-application.v1",
      });
      const accepted = runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: `cmd_accept_${started.factoryId}`,
          expectedRevision: started.revision,
          kind: "accept_plan",
        },
      });
      await host.governorCreated;
      blockReconstruction = true;
      const stalePresentation = runtime.snapshot({ cwd, factoryId: started.factoryId });
      await reconstructionStarted;
      host.releaseGovernor();
      await host.stationCreated;
      releaseReconstruction();
      const snapshot = await stalePresentation;
      await accepted;
      expect(snapshot.status).toBe("running");
      expect(snapshot.pendingDecision?.id).not.toBe("waiting_for_provider");
      expect(snapshot.retryActivityRevision).toBeUndefined();
      expect(snapshot.runnable?.startCommand).toEqual(["node", "server.mjs"]);
    } finally {
      releaseReconstruction();
      await runtime.shutdown();
    }
  }, 20_000);

  test("a sealed quota decision survives waiting-provider snapshot restoration", () => {
    const quota = waitingForProviderDecision({
      category: "quota",
      detail: "The provider usage limit was reached.",
      retryAt: null,
      retryHint: "Sep 7th, 2026 8:48 AM",
      attempts: [],
    });
    const restored = overlayDecisions(
      { error: quota.question, pendingDecision: quota },
      "waiting_for_provider",
    );
    expect(restored.pendingDecision).toEqual(quota);
    expect(restored.error).toBe("Provider usage limit reached.");
    expect(restored.pendingDecision?.whyNow).not.toContain("/login");
  });

  test("reload is allowed before a Factory is running", async () => {
    const runtime = createFactoryRuntime({ skipLiveModes: true, bindings: [] });
    await expect(runtime.reloadGuard()).resolves.toEqual({ ok: true, message: null });
    await runtime.shutdown();
  });

  test.each([
    "Delivery requires every independent review gate to accept the final Maker output",
    "This Factory requires independently resolved Maker and Checker providers",
  ])("does not replace a review failure with a knowledge-gap choice: %s", (error) => {
    const overlay = {
      error,
      receipts: {
        approach: true,
        intent: true,
        experience: false,
        technical: true,
        runnable: true,
        dependency: true,
        knowledge: true,
        integrity: true,
      },
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd: "/tmp/app",
        crashed: false,
        ready: true,
        exitCode: null,
        signal: null,
        httpStatus: 200,
        primaryPath: "/",
      },
    };
    const restored = overlayDecisions(overlay, "needs_attention");
    expect(restored).toMatchObject(overlay);
    expect(restored.pendingDecision?.id).not.toBe("accept_gap");
  });

  test.each([
    "Delivery requires the knowledge receipt",
    "Documentation station did not write openwiki/",
  ])("restores and preserves a missing knowledge choice: %s", (error) => {
    const restored = overlayDecisions(
      {
        error,
        receipts: {
          approach: true,
          intent: true,
          experience: false,
          technical: true,
          runnable: true,
          dependency: true,
          knowledge: false,
          integrity: true,
        },
        runnable: {
          startCommand: ["node", "server.mjs"],
          cwd: "/tmp/app",
          crashed: false,
          ready: true,
          exitCode: null,
          signal: null,
          httpStatus: 200,
          primaryPath: "/",
        },
      },
      "needs_attention",
    );
    expect(restored.pendingDecision?.id).toBe("accept_gap");
    expect(overlayDecisions(restored, "needs_attention").pendingDecision).toEqual(
      restored.pendingDecision,
    );
    expect(
      overlayDecisions(
        { ...restored, runnable: { ...restored.runnable!, crashed: true } },
        "needs_attention",
      ).pendingDecision,
    ).toBeNull();
  });

  test("replaces a stale knowledge accept_gap with Retry for a completed review blocker", () => {
    const stale = knowledgeGapDecision();
    const restored = overlayDecisions(
      {
        error: "Delivery requires every independent review gate to accept the final Maker output",
        pendingDecision: stale,
        receipts: {
          approach: true,
          intent: true,
          experience: false,
          technical: true,
          runnable: true,
          dependency: true,
          knowledge: true,
          integrity: true,
        },
        runnable: {
          startCommand: ["node", "server.mjs"],
          cwd: "/tmp/app",
          crashed: false,
          ready: true,
          exitCode: null,
          signal: null,
          httpStatus: 200,
          primaryPath: "/",
        },
      },
      "needs_attention",
    );
    expect(restored.pendingDecision?.id).toBe("station_failed");
    expect(restored.pendingDecision?.options.map((option) => option.id)).toEqual(["retry", "stop"]);
    expect(restored.error).toContain("independent review gate");
  });
});
