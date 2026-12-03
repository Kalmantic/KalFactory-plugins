import { setImmediate } from "node:timers/promises";
import type { HostProviderCatalogClock } from "../templates/providers.server";

export function providerPreflightClock(): HostProviderCatalogClock & {
  advance(ms: number): Promise<void>;
  elapse(ms: number): void;
  pending(): number;
} {
  let elapsed = 0;
  let nextId = 0;
  const timers = new Map<number, { due: number; callback: () => void }>();
  return {
    now: () => elapsed,
    elapse(ms) {
      elapsed += ms;
    },
    schedule(ms, callback) {
      const id = ++nextId;
      timers.set(id, { due: elapsed + ms, callback });
      return () => {
        timers.delete(id);
      };
    },
    async advance(ms) {
      const end = elapsed + ms;
      await setImmediate();
      for (;;) {
        const next = [...timers.entries()]
          .filter(([, timer]) => timer.due <= end)
          .sort((a, b) => a[1].due - b[1].due)[0];
        if (!next) break;
        elapsed = next[1].due;
        timers.delete(next[0]);
        next[1].callback();
        await setImmediate();
      }
      elapsed = end;
      await setImmediate();
    },
    pending: () => timers.size,
  };
}
