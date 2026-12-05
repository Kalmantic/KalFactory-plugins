import type { openKalsApi, openKalsAgentHandle, openKalsAgentSnapshot } from "@openkals/client";
import { loadMachineSettings } from "../harness/machine-instances.server";
import { factoryAgentCreateConfig } from "../factory-agent-create-config.server";
import { sanitizeAdvertisedModeId } from "./mode-ids.server";
import { StationExecutorError } from "./openkals-station.server";
import type {
  AgentHost,
  AgentTurnResult,
  HostedAgent,
  HostedAgentSnapshot,
} from "./agent-host.shared";

export function createOpenKalsAgentHost(api: openKalsApi): AgentHost {
  const handles = new Map<string, openKalsAgentHandle>();

  function wrap(handle: openKalsAgentHandle): HostedAgent {
    handles.set(handle.id, handle);
    return {
      id: handle.id,
      ...(api.agents.supportsFactoryNativeCodexGoals?.() === true
        ? {
            nativeCodexGoal: {
              start: async (input: {
                goalId: string;
                objective: string;
                deferActivation?: boolean;
              }) => {
                if (
                  input.deferActivation &&
                  api.agents.supportsFactoryCodexDeferredGoals?.() !== true
                )
                  throw new StationExecutorError(
                    "host_update_required",
                    "Update the host to safely start structured Codex Checker phases.",
                  );
                await handle.send(
                  `/openkals_factory_codex_goal_v1 ${JSON.stringify({ operation: "start", ...input })}`,
                  { messageId: `${input.goalId}:goal` },
                );
              },
              complete: async (input: { goalId: string; objective: string }) => {
                await handle.send(
                  `/openkals_factory_codex_goal_v1 ${JSON.stringify({ operation: "complete", ...input })}`,
                  { messageId: `${input.goalId}:goal-complete` },
                );
              },
            },
          }
        : {}),
      ...(handle.getFactorySessionGoal &&
      handle.transitionFactorySessionGoal &&
      handle.startFactoryGoalTurn &&
      handle.stopFactoryGoalTurn &&
      handle.waitFactoryGoalTurn
        ? {
            managedPi: {
              getGoal: () => handle.getFactorySessionGoal!(),
              transitionGoal: (input) => handle.transitionFactorySessionGoal!(input),
              startTurn: (input) => handle.startFactoryGoalTurn!(input),
              stopTurn: (input) => handle.stopFactoryGoalTurn!(input),
              waitTurn: (input) => handle.waitFactoryGoalTurn!(input),
            } satisfies NonNullable<HostedAgent["managedPi"]>,
          }
        : {}),
      async send(text, options) {
        await handle.send(text, {
          messageId: options.messageId,
          activeTurnBehavior: options.activeTurnBehavior,
          ...(options.outputSchema ? { outputSchema: options.outputSchema } : {}),
        });
      },
      ...(handle.timeline?.subscribe
        ? {
            onActivity: (handler: () => void) => handle.timeline!.subscribe!(() => handler()),
          }
        : {}),
      async waitForFinish(timeoutMs) {
        const result = await handle.waitForFinish(timeoutMs);
        const mapped: AgentTurnResult = {
          status: result.status,
          error: result.error ?? null,
          lastMessage: result.lastMessage,
          usage: null,
          ...(result.canceledTurnId ? { canceled: { turnId: result.canceledTurnId } } : {}),
        };
        return mapped;
      },
      async recoverQuota(input) {
        if (!handle.recoverQuota)
          throw new StationExecutorError(
            "host_update_required",
            "Update the host to coordinate Factory quota recovery.",
          );
        return handle.recoverQuota(input);
      },
      async inspectRecoveryHandoff(input) {
        if (!handle.inspectRecoveryHandoff)
          throw new StationExecutorError(
            "host_update_required",
            "Update the host to inspect recovery handoff evidence.",
          );
        return handle.inspectRecoveryHandoff(input);
      },
      async inspectRecoveryTurnResult(input) {
        if (!handle.inspectRecoveryTurnResult)
          throw new StationExecutorError(
            "host_update_required",
            "Update the host to inspect recovery turn results.",
          );
        return handle.inspectRecoveryTurnResult(input);
      },
      async inspectRetainedRecoveryTurn(input) {
        if (!handle.inspectRetainedRecoveryTurn)
          throw new StationExecutorError(
            "host_update_required",
            "Update the host to reattach saved recovery turns.",
          );
        return handle.inspectRetainedRecoveryTurn(input);
      },
      async reconcileRecoveryResult(input) {
        if (!handle.reconcileRecoveryResult)
          throw new StationExecutorError(
            "host_update_required",
            "Update the host to recover recorded native results.",
          );
        return handle.reconcileRecoveryResult(input);
      },
      async inspectRecoveryGoalSettlement(input) {
        if (!handle.inspectRecoveryGoalSettlement)
          throw new StationExecutorError(
            "host_update_required",
            "Update the host to settle saved recovery goals.",
          );
        return handle.inspectRecoveryGoalSettlement(input);
      },
      async completeRecoveryGoal(input) {
        if (!handle.completeRecoveryGoal)
          throw new StationExecutorError(
            "host_update_required",
            "Update the host to settle saved recovery goals.",
          );
        return handle.completeRecoveryGoal(input);
      },
      async cancel() {
        await handle.cancel();
      },
      // COMPAT(agentRuntimeRetirement): added in v2.6.26; remove after 2027-05-18 once host floor >= v2.6.26.
      ...(handle.retire
        ? {
            retire: (input: { expectedMessageId: string; expectedBinding: string }) => {
              const slash = input.expectedBinding.indexOf("/");
              return handle.retire!({
                expectedMessageId: input.expectedMessageId,
                expectedProvider: input.expectedBinding.slice(0, slash),
                expectedModel: input.expectedBinding.slice(slash + 1),
              });
            },
          }
        : {}),
      async archive() {
        await handle.archive();
      },
      async refresh() {
        const refreshed = await handle.refresh();
        return refreshed
          ? snapshotOf(refreshed.agent)
          : handle.current()
            ? snapshotOf(handle.current()!)
            : null;
      },
      current() {
        const current = handle.current();
        return current ? snapshotOf(current) : null;
      },
    };
  }

  return {
    recoveryCoordination: "daemon",
    assertPromptOutputSchemaSupport() {
      const check = api.agents.assertPromptOutputSchemaSupport;
      if (!check)
        throw new StationExecutorError(
          "host_update_required",
          "Update the host to send structured Checker turns.",
        );
      try {
        check();
      } catch (error) {
        if (
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "host_update_required"
        )
          throw new StationExecutorError(
            "host_update_required",
            error instanceof Error
              ? error.message
              : "Update the host to send structured Checker turns.",
          );
        throw error;
      }
    },
    async supportsManagedPiGoals() {
      try {
        return (await api.agents.supportsFactoryPiGoals?.()) === true;
      } catch {
        return false;
      }
    },
    async create(input) {
      if (input.factorySessionGoal && !input.provider.startsWith("pi/")) {
        throw new Error("Factory session goals currently require Pi.");
      }
      if (input.factorySessionGoal && input.systemPrompt) {
        throw new Error("Factory Pi goals cannot include a caller system prompt.");
      }
      if (Boolean(input.factorySessionGoal) !== Boolean(input.factorySessionAttempt)) {
        throw new Error("Factory Pi goals require a durable attempt identity.");
      }
      const access = (await loadMachineSettings()).agentAccess;
      const handle = await api.agents.create({
        config: {
          provider: input.provider,
          modeId: sanitizeAdvertisedModeId(input.provider, input.modeId, access),
          thinkingOptionId: input.thinkingOptionId,
          ...(input.systemPrompt ? { systemPrompt: input.systemPrompt } : {}),
          ...(input.factorySessionGoal
            ? {
                options: {
                  factorySessionGoal: input.factorySessionGoal,
                  factorySessionAttempt: input.factorySessionAttempt,
                },
              }
            : input.systemPrompt && input.provider.startsWith("pi/")
              ? { options: { factoryManagedGoalContext: true } }
              : {}),
          ...factoryAgentCreateConfig(input.provider, undefined, access),
        },
        cwd: input.cwd,
        workspaceId: input.workspaceId,
        parent: input.parentAgentId,
        title: input.title,
        labels: input.labels,
        openkalsTools: input.openkalsTools,
        outputSchema: input.outputSchema,
        autoArchive: input.autoArchive,
      });
      return wrap(handle);
    },
    async list(options) {
      if (!options?.includeArchived) {
        const listed = await api.agents.list();
        return listed.entries.map((entry) => snapshotOf(entry.agent));
      }
      if (!api.agents.listHistory) {
        throw new StationExecutorError(
          "host_history_unavailable",
          "This host cannot provide complete archived agent history for generation allocation.",
        );
      }

      const agents = new Map<string, HostedAgentSnapshot>();
      const seenCursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const listed = await api.agents.listHistory({
          filter: { includeArchived: true, ...(options.labels ? { labels: options.labels } : {}) },
          page: { limit: 200, ...(cursor ? { cursor } : {}) },
        });
        for (const entry of listed.entries) {
          const snapshot = snapshotOf(entry.agent);
          const existing = agents.get(snapshot.id);
          if (existing && !sameSnapshot(existing, snapshot)) {
            throw new StationExecutorError(
              "agent_history_pagination_invalid",
              `The host returned conflicting history for agent ${snapshot.id}.`,
            );
          }
          agents.set(snapshot.id, snapshot);
        }
        if (
          !listed.pageInfo ||
          typeof listed.pageInfo.hasMore !== "boolean" ||
          (typeof listed.pageInfo.nextCursor !== "string" && listed.pageInfo.nextCursor !== null)
        ) {
          throw new StationExecutorError(
            "agent_history_pagination_invalid",
            "The host omitted an agent-history cursor; generation history is incomplete.",
          );
        }
        const nextCursor = listed.pageInfo.nextCursor;
        if (listed.pageInfo.hasMore !== Boolean(nextCursor)) {
          throw new StationExecutorError(
            "agent_history_pagination_invalid",
            "The host returned an incoherent agent-history page boundary.",
          );
        }
        if (nextCursor && seenCursors.has(nextCursor)) {
          throw new StationExecutorError(
            "agent_history_pagination_invalid",
            "The host repeated an agent-history cursor; generation history is incomplete.",
          );
        }
        if (nextCursor) seenCursors.add(nextCursor);
        cursor = nextCursor ?? undefined;
      } while (cursor);
      return [...agents.values()];
    },
    ref(id) {
      const existing = handles.get(id);
      if (existing) {
        return wrap(existing);
      }
      return wrap(api.agents.ref(id));
    },
  };
}

function sameSnapshot(left: HostedAgentSnapshot, right: HostedAgentSnapshot): boolean {
  return (
    left.id === right.id &&
    left.workspaceId === right.workspaceId &&
    left.status === right.status &&
    left.provider === right.provider &&
    left.attentionReason === right.attentionReason &&
    left.lastError === right.lastError &&
    left.workerCleanupUnconfirmed === right.workerCleanupUnconfirmed &&
    left.nativeGoalUnsettled === right.nativeGoalUnsettled &&
    sameLabels(left.labels, right.labels)
  );
}

function sameLabels(left: Record<string, string>, right: Record<string, string>): boolean {
  const leftEntries = Object.entries(left).sort(([a], [b]) => a.localeCompare(b));
  const rightEntries = Object.entries(right).sort(([a], [b]) => a.localeCompare(b));
  return (
    leftEntries.length === rightEntries.length &&
    leftEntries.every(
      ([key, value], index) =>
        key === rightEntries[index]?.[0] && value === rightEntries[index]?.[1],
    )
  );
}

export function hostRequired(api: openKalsApi | undefined): AgentHost {
  if (!api) {
    throw new StationExecutorError(
      "host_unavailable",
      "openKals agent API is not available in this plugin session",
    );
  }
  return createOpenKalsAgentHost(api);
}

function snapshotOf(agent: openKalsAgentSnapshot): HostedAgentSnapshot {
  const unavailableForReuse = agent.archivedAt != null || agent.providerUnavailable === true;
  return {
    id: agent.id,
    workspaceId: agent.workspaceId,
    cwd: agent.cwd,
    // Archived and unavailable persisted records still contribute their labels to
    // generation-floor allocation, but must never be selected for reuse.
    status: unavailableForReuse ? "closed" : mapStatus(agent.status),
    labels: agent.labels ?? {},
    ...(agent.lastError === undefined ? {} : { lastError: agent.lastError }),
    ...(agent.persistence?.metadata?.factoryNativeGoalUnsettled === true
      ? { nativeGoalUnsettled: true as const }
      : {}),
    ...(agent.persistence?.metadata?.runtimeCleanupUnconfirmed === true
      ? { workerCleanupUnconfirmed: true as const }
      : {}),
    provider: providerModelOf(agent),
    attentionReason: hasPendingPermissions(agent) ? "permission" : (agent.attentionReason ?? null),
  };
}

function hasPendingPermissions(agent: openKalsAgentSnapshot): boolean {
  // COMPAT(host-permission-snapshot): added in v0.79.1, remove after 2026-12-01
  // when the generated bridge declares the host's pendingPermissions field.
  const pendingPermissions = (agent as { pendingPermissions?: unknown }).pendingPermissions;
  return Array.isArray(pendingPermissions) && pendingPermissions.length > 0;
}

function providerModelOf(agent: openKalsAgentSnapshot): string {
  const provider = agent.provider?.trim() ?? "";
  const model = agent.model?.trim();
  return provider && model ? `${provider}/${model}` : provider;
}

function mapStatus(status: string): HostedAgentSnapshot["status"] {
  if (
    status === "initializing" ||
    status === "idle" ||
    status === "running" ||
    status === "error" ||
    status === "closed"
  ) {
    return status;
  }
  return "idle";
}
