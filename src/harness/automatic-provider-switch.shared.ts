import type { FactoryPlan } from "../contracts.shared";
import { providerSwitchCollapsesIndependentReview } from "../factory-station-controls-view.shared";
import type { ProviderModelRef } from "../ids.shared";
import { compareFactoryMakerBindings, uniqueBindings } from "./factory-pool.shared";
import {
  providerFailureLooksLikeModelCapacity,
  providerFailureLooksLikeQuota,
} from "./failure-class.shared";
import { costsNoMoreThan, modelCost } from "./model-cost.shared";

export const AUTOMATIC_PROVIDER_SWITCH_PREFIX = "factory_auto_switch";

export interface AutomaticProviderSwitchTask {
  id: string;
  status: string;
  provider: string;
  generation: number;
  independenceClass?: string;
  providerPin?: "preferred" | "required";
  resolvedBinding?: { independenceClass: string };
  lastRawText?: string;
  freshSession?: boolean;
}

export interface AutomaticProviderSwitchReceipt {
  commandId: string;
  requestDigest: string;
  resultingRevision: number;
}

export interface AutomaticProviderSwitchCheckpoint {
  revision: number;
  assembly: { failover: { automaticWithinProviderPool: boolean } };
  plan: Pick<FactoryPlan, "stations" | "resolvedAssurance">;
  tasks: AutomaticProviderSwitchTask[];
  commandIds: string[];
  providerSwitchReceipts?: AutomaticProviderSwitchReceipt[];
}

export interface AutomaticStationProviderSwitch {
  stationId: string;
  generation: number;
  fromProvider: ProviderModelRef;
  toProvider: ProviderModelRef;
  independenceClass: string;
  providerPin: "preferred" | "required";
}

/**
 * A failed station recovery left where it was: every model it could move to costs more than the
 * one it is on. Spending more is your call, so the Factory asks instead of switching.
 */
export interface AutomaticStationHeldForCost {
  stationId: string;
  generation: number;
  fromProvider: ProviderModelRef;
  /** The cheapest model the station could move to if you allow the spend. */
  pricierProvider: ProviderModelRef;
}

export interface AutomaticStationProviderPlan {
  switches: AutomaticStationProviderSwitch[];
  heldForCost: AutomaticStationHeldForCost[];
}

export function automaticProviderSwitchCommandId(input: {
  stationId: string;
  generation: number;
  fromProvider: string;
  toProvider: string;
}): string {
  return [
    AUTOMATIC_PROVIDER_SWITCH_PREFIX,
    input.stationId,
    String(input.generation),
    input.fromProvider,
    input.toProvider,
  ].join("|");
}

export function parseAutomaticProviderSwitchCommandId(commandId: string): {
  stationId: string;
  generation: number;
  fromProvider: string;
  toProvider: string;
} | null {
  if (!commandId.startsWith(`${AUTOMATIC_PROVIDER_SWITCH_PREFIX}|`)) {
    return null;
  }
  const parts = commandId.split("|");
  if (parts.length !== 5) {
    return null;
  }
  const generation = Number(parts[2]);
  if (!Number.isInteger(generation) || generation < 0) {
    return null;
  }
  return {
    stationId: parts[1]!,
    generation,
    fromProvider: parts[3]!,
    toProvider: parts[4]!,
  };
}

export function attemptedProvidersForStation(
  checkpoint: Pick<AutomaticProviderSwitchCheckpoint, "tasks" | "providerSwitchReceipts">,
  stationId: string,
): ProviderModelRef[] {
  const attempted: ProviderModelRef[] = [];
  for (const receipt of checkpoint.providerSwitchReceipts ?? []) {
    const parsed = parseAutomaticProviderSwitchCommandId(receipt.commandId);
    if (parsed?.stationId !== stationId) {
      continue;
    }
    attempted.push(parsed.fromProvider as ProviderModelRef, parsed.toProvider as ProviderModelRef);
  }
  const task = checkpoint.tasks.find((candidate) => candidate.id === stationId);
  if (task) {
    attempted.push(task.provider as ProviderModelRef);
  }
  return uniqueBindings(attempted);
}

export function exhaustedBindingsFromAutomaticSwitches(
  checkpoint: Pick<AutomaticProviderSwitchCheckpoint, "providerSwitchReceipts">,
): ProviderModelRef[] {
  const exhausted: ProviderModelRef[] = [];
  for (const receipt of checkpoint.providerSwitchReceipts ?? []) {
    const parsed = parseAutomaticProviderSwitchCommandId(receipt.commandId);
    if (parsed) {
      exhausted.push(parsed.fromProvider as ProviderModelRef);
    }
  }
  return uniqueBindings(exhausted);
}

export function stationFailedFromProvider(
  task: Pick<AutomaticProviderSwitchTask, "lastRawText">,
): boolean {
  const raw = task.lastRawText?.trim() ?? "";
  if (!raw) {
    return false;
  }
  if (
    providerFailureLooksLikeQuota(raw) ||
    providerFailureLooksLikeModelCapacity(raw) ||
    /\b(usage credits|unauthorized|login required|not supported|model is not available|no eligible provider)\b/i.test(
      raw,
    )
  ) {
    return true;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && "code" in parsed) {
      const code = (parsed as { code: unknown }).code;
      if (code === "waiting_for_provider" || code === "incomplete_handoff") {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

interface AutomaticStationProviderChoiceInput {
  currentProvider: string;
  eligible: readonly ProviderModelRef[];
  attempted?: readonly ProviderModelRef[];
  nextIndependenceClass: (binding: ProviderModelRef) => string | undefined;
  requiredIndependenceClass?: string;
  resolvedAssurance?: string;
  counterpartClasses?: readonly (string | undefined)[];
}

/**
 * The model recovery moves a station to, and the cheapest pricier model it refused.
 *
 * A candidate keeps the station's independence (and its class, under a required pin) and costs
 * no more than the model the station is on; the Factory's provider order and the host's model
 * order rank the rest. A candidate that costs more is never chosen: the cheapest one is returned
 * so you can be asked about it.
 */
function rankAutomaticStationProviders(input: AutomaticStationProviderChoiceInput): {
  next: ProviderModelRef | null;
  pricier: ProviderModelRef | null;
} {
  const skip = new Set<string>([input.currentProvider, ...(input.attempted ?? [])]);
  const candidates = input.eligible.filter((binding) => {
    if (skip.has(binding)) {
      return false;
    }
    const nextIndependenceClass = input.nextIndependenceClass(binding);
    if (!nextIndependenceClass) {
      return false;
    }
    if (
      input.requiredIndependenceClass &&
      nextIndependenceClass !== input.requiredIndependenceClass
    ) {
      return false;
    }
    const independence = providerSwitchCollapsesIndependentReview({
      resolvedAssurance: input.resolvedAssurance,
      currentProvider: input.currentProvider,
      nextProvider: binding,
      nextIndependenceClass,
      counterpartClasses: input.counterpartClasses ?? [],
    });
    return independence === "ok";
  });
  const current = modelCost(input.currentProvider as ProviderModelRef);
  const affordable = candidates
    .filter((binding) => costsNoMoreThan(modelCost(binding), current))
    .sort(compareFactoryMakerBindings);
  const pricier = candidates
    .filter((binding) => !costsNoMoreThan(modelCost(binding), current))
    .sort(
      (left, right) =>
        modelCost(left).tier - modelCost(right).tier ||
        (modelCost(left).estimate ?? Number.POSITIVE_INFINITY) -
          (modelCost(right).estimate ?? Number.POSITIVE_INFINITY) ||
        compareFactoryMakerBindings(left, right),
    );
  return { next: affordable[0] ?? null, pricier: pricier[0] ?? null };
}

export function chooseAutomaticStationProvider(
  input: AutomaticStationProviderChoiceInput,
): ProviderModelRef | null {
  return rankAutomaticStationProviders(input).next;
}

interface AutomaticStationProviderPlanInput {
  checkpoint: AutomaticProviderSwitchCheckpoint;
  eligible: readonly ProviderModelRef[];
  independenceClassFor: (binding: ProviderModelRef) => string | undefined;
  factoryStatus?: string;
}

export function planAutomaticStationProviders(
  input: AutomaticStationProviderPlanInput,
): AutomaticStationProviderSwitch[] {
  return planAutomaticStationProviderRecovery(input).switches;
}

export function planAutomaticStationProviderRecovery(
  input: AutomaticStationProviderPlanInput,
): AutomaticStationProviderPlan {
  const switches: AutomaticStationProviderSwitch[] = [];
  const heldForCost: AutomaticStationHeldForCost[] = [];
  if (!input.checkpoint.assembly.failover.automaticWithinProviderPool) {
    return { switches, heldForCost };
  }
  for (const task of input.checkpoint.tasks) {
    const providerFailure =
      stationFailedFromProvider(task) || input.factoryStatus === "waiting_for_provider";
    if (task.status !== "failed" || !providerFailure) {
      continue;
    }
    const station = input.checkpoint.plan.stations.find(
      (candidate) => candidate.stationId === task.id,
    );
    if (!station) {
      continue;
    }
    const counterparts = station.reviewsOutput
      ? input.checkpoint.plan.stations.filter(
          (candidate) => candidate.role === station.reviewsOutput,
        )
      : input.checkpoint.plan.stations.filter(
          (candidate) => candidate.reviewsOutput === station.role,
        );
    const providerPin = task.providerPin ?? station.providerPin ?? "preferred";
    // A user pin names the exact model. Medic releases its own historical pins
    // before this planner runs; automatic recovery cannot move the user's pin.
    if (providerPin === "required") continue;
    const { next, pricier } = rankAutomaticStationProviders({
      currentProvider: task.provider,
      eligible: input.eligible,
      attempted: attemptedProvidersForStation(input.checkpoint, task.id),
      nextIndependenceClass: input.independenceClassFor,
      resolvedAssurance: input.checkpoint.plan.resolvedAssurance,
      counterpartClasses: counterparts.map((counterpart) => {
        const counterpartTask = input.checkpoint.tasks.find(
          (candidate) => candidate.id === counterpart.stationId,
        );
        return (
          counterpartTask?.resolvedBinding?.independenceClass ??
          counterpartTask?.independenceClass ??
          counterpart.independenceClass
        );
      }),
    });
    if (!next && pricier) {
      heldForCost.push({
        stationId: task.id,
        generation: task.generation,
        fromProvider: task.provider as ProviderModelRef,
        pricierProvider: pricier,
      });
      continue;
    }
    const independenceClass = next ? input.independenceClassFor(next) : undefined;
    if (!next || !independenceClass) {
      continue;
    }
    switches.push({
      stationId: task.id,
      generation: task.generation,
      fromProvider: task.provider as ProviderModelRef,
      toProvider: next,
      independenceClass,
      providerPin,
    });
  }
  return { switches, heldForCost };
}

export function withAutomaticStationProviders<T extends AutomaticProviderSwitchCheckpoint>(
  checkpoint: T,
  switches: readonly AutomaticStationProviderSwitch[],
): T {
  if (switches.length === 0) {
    return checkpoint;
  }
  const byStation = new Map(switches.map((item) => [item.stationId, item]));
  return {
    ...checkpoint,
    tasks: checkpoint.tasks.map((task) => {
      const next = byStation.get(task.id);
      if (!next) {
        return task;
      }
      return {
        ...task,
        provider: next.toProvider,
        independenceClass: next.independenceClass,
        providerPin: next.providerPin,
        resolvedBinding: undefined,
        freshSession: true,
      };
    }),
  };
}
