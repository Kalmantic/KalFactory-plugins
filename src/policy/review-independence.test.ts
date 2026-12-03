import { describe, expect, test } from "vitest";
import type { FactoryAssemblyV1, FactoryPlan } from "../contracts.shared";
import {
  actualReviewAssuranceSatisfiesPlan,
  resolveReviewIndependenceRequirement,
} from "./review-independence.shared";

function assembly(
  mode: FactoryAssemblyV1["assurance"]["mode"],
  allowSinglePathFallback: boolean,
): Pick<FactoryAssemblyV1, "assurance"> {
  return { assurance: { mode, allowSinglePathFallback } };
}

function plan(
  resolvedAssurance: FactoryPlan["resolvedAssurance"],
): Pick<FactoryPlan, "resolvedAssurance"> {
  return { resolvedAssurance };
}

describe("frozen review independence policy", () => {
  test("auto formation that approved independent review still requires actual independence", () => {
    const formed = assembly("auto", true);
    const approved = plan("independent");
    expect(resolveReviewIndependenceRequirement(formed, approved)).toBe("require_different");
    expect(actualReviewAssuranceSatisfiesPlan(formed, approved, false)).toBe(false);
    expect(actualReviewAssuranceSatisfiesPlan(formed, approved, true)).toBe(true);
  });

  test("an approved auto single-path plan may prefer independence without requiring it", () => {
    const formed = assembly("auto", true);
    const approved = plan("single_path");
    expect(resolveReviewIndependenceRequirement(formed, approved)).toBe("prefer_different");
    expect(actualReviewAssuranceSatisfiesPlan(formed, approved, false)).toBe(true);
  });

  test("strict or fallback-disabled inconsistent plans are not dispatchable", () => {
    expect(
      resolveReviewIndependenceRequirement(
        assembly("independent_required", false),
        plan("single_path"),
      ),
    ).toBeNull();
    expect(
      resolveReviewIndependenceRequirement(assembly("auto", false), plan("single_path")),
    ).toBeNull();
    expect(
      resolveReviewIndependenceRequirement(assembly("auto", true), plan("waiting_for_provider")),
    ).toBeNull();
  });
});
