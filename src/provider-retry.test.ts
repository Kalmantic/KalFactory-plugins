import { describe, expect, test } from "vitest";
import { ProviderRetryIssueSchema, providerRetryMessage } from "./provider-retry.shared";
import { FactorySnapshotSchema } from "./projections/factory-snapshot.shared";
import {
  FloorOverlaySchema,
  overlayForLiveRun,
  persistableOverlay,
} from "./projections/floor-overlay.shared";

describe("safe provider recovery facts", () => {
  test("Goose login recovery retains only its safe provider identity", () => {
    const issue = {
      code: "authentication",
      phase: "station",
      providerId: "factory-goose",
    } as const;
    expect(ProviderRetryIssueSchema.parse(issue)).toEqual(issue);
    expect(providerRetryMessage(issue)).toBe("Goose needs authentication. Sign in, then Retry.");
  });
  test("catalog authentication hints remain tentative while recorded station failures stay explicit", () => {
    expect(
      providerRetryMessage({ code: "authentication", phase: "verify", providerId: "claude" }),
    ).toBe("claude may need authentication. Check its sign-in, then Retry.");
    expect(
      providerRetryMessage({ code: "authentication", phase: "station", providerId: "claude" }),
    ).toBe("claude needs authentication. Sign in, then Retry.");
  });
  test("persists a typed authentication issue and clears it when the stalled run resumes", () => {
    const issue = { code: "authentication", phase: "station", providerId: "claude" } as const;
    const stored = FloorOverlaySchema.parse(persistableOverlay({ providerRetryIssue: issue }));
    expect(stored.providerRetryIssue).toEqual(issue);
    expect(providerRetryMessage(issue)).toMatch(/authentication/i);
    expect(
      overlayForLiveRun(
        { ...stored, pendingDecision: { id: "waiting_for_provider" } as never },
        "running",
      ).providerRetryIssue,
    ).toBeNull();
  });
  test("rejects untrusted provider IDs and extra free text", () => {
    expect(
      ProviderRetryIssueSchema.safeParse({
        code: "authentication",
        phase: "catalog",
        providerId: "secret",
      }).success,
    ).toBe(false);
    expect(
      ProviderRetryIssueSchema.safeParse({
        code: "unknown",
        phase: "catalog",
        detail: "token=secret",
      }).success,
    ).toBe(false);
  });
  test("old overlay payloads remain valid and unknown and timeout do not imply logout", () => {
    expect(FloorOverlaySchema.parse({ error: null })).not.toHaveProperty("providerRetryIssue");
    expect(FactorySnapshotSchema.shape.providerRetryIssue.isOptional()).toBe(true);
    expect(FactorySnapshotSchema.shape.lastStationProviderIssue.isOptional()).toBe(true);
    for (const code of ["timeout", "unknown", "catalog_unavailable"] as const) {
      expect(providerRetryMessage({ code, phase: "catalog" })).not.toMatch(
        /sign in|authentication|log.?in/i,
      );
    }
  });
});
