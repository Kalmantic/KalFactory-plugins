/** Backoff per Factory, with at most one pending or running attempt per key. */
export interface AutomaticRetry {
  schedule(key: string): void;
  /** Forgets a key's tries once it recovered, so a later failure gets the full schedule. */
  reset(key: string): void;
  cancelAll(): void;
}

export function createAutomaticRetry(input: {
  delaysMs: readonly number[];
  /** Keep polling at the final interval; the caller rechecks status, Stop and budgets. */
  repeatLastDelay?: boolean;
  /** "again" keeps the schedule going (the try failed); "done" ends it. */
  attempt: (key: string, tries: number) => Promise<"done" | "again">;
}): AutomaticRetry {
  const state = new Map<
    string,
    {
      tries: number;
      timer: ReturnType<typeof setTimeout> | null;
      running: boolean;
      resetAfterRun: boolean;
    }
  >();
  let cancelled = false;
  function schedule(key: string): void {
    const entry = state.get(key) ?? { tries: 0, timer: null, running: false, resetAfterRun: false };
    if (
      cancelled ||
      entry.timer ||
      entry.running ||
      input.delaysMs.length === 0 ||
      (!input.repeatLastDelay && entry.tries >= input.delaysMs.length)
    )
      return;
    entry.timer = setTimeout(
      () => {
        entry.timer = null;
        entry.tries += 1;
        entry.running = true;
        void input
          .attempt(key, entry.tries)
          .catch(() => "again" as const)
          .then((outcome) => {
            entry.running = false;
            if (entry.resetAfterRun) state.delete(key);
            else if (outcome === "again") schedule(key);
            return undefined;
          });
      },
      input.delaysMs[Math.min(entry.tries, input.delaysMs.length - 1)]!,
    );
    (entry.timer as { unref?: () => void }).unref?.();
    state.set(key, entry);
  }
  return {
    schedule,
    reset(key) {
      const entry = state.get(key);
      // Keep the running entry visible so a poll cannot start a second recovery.
      if (entry?.running) entry.resetAfterRun = true;
      else if (entry && !entry.timer) state.delete(key);
    },
    cancelAll() {
      cancelled = true;
      for (const entry of state.values()) if (entry.timer) clearTimeout(entry.timer);
      state.clear();
    },
  };
}
