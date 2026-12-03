import { describe, expect, test } from "vitest";
import { z } from "zod";
import type {
  AgentCreateRequest,
  AgentHost,
  AgentSendOptions,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./agent-host.shared";
import { createOpenKalsStationExecutor } from "./openkals-station.server";
import { loadProviderCapabilities } from "../harness/provider-capabilities.server";
import { createProviderHealthTracker } from "../harness/provider-health.server";
import type { ProviderModelRef } from "../ids.shared";
import type { StationRunRequest } from "../ports.shared";
import {
  FACTORY_LABEL_FACTORY_ID,
  FACTORY_LABEL_GENERATION,
  FACTORY_LABEL_STATION_ID,
} from "../recovery/ledger-state.shared";

const DONE: AgentTurnResult = {
  status: "idle",
  error: null,
  lastMessage: '{"ok":true}',
  usage: { inputTokens: 1, outputTokens: 1 },
};

/**
 * Each agent plays a script of turns: "hang" waits until it is canceled (a command that never
 * returns, with no stream events), anything else finishes the turn with that result.
 */
class ScriptedHost implements AgentHost {
  sends: Array<{ agentId: string; text: string }> = [];
  cancels: string[] = [];
  archives: string[] = [];
  listed: HostedAgentSnapshot[] = [];
  creates: string[] = [];
  private nextId = 1;
  private readonly agents = new Map<string, HostedAgent>();

  constructor(private readonly scripts: Record<string, Array<AgentTurnResult | "hang">>) {}

  async create(request: AgentCreateRequest): Promise<HostedAgent> {
    const id = `agent_${String(this.nextId++)}`;
    this.creates.push(request.provider);
    const script = [...(this.scripts[request.provider] ?? [])];
    let hung: ((turn: AgentTurnResult) => void) | null = null;
    const snapshot: HostedAgentSnapshot = {
      id,
      status: "idle",
      labels: request.labels,
      provider: request.provider,
      attentionReason: null,
    };
    const agent: HostedAgent = {
      id,
      send: async (text: string, _options: AgentSendOptions) => {
        this.sends.push({ agentId: id, text });
        snapshot.status = "running";
      },
      onActivity: () => () => {},
      waitForFinish: async () => {
        const next = script.shift() ?? DONE;
        if (next === "hang") {
          return await new Promise<AgentTurnResult>((resolve) => {
            hung = resolve;
          });
        }
        snapshot.status = "idle";
        return next;
      },
      cancel: async () => {
        this.cancels.push(id);
        hung?.({ status: "error", error: "aborted", lastMessage: null, usage: null });
        hung = null;
      },
      archive: async () => {},
      refresh: async () => snapshot,
      current: () => snapshot,
    };
    this.agents.set(id, agent);
    return agent;
  }

  async list(): Promise<HostedAgentSnapshot[]> {
    return this.listed;
  }

  ref(id: string): HostedAgent {
    const agent = this.agents.get(id);
    if (agent) return agent;
    return { archive: async () => void this.archives.push(id) } as unknown as HostedAgent;
  }
}

function run(host: ScriptedHost, pool: ProviderModelRef[]) {
  return createOpenKalsStationExecutor({
    host,
    capabilities: loadProviderCapabilities(),
    health: createProviderHealthTracker({ cooldownMs: 60_000 }),
    pool,
    factoryId: "factory_stall01",
    cwd: "/tmp/factory-stall",
    parentAgentId: "agent_governor",
    maxProviderAttempts: 3,
    resultSchema: z.object({ ok: z.boolean() }).strict(),
    stallMs: 60,
  }).run(
    {
      stationId: "station_implementation",
      skillId: "implementation",
      provider: pool[0]!,
      providerPin: "preferred",
      prompt: "Write the module",
      outputSchema: { type: "object", properties: { ok: { type: "boolean" } } },
      goal: "Start without crashing",
      commandId: "cmd_stall",
    } satisfies StationRunRequest,
    new AbortController().signal,
  );
}

describe("a station that stops giving output", () => {
  test("is nudged once in the same session and finishes there", async () => {
    const host = new ScriptedHost({ "codex/gpt-5.4": ["hang", DONE] });
    const result = await run(host, ["codex/gpt-5.4", "claude/opus"]);
    expect(result).toMatchObject({ exitStatus: "completed", binding: "codex/gpt-5.4" });
    expect(host.creates).toEqual(["codex/gpt-5.4"]);
    expect(host.sends.at(-1)?.text).toMatch(/gave no output for 1 minute, so Factory stopped it/);
  });

  test("moves to another model when it stalls again after the nudge", async () => {
    const host = new ScriptedHost({ "codex/gpt-5.4": ["hang", "hang"], "claude/opus": [DONE] });
    const result = await run(host, ["codex/gpt-5.4", "claude/opus"]);
    expect(result).toMatchObject({ exitStatus: "completed", binding: "claude/opus" });
    expect(host.creates).toEqual(["codex/gpt-5.4", "claude/opus"]);
  });

  test("with no model left, waits as stalled, not as a provider outage", async () => {
    const host = new ScriptedHost({ "codex/gpt-5.4": ["hang", "hang"] });
    const failure = await run(host, ["codex/gpt-5.4"]).then(
      (value) => value,
      (error: unknown) => error,
    );
    const providerFailure =
      (failure as { providerFailure?: { category: string } }).providerFailure ??
      (failure as { failure?: { category: string } }).failure;
    expect(providerFailure?.category).toBe("stalled");
  });

  test("a fresh agent archives the station's older idle agent, never a running one", async () => {
    const host = new ScriptedHost({ "codex/gpt-5.4": [DONE] });
    const labels = (generation: string) => ({
      [FACTORY_LABEL_FACTORY_ID]: "factory_stall01",
      [FACTORY_LABEL_STATION_ID]: "station_implementation",
      [FACTORY_LABEL_GENERATION]: generation,
    });
    host.listed = [
      {
        id: "old_idle",
        status: "idle",
        labels: labels("1"),
        provider: "claude",
        attentionReason: null,
      },
      {
        id: "old_running",
        status: "running",
        labels: labels("1"),
        provider: "claude",
        attentionReason: null,
      },
    ];
    await run(host, ["codex/gpt-5.4"]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(host.archives).toEqual(["old_idle"]);
  });
});
