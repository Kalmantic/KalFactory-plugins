import { gitErrorIsAutoFixable } from "./factory-recover.shared";
import { hideHostWorkspaceListMiss } from "./factory-workspace-bind.shared";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";

export function shouldLeaveFloorAfterArchive(): boolean {
  return false;
}

export function floorAfterArchiveCommand(
  resultSnapshot: FactorySnapshot | null,
  currentSnapshot: FactorySnapshot,
): FactorySnapshot {
  return resultSnapshot ?? currentSnapshot;
}

function hideAutoFixableGit(error: string | null): string | null {
  return gitErrorIsAutoFixable(error) ? null : error;
}

export function factoryOperationError(
  operationError: string | null,
  snapshotError: string | null,
): string | null {
  return hideAutoFixableGit(operationError) ?? hideAutoFixableGit(snapshotError);
}

/** Start Floor has no current Factory, so a previous run's snapshot error must not stay on the prompt. */
export function factoryVisibleError(input: {
  factoryId: string | null;
  operationError: string | null;
  snapshotError: string | null;
}): string | null {
  const operationError = hideHostWorkspaceListMiss(input.operationError);
  const snapshotError = hideHostWorkspaceListMiss(input.snapshotError);
  return factoryOperationError(operationError, input.factoryId ? snapshotError : null);
}
