import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { createFactoryRuntime } from "./factory-runtime.server";
import { APP_MAKER_CHECKER_TEMPLATE } from "./templates/catalog.shared";
import { writePendingFactoryTemplate } from "./templates/snapshot.server";
import { intentContractDigest, pinApprovedIntent } from "./execution/approved-intent.server";
import { FACTORY_LABEL_ROLE } from "./recovery/ledger-state.shared";
import { watchHeaderPresentation, watchTaskPresentation } from "./projections/watch-squads.shared";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./execution/agent-host.shared";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

class PermissionMaker implements HostedAgent {
  snapshot: HostedAgentSnapshot;
  private readonly waiters: Array<(result: AgentTurnResult) => void> = [];

  constructor(
    readonly id: string,
    readonly request: AgentCreateRequest,
    private readonly host: PermissionHost,
  ) {
    this.snapshot = {
      id,
      status: "idle",
      labels: request.labels,
      provider: request.provider,
      attentionReason: null,
    };
  }

  async send(_text: string, _options: AgentSendOptions): Promise<void> {
    this.snapshot.status = "running";
    if (this.request.labels[FACTORY_LABEL_ROLE] === "implementation") {
      await mkdir(path.join(this.request.cwd, "public"), { recursive: true });
      await writeFile(path.join(this.request.cwd, "server.mjs"), "// partial\n");
      this.snapshot.attentionReason = "permission";
      this.host.markMakerWaiting();
    }
  }

  async waitForFinish(): Promise<AgentTurnResult> {
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  async cancel(): Promise<void> {
    this.snapshot.status = "closed";
    this.snapshot.attentionReason = null;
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

class PermissionHost implements AgentHost {
  permissionResolves = 0;
  private nextId = 1;
  private readonly agents = new Map<string, PermissionMaker>();
  private resolveMakerWaiting!: () => void;
  readonly makerWaiting = new Promise<void>((resolve) => {
    this.resolveMakerWaiting = resolve;
  });

  markMakerWaiting(): void {
    this.resolveMakerWaiting();
  }

  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    const id = `agent_${this.nextId}`;
    this.nextId += 1;
    const agent = new PermissionMaker(id, request, this);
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

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-f08b-permission-"));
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
  predicate: (snapshot: FactorySnapshot) => boolean,
): Promise<FactorySnapshot> {
  const deadline = Date.now() + 10_000;
  let latest: FactorySnapshot | null = null;
  while (Date.now() < deadline) {
    latest = await runtime.snapshot({ cwd, factoryId });
    if (predicate(latest)) {
      return latest;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(
    `Factory did not reach the expected station (status=${latest?.status ?? "none"} active=${latest?.activeStationId ?? "none"})`,
  );
}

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

describe("permission-waiting Factory occupancy", () => {
  test("Floor shows Needs permission, drops the Working slot, and does not auto-approve", async () => {
    const cwd = await gitRepo();
    await writePendingFactoryTemplate(cwd, APP_MAKER_CHECKER_TEMPLATE);
    const host = new PermissionHost();
    const runtime = createFactoryRuntime({
      host,
      knowledge,
      skipLiveModes: true,
    });

    try {
      const started = await runtime.start({
        cwd,
        goal: "Build a small HTTP app",
        packId: "app-maker-checker.v1",
      });
      const reviewedIntent = {
        revision: 1,
        originalGoal: "Build a small HTTP app",
        outcomes: [
          {
            id: "working_app",
            statement: "The app starts and serves its primary page.",
            observableEvidence: "A successful local browser check and runnable receipt.",
          },
        ],
      };
      await pinApprovedIntent({
        cwd,
        factoryId: started.factoryId,
        intent: reviewedIntent,
        digest: intentContractDigest(reviewedIntent),
      });
      await runtime.command({
        cwd,
        factoryId: started.factoryId,
        command: {
          id: `accept_permission_${started.factoryId}`,
          expectedRevision: started.revision,
          kind: "accept_plan",
        },
      });
      await host.makerWaiting;
      const waiting = await waitForSnapshot(
        runtime,
        cwd,
        started.factoryId,
        (snapshot) =>
          snapshot.status === "running" &&
          snapshot.watch.tasks.some(
            (task) =>
              task.id === "station_maker" &&
              (task.agentActivity === "permission" || task.attentionReason === "permission"),
          ),
      );

      const maker = waiting.watch.tasks.find((task) => task.id === "station_maker");
      expect(maker).toMatchObject({
        status: "started",
        agentActivity: "permission",
        attentionReason: "permission",
        agentId: expect.stringMatching(/^agent_/),
      });
      expect(watchTaskPresentation(maker!, false, false, true)).toEqual({
        statusLabel: "needs permission",
        footerLabel: "Needs permission",
        live: false,
      });
      expect(watchHeaderPresentation(waiting.watch.tasks, false, waiting.activeStationId)).toEqual({
        count: 0,
        label: expect.stringContaining("needs permission"),
        live: false,
      });
      expect(waiting.status).toBe("running");
      expect(waiting.error).toBeFalsy();

      const occupying = await runtime.occupyingState();
      expect(
        occupying.factories.find((factory) => factory.factoryId === started.factoryId)
          ?.occupiesSlot,
      ).toBe(false);
      expect(host.permissionResolves).toBe(0);
    } finally {
      await runtime.shutdown();
    }
  });
});
