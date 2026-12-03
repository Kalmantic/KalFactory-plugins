export function startProviderRecheck(input: {
  mode: "auto" | "prefer" | "require";
  binding: string | null;
  eligibleBindings: readonly string[];
  quotaExhausted: boolean;
  catalogComplete: boolean;
}): { ok: true } | { ok: false; message: string } {
  if (!input.catalogComplete) return { ok: true };
  if (input.mode === "require") {
    if (input.binding && input.eligibleBindings.includes(input.binding)) return { ok: true };
    return {
      ok: false,
      message: input.quotaExhausted
        ? "Provider usage limit reached."
        : "The required provider is not ready. Choose another provider, then start again.",
    };
  }
  if (input.eligibleBindings.length > 0) return { ok: true };
  return {
    ok: false,
    message: input.quotaExhausted
      ? "Provider usage limit reached."
      : "No available provider can start this Factory.",
  };
}
