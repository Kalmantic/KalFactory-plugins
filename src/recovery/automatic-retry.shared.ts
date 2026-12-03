/**
 * Self-retry for a run that stopped to wait for a provider: a few tries, each after a longer
 * wait, then it leaves the run for the user's Retry. One schedule per key (a Factory id); a
 * schedule already pending is not doubled. A try reports whether to keep the schedule going.
 */
export interface AutomaticRetry {
  schedule(key: string): void;
  /** Forgets a key's tries once it recovered, so a later failure gets the full schedule. */
  reset(key: string): void;
  cancelAll(): void;
}

export function createAutomaticRetry(input: {
  delaysMs: readonly number[];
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
    if (cancelled || entry.timer || entry.running || entry.tries >= input.delaysMs.length) return;
    entry.timer = setTimeout(() => {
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
    }, input.delaysMs[entry.tries]!);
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
