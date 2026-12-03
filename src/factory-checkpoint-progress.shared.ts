/** Retrying this Factory needs a matching engine checkpoint. These failures cannot resume it. */

export const UNREADABLE_CHECKPOINT_MESSAGE =
  "Saved Factory progress is unreadable. This run was preserved; start a new Factory to continue.";

export const MISMATCHED_CHECKPOINT_MESSAGE =
  "Saved Factory progress does not match this Factory. This run was preserved; start a new Factory to continue.";

export const INCOMPATIBLE_CHECKPOINT_MESSAGE =
  "Saved Factory progress uses an unsupported engine version. This run was preserved; start a new Factory to continue.";

export function checkpointProgressRequiresNewFactory(input: {
  code?: string | null;
  message?: string | null;
}): boolean {
  if (
    input.code === "checkpoint_unreadable" ||
    input.code === "checkpoint_mismatch" ||
    input.code === "checkpoint_incompatible"
  ) {
    return true;
  }
  return (
    input.message === UNREADABLE_CHECKPOINT_MESSAGE ||
    input.message === MISMATCHED_CHECKPOINT_MESSAGE ||
    input.message === INCOMPATIBLE_CHECKPOINT_MESSAGE
  );
}
