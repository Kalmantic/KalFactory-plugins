import { describe, expect, test } from "vitest";
import {
  briefIntentCoverage,
  briefRecommendationReadiness,
  ensureBriefContainsIntent,
  recoverTeamRecommendation,
} from "./team-recommendation-recover.shared";
import { FactoryTeamRecommendationV1Schema } from "./team-recommendation.shared";

const BRIEF = `# Factory brief

## Outcome

Build this investor site for Kalmantic.com.

## Acceptance criteria

A visitor can read the offering and contact the company.
`;

describe("Factory team recommendation recovery", () => {
  test("keeps a valid needs_input file so unanswered questions stay visible", () => {
    expect(
      recoverTeamRecommendation({
        raw: JSON.stringify({
          schemaVersion: 1,
          status: "needs_input",
          openQuestions: ["Who is this for?"],
        }),
        briefText: BRIEF,
      }),
    ).toEqual({
      schemaVersion: 1,
      status: "needs_input",
      openQuestions: ["Who is this for?"],
    });
  });

  test("strips extra planner keys and fenced JSON instead of blocking Review brief", () => {
    const recovered = recoverTeamRecommendation({
      raw:
        "```json\n" +
        JSON.stringify({
          schemaVersion: 1,
          status: "ready",
          openQuestions: [],
          rationale: "One Maker and Checker.",
          makers: [{ id: "Maker", name: "Maker", responsibility: "Build it." }],
          checkers: [{ id: "reviewer", name: "Checker", responsibility: "Check it." }],
          notes: "OpenCode leftover",
          intent: {
            revision: 1,
            originalGoal: "Build this investor site for Kalmantic.com.",
            outcomes: [
              {
                id: "site",
                statement: "Build this investor site for Kalmantic.com.",
                observableEvidence: "A visitor can read the offering and contact the company.",
              },
            ],
          },
        }) +
        "\n```",
      briefText: BRIEF,
    });
    expect(recovered).toMatchObject({
      status: "ready",
      makers: [{ id: "maker" }],
      checkers: [{ id: "reviewer" }],
    });
  });

  test("keeps a 34-character Checker id that a planner slugged from the worker name", () => {
    const recovered = recoverTeamRecommendation({
      raw: JSON.stringify({
        schemaVersion: 1,
        status: "ready",
        openQuestions: [],
        rationale: "Two sequential Makers and one Checker fit this investor site.",
        makers: [
          {
            id: "design_system_and_page",
            name: "Design System & Page Builder",
            responsibility: "Port the design system and build the twelve sections.",
          },
          {
            id: "media_cta_runtime_docs",
            name: "Media, CTAs, Runtime & Docs",
            responsibility: "Wire embeds, CTAs, the local server, tests, and docs.",
          },
        ],
        checkers: [
          {
            id: "spec_content_accessibility_checker",
            name: "Spec, Content & Accessibility Checker",
            responsibility: "Review the terminal Maker's finished site end to end.",
          },
        ],
        executionStrategy: { kind: "serial", requestedWriterConcurrency: 1 },
        intent: {
          revision: 1,
          originalGoal: "Build this investor site for Kalmantic.com.",
          outcomes: [
            {
              id: "site",
              statement: "Build this investor site for Kalmantic.com.",
              observableEvidence: "A visitor can read the offering and contact the company.",
            },
          ],
        },
      }),
      briefText: BRIEF,
    });
    expect(recovered).toMatchObject({
      status: "ready",
      makers: [{ id: "design_system_and_page" }, { id: "media_cta_runtime_docs" }],
      checkers: [{ id: "spec_content_accessibility_checker" }],
    });
    expect(FactoryTeamRecommendationV1Schema.safeParse(recovered).success).toBe(true);
  });

  test("slugs an oversized worker id instead of rejecting the team file", () => {
    const recovered = recoverTeamRecommendation({
      raw: JSON.stringify({
        schemaVersion: 1,
        status: "ready",
        openQuestions: [],
        rationale: "One Maker and Checker.",
        makers: [{ id: "maker", name: "Maker", responsibility: "Build it." }],
        checkers: [
          {
            id: `spec_content_accessibility_checker_${"overflow".repeat(8)}`,
            name: "Checker",
            responsibility: "Check it.",
          },
        ],
      }),
      briefText: BRIEF,
    });
    expect(recovered && recovered.status === "ready" ? recovered.checkers[0]?.id.length : 0).toBe(
      64,
    );
    expect(FactoryTeamRecommendationV1Schema.safeParse(recovered).success).toBe(true);
  });

  test("does not bounce the user to Codex or OpenCode when Claude wrote prose into team.json", () => {
    const recovered = recoverTeamRecommendation({
      raw: "Build now is explicitly authorized. Stop asking questions.",
      briefText: BRIEF,
      originalGoal: "Build this investor site for Kalmantic.com.",
    });
    expect(recovered).toMatchObject({
      status: "ready",
      makers: [{ id: "maker" }],
      checkers: [{ id: "checker" }],
      intent: {
        originalGoal: "Build this investor site for Kalmantic.com.",
      },
    });
  });

  test("treats an exact substantive Open questions section as needs_input", () => {
    expect(
      briefRecommendationReadiness(`# Factory brief

## Outcome

Build a local lesson-preparation list.

## Open questions

Do you have a design system or brand to follow?

## Acceptance criteria

To finalize after remaining requirements are resolved.`),
    ).toEqual({
      status: "needs_input",
      question: "Do you have a design system or brand to follow?",
    });
  });

  test("returns the first list question without its Markdown marker", () => {
    expect(
      briefRecommendationReadiness(`# Factory brief

## Outcome

Build a local lesson-preparation list.

## Open questions

- Which visual direction should we use?
- Which density should we use?

## Acceptance criteria

To finalize after remaining requirements are resolved.`),
    ).toEqual({ status: "needs_input", question: "Which visual direction should we use?" });
  });

  test.each([
    "None",
    "None.",
    "Resolved",
    "Resolved.",
    "No open questions",
    "No open questions.",
    "None; all remaining choices have best-judgment assumptions recorded in this brief.",
    "None. Missing details are resolved by the labeled assumptions above.",
    "None. Remaining decisions were resolved with the assumptions above.",
    "None. The user's instruction to use best judgment resolves all remaining choices; defaults are recorded under Assumptions.",
  ])("accepts the exact whole-section resolved marker %s", (marker) => {
    expect(briefRecommendationReadiness(`${BRIEF}\n## Open questions\n\n${marker}\n`)).toEqual({
      status: "ready",
    });
  });

  test("keeps a complete legacy brief without Open questions recoverable", () => {
    expect(briefRecommendationReadiness(BRIEF)).toEqual({ status: "ready" });
  });

  test.each([
    ["resolved marker plus a question", "None.\n\nWhich visual direction should we use?"],
    [
      "duplicate Open questions headings",
      "Which visual direction should we use?\n\n## Open questions\n\nNo open questions.",
    ],
    ["an ambiguous resolved phrase", "None for now."],
    ["a noncanonical resolved marker", "none."],
    ["an unresolved placeholder", "To clarify."],
    ["a marker followed by a real question", "None.\n- Which visual direction should we use?"],
    ["a marker followed by unresolved prose", "None. Missing details remain unresolved."],
    ["a marker followed by pending prose", "None. Pending the user's design-system answer."],
    ["an unbounded none phrase", "None unresolved"],
  ])("fails closed for %s", (_label, openQuestions) => {
    expect(
      briefRecommendationReadiness(`${BRIEF}\n## Open questions\n\n${openQuestions}\n`),
    ).toMatchObject({ status: "incomplete" });
  });

  test.each([
    "To clarify.",
    "- To define before execution.",
    "* To finalize after remaining requirements are resolved.",
    "TBD",
    "- TODO.",
    "Pending",
    "Not yet defined.",
    "Acceptance is blocked by unresolved remaining questions.",
    "Statement: To clarify.",
    "Observable evidence: To finalize after remaining requirements are resolved.",
    "Observable evidence: TBD",
    "Observable evidence:",
    "Acceptance criteria to be determined.",
    "To be finalized after remaining requirements are resolved.",
    "No acceptance criteria have been defined yet.",
    "Acceptance criteria will be finalized after remaining requirements are resolved.",
    "Acceptance criteria will be added later.",
    "<!-- TODO -->",
  ])("rejects the anchored Acceptance placeholder %s", (acceptance) => {
    expect(
      briefRecommendationReadiness(`# Factory brief

## Outcome

Build a local lesson-preparation list.

## Open questions

None.

## Acceptance criteria

${acceptance}`),
    ).toMatchObject({ status: "incomplete" });
  });

  test("does not treat substantive final and finalize wording as a placeholder", () => {
    expect(
      briefRecommendationReadiness(`# Factory brief

## Outcome

Build a local lesson-preparation list.

## Open questions

Resolved.

## Acceptance criteria

A teacher can finalize a prep note and see the final lesson-ready state.`),
    ).toEqual({ status: "ready" });
    expect(
      briefRecommendationReadiness(`# Factory brief

## Outcome

Build a local lesson-preparation list.

## Acceptance criteria

To define when a lesson is ready, the teacher marks it complete.`),
    ).toEqual({ status: "ready" });
  });

  test("does not treat placeholder wording outside Acceptance criteria as acceptance state", () => {
    expect(
      briefRecommendationReadiness(`${BRIEF}

## Later notes

To finalize after remaining requirements are resolved.`),
    ).toEqual({ status: "ready" });
  });

  test("fails closed when Acceptance criteria are missing or empty without a question", () => {
    expect(
      briefRecommendationReadiness(`# Factory brief\n\n## Outcome\n\nBuild a local app.`),
    ).toMatchObject({ status: "incomplete" });
    expect(
      briefRecommendationReadiness(
        `# Factory brief\n\n## Outcome\n\nBuild a local app.\n\n## Acceptance criteria\n`,
      ),
    ).toMatchObject({ status: "incomplete" });
  });

  test("ignores fenced and indented fake requirement headings", () => {
    expect(
      briefRecommendationReadiness(`# Factory brief

## Outcome

Build a local app.

\`\`\`md
## Open questions

None.

## Acceptance criteria

The example is complete.
\`\`\``),
    ).toMatchObject({ status: "incomplete" });
    expect(
      briefRecommendationReadiness(`# Factory brief

## Outcome

Build a local app.

## Open questions

None.

\`\`\`md
## Open questions

Which fake question appears in the example?
\`\`\`

## Acceptance criteria

A user can complete the local journey.`),
    ).toEqual({ status: "ready" });
    expect(
      briefRecommendationReadiness(`# Factory brief

## Outcome

Build a local app.

    ## Open questions
    None.

    ## Acceptance criteria
    The code sample is complete.`),
    ).toMatchObject({ status: "incomplete" });
    expect(
      briefRecommendationReadiness(`# Factory brief

## Outcome

Build a local app.

<!--
## Open questions
None.
## Acceptance criteria
The comment is not a requirement.
-->`),
    ).toMatchObject({ status: "incomplete" });
  });

  test("synthesizes intent only from real sections outside fenced examples", () => {
    const recovered = recoverTeamRecommendation({
      raw: "planner prose",
      briefText: `# Factory brief

\`\`\`md
## Outcome

Wrong fenced outcome.

## Acceptance criteria

Wrong fenced evidence.
\`\`\`

## Outcome

Build the real local app.

## Acceptance criteria

A user can complete the real local journey.`,
    });
    expect(recovered).toMatchObject({
      status: "ready",
      intent: {
        originalGoal: "Build the real local app.",
        outcomes: [{ observableEvidence: "A user can complete the real local journey." }],
      },
    });
  });

  test("places reviewed intent only in real semantic sections and preserves fenced examples", () => {
    const intent = {
      revision: 1 as const,
      originalGoal: "Build the approved lesson-preparation app.",
      outcomes: [
        {
          id: "lesson_flow",
          statement: "A teacher can prepare a lesson locally.",
          observableEvidence: "The saved lesson remains visible after reload.",
        },
      ],
    };
    const fencedExample = `\`\`\`md
## Outcome

Build the approved lesson-preparation app.

## Acceptance criteria

A teacher can prepare a lesson locally.

The saved lesson remains visible after reload.
\`\`\``;
    const brief = `# Factory brief

${fencedExample}

## Outcome

Build an unrelated example.

## Acceptance criteria

An unrelated example is visible.
`;

    expect(briefIntentCoverage(brief, intent)).toEqual({
      originalGoal: false,
      outcomes: [
        {
          id: "lesson_flow",
          statement: false,
          observableEvidence: false,
        },
      ],
    });
    const ensured = ensureBriefContainsIntent(brief, intent);
    expect(ensured).toContain(fencedExample);
    expect(briefIntentCoverage(ensured, intent)).toEqual({
      originalGoal: true,
      outcomes: [
        {
          id: "lesson_flow",
          statement: true,
          observableEvidence: true,
        },
      ],
    });
    expect(ensureBriefContainsIntent(ensured, intent)).toBe(ensured);
  });

  test("matches a verbatim labeled observable-evidence contract in Acceptance criteria", () => {
    const intent = {
      revision: 1 as const,
      originalGoal:
        "Build a local between-lessons rehearsal prep board for independent music teachers. The primary journey lets a teacher see the next student, add a prep note, and mark that lesson Ready for lesson. Stay local and do not deploy.",
      outcomes: [
        {
          id: "next_lesson_prep_ready",
          statement:
            "A teacher can identify the next student, add a prep note to that lesson, and mark it Ready for lesson in the local board.",
          observableEvidence:
            "Observable evidence: In the local preview, the next lesson is identifiable, its note can be entered and remains associated with that lesson, and its readiness can be marked Ready for lesson.",
        },
      ],
    };
    const brief = `# Factory brief

## Outcome

Build a local between-lessons rehearsal prep board for independent music teachers. The primary journey lets a teacher see the next student, add a prep note, and mark that lesson Ready for lesson. Stay local and do not deploy.

## Acceptance criteria

- A teacher can identify the next student, add a prep note to that lesson, and mark it Ready for lesson in the local board.
- Observable evidence: In the local preview, the next lesson is identifiable, its note can be entered and remains associated with that lesson, and its readiness can be marked Ready for lesson.
`;

    expect(briefIntentCoverage(brief, intent)).toEqual({
      originalGoal: true,
      outcomes: [
        {
          id: "next_lesson_prep_ready",
          statement: true,
          observableEvidence: true,
        },
      ],
    });
    expect(ensureBriefContainsIntent(brief, intent)).toBe(brief);

    const wrappedBrief = brief.replace("its note can be entered", "its note can be\n  entered");
    expect(briefIntentCoverage(wrappedBrief, intent).outcomes[0]?.observableEvidence).toBe(true);
  });

  test.each(["planner prose", JSON.stringify({ status: "ready" })])(
    "uses visible entries inside genuine sections for recovered intent from %s",
    (raw) => {
      const recovered = recoverTeamRecommendation({
        raw,
        briefText: `# Factory brief

## Outcome

\`\`\`text
Wrong fenced outcome.
\`\`\`
<!-- Wrong commented outcome. -->
    Wrong indented outcome.
Build the real local app.

## Acceptance criteria

\`\`\`text
Wrong fenced evidence.
\`\`\`
<!-- Wrong commented evidence. -->
    Wrong indented evidence.
Observable evidence: A user can complete the real local journey.`,
      });
      expect(recovered).toMatchObject({
        status: "ready",
        intent: {
          originalGoal: "Build the real local app.",
          outcomes: [{ observableEvidence: "A user can complete the real local journey." }],
        },
      });
    },
  );

  test("valid needs_input wins even when the brief is incomplete", () => {
    expect(
      recoverTeamRecommendation({
        raw: JSON.stringify({
          schemaVersion: 1,
          status: "needs_input",
          openQuestions: ["Which visual direction should we use?"],
        }),
        briefText: "# Factory brief\n\n## Acceptance criteria\n\nTBD",
      }),
    ).toEqual({
      schemaVersion: 1,
      status: "needs_input",
      openQuestions: ["Which visual direction should we use?"],
    });
  });

  test("recovers an explicit empty needs_input only from a concrete brief question", () => {
    const raw = JSON.stringify({ schemaVersion: 1, status: "needs_input", openQuestions: [] });
    expect(
      recoverTeamRecommendation({
        raw,
        briefText: `# Factory brief

## Outcome

Build a local app.

## Open questions

Which visual direction should we use?

## Acceptance criteria

To finalize after remaining requirements are resolved.`,
      }),
    ).toEqual({
      schemaVersion: 1,
      status: "needs_input",
      openQuestions: ["Which visual direction should we use?"],
    });
    expect(recoverTeamRecommendation({ raw, briefText: BRIEF })).toBeNull();
  });

  test("keeps a valid needs_input with planner-only extra keys", () => {
    expect(
      recoverTeamRecommendation({
        raw: JSON.stringify({
          schemaVersion: 1,
          status: "needs_input",
          openQuestions: ["Which visual direction should we use?"],
          plannerNote: "remove before handoff",
        }),
        briefText: BRIEF,
      }),
    ).toEqual({
      schemaVersion: 1,
      status: "needs_input",
      openQuestions: ["Which visual direction should we use?"],
    });
  });
});
