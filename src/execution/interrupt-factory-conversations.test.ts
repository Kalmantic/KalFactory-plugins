import { describe, expect, test } from "vitest";
import { FACTORY_LABEL_FACTORY_ID, FACTORY_LABEL_ROLE } from "../recovery/ledger-state.shared";
import { interruptFactoryConversations } from "./interrupt-factory-conversations.server";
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
    if (this.cancelFails) {
      throw new Error("cancel ignored");
    }
    this.host.cancels.push(this.id);
    this.snapshot.status = "idle";
  }

  async archive(): Promise<void> {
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

describe("interruptFactoryConversations", () => {
  test("cancels running Factory conversations and does not archive", async () => {
    const host = new RecordingHost();
    host.add("station-run", "factory_a", "design", "running");
    host.add("station-init", "factory_a", "research", "initializing");
    host.add("governor", "factory_a", "governor", "running");
    host.add("station-idle", "factory_a", "research", "idle");
    host.add("other", "factory_b", "design", "running");

    await interruptFactoryConversations({ host, factoryId: "factory_a" });

    expect(host.cancels.sort()).toEqual(["governor", "station-init", "station-run"]);
    expect(host.archives).toEqual([]);
  });

  test("keeps the Factory running when cancel is ignored", async () => {
    const host = new RecordingHost();
    const running = host.add("station-run", "factory_a", "design", "running");
    running.cancelFails = true;

    await interruptFactoryConversations({ host, factoryId: "factory_a" });

    expect(host.cancels).toEqual([]);
    expect(host.archives).toEqual([]);
  });
});
