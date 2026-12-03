import { describe, expect, test } from "vitest";
import { FACTORY_LABEL_FACTORY_ID, FACTORY_LABEL_ROLE } from "../recovery/ledger-state.shared";
import { archiveFactoryAgents } from "./archive-factory-agents.server";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./agent-host.shared";

class RecordingAgent implements HostedAgent {
  snapshot: HostedAgentSnapshot;
  cancelFails = false;
  cancelNeverSettles = false;
  archiveNeverSettles = false;

  constructor(
    readonly id: string,
    readonly host: RecordingHost,
    labels: Record<string, string>,
    status: HostedAgentSnapshot["status"],
  ) {
    this.snapshot = {
      id,
      status,
      labels,
      provider: "codex/gpt-5.4",
      attentionReason: null,
    };
  }

  async send(_text: string, _options: AgentSendOptions): Promise<void> {}

  async waitForFinish(): Promise<AgentTurnResult> {
    return { status: "idle", error: null, lastMessage: null, usage: null };
  }

  async cancel(): Promise<void> {
    if (this.cancelNeverSettles) {
      await new Promise<void>(() => undefined);
    }
    if (this.cancelFails) {
      throw new Error("cancel ignored");
    }
    this.host.cancels.push(this.id);
    this.snapshot.status = "closed";
  }

  async archive(): Promise<void> {
    if (this.archiveNeverSettles) {
      await new Promise<void>(() => undefined);
    }
    this.host.archives.push(this.id);
    this.snapshot.status = "closed";
  }

  async refresh(): Promise<HostedAgentSnapshot | null> {
    return this.snapshot;
  }

  current(): HostedAgentSnapshot | null {
    return this.snapshot;
  }
}

class RecordingHost implements AgentHost {
  cancels: string[] = [];
  archives: string[] = [];
  private readonly agents = new Map<string, RecordingAgent>();

  add(
    id: string,
    factoryId: string,
    role: string,
    status: HostedAgentSnapshot["status"],
  ): RecordingAgent {
    const agent = new RecordingAgent(
      id,
      this,
      {
        [FACTORY_LABEL_FACTORY_ID]: factoryId,
        [FACTORY_LABEL_ROLE]: role,
      },
      status,
    );
    this.agents.set(id, agent);
    return agent;
  }

  async create(_request: AgentCreateRequest): Promise<HostedAgent> {
    throw new Error("unused");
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

describe("archiveFactoryAgents", () => {
  test("cancels running stations then archives stations before the governor", async () => {
    const host = new RecordingHost();
    host.add("station-run", "factory_a", "design", "running");
    host.add("station-idle", "factory_a", "research", "idle");
    host.add("governor", "factory_a", "governor", "idle");
    host.add("other", "factory_b", "design", "running");

    await archiveFactoryAgents({ host, factoryId: "factory_a" });

    expect(host.cancels).toEqual(["station-run"]);
    expect(host.archives).toEqual(["station-run", "station-idle", "governor"]);
  });

  test("retains every agent when cancellation fails and the agent remains active", async () => {
    const host = new RecordingHost();
    const running = host.add("station-run", "factory_a", "design", "running");
    running.cancelFails = true;
    host.add("station-idle", "factory_a", "research", "idle");

    await expect(
      archiveFactoryAgents({
        host,
        factoryId: "factory_a",
        cancelTimeoutMs: 5,
        pollIntervalMs: 1,
      }),
    ).rejects.toMatchObject({ code: "factory_agent_still_active" });

    expect(host.cancels).toEqual([]);
    expect(host.archives).toEqual([]);
  });

  test("bounds a provider cancellation that never settles", async () => {
    const host = new RecordingHost();
    const running = host.add("station-run", "factory_a", "design", "running");
    running.cancelNeverSettles = true;

    await expect(
      archiveFactoryAgents({
        host,
        factoryId: "factory_a",
        cancelTimeoutMs: 5,
        pollIntervalMs: 1,
      }),
    ).rejects.toThrow("Partial work and worktrees were retained");
    expect(host.archives).toEqual([]);
  });

  test("Stop force-archives agents whose cancellation never settles", async () => {
    const host = new RecordingHost();
    const running = host.add("station-run", "factory_a", "design", "running");
    running.cancelNeverSettles = true;
    host.add("station-idle", "factory_a", "research", "idle");

    await archiveFactoryAgents({
      host,
      factoryId: "factory_a",
      cancelTimeoutMs: 5,
      pollIntervalMs: 1,
      force: true,
    });

    expect(host.archives).toEqual(["station-run", "station-idle"]);
  });

  test("Stop force-archive returns when archive itself never settles", async () => {
    const host = new RecordingHost();
    const running = host.add("station-run", "factory_a", "design", "running");
    running.cancelNeverSettles = true;
    running.archiveNeverSettles = true;
    const idle = host.add("station-idle", "factory_a", "research", "idle");
    idle.archiveNeverSettles = true;

    const startedAt = Date.now();
    await archiveFactoryAgents({
      host,
      factoryId: "factory_a",
      cancelTimeoutMs: 20,
      pollIntervalMs: 1,
      force: true,
    });
    expect(Date.now() - startedAt).toBeLessThan(250);
    expect(host.archives).not.toContain("station-run");
  });
});
