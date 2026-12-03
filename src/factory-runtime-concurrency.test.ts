import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./execution/agent-host.shared";
import { createFactoryRuntime } from "./factory-runtime.server";
import { FACTORY_LABEL_ROLE } from "./recovery/ledger-state.shared";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map(async (directory) => {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        try {
          await rm(directory, { recursive: true, force: true });
          return;
        } catch (error) {
          if (attempt === 7) {
            throw error;
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }
    }),
  );
});

class PausingAgent implements HostedAgent {
  private finish!: (result: AgentTurnResult) => void;
  private readonly finished = new Promise<AgentTurnResult>((resolve) => {
    this.finish = resolve;
  });
  private snapshot: HostedAgentSnapshot;

  constructor(
    readonly id: string,
    request: AgentCreateRequest,
  ) {
    this.snapshot = {
      id,
      status: "initializing",
      labels: request.labels,
      provider: request.provider,
      attentionReason: null,
    };
  }

  async send(_text: string, _options: AgentSendOptions): Promise<void> {
    this.snapshot = { ...this.snapshot, status: "running" };
  }

  async waitForFinish(): Promise<AgentTurnResult> {
    return this.finished;
  }

  async cancel(): Promise<void> {
    this.snapshot = { ...this.snapshot, status: "closed" };
    this.finish({ status: "error", error: "canceled", lastMessage: null, usage: null });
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

class RecordingHost implements AgentHost {
  readonly creates: AgentCreateRequest[] = [];
  private readonly agents = new Map<string, PausingAgent>();

  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    this.creates.push(request);
    const agent = new PausingAgent(`agent_${this.creates.length}`, request);
    this.agents.set(agent.id, agent);
    return agent;
  }

  async list(): Promise<HostedAgentSnapshot[]> {
    return [...this.agents.values()].map((agent) => agent.current());
  }

  ref(id: string): HostedAgent {
    const agent = this.agents.get(id);
    if (!agent) {
      throw new Error(`Unknown agent ${id}`);
    }
    return agent;
  }
}

class SlowGovernorHost extends RecordingHost {
  governorCreates = 0;
  private signalFirstGovernor!: () => void;
  readonly firstGovernor = new Promise<void>((resolve) => {
    this.signalFirstGovernor = resolve;
  });
  private stopGovernor!: (error: Error) => void;
  private readonly governorGate = new Promise<void>((_resolve, reject) => {
    this.stopGovernor = reject;
  });

  constructor() {
    super();
    void this.governorGate.catch(() => undefined);
  }

  close(): void {
    this.stopGovernor(new Error("Governor spawn canceled"));
  }

  override async create(request: AgentCreateRequest): Promise<HostedAgent> {
    if (request.labels[FACTORY_LABEL_ROLE] === "governor") {
      this.governorCreates += 1;
      this.signalFirstGovernor();
      await this.governorGate;
    }
    return super.create(request);
  }
}

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-runtime-concurrency-"));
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

async function drainDispatchStarts(): Promise<void> {
  for (let turn = 0; turn < 50; turn += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

describe("Factory runtime concurrency", () => {
  test("concurrent retries of one plan acceptance start one engine", async () => {
    const cwd = await gitRepo();
    const host = new SlowGovernorHost();
    const runtime = createFactoryRuntime({ host, skipLiveModes: true });

    try {
      const started = await runtime.start({
        cwd,
        goal: "Build a focus timer",
        packId: "software-application.v1",
      });
      const command = {
        id: `cmd_accept_${started.factoryId}`,
        expectedRevision: started.revision,
        kind: "accept_plan" as const,
      };

      const [first, second] = await Promise.all([
        runtime.command({ cwd, factoryId: started.factoryId, command }),
        runtime.command({ cwd, factoryId: started.factoryId, command }),
      ]);

      expect(first.revision).toBe(started.revision + 1);
      expect(second.revision).toBe(started.revision + 1);
      await host.firstGovernor;
      await drainDispatchStarts();
      expect(host.governorCreates).toBe(1);
      await expect(runtime.reloadGuard()).resolves.toMatchObject({ ok: false });
    } finally {
      // Release the controlled governor spawn first. runtime.shutdown() drains
      // the dispatch, and the dispatch is waiting on that spawn.
      host.close();
      await runtime.shutdown();
      await drainDispatchStarts();
    }
  });

  test("two accept clicks with one revision reject the stale click without a second engine", async () => {
    const cwd = await gitRepo();
    const host = new SlowGovernorHost();
    const runtime = createFactoryRuntime({ host, skipLiveModes: true });

    try {
      const started = await runtime.start({
        cwd,
        goal: "Build a focus timer",
        packId: "software-application.v1",
      });
      const [first, second] = await Promise.allSettled([
        runtime.command({
          cwd,
          factoryId: started.factoryId,
          command: {
            id: `cmd_accept_first_${started.factoryId}`,
            expectedRevision: started.revision,
            kind: "accept_plan",
          },
        }),
        runtime.command({
          cwd,
          factoryId: started.factoryId,
          command: {
            id: `cmd_accept_second_${started.factoryId}`,
            expectedRevision: started.revision,
            kind: "accept_plan",
          },
        }),
      ]);

      expect(first).toMatchObject({
        status: "fulfilled",
        value: { revision: started.revision + 1 },
      });
      expect(second).toMatchObject({
        status: "rejected",
        reason: { code: "stale_revision" },
      });
      await host.firstGovernor;
      await drainDispatchStarts();
      expect(host.governorCreates).toBe(1);
    } finally {
      // Release the controlled governor spawn first. runtime.shutdown() drains
      // the dispatch, and the dispatch is waiting on that spawn.
      host.close();
      await runtime.shutdown();
      await drainDispatchStarts();
    }
  });
});
