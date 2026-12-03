import { FACTORY_LABEL_FACTORY_ID, FACTORY_LABEL_ROLE } from "../recovery/ledger-state.shared";
import type { AgentHost, HostedAgentSnapshot } from "./agent-host.shared";

const DEFAULT_CANCEL_TIMEOUT_MS = 10_000;
const DEFAULT_POLL_INTERVAL_MS = 50;

export class FactoryAgentArchiveError extends Error {
  readonly code = "factory_agent_still_active";

  constructor(readonly agentIds: readonly string[]) {
    super(
      `Factory could not stop ${agentIds.length === 1 ? "agent" : "agents"} ${agentIds.join(", ")}. Retry Stop after the provider finishes or responds to cancellation. Partial work and worktrees were retained.`,
    );
    this.name = "FactoryAgentArchiveError";
  }
}

export async function archiveFactoryAgents(input: {
  host: AgentHost;
  factoryId: string;
  cancelTimeoutMs?: number;
  pollIntervalMs?: number;
  force?: boolean;
}): Promise<void> {
  const listed = await input.host.list();
  const matches = listed.filter(
    (agent) => agent.labels[FACTORY_LABEL_FACTORY_ID] === input.factoryId,
  );
  const stations = matches.filter((agent) => agent.labels[FACTORY_LABEL_ROLE] !== "governor");
  const governors = matches.filter((agent) => agent.labels[FACTORY_LABEL_ROLE] === "governor");

  const timeoutMs = input.cancelTimeoutMs ?? DEFAULT_CANCEL_TIMEOUT_MS;
  const pollIntervalMs = input.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const active = matches.filter(isActive);
  const results = await Promise.all(
    active.map((agent) =>
      cancelAndWait(input.host, agent, {
        timeoutMs,
        pollIntervalMs,
      }),
    ),
  );
  const stillActive = active.filter((_agent, index) => !results[index]).map((agent) => agent.id);
  if (stillActive.length > 0 && !input.force) {
    throw new FactoryAgentArchiveError(stillActive);
  }

  const archiveDeadline = Date.now() + timeoutMs;
  for (const agent of [...stations, ...governors]) {
    try {
      await settleBefore(input.host.ref(agent.id).archive(), archiveDeadline);
    } catch {
      if (!input.force) {
        throw new FactoryAgentArchiveError([agent.id]);
      }
    }
  }
}

function isActive(agent: HostedAgentSnapshot): boolean {
  return agent.status === "running" || agent.status === "initializing";
}

async function cancelAndWait(
  host: AgentHost,
  agent: HostedAgentSnapshot,
  options: { timeoutMs: number; pollIntervalMs: number },
): Promise<boolean> {
  const handle = host.ref(agent.id);
  const deadline = Date.now() + Math.max(0, options.timeoutMs);
  try {
    await settleBefore(handle.cancel(), deadline);
  } catch {
    // The refreshed host state below is authoritative. Cancellation may have
    // reached the provider even when its acknowledgement failed.
  }
  while (true) {
    try {
      const refreshed = await settleBefore(handle.refresh(), deadline);
      if (!refreshed || !isActive(refreshed)) {
        return true;
      }
    } catch {
      return false;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return false;
    }
    await new Promise<void>((resolve) =>
      setTimeout(resolve, Math.min(options.pollIntervalMs, remaining)),
    );
  }
}

async function settleBefore<T>(promise: Promise<T>, deadline: number): Promise<T> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    throw new Error("Factory agent cancellation timed out");
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("Factory agent cancellation timed out")),
          remaining,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
