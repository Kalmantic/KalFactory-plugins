import { executionLimits } from "./execution-limits.shared";
import { createHash } from "node:crypto";
import type { FactoryAssemblyV1 } from "./contracts.shared";
import { MEDIC_COMMAND_PREFIX, type NativeCheckpoint } from "./engine/native-engine.server";
import type { FactoryStationControlCommand } from "./factory-station-control.shared";
import { parseAutomaticProviderSwitchCommandId } from "./harness/automatic-provider-switch.shared";
import type { ProviderModelRef } from "./ids.shared";

type SwitchProviderCommand = Extract<FactoryStationControlCommand, { kind: "switch_provider" }>;
type SwitchReceipt = NonNullable<NativeCheckpoint["providerSwitchReceipts"]>[number];

export function providerSwitchDigest(command: SwitchProviderCommand): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        stationId: command.stationId,
        expectedGeneration: command.expectedGeneration,
        expectedActivityRevision: command.expectedActivityRevision,
        provider: command.provider,
      }),
    )
    .digest("hex");
}

/** Receipts of station switches someone asked for: yours or Factory Medic's, not the Factory's own. */
export function stationSwitchReceipts(checkpoint: NativeCheckpoint): SwitchReceipt[] {
  const commandIds = new Set(checkpoint.commandIds);
  return (checkpoint.providerSwitchReceipts ?? []).filter(
    (receipt) =>
      commandIds.has(receipt.commandId) &&
      receipt.resultingRevision > 0 &&
      receipt.resultingRevision <= checkpoint.revision &&
      parseAutomaticProviderSwitchCommandId(receipt.commandId) === null,
  );
}

/** Whether a switch receipt is for this station: its digest names the station. */
export function receiptSwitchedStation(
  checkpoint: NativeCheckpoint,
  approvedAssembly: FactoryAssemblyV1,
  stationId: string,
): ((receipt: SwitchReceipt) => boolean) | null {
  const task = checkpoint.tasks.find((candidate) => candidate.id === stationId);
  const station = checkpoint.plan.stations.find((candidate) => candidate.stationId === stationId);
  if (!task || !station) return null;
  const providers = new Set<string>([
    task.provider,
    station.provider,
    approvedAssembly.defaultMakerProvider,
    approvedAssembly.documentationProvider,
    ...approvedAssembly.providerPool,
  ]);
  if (task.resolvedBinding) {
    providers.add(task.resolvedBinding.provider);
  }
  if (approvedAssembly.governorProvider !== "auto") {
    providers.add(approvedAssembly.governorProvider);
  }
  const generations = new Set<number>([task.generation]);
  const historicalLimit = Math.min(
    task.generation,
    executionLimits(approvedAssembly).maxGenerationsPerRole ?? task.generation,
  );
  for (let generation = 0; generation <= historicalLimit; generation += 1) {
    generations.add(generation);
  }
  for (const receipt of checkpoint.providerSwitchReceipts ?? []) {
    const parsed = parseAutomaticProviderSwitchCommandId(receipt.commandId);
    if (parsed?.stationId !== stationId) continue;
    generations.add(parsed.generation);
    providers.add(parsed.fromProvider);
    providers.add(parsed.toProvider);
  }
  return (receipt) =>
    [...generations].some((expectedGeneration) =>
      [...providers].some(
        (provider) =>
          providerSwitchDigest({
            id: receipt.commandId,
            kind: "switch_provider",
            stationId,
            expectedGeneration,
            expectedActivityRevision: receipt.resultingRevision - 1,
            provider: provider as ProviderModelRef,
          }) === receipt.requestDigest,
      ),
    );
}

/** The station's latest switch that you or Factory Medic asked for, or undefined. */
export function latestStationSwitch(
  checkpoint: NativeCheckpoint,
  approvedAssembly: FactoryAssemblyV1,
  stationId: string,
): SwitchReceipt | undefined {
  const switchedStation = receiptSwitchedStation(checkpoint, approvedAssembly, stationId);
  return switchedStation
    ? stationSwitchReceipts(checkpoint).filter(switchedStation).at(-1)
    : undefined;
}

/**
 * Stations whose provider you chose last. Your choice may leave the class the approved plan
 * pinned the station to; the Factory's own switches and Medic's never do.
 */
export function stationsYouSwitched(
  checkpoint: NativeCheckpoint,
  approvedAssembly: FactoryAssemblyV1,
): Set<string> {
  const switched = new Set<string>();
  for (const task of checkpoint.tasks) {
    const latest = latestStationSwitch(checkpoint, approvedAssembly, task.id);
    if (latest && !latest.commandId.startsWith(MEDIC_COMMAND_PREFIX)) switched.add(task.id);
  }
  return switched;
}
