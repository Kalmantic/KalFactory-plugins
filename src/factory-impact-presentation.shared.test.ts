import { describe, expect, test } from "vitest";
import type { FactoryImpactResult } from "./factory-impact.shared";
import {
  factoryImpactMetrics,
  factoryImpactAudienceCopy,
  factoryImpactShare,
  factoryImpactSources,
  FACTORY_IMPACT_SCOPE_LABEL,
  formatFactoryImpactCount,
} from "./factory-impact-presentation.shared";

function observations(): FactoryImpactResult {
  return {
    schemaVersion: 1,
    observedAt: "2026-10-12T12:00:00.000Z",
    window: { basis: "run_started", days: 30, startAt: "2026-09-12T12:00:00.000Z" },
    current: {
      coverage: "complete",
      savedFactories: 17,
      occupyingSlots: 3,
      needsAttention: 5,
      providerWaits: 2,
      delivered: 9,
      unreadableFacts: 0,
    },
    reviews: {
      coverage: "complete",
      eligibleRuns: 7,
      reportedRuns: 6,
      acceptedGates: 11,
      firstPassAcceptedGates: 8,
      reviewBounces: 4,
      excludedLegacyRuns: 0,
      excludedOlderRuns: 2,
      unreadableReviewRecords: 0,
    },
  };
}

describe("Factory impact presentation", () => {
  test("qualifies counts without rendering unavailable observations as zero", () => {
    expect(formatFactoryImpactCount({ value: 12, coverage: "complete" })).toBe("12");
    expect(formatFactoryImpactCount({ value: 0, coverage: "complete" })).toBe("0");
    expect(formatFactoryImpactCount({ value: 12, coverage: "partial" })).toBe("At least 12");
    expect(formatFactoryImpactCount({ value: 0, coverage: "partial" })).toBe("At least 0");
    expect(formatFactoryImpactCount({ value: 12, coverage: "unavailable" })).toBe("Unavailable");
    expect(formatFactoryImpactCount({ value: 0, coverage: "unavailable" })).toBe("Unavailable");
  });

  test("maps each perspective to real Factory counts and their distinct scopes", () => {
    const result = observations();
    const values = (audience: "developer" | "cto" | "ceo" | "sources") =>
      factoryImpactMetrics(result, audience).map(({ id, value, valueLabel, scope }) => ({
        id,
        value,
        valueLabel,
        scope,
      }));
    expect(values("developer")).toEqual([
      { id: "needs_attention", value: 5, valueLabel: "5", scope: "current" },
      { id: "provider_waits", value: 2, valueLabel: "2", scope: "current" },
      { id: "delivered_runs", value: 9, valueLabel: "9", scope: "current" },
      { id: "first_pass_accepted_gates", value: 8, valueLabel: "8", scope: "review_window" },
    ]);
    expect(values("cto")).toEqual([
      { id: "occupied_slots", value: 3, valueLabel: "3", scope: "current" },
      { id: "needs_attention", value: 5, valueLabel: "5", scope: "current" },
      { id: "accepted_gates", value: 11, valueLabel: "11", scope: "review_window" },
      { id: "review_bounces", value: 4, valueLabel: "4", scope: "review_window" },
    ]);
    expect(values("ceo")).toEqual([
      { id: "saved_factories", value: 17, valueLabel: "17", scope: "current" },
      { id: "delivered_runs", value: 9, valueLabel: "9", scope: "current" },
      { id: "reported_runs", value: 6, valueLabel: "6", scope: "review_window" },
      { id: "needs_attention", value: 5, valueLabel: "5", scope: "current" },
    ]);
    expect(values("sources")).toEqual([]);
    expect(factoryImpactMetrics(result, "developer").map((metric) => metric.scopeLabel)).toEqual([
      "Current snapshot",
      "Current snapshot",
      "Current snapshot",
      "30-day run-start window",
    ]);
  });

  test("qualifies current and review coverage independently without mutating the facts", () => {
    const result = observations();
    result.current.coverage = "partial";
    result.reviews.coverage = "unavailable";
    const before = structuredClone(result);
    const metrics = factoryImpactMetrics(result, "developer");
    expect(
      metrics.map(({ value, valueLabel, coverage }) => ({ value, valueLabel, coverage })),
    ).toEqual([
      { value: 5, valueLabel: "At least 5", coverage: "partial" },
      { value: 2, valueLabel: "At least 2", coverage: "partial" },
      { value: 9, valueLabel: "At least 9", coverage: "partial" },
      { value: null, valueLabel: "Unavailable", coverage: "unavailable" },
    ]);
    expect(result).toEqual(before);
  });

  test("projects shares only with complete, valid, nonzero denominators", () => {
    expect(factoryImpactShare({ numerator: 8, denominator: 11, coverage: "complete" })).toEqual({
      numerator: 8,
      denominator: 11,
      fraction: 8 / 11,
      label: "8 of 11",
    });
    expect(factoryImpactShare({ numerator: 0, denominator: 11, coverage: "complete" })).toEqual({
      numerator: 0,
      denominator: 11,
      fraction: 0,
      label: "0 of 11",
    });
    expect(factoryImpactShare({ numerator: 8, denominator: 11, coverage: "partial" })).toBeNull();
    expect(
      factoryImpactShare({ numerator: 8, denominator: 11, coverage: "unavailable" }),
    ).toBeNull();
  });

  test.each([
    [0, 0],
    [2, 1],
    [-1, 4],
    [1, -4],
    [0.5, 4],
    [1, 4.5],
    [Number.NaN, 4],
    [1, Number.POSITIVE_INFINITY],
    [1, Number.MAX_SAFE_INTEGER + 1],
  ])("rejects invalid share operands %s / %s", (numerator, denominator) => {
    expect(factoryImpactShare({ numerator, denominator, coverage: "complete" })).toBeNull();
  });

  test("identifies missing collection capabilities rather than claiming connected external sources", () => {
    const result = observations();
    const sources = factoryImpactSources(result);
    expect(
      sources.map(({ id, status, statusLabel, coverage }) => ({
        id,
        status,
        statusLabel,
        coverage,
      })),
    ).toEqual([
      {
        id: "factory_inventory",
        status: "observed",
        statusLabel: "Observed",
        coverage: "complete",
      },
      { id: "factory_reviews", status: "observed", statusLabel: "Observed", coverage: "complete" },
      { id: "token_ledger", status: "not_collected", statusLabel: "Not collected", coverage: null },
      {
        id: "github_history",
        status: "not_collected",
        statusLabel: "Not collected",
        coverage: null,
      },
      {
        id: "evals_learning",
        status: "not_collected",
        statusLabel: "Not collected",
        coverage: null,
      },
      { id: "organization", status: "not_collected", statusLabel: "Not collected", coverage: null },
      { id: "billing", status: "not_connected", statusLabel: "Not connected", coverage: null },
    ]);
    expect(sources[2].detail).toContain("durable, attributed token ledger");
    expect(sources[3].detail).toContain("not a GitHub authentication check");
    expect(sources[4].detail).toContain("not an eval registry or cross-run knowledge-reuse log");
  });

  test("source coverage preserves partial and unavailable reads independently", () => {
    const result = observations();
    result.current.coverage = "partial";
    result.current.unreadableFacts = 2;
    result.reviews.coverage = "unavailable";
    expect(
      factoryImpactSources(result)
        .slice(0, 2)
        .map(({ status, statusLabel, coverage }) => ({ status, statusLabel, coverage })),
    ).toEqual([
      { status: "partial", statusLabel: "Partial", coverage: "partial" },
      { status: "unavailable", statusLabel: "Unavailable", coverage: "unavailable" },
    ]);
  });

  test("every perspective names the selected host without granting person or organization scope", () => {
    expect(FACTORY_IMPACT_SCOPE_LABEL).toBe("Selected host");
    expect(Object.keys(factoryImpactAudienceCopy)).toEqual(["developer", "cto", "ceo", "sources"]);
    for (const copy of Object.values(factoryImpactAudienceCopy)) {
      expect(copy.description).toContain("selected host");
    }
    expect(factoryImpactAudienceCopy.developer.description).toContain(
      "not individual productivity",
    );
    expect(factoryImpactAudienceCopy.cto.description).toContain("not team-wide analytics");
    expect(factoryImpactAudienceCopy.ceo.description).toContain("not company-wide results");
  });
});
