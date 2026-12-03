import { describe, expect, test } from "vitest";
import type { FactorySnapshot } from "./factory-snapshot.shared";
import { briefReading } from "./factory-brief-reading.shared";
import { outputReading, verificationReading } from "./factory-verification-reading.shared";
import { reviewEvidence } from "./review-evidence.shared";
import type { FactoryRunReport, VisualCheck } from "./run-report.shared";

const OUTCOMES = [
  ["tasks.add", "Add a task with a title and see it at the top of the list"],
  ["tasks.complete", "Mark a task done and see it move to Done"],
  ["tasks.delete", "Delete a task and it stays gone after a reload"],
  ["tasks.persist", "Tasks are still there after closing the browser"],
  ["app.single_file_offline", "The app is one file that works offline"],
  ["app.keyboard_access", "Every action works from the keyboard"],
  ["app.empty_state", "An empty list says how to add the first task"],
] as const;

const ACCEPTED = OUTCOMES.map(([id]) => id).filter(
  (id) => id !== "tasks.delete" && id !== "app.keyboard_access",
);

function host(
  id: string,
  title: string,
  status: VisualCheck["status"],
  path: string | null = null,
) {
  return { id, title, status, detail: `${title} recorded.`, path };
}

function report(overrides: Partial<FactoryRunReport> = {}): FactoryRunReport {
  const gate = {
    makerName: "Kent",
    makerProvider: "claude/claude-opus-4-1",
    checkerName: "Lisa",
    checkerProvider: "codex/gpt-5.5",
    bindingEvidence: "resolved" as const,
    independence: "independent" as const,
    bounceCount: 0,
  };
  return {
    chains: [
      {
        ...gate,
        id: "station_check_build",
        label: "Implementation",
        verdict: "accept",
        acceptedOutcomeIds: [...ACCEPTED],
        excerpt: "Checker accepted.",
      },
      {
        ...gate,
        id: "station_check_product",
        label: "Integrated product",
        verdict: "pending",
        excerpt: "Independent verification pending.",
      },
    ],
    catches: [
      {
        gate: "Implementation",
        makerName: "Kent",
        makerProvider: "claude/claude-opus-4-1",
        checkerName: "Lisa",
        checkerProvider: "codex/gpt-5.5",
        bindingEvidence: "resolved",
        summary: "tasks.delete — Delete a task: the task comes back after a reload.",
        outcome: "exhausted",
      },
    ],
    catchCount: 1,
    verified: [],
    pending: [],
    humanCounterfactual: "Not measured.",
    visual: [
      host("health", "Host capture of GET /health", "verified", "artifacts/host-health.json"),
      host("page", "Host capture of the exact submitted build", "verified"),
      host("shot", "Host screenshot of the running UI", "verified", "artifacts/primary.png"),
      host("look", "Real product look (layout, CSS, and graphics)", "verified"),
    ],
    docs: [
      host("readme", "README", "verified", "README.md"),
      host("wiki", "OpenWiki", "verified", "openwiki"),
      host("docs", "docs/", "verified", "docs"),
    ],
    runSteps: ["node server.mjs"],
    deploySteps: ["Factory does not publish this app to a host."],
    ...overrides,
  };
}

function snapshot(
  runReport: FactoryRunReport | null = report(),
  overrides: Partial<FactorySnapshot> = {},
): FactorySnapshot {
  return {
    factoryId: "factory_requirements",
    revision: 1,
    status: "needs_attention",
    plane: "verification",
    goal: "## Outcome\n\nA small task list that works offline.",
    mode: "greenfield_product",
    deliveryLabel: null,
    watch: { tasks: [], spans: [], routing: { decidedTeam: [], why: "test", ran: [] } },
    knowledge: {
      requirementTitle: "A task list that works offline",
      requirementBody: "A small task list that works offline.",
      proofLabel: "Pending",
      proofDetail: "",
      nextDecisionTitle: "Review",
      nextDecisionDetail: "",
      nextDecisionTarget: "verification",
      insights: [],
      outcomes: OUTCOMES.map(([id, statement]) => ({ id, statement })),
      wiki: [
        {
          id: "tests",
          title: "Test cases",
          status: "ready",
          summary: "",
          blocks: OUTCOMES.map(([id, statement]) => ({
            heading: `${id} — ${statement.split(" ").slice(0, 3).join(" ")}`,
            body: `Given an open app, when you try it, then: ${statement.toLowerCase()}.`,
            path: "wiki/test-cases.md",
          })),
        },
      ],
    },
    ...(runReport ? { runReport } : {}),
    ...overrides,
  } as FactorySnapshot;
}

// The catch names the heading, so it must match the block heading built above.
function withDeleteHeading(value: FactoryRunReport): FactoryRunReport {
  return {
    ...value,
    catches: value.catches.map((item) => ({
      ...item,
      summary: "tasks.delete — Delete a task: the task comes back after a reload.",
    })),
  };
}

describe("verification reading", () => {
  test("requirements are the brief's outcomes in words, with the review behind each", () => {
    const reading = verificationReading(snapshot(withDeleteHeading(report())));
    const labels = reading.requirements.map((item) => item.label);
    expect(labels).toContain("Every action works from the keyboard");
    for (const label of labels) expect(label).not.toMatch(/^[a-z]+\.[a-z_]+$/);
    const keyboard = reading.requirements.find((item) => item.id === "app.keyboard_access")!;
    expect(keyboard.state).toBe("waiting");
    expect(keyboard.stateLabel).toBe("Waiting for the Checker");
    expect(keyboard.checks.map((check) => check.title)).toEqual(["Independent review by Lisa"]);
    expect(keyboard.test).toContain("every action works from the keyboard");
    const add = reading.requirements.find((item) => item.id === "tasks.add")!;
    expect(add.state).toBe("verified");
    expect(add.checks[0]!.stateLabel).toBe("Accepted");
  });

  test("the verdict counts requirements and puts the failed one first", () => {
    const reading = verificationReading(snapshot(withDeleteHeading(report())));
    expect(reading.verdict.headline).toBe(
      "5 of 7 requirements verified · 1 failed · 1 waiting for the Checker",
    );
    expect(reading.verdict.tone).toBe("failed");
    const first = reading.requirements[0]!;
    expect(first.id).toBe("tasks.delete");
    expect(first.reason).toBe("Not fixed: The task comes back after a reload.");
    expect(first.checks[0]!.findings[0]).toMatch(/^Not fixed: /);
  });

  test("documentation is its own group and never counts as a passed check", () => {
    const withDocs = verificationReading(snapshot(withDeleteHeading(report())));
    const withoutDocs = verificationReading(snapshot(withDeleteHeading(report({ docs: [] }))));
    expect(withDocs.verdict).toEqual(withoutDocs.verdict);
    expect(withDocs.documentation.map((check) => check.title)).toEqual([
      "README",
      "Wiki",
      "docs/ folder",
    ]);
    expect(withDocs.productChecks.some((check) => check.id.startsWith("docs:"))).toBe(false);
    expect(withDocs.documentationSummary).toBe("3 of 3 present · not counted as checks");
  });

  test("plumbing stays out of the requirement and check wording", () => {
    const unbound = report();
    const { bindingEvidence: _bound, ...chain } = unbound.chains[1]!;
    unbound.chains[1] = {
      ...chain,
      assignedPair: {
        makerProvider: "pi/minimax/MiniMax-M3",
        checkerProvider: "codex/gpt-5.5",
        differentClasses: true,
      },
    };
    const reading = verificationReading(snapshot(unbound));
    const shown = [
      reading.verdict.headline,
      reading.verdict.lead,
      ...reading.requirements.flatMap((item) => [
        item.label,
        item.stateLabel,
        item.reason ?? "",
        ...item.checks.flatMap((check) => [check.title, check.stateLabel, check.detail ?? ""]),
      ]),
      ...reading.productChecks.flatMap((check) => [check.title, check.detail ?? ""]),
    ].join("\n");
    expect(shown).not.toMatch(/binding|→|tasks\.add|app\.keyboard_access|evidence item/i);
    const detail = reading.reviewDetails.find((item) => item.id === "station_check_product")!;
    expect(detail.people).toBe(
      "Planned: Kent on MiniMax-M3, checked by Lisa on GPT-5.5. The run has not recorded who did the work yet.",
    );
  });

  test("the verdict never says verified while a requirement or a check failed", () => {
    const verdicts = ["accept", "reject", "pending", "failed", "canceled"] as const;
    const looks = ["verified", "failed", "pending"] as const;
    const healths = ["verified", "failed"] as const;
    for (const verdict of verdicts)
      for (const look of looks)
        for (const health of healths)
          for (const exhausted of [false, true]) {
            const value = report({
              chains: report().chains.map((chain) => ({
                ...chain,
                verdict,
                acceptedOutcomeIds: OUTCOMES.map(([id]) => id),
              })),
              catches: exhausted ? withDeleteHeading(report()).catches : [],
              visual: report().visual.map((check) =>
                check.id === "look"
                  ? { ...check, status: look }
                  : check.id === "health"
                    ? { ...check, status: health }
                    : check,
              ),
            });
            for (const status of ["verified", "needs_attention"] as const) {
              const value_ = snapshot(value, { status });
              const reading = verificationReading(value_);
              const failed =
                reading.requirements.some((item) => item.state === "failed") ||
                reading.productChecks.some((check) => check.state === "failed");
              if (failed) {
                expect(reading.verdict.tone).not.toBe("verified");
                expect(reading.verdict.headline).not.toMatch(/^All \d+ requirements verified$/);
                expect(reading.verdict.headline).toMatch(/failed/);
                const output = outputReading(value_, "/tmp/app", reading);
                expect(output.state).not.toMatch(/Ready to use/);
                expect(output.nothingLeft).toBe(false);
              }
            }
          }
  });

  test("a fully verified run says so once, with documentation gaps kept out of the verdict", () => {
    const value = report({
      chains: report().chains.map((chain) => ({
        ...chain,
        verdict: "accept",
        acceptedOutcomeIds: OUTCOMES.map(([id]) => id),
      })),
      catches: [],
      docs: [host("readme", "README", "verified", "README.md"), host("wiki", "OpenWiki", "failed")],
    });
    const reading = verificationReading(snapshot(value, { status: "verified" }));
    expect(reading.verdict.headline).toBe("All 7 requirements verified");
    expect(reading.verdict.tone).toBe("verified");
    const output = outputReading(snapshot(value, { status: "verified" }), "/tmp/app", reading);
    expect(output.state).toBe("Ready to use. All 7 requirements verified.");
    expect(output.left.map((item) => item.label)).toEqual(["Documentation · Wiki"]);
    expect(output.left[0]!.tone).toBe("quiet");
  });

  test("a finding the Maker fixed and the Checker then accepted does not hold its requirement open", () => {
    const value = report({
      chains: report().chains.map((chain) => ({
        ...chain,
        verdict: "accept",
        acceptedOutcomeIds: OUTCOMES.map(([id]) => id),
      })),
      catches: [
        {
          ...report().catches[0]!,
          summary: "tasks.add — Add a task: an empty title was saved as a blank task.",
          outcome: "bounce",
        },
      ],
    });
    const reading = verificationReading(snapshot(value));
    const add = reading.requirements.find((item) => item.id === "tasks.add")!;
    expect(add.state).toBe("verified");
    expect(add.checks[0]!.findings).toEqual([
      "Fixed after review: An empty title was saved as a blank task.",
    ]);
    // The finding names one requirement, so it is not repeated under the others.
    const keyboard = reading.requirements.find((item) => item.id === "app.keyboard_access")!;
    expect(keyboard.checks.flatMap((check) => check.findings)).toEqual([]);
    expect(reading.verdict.headline).toBe("All 7 requirements verified");
  });

  test("a delivered run with a failed host check does not read as verified", () => {
    const value = report({
      chains: report().chains.map((chain) => ({
        ...chain,
        verdict: "accept",
        acceptedOutcomeIds: OUTCOMES.map(([id]) => id),
      })),
      catches: [],
      visual: [
        ...report().visual,
        host("pixels", "Independent visual review of the running UI", "failed"),
      ],
    });
    const value_ = snapshot(value, { status: "verified", deliveryLabel: "verified" });
    const reading = verificationReading(value_);
    expect(reading.verdict.headline).toBe("All 7 requirements verified · 1 check failed");
    const output = outputReading(value_, "/tmp/app", reading);
    expect(output.state).toBe("Delivered. All 7 requirements verified · 1 check failed.");
    expect(output.left).toEqual([
      expect.objectContaining({ label: "Independent look at the running app", tone: "failed" }),
    ]);
  });

  test("a review that stopped before a verdict is a failed check, and its requirements stay open", () => {
    const value = report({
      chains: [{ ...report().chains[0]!, verdict: "failed", acceptedOutcomeIds: undefined }],
      catches: [],
    });
    const reading = verificationReading(snapshot(value));
    expect(reading.requirements.every((item) => item.state === "waiting")).toBe(true);
    expect(reading.requirements[0]!.reason).toBe(
      "The review stopped before the Checker gave a verdict.",
    );
    expect(reading.productChecks[0]).toMatchObject({
      title: "Independent review by Lisa",
      state: "failed",
      stateLabel: "Stopped before a verdict",
    });
    expect(reading.verdict.headline).toBe(
      "0 of 7 requirements verified · 7 still open · 1 check failed",
    );
  });

  test("every recorded review, host check and missing source stays reachable", () => {
    for (const value of [
      snapshot(withDeleteHeading(report())),
      snapshot(null),
      snapshot(report({ chains: [], catches: [], visual: [], docs: [] })),
    ]) {
      const reading = verificationReading(value);
      const reachable = new Set([
        ...reading.requirements.flatMap((item) => item.checks.map((check) => check.id)),
        ...reading.productChecks.map((check) => check.id),
        ...reading.documentation.map((check) => check.id),
        ...reading.missing.map((item) => `missing:${item.id}`),
      ]);
      for (const row of reviewEvidence(value).rows) {
        if (row.source === "spec" || row.source === "finding") continue;
        if (row.id === "missing:specs" && reading.requirements.length > 0) continue;
        expect(reachable.has(row.id), row.id).toBe(true);
      }
      const findings = reading.requirements.flatMap((item) =>
        item.checks.flatMap((check) => check.findings),
      );
      // Under a requirement a finding drops the requirement's name; its words stay.
      for (const item of value.runReport?.catches ?? []) {
        const words = item.summary
          .slice(item.summary.lastIndexOf(":") + 1)
          .trim()
          .toLowerCase();
        expect(findings.some((line) => line.toLowerCase().includes(words))).toBe(true);
      }
    }
  });

  test("an empty run says so in one line", () => {
    expect(verificationReading(null).verdict).toMatchObject({
      tone: "empty",
      headline: "No verification results yet",
      lead: "Choose a Factory to see what was checked.",
    });
    const reading = verificationReading(snapshot(null, { knowledge: undefined }));
    expect(reading.verdict.tone).toBe("empty");
    expect(reading.missing.map((item) => item.id)).toEqual(["report", "wiki", "specs"]);
  });

  test("output names what changed and what is left, linked to the same verdict", () => {
    const value = snapshot(withDeleteHeading(report()), {
      status: "verified_with_gaps",
      reviewBranch: "factory/factory_requirements",
    });
    const reading = verificationReading(value);
    const output = outputReading(value, "/tmp/app", reading);
    expect(output.title).toBe("A task list that works offline");
    expect(output.state).toBe(`Delivered. ${reading.verdict.headline}.`);
    expect(output.changes.map((item) => [item.label, item.value])).toEqual([
      ["Project folder", "/tmp/app"],
      ["Review branch", "factory/factory_requirements"],
    ]);
    expect(output.left.map((item) => [item.label, item.stateLabel])).toEqual([
      ["Delete a task and it stays gone after a reload", "Failed"],
      ["Every action works from the keyboard", "Waiting for the Checker"],
    ]);
  });

  test("Output is titled by the run's name, the same as the Brief", () => {
    const value = snapshot(report(), { mode: "pull_request", goal: "## Outcome\n\nA route." });
    const output = outputReading(
      value,
      "/tmp/app",
      verificationReading(value),
      "Add GET /version (#1)",
    );
    expect(output.title).toBe(briefReading(value, "Add GET /version (#1)").title);
    expect(output.title).not.toBe("Pull request brief");
  });
});

describe("Output lists the files the run changed", () => {
  const base = "a".repeat(40);
  const commit = "b".repeat(40);
  const files = Array.from({ length: 13 }, (_, index) => ({
    path: `src/part-${String(index).padStart(2, "0")}.ts`,
    status:
      index === 0 ? ("added" as const) : index === 1 ? ("deleted" as const) : ("modified" as const),
  }));

  test("a verified run names its files, the first ten up front and the rest behind +N more", () => {
    const value = report({
      changedFiles: {
        base,
        commit,
        files,
        fileCount: 20,
        contractFiles: [".openfactory/plan.json"],
      },
    });
    const output = outputReading(snapshot(value, { status: "verified" }), "/tmp/app");
    expect(output.files).not.toBeNull();
    const reading = output.files!;
    expect(reading.count).toBe(20);
    expect(reading.shown.map((file) => file.path)).toEqual(
      files.slice(0, 10).map((file) => file.path),
    );
    expect(reading.shown.slice(0, 3).map((file) => file.mark)).toEqual(["new", "removed", null]);
    expect(reading.hidden.map((file) => file.path)).toEqual(
      files.slice(10).map((file) => file.path),
    );
    expect(reading.unlisted).toBe(7);
    expect(reading.contract).toEqual([".openfactory/plan.json"]);
    expect(reading.range).toBe(`${"a".repeat(12)}..${"b".repeat(12)}`);
  });

  test("a report that does not record its files says nothing about them", () => {
    expect(outputReading(snapshot(report(), { status: "verified" }), "/tmp/app").files).toBeNull();
  });
});
