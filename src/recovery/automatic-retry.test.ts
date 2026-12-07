import { afterEach, describe, expect, test, vi } from "vitest";
import { createAutomaticRetry } from "./automatic-retry.shared";
import { providerExhaustion, sanitizeProviderFailure } from "../harness/failure-class.shared";
import { waitingForProviderDecision } from "../governor/decisions.shared";

afterEach(() => vi.useRealTimers());

describe("a run waiting for a provider retries by itself", () => {
  test("tries after each wait in turn, then leaves it to the user", async () => {
    vi.useFakeTimers();
    const tries: number[] = [];
    const retry = createAutomaticRetry({
      delaysMs: [1_000, 5_000],
      attempt: async (_key, n) => {
        tries.push(n);
        return "again";
      },
    });
    retry.schedule("factory_a");
    retry.schedule("factory_a"); // a pending schedule is not doubled
    await vi.advanceTimersByTimeAsync(999);
    expect(tries).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(tries).toEqual([1]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(tries).toEqual([1, 2]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tries).toEqual([1, 2]);
  });

  test("a key that recovered gets the full schedule the next time it fails", async () => {
    vi.useFakeTimers();
    const tries: number[] = [];
    const retry = createAutomaticRetry({
      delaysMs: [1_000],
      attempt: async (_key, n) => {
        tries.push(n);
        return "done";
      },
    });
    retry.schedule("factory_a");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(tries).toEqual([1]);
    retry.schedule("factory_a"); // its one try is spent
    await vi.advanceTimersByTimeAsync(5_000);
    expect(tries).toEqual([1]);
    retry.reset("factory_a");
    retry.schedule("factory_a");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(tries).toEqual([1, 1]);
  });

  test("a try that went through ends the schedule; the next wait starts it again", async () => {
    vi.useFakeTimers();
    const tries: number[] = [];
    const retry = createAutomaticRetry({
      delaysMs: [1_000, 5_000, 15_000],
      attempt: async (_key, n) => {
        tries.push(n);
        return "done";
      },
    });
    retry.schedule("factory_a");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(tries).toEqual([1]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tries).toEqual([1]);
    retry.schedule("factory_a");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(tries).toEqual([1, 2]);
  });

  test("shutdown cancels every pending try", async () => {
    vi.useFakeTimers();
    const attempt = vi.fn(async () => "again" as const);
    const retry = createAutomaticRetry({ delaysMs: [1_000], attempt });
    retry.schedule("factory_a");
    retry.cancelAll();
    retry.schedule("factory_b");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(attempt).not.toHaveBeenCalled();
  });
});

describe("a station the runner stopped is not a provider outage", () => {
  test("its own deadline and the stall watch remain station-owned failures", () => {
    for (const error of ["station timeout", "station stalled: no output for 12 min"]) {
      expect(sanitizeProviderFailure({ category: "timeout", error }).category).toBe("stalled");
    }
    expect(
      sanitizeProviderFailure({ category: "timeout", error: "request timeout" }).category,
    ).toBe("service");
  });

  test("the Floor distinguishes a recorded station deadline from silence", () => {
    const failure = sanitizeProviderFailure({ category: "timeout", error: "station timeout" });
    const exhaustion = providerExhaustion([{ binding: "claude/claude-haiku-4-5", ...failure }]);
    expect(exhaustion.stationLimit).toBe("deadline");
    const decision = waitingForProviderDecision(JSON.parse(JSON.stringify(exhaustion)));
    expect(decision.question).toBe("The station reached its time limit.");
    expect(decision.whyNow).not.toContain("no output");
    expect(decision.whyNow).not.toContain("provider");
  });

  test("older station failures do not invent evidence of silence", () => {
    const decision = waitingForProviderDecision({
      category: "stalled",
      detail: "old failure",
      retryAt: null,
      retryHint: null,
      attempts: [],
    });
    expect(decision.question).toBe("The station did not finish.");
    expect(decision.whyNow).toContain("not recorded");
    expect(decision.whyNow).not.toContain("gave no output");
  });

  test("the Floor says the station stopped making progress", () => {
    const decision = waitingForProviderDecision({
      category: "stalled",
      stationLimit: "no_activity",
      detail: "",
      retryAt: null,
      retryHint: null,
      attempts: [],
    });
    expect(decision.question).toBe("A station stopped making progress.");
    expect(decision.options.map((option) => option.id)).toEqual(["retry", "stop"]);
  });
});

test("a schedule asked for while a try is running does not add a try", async () => {
  vi.useFakeTimers();
  let release!: () => void;
  const tries: number[] = [];
  const retry = createAutomaticRetry({
    delaysMs: [1_000, 5_000, 15_000],
    attempt: async (_key, n) => {
      tries.push(n);
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return "done";
    },
  });
  retry.schedule("factory_a");
  await vi.advanceTimersByTimeAsync(1_000);
  retry.schedule("factory_a"); // e.g. the Floor reads the run mid-try
  release();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(tries).toEqual([1]);
});

test("a successful in-flight recovery resets its next recovery budget", async () => {
  vi.useFakeTimers();
  const tries: number[] = [];
  const retry = createAutomaticRetry({
    delaysMs: [1_000],
    attempt: async (key, n) => {
      tries.push(n);
      retry.reset(key);
      return "done";
    },
  });
  retry.schedule("factory_recovered");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(tries).toEqual([1]);
  retry.schedule("factory_recovered");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(tries).toEqual([1, 1]);
});

test("an in-flight reset neither overlaps recovery nor rearms a stale attempt", async () => {
  vi.useFakeTimers();
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tries: number[] = [];
  const retry = createAutomaticRetry({
    delaysMs: [1_000, 5_000],
    attempt: async (key, n) => {
      tries.push(n);
      retry.reset(key);
      if (tries.length === 1) await released;
      return "again";
    },
  });
  retry.schedule("factory_recovered");
  await vi.advanceTimersByTimeAsync(1_000);
  retry.schedule("factory_recovered");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(tries).toEqual([1]);
  release();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(tries).toEqual([1]);
  retry.schedule("factory_recovered");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(tries).toEqual([1, 1]);
  retry.cancelAll();
});

test("unlimited recovery repeats the final backoff without doubling work and stops on shutdown", async () => {
  vi.useFakeTimers();
  const tries: number[] = [];
  const retry = createAutomaticRetry({
    delaysMs: [1_000, 5_000],
    repeatLastDelay: true,
    attempt: async (_key, n) => {
      tries.push(n);
      return "again";
    },
  });
  retry.schedule("factory_a");
  retry.schedule("factory_a");
  await vi.advanceTimersByTimeAsync(21_000);
  expect(tries).toEqual([1, 2, 3, 4, 5]);
  retry.cancelAll();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(tries).toEqual([1, 2, 3, 4, 5]);
});
