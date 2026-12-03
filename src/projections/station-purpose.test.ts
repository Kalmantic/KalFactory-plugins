import { describe, expect, test } from "vitest";
import { stationPurposeForRole } from "./watch-squads.shared";

const roles = [
  "governor",
  "discovery",
  "research",
  "design",
  "approach",
  "approachReview",
  "architecture",
  "architectureReview",
  "implementation",
  "integration",
  "checking",
  "documentation",
  "handoff",
] as const;

describe("station role purpose", () => {
  test("all built-in roles have short, single-purpose copy without progress claims", () => {
    for (const role of roles) {
      for (const mode of ["pull_request", "greenfield_product"] as const) {
        const purpose = stationPurposeForRole(role, mode);
        expect(purpose).not.toBe("Works within the approved station scope.");
        expect(purpose.length).toBeLessThanOrEqual(100);
        expect(purpose).not.toMatch(
          /\n|\d|completed|finished|passed|received|saved|minutes|hours/i,
        );
      }
    }
  });

  test("PR inspection and checking describe the diff rather than a new product", () => {
    expect(stationPurposeForRole("discovery", "pull_request")).toBe(
      "Inspects the PR, its scope, and missing decisions.",
    );
    expect(stationPurposeForRole("checking", "pull_request")).toBe(
      "Checks the diff, tests, and agreed PR scope.",
    );
    expect(stationPurposeForRole("handoff", "pull_request")).toContain("PR review summary");
    expect(stationPurposeForRole("checking", "greenfield_product")).toContain("running product");
    expect(stationPurposeForRole("discovery", "greenfield_product")).not.toContain("PR");
  });

  test("mode-independent roles preserve their purpose across workflows", () => {
    expect(stationPurposeForRole("implementation", "pull_request")).toBe(
      stationPurposeForRole("implementation", "greenfield_product"),
    );
    expect(stationPurposeForRole("governor")).toContain("independent review");
  });

  test("custom and unknown roles receive no invented responsibility or instructions", () => {
    for (const role of ["", "implementation_custom", "custom-check", "User authored charge"]) {
      expect(stationPurposeForRole(role, "pull_request")).toBe(
        "Works within the approved station scope.",
      );
    }
  });
});
