import { ProviderModelRefSchema } from "../ids.shared";
import {
  FACTORY_LABEL_FACTORY_ID,
  FACTORY_LABEL_GENERATION,
  FACTORY_LABEL_ROLE,
  FACTORY_LABEL_STATION_ID,
} from "../recovery/ledger-state.shared";
import { GOVERNOR_TASK_ID } from "./watch-squads.shared";
import type { FactorySnapshot } from "./factory-snapshot.shared";
import type { ResolvedStationBinding } from "../ports.shared";

function providerModelRef(value: string | undefined) {
  const parsed = ProviderModelRefSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

type BoundAgent = {
  agentId: string;
  provider?: string;
  generation: number;
  activity: NonNullable<FactorySnapshot["watch"]["tasks"][number]["agentActivity"]>;
  attentionReason?: "permission";
};

function generationOf(labels: Record<string, string>): number {
  const raw = labels[FACTORY_LABEL_GENERATION];
  const generation = Number(raw);
  return Number.isFinite(generation) ? generation : 0;
}

function agentActivity(agent: {
  attentionReason?: "finished" | "error" | "permission" | null;
  status?: "initializing" | "idle" | "running" | "error" | "closed";
}): BoundAgent["activity"] {
  if (agent.attentionReason === "error" || agent.status === "error") {
    return "error";
  }
  if (agent.status === "closed") {
    return "closed";
  }
  if (agent.attentionReason === "permission") {
    return "permission";
  }
  if (agent.status === "running" || agent.status === "initializing") {
    return agent.status;
  }
  if (agent.attentionReason === "finished") {
    return "finished";
  }
  if (agent.status === "idle") {
    return agent.status;
  }
  return "unavailable";
}

function activityRank(activity: BoundAgent["activity"]): number {
  switch (activity) {
    case "running":
      return 5;
    case "permission":
      return 4;
    case "initializing":
      return 3;
    case "idle":
      return 2;
    case "finished":
    case "error":
    case "closed":
      return 1;
    default:
      return 0;
  }
}

function isLiveActivity(activity: BoundAgent["activity"]): boolean {
  return activity === "running" || activity === "initializing" || activity === "permission";
}

function neverBecameLive(activity: BoundAgent["activity"]): boolean {
  return activity === "error" || activity === "closed";
}

function betterBinding(existing: BoundAgent | undefined, next: BoundAgent): BoundAgent {
  if (!existing) {
    return next;
  }
  if (next.generation !== existing.generation) {
    if (next.generation > existing.generation) {
      if (neverBecameLive(next.activity) && isLiveActivity(existing.activity)) {
        return existing;
      }
      return next;
    }
    if (neverBecameLive(existing.activity) && isLiveActivity(next.activity)) {
      return next;
    }
    return existing;
  }
  if (activityRank(existing.activity) !== activityRank(next.activity)) {
    return activityRank(next.activity) > activityRank(existing.activity) ? next : existing;
  }
  return existing;
}

export function attachWatchAgentIds(
  snapshot: FactorySnapshot,
  agents: ReadonlyArray<{
    id: string;
    labels: Record<string, string>;
    provider?: string;
    status?: "initializing" | "idle" | "running" | "error" | "closed";
    attentionReason?: "finished" | "error" | "permission" | null;
  }>,
  recordedBindings?: Readonly<Record<string, ResolvedStationBinding>>,
): FactorySnapshot {
  const byTask = new Map<string, BoundAgent>();
  for (const agent of agents) {
    if (agent.labels[FACTORY_LABEL_FACTORY_ID] !== snapshot.factoryId) {
      continue;
    }
    const role = agent.labels[FACTORY_LABEL_ROLE];
    const station = agent.labels[FACTORY_LABEL_STATION_ID];
    const activity = agentActivity(agent);
    const bound: BoundAgent = {
      agentId: agent.id,
      provider: agent.provider,
      generation: generationOf(agent.labels),
      activity,
      attentionReason: activity === "permission" ? "permission" : undefined,
    };
    if (role === "governor") {
      byTask.set(GOVERNOR_TASK_ID, betterBinding(byTask.get(GOVERNOR_TASK_ID), bound));
    } else if (station) {
      byTask.set(station, betterBinding(byTask.get(station), bound));
    }
  }
  return {
    ...snapshot,
    watch: {
      ...snapshot.watch,
      tasks: snapshot.watch.tasks.map((task) => {
        const recorded = task.status === "completed" ? recordedBindings?.[task.id] : undefined;
        if (task.status === "completed" && recordedBindings !== undefined && !recorded) {
          return {
            ...task,
            agentId: undefined,
            provider: undefined,
            agentActivity: "missing" as const,
            attentionReason: undefined,
          };
        }
        if (recorded) {
          const matches = agents.filter((agent) => agent.id === recorded.agentId);
          const exact = matches.length === 1 ? matches[0] : undefined;
          const rawGeneration = exact?.labels[FACTORY_LABEL_GENERATION];
          const matchesIdentity =
            exact &&
            exact.labels[FACTORY_LABEL_FACTORY_ID] === snapshot.factoryId &&
            exact.labels[FACTORY_LABEL_STATION_ID] === task.id &&
            exact.provider === recorded.provider &&
            rawGeneration === String(recorded.generation);
          return {
            ...task,
            agentId: recorded.agentId,
            provider: recorded.provider,
            agentActivity: matchesIdentity ? agentActivity(exact) : ("missing" as const),
            attentionReason: undefined,
          };
        }
        const bound = byTask.get(task.id);
        const boundProvider = providerModelRef(bound?.provider);
        const plannedProvider = providerModelRef(task.provider);
        const boundVendor = bound?.provider?.trim();
        const plannedVendor = plannedProvider?.slice(0, plannedProvider.indexOf("/"));
        const provider =
          boundProvider ??
          (boundVendor && plannedVendor && boundVendor !== plannedVendor
            ? undefined
            : plannedProvider);
        const missing = "missing";
        const preserveTerminalAgentId =
          task.status === "completed" || task.status === "canceled" || task.status === "failed";
        if (
          !bound &&
          provider === task.provider &&
          (!task.agentId || preserveTerminalAgentId) &&
          !task.attentionReason &&
          task.agentActivity === missing
        ) {
          return task;
        }
        if (!bound) {
          return {
            ...task,
            agentId: preserveTerminalAgentId ? task.agentId : undefined,
            provider,
            agentActivity: missing,
            attentionReason: undefined,
          };
        }
        return {
          ...task,
          agentId: bound.agentId,
          provider,
          agentActivity: bound.activity,
          attentionReason: bound.attentionReason,
        };
      }),
    },
  };
}

/**
 * A host read failed, so retain durable task facts and known agent identity
 * while withdrawing the stale live observation from presentation.
 */
export function withUnavailableWatchAgentActivity(snapshot: FactorySnapshot): FactorySnapshot {
  return {
    ...snapshot,
    watch: {
      ...snapshot.watch,
      tasks: snapshot.watch.tasks.map((task) =>
        task.status === "started"
          ? { ...task, agentActivity: "unavailable", attentionReason: undefined }
          : task,
      ),
    },
  };
}
