import { describe, expect, test } from "vitest";
import { outputActionsFor, outputLead, outputReviews } from "./factory-output-actions.shared";

describe("output actions", () => {
  test("continue improving is on every delivered label", () => {
    expect(outputActionsFor("verified")).toEqual(["continue_improving", "start_new_run"]);
    expect(outputActionsFor("verified_with_gaps")).toEqual(["continue_improving", "start_new_run"]);
    expect(outputActionsFor("delivered_single_path")).toEqual([
      "continue_improving",
      "upgrade_verification",
      "start_new_run",
    ]);
  });

  test("Simple apps do not expose the legacy verification upgrade", () => {
    expect(outputActionsFor("delivered_single_path", true, false)).toEqual([
      "continue_improving",
      "start_new_run",
    ]);
  });

  test("forming and running have no output actions", () => {
    expect(outputActionsFor("forming")).toEqual([]);
    expect(outputActionsFor("running")).toEqual([]);
    expect(outputActionsFor("running", true)).toEqual([]);
  });

  test("a stopped Factory can restart even before it has a runnable app", () => {
    expect(outputActionsFor("archived", false)).toEqual(["continue_factory", "start_new_run"]);
    expect(outputActionsFor("archived", true)).toEqual(["continue_factory", "start_new_run"]);
    expect(outputLead("archived", null, false)).toContain("saved checkpoint");
    expect(outputLead("archived", "http://127.0.0.1:3000/", true)).toContain("app separately");
  });

  test("a startable product that is not delivered can continue or start a new run", () => {
    expect(outputActionsFor("needs_attention", true)).toEqual([
      "continue_factory",
      "start_new_run",
    ]);
    expect(outputActionsFor("needs_attention")).toEqual([]);
  });

  // The headline is the shared verification verdict now; see factory-verification-reading.test.ts.
  test("the lead says how to open the product without reprinting the goal", () => {
    expect(outputLead("verified", "http://127.0.0.1:3000/")).toBe(
      "Open the running app, or copy the same steps onto another machine.",
    );
    expect(outputLead("needs_attention", null, true)).toBe(
      "Start it here, or run it yourself with the steps below.",
    );
  });

  test("reviews name the checker verdict per gate", () => {
    expect(
      outputReviews([
        {
          id: "station_checking",
          label: "Integrated product",
          makerName: "Integrator Kim",
          checkerName: "Reviewer Noor",
          verdict: "accept",
          excerpt: "Checker accepted.",
        },
      ]),
    ).toEqual([
      {
        id: "station_checking",
        gate: "Integrated product",
        verdict: "accepted",
        detail: "Integrator Kim wrote. Reviewer Noor accepted.",
      },
    ]);
  });

  test("keeps a meaningful review excerpt that differs from the verdict fallback", () => {
    expect(
      outputReviews([
        {
          id: "station_checking",
          label: "Integrated product",
          makerName: "Integrator Kim",
          checkerName: "Reviewer Noor",
          verdict: "accept",
          excerpt: "Accepted after the empty-submit repair passed.",
        },
      ])[0]?.detail,
    ).toBe(
      "Integrator Kim wrote. Reviewer Noor accepted. Accepted after the empty-submit repair passed.",
    );
  });

  test.each([
    ["reject", "Checker rejected."],
    ["failed", "Checker failed before a verdict."],
    ["canceled", "Gate canceled."],
    ["pending", "Independent verification pending."],
  ] as const)("omits the exact %s machine fallback excerpt", (verdict, excerpt) => {
    const review = outputReviews([
      {
        id: "station_checking",
        label: "Integrated product",
        makerName: "Integrator Kim",
        checkerName: "Reviewer Noor",
        verdict,
        excerpt,
      },
    ])[0]!;
    expect(review.detail).not.toContain(excerpt);
    expect(review.detail.match(/Checker|Gate canceled|verification pending/g)).toBeNull();
  });
});
