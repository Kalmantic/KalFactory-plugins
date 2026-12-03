import { describe, expect, test } from "vitest";
import { floorBriefView, floorBriefHeadline } from "./factory-brief-live.shared";

const WRITING = `# Factory brief

## Outcome

A local tea timer.

## Assumptions and delivery

Keep steep under five minutes.
`;

describe("live Floor brief while Scope writes", () => {
  test("caps the visible heading and separates multiline PR instructions", () => {
    const goal =
      "https://github.com/Kalmantic/1040Factory/pull/39\n\nReview the pull request and retain the complete finding.";
    expect(floorBriefHeadline(goal)).toBe("PR #39 · Kalmantic/1040Factory");
    expect(floorBriefView({ goal })).toEqual({ kind: "partial", text: goal });
    expect(
      floorBriefHeadline(
        "https://github.com/Juskashi/factory-pr-echo/pull/1 verify GET /version returns the app version",
      ),
    ).toBe("PR #1 · verify GET /version returns the app version");
    expect(floorBriefHeadline("# Build a tea timer\nKeep the change narrow")).toBe(
      "Build a tea timer",
    );
    expect(floorBriefHeadline("x".repeat(200))).toHaveLength(80);
    expect(floorBriefHeadline("\n\n")).toBe("");
  });
  test("shows the reviewed Outcome and assumptions when the brief is complete", () => {
    expect(floorBriefView({ goal: WRITING })).toEqual({
      kind: "ready",
      outcome: "A local tea timer.",
      assumptions: "Keep steep under five minutes.",
    });
  });

  test("shows the growing brief while discovery is working", () => {
    expect(
      floorBriefView({
        goal: "Build a tea timer",
        status: "running",
        discoveryWorking: true,
      }),
    ).toEqual({
      kind: "writing",
      lead: "Scope is writing the Factory brief.",
      text: "Build a tea timer",
    });
  });

  test("shows writing copy while the Factory is still forming", () => {
    expect(floorBriefView({ goal: "", status: "forming" })).toEqual({
      kind: "writing",
      lead: "Scope is writing the Factory brief.",
      text: "Scope is writing the Factory brief.",
    });
  });

  test("keeps a partial goal visible before discovery starts", () => {
    expect(floorBriefView({ goal: "Build a tea timer" })).toEqual({
      kind: "partial",
      text: "Build a tea timer",
    });
  });

  test("retains user-authored multiline goals and non-PR size text", () => {
    expect(floorBriefView({ goal: "Check issues in the repo\nKeep the change narrow" })).toEqual({
      kind: "partial",
      text: "Check issues in the repo\nKeep the change narrow",
    });
  });
});
