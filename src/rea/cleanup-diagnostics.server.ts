export type ReaCleanupStage =
  | "acquisition"
  | "original_close"
  | "transport"
  | "post_runtime"
  | "post_snapshot"
  | "post_native"
  | "artifacts"
  | "final_proof"
  | "snapshot_join"
  | "runner_dispose"
  | "bridge_join"
  | "file_ops_drain"
  | "store_join"
  | "scope_completion"
  | "scope_dispose"
  | "result_projection"
  | "terminal_publish"
  | "final_store_join";

export interface ReaCleanupFailure {
  readonly scope: "runner" | "job" | "service";
  readonly stage: ReaCleanupStage;
  readonly deadlineExpired: boolean;
  readonly pendingIO: boolean;
  readonly uncertain: boolean;
}

export type ReaCleanupReporter = (failure: Readonly<ReaCleanupFailure>) => void;

/** Diagnostics cannot replace ownership or turn a failed cleanup into success. */
export function reportReaCleanupFailure(
  report: ReaCleanupReporter | undefined,
  facts: () => ReaCleanupFailure,
): void {
  try {
    report?.(Object.freeze(facts()));
  } catch {
    // Logging and fact collection must not change the original cleanup outcome.
  }
}
