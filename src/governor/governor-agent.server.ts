import { executionLimits } from "../execution-limits.shared";
import type { PendingDispatchLease } from "../execution/pending-dispatch.server";
import { FactoryPlanSchema, type FactoryAssemblyV1, type FactoryPlan } from "../contracts.shared";
import type { AgentHost, HostedAgent } from "../execution/agent-host.shared";
import { uniqueBindings } from "../harness/factory-pool.shared";
import { capabilityFor } from "../harness/failover.server";
import { classifyProviderFailure } from "../harness/failure-class.shared";
import { walkLiveBindings } from "../harness/live-provider-walk.server";
import type { ProviderCapability } from "../harness/provider-capabilities.server";
import type { ProviderHealthTracker } from "../harness/provider-health.server";
import type { ProviderModelRef } from "../ids.shared";
import { authorizeAcceptedPlan } from "../policy/factory-policy.shared";
import { parseStationResult } from "../policy/structured-result.shared";
import type { FactoryPack } from "../packs/pack.shared";
import { configuredGovernorGoal } from "../templates/role-prompts.shared";
import { FACTORY_LABEL_FACTORY_ID, FACTORY_LABEL_ROLE } from "../recovery/ledger-state.shared";
import { proposeRecovery } from "./adaptive-governor.server";
import {
  authorizeRecovery,
  GovernorDecisionV1Schema,
  type GovernorDecisionV1,
} from "./governor-decision.shared";

export async function emitGovernorPlan(input: {
  host: AgentHost;
  lease?: PendingDispatchLease;
  factoryId: string;
  cwd: string;
  workspaceId?: string;
  assembly: FactoryAssemblyV1;
  pack: FactoryPack;
  goal: string;
  formed: FactoryPlan;
  timeoutMs?: number;
  modeId?: string;
  modeIdFor?: (binding: ProviderModelRef) => string | undefined;
  pool?: ProviderModelRef[];
  health?: ProviderHealthTracker;
  capabilities?: ProviderCapability[];
  maxProviderAttempts?: number;
  /** A sealed run contract owns the graph, so the Governor only holds the seat. */
  sealed?: boolean;
}): Promise<{ agentId?: string; plan: FactoryPlan; binding?: ProviderModelRef }> {
  const preferred =
    input.assembly.governorProvider === "auto"
      ? input.assembly.defaultMakerProvider
      : input.assembly.governorProvider;
  const pool =
    input.assembly.governorProvider === "auto"
      ? uniqueBindings([preferred, ...(input.pool ?? input.assembly.providerPool)])
      : [preferred];
  const maxAttempts =
    input.maxProviderAttempts ?? input.assembly.failover.maxProviderAttemptsPerStation;
  const emitted = await walkLiveBindings({
    preferred,
    pool,
    health: input.health,
    capabilities: input.capabilities ?? [],
    maxAttempts,
    signal: input.lease?.signal,
    attempt: async (binding) => {
      input.lease?.assertActive();
      const capability = input.capabilities ? capabilityFor(binding, input.capabilities) : null;
      let governor: HostedAgent;
      try {
        input.lease?.assertActive();
        governor = await input.host.create({
          provider: binding,
          cwd: input.cwd,
          workspaceId: input.workspaceId,
          title: "Governor",
          ...(binding.startsWith("pi/")
            ? {
                systemPrompt: [
                  `Factory goal: ${input.goal}`,
                  `Governor goal: ${configuredGovernorGoal(input.formed.rolePromptSnapshot)}`,
                  "This context belongs only to this Factory Governor session. Factory owns turn scheduling, cancellation, retry, acceptance and receipts. Return the requested decision and stop; never auto-continue or write a shared goal file.",
                ].join("\n\n"),
              }
            : {}),
          labels: {
            [FACTORY_LABEL_FACTORY_ID]: input.factoryId,
            [FACTORY_LABEL_ROLE]: "governor",
          },
          openkalsTools: "none",
          autoArchive: false,
          modeId:
            input.modeIdFor?.(binding) ?? input.modeId ?? input.assembly.authority.governorModeId,
          outputSchema: { type: "object" },
        });
        await input.lease?.registerGovernor(governor);
        input.lease?.assertActive();
      } catch (error) {
        input.lease?.assertActive();
        recordGovernorFailure(input, binding, capability?.independenceClass, error, "launch");
        input.lease?.assertActive();
        return "continue";
      }
      try {
        input.lease?.assertActive();
        if (input.sealed) {
          // The sealed contract owns the station graph. The Governor keeps the
          // seat for the run, but it cannot rewrite the approved stations.
          await governor.send(
            [
              "You are the Factory Governor.",
              `Factory goal: ${input.goal}`,
              `Governor goal: ${configuredGovernorGoal(input.formed.rolePromptSnapshot)}`,
              "The approved station graph is sealed by the run contract. Never propose a different graph and never add stations.",
              "Stations ask you, not the human, when they need another role's output or a plan correction.",
              "Reply with a short acknowledgement and stop.",
              JSON.stringify(input.formed),
            ].join("\n\n"),
            { messageId: `factory:${input.factoryId}:governor:seal` },
          );
          input.lease?.assertActive();
          const turn = await governor.waitForFinish(Math.min(input.timeoutMs ?? 60_000, 20_000));
          input.lease?.assertActive();
          if (turn.status === "idle") {
            input.health?.observeSuccess(binding, capability?.independenceClass ?? "unknown");
          }
          return { agentId: governor.id, plan: input.formed, binding };
        }
        await governor.send(
          [
            "You are the Factory Governor.",
            `Factory goal: ${input.goal}`,
            `Governor goal: ${configuredGovernorGoal(input.formed.rolePromptSnapshot)}`,
            "Stations ask you, not the human, when they need another role's output or a plan correction.",
            "Emit one JSON object that is the authorized Factory plan.",
            "Do not skip pack roles or independent review gates. Do not check your own product writing.",
            "Keep the formed station ids and pack roles. Do not add stations. Prototype is an Agent Squad stage after design, not a new seat.",
            "The product must be usable software a stranger can operate, not a decorative shell.",
            "Reply with a single JSON object matching the FactoryPlan schema. No markdown fences.",
            JSON.stringify(input.formed),
          ].join("\n\n"),
          { messageId: `factory:${input.factoryId}:governor:plan` },
        );
        input.lease?.assertActive();
        const turn = await governor.waitForFinish(input.timeoutMs ?? 60_000);
        input.lease?.assertActive();
        if (turn.status === "idle" && turn.lastMessage) {
          try {
            const parsed = parseStationResult(turn.lastMessage, FactoryPlanSchema);
            const authorized = authorizeAcceptedPlan({
              pack: input.pack,
              assembly: input.assembly,
              plan: parsed,
              architecture: null,
            });
            if (authorized.ok) {
              const trustedStations = new Map(
                input.formed.stations.map((station) => [station.stationId, station]),
              );
              const preservesStationIdentity =
                parsed.stations.length === input.formed.stations.length &&
                parsed.stations.every((station) => {
                  const trusted = trustedStations.get(station.stationId);
                  return (
                    trusted &&
                    trusted.role === station.role &&
                    trusted.sourceRole === station.sourceRole
                  );
                });
              if (input.formed.rolePromptSnapshot && !preservesStationIdentity) {
                return { agentId: governor.id, plan: input.formed, binding };
              }
              input.health?.observeSuccess(binding, capability?.independenceClass ?? "unknown");
              const trustedInstructions = new Map(
                input.formed.stations.map((station) => [station.stationId, station.instructions]),
              );
              const plan = input.formed.rolePromptSnapshot
                ? {
                    ...parsed,
                    rolePromptSnapshot: input.formed.rolePromptSnapshot,
                    stations: parsed.stations.map((station) => ({
                      ...station,
                      instructions: trustedInstructions.get(station.stationId),
                    })),
                  }
                : parsed;
              // Model output cannot substitute an approved publication source.
              delete plan.gamePlanSource;
              if (input.formed.gamePlanSource) plan.gamePlanSource = input.formed.gamePlanSource;
              return { agentId: governor.id, plan, binding };
            }
          } catch {
            // Policy keeps the formed plan when the Governor emits an illegal graph.
          }
          return { agentId: governor.id, plan: input.formed, binding };
        }
        recordGovernorFailure(
          input,
          binding,
          capability?.independenceClass,
          turn.error ?? turn.status,
          "turn",
          turn.status,
        );
        await (input.lease ? input.lease.cancelGovernor(governor) : governor.cancel());
        input.lease?.assertActive();
        return "continue";
      } catch (error) {
        input.lease?.assertActive();
        recordGovernorFailure(input, binding, capability?.independenceClass, error, "turn");
        await (input.lease ? input.lease.cancelGovernor(governor) : governor.cancel());
        input.lease?.assertActive();
        return "continue";
      }
    },
  });
  input.lease?.assertActive();
  return emitted ?? { plan: input.formed };
}

/**
 * The bindings an advisory recovery Governor may walk: the models the run's
 * stations already use. Recovery has a local fallback policy, so a run on
 * Pi never spends Claude Opus or Codex because the Pi Governor missed.
 */
export function governorRecoveryPool(
  plan: Pick<FactoryPlan, "stations">,
  fallback: readonly ProviderModelRef[],
): ProviderModelRef[] {
  const used = uniqueBindings(plan.stations.map((station) => station.provider));
  return used.length > 0 ? used : [...fallback];
}

export async function emitGovernorRecovery(input: {
  host: AgentHost;
  factoryId: string;
  cwd: string;
  workspaceId?: string;
  assembly: FactoryAssemblyV1;
  pack: FactoryPack;
  goal: string;
  plan: FactoryPlan;
  timeoutMs?: number;
  modeId?: string;
  modeIdFor?: (binding: ProviderModelRef) => string | undefined;
  pool?: ProviderModelRef[];
  health?: ProviderHealthTracker;
  capabilities?: ProviderCapability[];
  maxProviderAttempts?: number;
  reason?: "review_exhausted" | "waiting_for_provider";
  lastNamedMiss?: string;
  lookFailed?: boolean;
  stallCycles?: number;
  authorRole?: string;
  remainingEligibleCount?: number;
}): Promise<GovernorDecisionV1> {
  const preferred =
    input.assembly.governorProvider === "auto"
      ? input.assembly.defaultMakerProvider
      : input.assembly.governorProvider;
  const pool =
    input.assembly.governorProvider === "auto"
      ? uniqueBindings([preferred, ...(input.pool ?? input.assembly.providerPool)])
      : [preferred];
  const maxAttempts =
    input.maxProviderAttempts ?? input.assembly.failover.maxProviderAttemptsPerStation;
  const timeoutMs = input.timeoutMs ?? 20_000;
  const fallback = (): GovernorDecisionV1 => {
    const recovered = proposeRecovery({
      pack: input.pack,
      assembly: input.assembly,
      goal: input.goal,
      plan: input.plan,
      stallCycles: input.stallCycles ?? 0,
      reason: input.reason,
      lastNamedMiss: input.lastNamedMiss,
      lookFailed: input.lookFailed,
      authorRole: input.authorRole,
      remainingEligibleCount: input.remainingEligibleCount,
    });
    const { plan: _plan, ...decision } = recovered;
    return decision;
  };
  const emitted = await walkLiveBindings({
    preferred,
    pool,
    health: input.health,
    capabilities: input.capabilities ?? [],
    maxAttempts,
    attempt: async (binding) => {
      const capability = input.capabilities ? capabilityFor(binding, input.capabilities) : null;
      let governor: HostedAgent;
      try {
        governor = await input.host.create({
          provider: binding,
          cwd: input.cwd,
          workspaceId: input.workspaceId,
          title: "Governor recovery",
          labels: {
            [FACTORY_LABEL_FACTORY_ID]: input.factoryId,
            [FACTORY_LABEL_ROLE]: "governor",
          },
          openkalsTools: "none",
          autoArchive: false,
          modeId:
            input.modeIdFor?.(binding) ?? input.modeId ?? input.assembly.authority.governorModeId,
          outputSchema: { type: "object" },
        });
      } catch (error) {
        recordGovernorFailure(input, binding, capability?.independenceClass, error, "launch");
        return "continue";
      }
      try {
        await governor.send(
          [
            "You are the Factory Governor. A station stalled. Propose one recovery decision.",
            `Factory goal: ${input.goal}`,
            `Governor goal: ${configuredGovernorGoal(input.plan.rolePromptSnapshot)}`,
            "Reply with a single JSON object matching GovernorDecisionV1. No markdown fences.",
            JSON.stringify({
              action: ["complete", "continue", "ask_user", "stop"],
              continueAs: ["repair", "evidence", "accept_gap", "replace_checker", "wait_provider"],
              why: "string",
              remainingBudget: {
                repairsLeft:
                  executionLimits(input.assembly).maxGenerationsPerRole === null
                    ? null
                    : executionLimits(input.assembly).maxGenerationsPerRole! - 1,
              },
              lastNamedMiss: input.lastNamedMiss ?? null,
              reason: input.reason ?? "waiting_for_provider",
              goal: input.goal,
            }),
          ].join("\n\n"),
          { messageId: `factory:${input.factoryId}:governor:recovery` },
        );
        const turn = await withTimeout(governor.waitForFinish(timeoutMs), timeoutMs);
        if (turn.status === "idle" && turn.lastMessage) {
          try {
            const parsed = parseStationResult(turn.lastMessage, GovernorDecisionV1Schema);
            const allowed = authorizeRecovery({
              decision: parsed,
              hostUnavailable: input.reason === "waiting_for_provider",
              lookFailed: input.lookFailed,
            });
            if (allowed.ok) {
              input.health?.observeSuccess(binding, capability?.independenceClass ?? "unknown");
              return parsed;
            }
          } catch {
            // Illegal JSON falls back to the local recovery policy.
          }
          await governor.cancel();
          return fallback();
        }
        recordGovernorFailure(
          input,
          binding,
          capability?.independenceClass,
          turn.error ?? turn.status,
          "turn",
          turn.status,
        );
        await governor.cancel();
        return "continue";
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        recordGovernorFailure(input, binding, capability?.independenceClass, error, "turn");
        await governor.cancel();
        if (message === "timeout") {
          return fallback();
        }
        return "continue";
      }
    },
  });
  return emitted ?? fallback();
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), ms);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

function recordGovernorFailure(
  input: {
    health?: ProviderHealthTracker;
  },
  binding: ProviderModelRef,
  independenceClass: string | undefined,
  error: unknown,
  source: "launch" | "turn",
  status = "error",
): void {
  if (!input.health) {
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  input.health.observeFailure({
    binding,
    independenceClass: independenceClass ?? "unknown",
    category: classifyProviderFailure({ status, error: message, source }),
    source,
    evidenceRef: message,
  });
}
