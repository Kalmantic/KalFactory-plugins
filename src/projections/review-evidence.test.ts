import { describe, expect, test } from "vitest";
import type { FactorySnapshot } from "./factory-snapshot.shared";
import type { FactoryKnowledge } from "./factory-knowledge.shared";
import type { FactoryRunReport } from "./run-report.shared";
import { reviewEvidence } from "./review-evidence.shared";

function report(): FactoryRunReport {
  return {
    chains: [
      {
        id: "checker",
        label: "Integrated product",
        makerName: "Maker",
        makerProvider: "claude/opus",
        checkerName: "Checker",
        checkerProvider: "codex/gpt-5.5",
        bindingEvidence: "resolved",
        independence: "independent",
        verdict: "accept",
        bounceCount: 0,
        excerpt: "Accepted the captured product.",
        acceptedOutcomeIds: ["export"],
      },
    ],
    catches: [],
    catchCount: 0,
    verified: [],
    pending: [],
    humanCounterfactual: "No human estimate available.",
    visual: [
      {
        id: "look",
        title: "Product look",
        status: "verified",
        detail: "Host capture validated.",
        path: "artifacts/look.png",
      },
    ],
    docs: [
      {
        id: "wiki",
        title: "Wiki",
        status: "verified",
        detail: "Host docs check passed.",
        path: "openwiki/index.md",
      },
    ],
    runSteps: [],
    deploySteps: [],
  };
}

function knowledge(): FactoryKnowledge {
  return {
    requirementTitle: "Filtered export",
    requirementBody: "Export the current ledger filters.",
    proofLabel: "Evidence",
    proofDetail: "Run-bound receipt",
    nextDecisionTitle: "Review",
    nextDecisionDetail: "Read the evidence",
    nextDecisionTarget: "verification",
    insights: [],
    designVsShipped: null,
    wiki: [
      {
        id: "tests",
        title: "Acceptance checks",
        status: "ready",
        summary: "Approved criteria",
        blocks: [
          {
            heading: "export — preserve filters",
            body: "Preserves active filters.",
            path: "openwiki/tests.md",
          },
        ],
      },
    ],
  };
}

describe("reviewEvidence", () => {
  test.each(["pull_request", "greenfield_product"] as const)(
    "projects real %s run evidence without counting derived criteria twice",
    (mode) => {
      const snapshot = { mode, runReport: report(), knowledge: knowledge() } satisfies Pick<
        FactorySnapshot,
        "mode" | "runReport" | "knowledge"
      >;
      const result = reviewEvidence(snapshot);
      expect(result.counts).toEqual({
        pass: 3,
        fail: 0,
        pending: 0,
        notRun: 0,
        unavailable: 0,
        total: 3,
      });
      expect(result.denominatorLabel).toBe("evidence items");
      expect(result.passedRatio).toBe(1);
      expect(result.rows.find((row) => row.source === "spec")).toMatchObject({
        title: "export — preserve filters",
        status: "pass",
        counted: false,
        path: "openwiki/tests.md",
      });
      expect(result.rows.find((row) => row.source === "agent")).toMatchObject({
        tabId: "checker",
        independence: "independent",
        bindingEvidence: "resolved",
      });
      expect(result.rows.find((row) => row.sourceId === "look")).toMatchObject({
        tabId: "look",
        path: "artifacts/look.png",
        group: "visual",
      });
    },
  );

  test("missing sources are explicit without fabricating expected checks or zero-percent execution", () => {
    const result = reviewEvidence(null);
    expect(result.counts.total).toBe(0);
    expect(result.passedRatio).toBeNull();
    expect(result.rows.map((row) => row.sourceId)).toEqual(["report", "wiki", "specs"]);
    expect(result.rows.every((row) => row.status === "unavailable" && !row.counted)).toBe(true);
  });

  test("knowledge documents alone do not become passed evidence", () => {
    const result = reviewEvidence({ knowledge: knowledge() });
    expect(result.counts.total).toBe(0);
    expect(result.rows.find((row) => row.source === "spec")).toMatchObject({
      status: "pending",
      counted: false,
    });
    expect(result.rows.find((row) => row.sourceId === "wiki")?.detail).toContain(
      "availability alone does not prove",
    );
  });

  test("unbound and same-family accepts never become independent passes, including legacy spec mapping", () => {
    for (const binding of ["unbound", "same-family"] as const) {
      const run = report();
      delete run.chains[0].acceptedOutcomeIds;
      if (binding === "unbound") delete run.chains[0].bindingEvidence;
      else run.chains[0].independence = "single_path";
      const result = reviewEvidence({ runReport: run, knowledge: knowledge() });
      expect(result.counts.pass).toBe(2);
      expect(result.rows.find((row) => row.source === "agent")).toMatchObject({
        status: binding === "unbound" ? "pending" : "unavailable",
      });
      expect(result.rows.find((row) => row.source === "spec")).toMatchObject({
        status: "pending",
        statusLabel: "Independent acceptance pending",
      });
    }
  });

  test("preserves failed, skipped, canceled, and pending states rather than passing human-bucket rows", () => {
    const run = report();
    run.chains[0].verdict = "canceled";
    run.visual = [
      {
        id: "scenario:wide",
        title: "Wide export",
        status: "failed",
        detail: "The download did not start.",
        path: "artifacts/wide.png",
      },
      {
        id: "scenario:compact",
        title: "Compact export",
        status: "skipped",
        detail: "Skipped after setup failed.",
        path: null,
      },
      {
        id: "look",
        title: "Product look",
        status: "pending",
        detail: "Capture pending.",
        path: null,
      },
    ];
    const result = reviewEvidence({ runReport: run });
    expect(result.counts).toEqual({
      pass: 1,
      fail: 1,
      pending: 1,
      notRun: 2,
      unavailable: 0,
      total: 5,
    });
    expect(result.rows.find((row) => row.sourceId === "checker")?.statusLabel).toBe("Canceled");
    expect(result.rows.find((row) => row.sourceId === "scenario:compact")?.statusLabel).toBe(
      "Skipped",
    );
  });

  test("counts one shared receipt once but retains its source associations", () => {
    const run = report();
    run.docs?.push({ ...run.visual[0] });
    const result = reviewEvidence({ runReport: run, knowledge: knowledge() });
    expect(result.counts.total).toBe(3);
    const lookRows = result.rows.filter((row) => row.sourceId === "look");
    expect(lookRows).toHaveLength(2);
    expect(lookRows.filter((row) => row.counted)).toHaveLength(1);
    expect(lookRows.map((row) => row.group)).toEqual(["visual", "artifacts"]);
  });

  test("historical catches cannot pass on an unbound later accept or inflate current checks", () => {
    const run = report();
    delete run.chains[0].bindingEvidence;
    run.catches = [
      {
        gate: "Integrated product",
        makerName: "Maker",
        makerProvider: "claude/opus",
        checkerName: "Checker",
        checkerProvider: "codex/gpt-5.5",
        outcome: "bounce",
        summary: "Export failed before correction.",
      },
    ];
    run.catchCount = 1;
    const result = reviewEvidence({ runReport: run });
    expect(result.rows.find((row) => row.source === "finding")).toMatchObject({
      status: "pending",
      counted: false,
      statusLabel: "Correction not verified",
    });
    expect(result.counts.total).toBe(3);
    run.chains[0].bindingEvidence = "resolved";
    expect(
      reviewEvidence({ runReport: run }).rows.find((row) => row.source === "finding"),
    ).toMatchObject({ status: "pass", counted: false });
    run.catches[0].outcome = "exhausted";
    expect(
      reviewEvidence({ runReport: run }).rows.find((row) => row.source === "finding"),
    ).toMatchObject({ status: "fail", statusLabel: "Correction exhausted" });
  });

  test("a conflicting shared receipt cannot hide failure behind an earlier pass", () => {
    const run = report();
    run.docs?.push({
      ...run.visual[0],
      status: "failed",
      detail: "The retained receipt failed validation.",
    });
    const result = reviewEvidence({ runReport: run, knowledge: knowledge() });
    expect(result.counts).toEqual({
      pass: 2,
      fail: 1,
      pending: 0,
      notRun: 0,
      unavailable: 0,
      total: 3,
    });
    expect(result.rows.find((row) => row.id === "visual:look")?.counted).toBe(false);
    expect(result.rows.find((row) => row.id === "docs:look")).toMatchObject({
      counted: true,
      status: "fail",
    });
    expect(result.rows.find((row) => row.source === "spec")?.status).not.toBe("pass");
  });

  test("distinct checks in one receipt remain counted, while repeated copies retain unique row identities", () => {
    const run = report();
    run.visual.push(
      { ...run.visual[0], id: "scenario:wide", title: "Wide export" },
      { ...run.visual[0] },
    );
    const result = reviewEvidence({ runReport: run });
    expect(result.counts.total).toBe(4);
    expect(new Set(result.rows.map((row) => row.id)).size).toBe(result.rows.length);
  });

  test("an empty report distinguishes absent review and visual sources from passed checks", () => {
    const run = report();
    run.chains = [];
    run.visual = [];
    run.docs = [];
    const result = reviewEvidence({ runReport: run });
    expect(result.counts.total).toBe(0);
    expect(
      result.rows.filter((row) => row.source === "missing").map((row) => row.sourceId),
    ).toEqual(["agent", "visual", "wiki", "specs"]);
  });

  test("does not mutate the report or knowledge while projecting", () => {
    const input = { runReport: report(), knowledge: knowledge() };
    const before = JSON.stringify(input);
    reviewEvidence(input);
    expect(JSON.stringify(input)).toBe(before);
  });
});
