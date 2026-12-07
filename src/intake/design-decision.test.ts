import { describe, expect, test } from "vitest";
import {
  STRUCTURED_DESIGN_DECISION_PROMPT_BLOCK,
  shortGoalDeclaresNoSuppliedDesign,
  shortGoalRequiresStructuredDesignDecision,
  validateStructuredDesignDecisionBrief,
} from "./design-decision.shared";

const RETAINED_UNSTRUCTURED_SECTION = `# Factory brief

## Experience and visual direction

No existing brand or design system was supplied; use the following audience- and job-grounded direction. Compare two plausible approaches: (1) a studio notebook, familiar and calm for jotting lesson thoughts, but at risk of decorative/paper-like clutter; (2) a rehearsal cue sheet, direct and action-oriented for checking readiness, but at risk of feeling like a generic task dashboard. Choose a restrained studio-notebook foundation with cue-sheet clarity: a quiet, warm workspace, strong typographic hierarchy, compact readable note area, and an unmistakable ready/not-ready status. Keep decoration subordinate to the note and the next action. Use a distinctive but restrained ink-and-paper base with one warm, high-contrast readiness accent; verify contrast and do not rely on color alone. Build a small, coherent product-specific system around readable type, consistent spacing, clear focus states, and simple status/control patterns. Treat this comparison as proportionate product reasoning, not external research; do not fetch external references.

## Open questions

None.`;

const VALID_SECTION = `## Experience and visual direction

Direction A: Studio notebook
Direction A fit: Studio notebook composition supports independent teachers jotting lesson preparation notes calmly.
Direction A tradeoff: Risk — Studio notebook texture can add decorative clutter around the next action.
Direction B: Rehearsal cue sheet
Direction B fit: Rehearsal cue sheet density makes lesson readiness direct and scannable.
Direction B tradeoff: Risk - Rehearsal cue sheet structure can feel like a generic task dashboard.
Selected direction: A
Selection reason: Studio notebook best supports the teacher's reflective preparation job while keeping readiness clear.
Product system: Build a product-specific system with compact layout, readable typography, status roles, and accessible interaction.
System axis 1: composition — put the next lesson first in a compact queue
System axis 2: status — keep readiness persistent and clearly differentiated
Generic inheritance: Reject — do not inherit a generic preset, template, theme, or Factory/OpenFactory identity.
Research scope: Proportionate — the independent-teacher audience and lesson-preparation job provide enough grounding; no external references are needed.`;

const NO_SUPPLIED_DESIGN_STATEMENT =
  "No design system, brand, visual direction, or visual reference was supplied.";

const VALID_BRIEF = `# Factory brief

${VALID_SECTION}

## Open questions

None.`;

const VALID_NO_SUPPLIED_BRIEF = VALID_BRIEF.replace(
  "## Experience and visual direction",
  `## Experience and visual direction\n\n${NO_SUPPLIED_DESIGN_STATEMENT}`,
);

function replaceLine(brief: string, label: string, replacement: string): string {
  return brief.replace(
    new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*$`, "m"),
    replacement,
  );
}

function briefWithSelectedProductSystemOwner(name: string, productSystem: string): string {
  return [
    ["Direction A:", `Direction A: ${name}`],
    [
      "Direction A fit:",
      `Direction A fit: ${name} supports the teacher's lesson-preparation workflow with a calm, scannable working surface.`,
    ],
    [
      "Direction A tradeoff:",
      `Direction A tradeoff: Risk — ${name} can make reflective lesson notes feel too operational for the teacher.`,
    ],
    [
      "Selection reason:",
      `Selection reason: ${name} best supports the teacher's immediate lesson-preparation job while keeping readiness clear.`,
    ],
    ["Product system:", `Product system: ${productSystem}`],
  ].reduce((brief, [label, line]) => replaceLine(brief, label!, line!), VALID_BRIEF);
}

describe("structured intake design decision", () => {
  test("prompts for an exact distinctive direction-name word in every fit and tradeoff", () => {
    for (const label of [
      "Direction A fit:",
      "Direction A tradeoff:",
      "Direction B fit:",
      "Direction B tradeoff:",
    ]) {
      const line = STRUCTURED_DESIGN_DECISION_PROMPT_BLOCK.split("\n").find((item) =>
        item.startsWith(label),
      );
      expect(line).toContain("at least one exact distinctive word copied from Direction");
      expect(line).not.toMatch(/name or motif/i);
    }
  });

  test("prompts for exactly one of the three owned Product system shapes", () => {
    const line = STRUCTURED_DESIGN_DECISION_PROMPT_BLOCK.split("\n").find((item) =>
      item.startsWith("Product system:"),
    );
    expect(line).toContain('"product-specific system"');
    expect(line).toContain('"product-specific visual system"');
    expect(line).toContain('"product-specific <full exact selected direction name> system"');
    expect(line).toContain("choose exactly one");
    expect(line).toContain("three mutually exclusive literal shapes");
    expect(line).toContain('never combine "visual" with the selected direction name');
    expect(line).toContain("audience and job prose follows");
  });

  test.each([
    "No visual direction or existing brand is supplied.",
    "No existing brand or design system was provided.",
    "No visual reference is supplied.",
    "Research proportionately and compare two grounded directions.",
    "Use the supplied editorial reference, but compare two visual directions for the final choice.",
  ])("requires the structured decision for explicit new-product design input: %s", (goal) => {
    expect(shortGoalRequiresStructuredDesignDecision(goal)).toBe(true);
  });

  test.each([
    "Use a warm editorial direction with dense cue-sheet typography.",
    "Preserve the supplied Cadence brand and tokens.",
    "Compare the product requirements with two competitor workflows.",
    "No deployment direction was supplied.",
    "",
  ])("does not gate compatible goals without the reserved trigger: %s", (goal) => {
    expect(shortGoalRequiresStructuredDesignDecision(goal)).toBe(false);
  });

  test("keeps the no-supplied detector distinct from compare-two", () => {
    expect(shortGoalDeclaresNoSuppliedDesign("No visual reference is supplied.")).toBe(true);
    expect(
      shortGoalDeclaresNoSuppliedDesign(
        "Use the supplied editorial reference, but compare two visual directions.",
      ),
    ).toBe(false);
    expect(
      shortGoalRequiresStructuredDesignDecision(
        "Use the supplied editorial reference, but compare two visual directions.",
      ),
    ).toBe(true);
  });

  test("accepts exactly one ordered, substantive decision section", () => {
    expect(validateStructuredDesignDecisionBrief(VALID_BRIEF)).toEqual({
      ok: true,
      decision: expect.objectContaining({
        directionA: "Studio notebook",
        directionB: "Rehearsal cue sheet",
        selectedDirection: "A",
        systemAxis1: "composition — put the next lesson first in a compact queue",
        systemAxis2: "status — keep readiness persistent and clearly differentiated",
      }),
    });
  });

  test("binds fit and tradeoff to an exact distinctive word from the direction name", () => {
    const oneWordBound = replaceLine(
      replaceLine(
        VALID_BRIEF,
        "Direction A fit:",
        "Direction A fit: Notebook supports the teacher's reflective lesson-preparation workflow.",
      ),
      "Direction A tradeoff:",
      "Direction A tradeoff: Risk — Notebook texture can add decorative clutter around the next action.",
    );
    expect(validateStructuredDesignDecisionBrief(oneWordBound)).toMatchObject({ ok: true });

    const semanticParaphrase = replaceLine(
      VALID_BRIEF,
      "Direction A fit:",
      "Direction A fit: A calm paper journal supports the teacher's reflective lesson-preparation workflow.",
    );
    expect(validateStructuredDesignDecisionBrief(semanticParaphrase)).toEqual({
      ok: false,
      reason: "Direction A fit must substantively explain why Direction A fits.",
    });
  });

  test("accepts the ASCII hyphen separator for a fixed axis", () => {
    const brief = replaceLine(
      VALID_BRIEF,
      "System axis 2:",
      "System axis 2: status - keep readiness persistent and clearly differentiated",
    );
    expect(validateStructuredDesignDecisionBrief(brief)).toMatchObject({ ok: true });
  });

  test("allows a concrete decision to mention one or two canonical axis words", () => {
    const brief = replaceLine(
      VALID_BRIEF,
      "System axis 1:",
      "System axis 1: composition — make composition and status cues serve the teacher's next lesson job",
    );
    expect(validateStructuredDesignDecisionBrief(brief)).toMatchObject({ ok: true });
  });

  test("requires both fixed system axes after Product system", () => {
    expect(
      validateStructuredDesignDecisionBrief(VALID_BRIEF.replace(/^System axis 2:.*\n/m, "")),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining("System axis 2:"),
    });
  });

  test("does not infer fixed axes from free Product system prose", () => {
    const withoutAxes = VALID_BRIEF.replace(/^System axis [12]:.*\n?/gm, "");
    expect(validateStructuredDesignDecisionBrief(withoutAxes)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("System axis 1:"),
    });
  });

  test("requires a visible no-supplied statement only when immutable context requires it", () => {
    expect(
      validateStructuredDesignDecisionBrief(VALID_BRIEF, {
        requireNoSuppliedDesignStatement: true,
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining("visibly state") });
    expect(
      validateStructuredDesignDecisionBrief(VALID_NO_SUPPLIED_BRIEF, {
        requireNoSuppliedDesignStatement: true,
      }),
    ).toMatchObject({ ok: true });
    expect(
      validateStructuredDesignDecisionBrief(VALID_BRIEF, {
        requireNoSuppliedDesignStatement: false,
      }),
    ).toMatchObject({ ok: true });
  });

  test.each([
    ["comment", `<!-- ${NO_SUPPLIED_DESIGN_STATEMENT} -->`],
    ["fence", `\`\`\`text\n${NO_SUPPLIED_DESIGN_STATEMENT}\n\`\`\``],
    ["indented code", `    ${NO_SUPPLIED_DESIGN_STATEMENT}`],
  ])("does not accept a no-supplied claim hidden in %s", (_name, hiddenClaim) => {
    const brief = VALID_BRIEF.replace(
      "## Experience and visual direction",
      `## Experience and visual direction\n\n${hiddenClaim}`,
    );
    expect(
      validateStructuredDesignDecisionBrief(brief, {
        requireNoSuppliedDesignStatement: true,
      }),
    ).toMatchObject({ ok: false, reason: expect.stringContaining("visibly state") });
  });

  test("rejects the retained prose-only TC-128 design section", () => {
    expect(validateStructuredDesignDecisionBrief(RETAINED_UNSTRUCTURED_SECTION)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("Direction A:"),
    });
  });

  test.each([
    ["missing section", VALID_BRIEF.replace(VALID_SECTION, "")],
    ["duplicate section", `${VALID_BRIEF}\n\n${VALID_SECTION}`],
    ["missing label", VALID_BRIEF.replace(/^Direction A fit:.*\n/m, "")],
    [
      "duplicate label",
      VALID_BRIEF.replace(
        /^Direction B:/m,
        "Direction A fit: Studio notebook helps teachers prepare lessons.\nDirection B:",
      ),
    ],
    [
      "out of order",
      VALID_BRIEF.replace(
        /^Direction A fit:.*\nDirection A tradeoff:.*$/m,
        "Direction A tradeoff: Risk — Studio notebook texture can add clutter.\nDirection A fit: Studio notebook supports lesson preparation.",
      ),
    ],
    ["empty", replaceLine(VALID_BRIEF, "Selection reason:", "Selection reason:")],
    ["placeholder", replaceLine(VALID_BRIEF, "Selection reason:", "Selection reason: TBD")],
    [
      "prompt placeholder",
      replaceLine(
        VALID_BRIEF,
        "Selection reason:",
        "Selection reason: <substantive reason that names the selected direction or motif>",
      ),
    ],
    [
      "oversize",
      replaceLine(VALID_BRIEF, "Selection reason:", `Selection reason: ${"reason ".repeat(100)}`),
    ],
  ])("fails closed for a %s contract", (_name, brief) => {
    expect(validateStructuredDesignDecisionBrief(brief)).toMatchObject({ ok: false });
  });

  test("ignores labels hidden in comments, fences, indented code, and other sections", () => {
    const hidden = `# Factory brief

## Outcome

Direction A: Outcome prose cannot satisfy the design contract.

## Experience and visual direction

<!--
${VALID_SECTION.replace("## Experience and visual direction\n\n", "")}
-->

\`\`\`md
${VALID_SECTION.replace("## Experience and visual direction\n\n", "")}
\`\`\`

    Direction A: Indented example

## Open questions

None.`;
    expect(validateStructuredDesignDecisionBrief(hidden)).toMatchObject({ ok: false });
  });

  test("does not treat a same-marker fence with an info suffix as a closing fence", () => {
    const fenced = `# Factory brief

\`\`\`text
## Experience and visual direction
\`\`\`js
${VALID_SECTION.replace("## Experience and visual direction\n\n", "")}
\`\`\`

## Open questions

None.`;
    expect(validateStructuredDesignDecisionBrief(fenced)).toMatchObject({ ok: false });
  });

  test.each([
    ["generic names", replaceLine(VALID_BRIEF, "Direction A:", "Direction A: Option one")],
    [
      "functional labels without a concrete visual motif",
      replaceLine(VALID_BRIEF, "Direction A:", "Direction A: Lesson status"),
    ],
    ["duplicate names", replaceLine(VALID_BRIEF, "Direction B:", "Direction B: Studio notebook")],
    [
      "reordered duplicate motif names",
      replaceLine(VALID_BRIEF, "Direction B:", "Direction B: Notebook studio"),
    ],
    [
      "fit without an exact distinctive direction-name word",
      replaceLine(
        VALID_BRIEF,
        "Direction A fit:",
        "Direction A fit: This is calm and useful for independent teachers.",
      ),
    ],
    [
      "fit that directly rejects its own direction",
      replaceLine(
        VALID_BRIEF,
        "Direction A fit:",
        "Direction A fit: Studio notebook does not fit the teacher workflow and should be avoided completely.",
      ),
    ],
    [
      "tradeoff without Risk prefix",
      replaceLine(
        VALID_BRIEF,
        "Direction A tradeoff:",
        "Direction A tradeoff: Studio notebook texture can add decorative clutter.",
      ),
    ],
    [
      "negated tradeoff",
      replaceLine(
        VALID_BRIEF,
        "Direction A tradeoff:",
        "Direction A tradeoff: Risk — no risk of Studio notebook clutter.",
      ),
    ],
    [
      "modified negated tradeoff",
      replaceLine(
        VALID_BRIEF,
        "Direction A tradeoff:",
        "Direction A tradeoff: Risk — Studio notebook has no meaningful downside because every choice remains perfectly safe.",
      ),
    ],
    [
      "invalid selection",
      replaceLine(VALID_BRIEF, "Selected direction:", "Selected direction: Studio notebook"),
    ],
    [
      "reason bound only to other option",
      replaceLine(
        VALID_BRIEF,
        "Selection reason:",
        "Selection reason: Rehearsal cue sheet makes readiness direct for teachers.",
      ),
    ],
    [
      "selection reason that says the other direction is better",
      replaceLine(
        VALID_BRIEF,
        "Selection reason:",
        "Selection reason: Studio notebook is selected, although rehearsal cue sheet better supports the teacher's job.",
      ),
    ],
    [
      "selection reason without target-user or job grounding",
      replaceLine(
        VALID_BRIEF,
        "Selection reason:",
        "Selection reason: Studio notebook is selected because it provides a calmer and clearer hierarchy overall.",
      ),
    ],
    [
      "symmetric decision",
      VALID_BRIEF.replace(
        /^## Open questions/m,
        "Blend both directions equally for the final visual system.\n\n## Open questions",
      ),
    ],
    [
      "both full identities blended without a both keyword",
      VALID_BRIEF.replace(
        /^## Open questions/m,
        "Blend Studio notebook and Rehearsal cue sheet into the final direction.\n\n## Open questions",
      ),
    ],
    [
      "non-affirmative product system",
      replaceLine(
        VALID_BRIEF,
        "Product system:",
        "Product system: Do not build a product-specific system with layout and typography.",
      ),
    ],
    [
      "directly negated product-specific system",
      replaceLine(
        VALID_BRIEF,
        "Product system:",
        "Product system: Build no product-specific system with layout, typography, or accessible interaction.",
      ),
    ],
    [
      "generic inheritance not rejected",
      replaceLine(
        VALID_BRIEF,
        "Generic inheritance:",
        "Generic inheritance: Use a generic preset for speed.",
      ),
    ],
    [
      "affirmative generic inheritance after Reject",
      replaceLine(
        VALID_BRIEF,
        "Generic inheritance:",
        "Generic inheritance: Reject — use the Factory identity as a shortcut for consistency.",
      ),
    ],
    [
      "contradictory later generic inheritance",
      replaceLine(
        VALID_BRIEF,
        "Generic inheritance:",
        "Generic inheritance: Reject — do not inherit a generic preset for the base; but use Factory identity for the controls.",
      ),
    ],
    [
      "affirmative generic inheritance elsewhere in the section",
      VALID_BRIEF.replace(
        /^## Open questions/m,
        "Use the Quiet Factory identity for the status controls.\n\n## Open questions",
      ),
    ],
    [
      "passive Factory adoption elsewhere in the section",
      VALID_BRIEF.replace(
        /^## Open questions/m,
        "Factory identity will be used for the status controls.\n\n## Open questions",
      ),
    ],
    [
      "passive Factory adoption appended to the rejection field",
      replaceLine(
        VALID_BRIEF,
        "Generic inheritance:",
        "Generic inheritance: Reject — do not inherit a generic preset, template, theme, or Factory/OpenFactory identity. Factory identity will be used for the status controls.",
      ),
    ],
    [
      "double-negated Factory adoption",
      replaceLine(
        VALID_BRIEF,
        "Generic inheritance:",
        "Generic inheritance: Reject — do not avoid using Factory identity for familiar controls.",
      ),
    ],
    [
      "unbounded research",
      replaceLine(
        VALID_BRIEF,
        "Research scope:",
        "Research scope: Proportionate — research some visual ideas.",
      ),
    ],
    [
      "research prompt placeholder",
      replaceLine(
        VALID_BRIEF,
        "Research scope:",
        "Research scope: Proportionate — <bounded audience/job/supplied-evidence/no-external-reference/gap rationale>",
      ),
    ],
    [
      "unlimited research despite an audience noun",
      replaceLine(
        VALID_BRIEF,
        "Research scope:",
        "Research scope: Proportionate — use unlimited research and ignore the teacher job until a direction feels right.",
      ),
    ],
    [
      "maximal external research before the user job",
      replaceLine(
        VALID_BRIEF,
        "Research scope:",
        "Research scope: Proportionate — investigate as much external research as possible before considering the teacher job.",
      ),
    ],
  ])("rejects %s", (_name, brief) => {
    expect(validateStructuredDesignDecisionBrief(brief)).toMatchObject({ ok: false });
  });

  test("accepts selecting B when its name binds the reason", () => {
    const selectedB = replaceLine(
      replaceLine(VALID_BRIEF, "Selected direction:", "Selected direction: B"),
      "Selection reason:",
      "Selection reason: Rehearsal cue sheet makes the teacher's readiness decision direct and scannable.",
    );
    expect(validateStructuredDesignDecisionBrief(selectedB)).toMatchObject({
      ok: true,
      decision: { selectedDirection: "B" },
    });
  });

  test("accepts free Product system prose when fixed axes carry the design decisions", () => {
    const liveProductSystem = replaceLine(
      VALID_BRIEF,
      "Product system:",
      "Product system: Build a product-specific system for independent music teachers.",
    );
    expect(validateStructuredDesignDecisionBrief(liveProductSystem)).toMatchObject({ ok: true });
  });

  test("accepts the live information-hierarchy product-system vocabulary", () => {
    const liveProductSystem = replaceLine(
      VALID_BRIEF,
      "Product system:",
      "Product system: Build a product-specific system with a preparation-to-readiness information hierarchy and compact, music-studio-inspired note and status treatments.",
    );
    expect(validateStructuredDesignDecisionBrief(liveProductSystem)).toMatchObject({ ok: true });
  });

  test.each([
    "Product system: Build a product-specific system with compact layout, readable typography, status roles, and accessible interaction.",
    "Product system: Develop a product-specific visual system with compact layout, readable typography, status roles, and accessible interaction.",
    "Product system: Create a product-specific studio-notebook system with compact layout, readable typography, status roles, and accessible interaction.",
  ])("accepts the bare and visual product-system ownership forms: %s", (productSystem) => {
    expect(
      validateStructuredDesignDecisionBrief(
        replaceLine(VALID_BRIEF, "Product system:", productSystem),
      ),
    ).toMatchObject({ ok: true });
  });

  test("accepts the third live Product system line with fixed composition and status axes", () => {
    const selectedB = [
      ["Direction B:", "Direction B: Studio Ready Board"],
      [
        "Direction B fit:",
        "Direction B fit: Studio Ready Board makes the lesson readiness decision direct and scannable for the teacher.",
      ],
      [
        "Direction B tradeoff:",
        "Direction B tradeoff: Risk — Studio Ready Board can feel operational for reflective lesson preparation.",
      ],
      ["Selected direction:", "Selected direction: B"],
      [
        "Selection reason:",
        "Selection reason: Studio Ready Board foregrounds the teacher's lesson-readiness job while keeping the preparation note attached.",
      ],
      [
        "Product system:",
        "Product system: Create a product-specific Studio Ready Board system with a next-lesson-first information hierarchy and a compact, unmistakable readiness status; use a responsive single-column lesson card whose note-entry and ready-marking actions remain distinct and keyboard accessible.",
      ],
      [
        "System axis 1:",
        "System axis 1: composition — put the next lesson first in a compact queue",
      ],
      [
        "System axis 2:",
        "System axis 2: status — keep readiness persistent and clearly differentiated",
      ],
    ].reduce((brief, [label, line]) => replaceLine(brief, label!, line!), VALID_BRIEF);

    expect(validateStructuredDesignDecisionBrief(selectedB)).toMatchObject({ ok: true });
  });

  test("rejects the unselected direction as product-system owner", () => {
    const selectedB = [
      ["Selected direction:", "Selected direction: B"],
      [
        "Selection reason:",
        "Selection reason: Rehearsal cue sheet makes the teacher's lesson readiness decision direct and scannable.",
      ],
      [
        "Product system:",
        "Product system: Build a product-specific Studio notebook system with compact layout, readable typography, status roles, and accessible interaction.",
      ],
    ].reduce((brief, [label, line]) => replaceLine(brief, label!, line!), VALID_BRIEF);

    expect(validateStructuredDesignDecisionBrief(selectedB)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("full selected direction name"),
    });
  });

  test("rejects the live combined selected-name and visual Product system modifier", () => {
    const brief = briefWithSelectedProductSystemOwner(
      "Rehearsal Desk",
      "Build only a product-specific Rehearsal Desk visual system for the teacher's lesson-preparation job.",
    );
    expect(validateStructuredDesignDecisionBrief(brief)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("full selected direction name"),
    });
  });

  test.each([
    "Product system: Build a product-specific Studio system with compact layout, readable typography, status roles, and accessible interaction.",
    "Product system: Build a product-specific Notebook Studio system with compact layout, readable typography, status roles, and accessible interaction.",
    "Product system: Build a product-specific arbitrary system with compact layout, readable typography, status roles, and accessible interaction.",
    "Product system: Build a product-specific tailored system with compact layout, readable typography, status roles, and accessible interaction.",
    "Product system: Build a product-specific teacher-first system with compact layout, readable typography, status roles, and accessible interaction.",
    "Product system: Build a product-specific generic system with compact layout, readable typography, status roles, and accessible interaction.",
    "Product system: Build a product-specific preset system with compact layout, readable typography, status roles, and accessible interaction.",
    "Product system: Build a product-specific template system with compact layout, readable typography, status roles, and accessible interaction.",
    "Product system: Build a product-specific theme system with compact layout, readable typography, status roles, and accessible interaction.",
    "Product system: Build a product-specific Factory system with compact layout, readable typography, status roles, and accessible interaction.",
    "Product system: Build a product-specific OpenFactory system with compact layout, readable typography, status roles, and accessible interaction.",
    "Product system: Build a product-specific Quiet Factory system with compact layout, readable typography, status roles, and accessible interaction.",
  ])("rejects an unowned product-system modifier: %s", (productSystem) => {
    expect(
      validateStructuredDesignDecisionBrief(
        replaceLine(VALID_BRIEF, "Product system:", productSystem),
      ),
    ).toMatchObject({
      ok: false,
      reason: expect.stringContaining("full selected direction name"),
    });
  });

  test.each([
    "Factory Control Board",
    "OpenFactory Studio Ledger",
    "Quiet Factory Notebook",
    "Generic Theme Ledger",
  ])("rejects a reserved exact selected-name product-system modifier: %s", (name) => {
    const brief = briefWithSelectedProductSystemOwner(
      name,
      `Build a product-specific ${name} system with compact layout, readable typography, status roles, and accessible interaction.`,
    );
    expect(validateStructuredDesignDecisionBrief(brief)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("full selected direction name"),
    });
  });

  test("rejects a negated exact selected-name product-system construction", () => {
    const brief = replaceLine(
      VALID_BRIEF,
      "Product system:",
      "Product system: Build no product-specific Studio notebook system with compact layout, readable typography, status roles, and accessible interaction.",
    );
    expect(validateStructuredDesignDecisionBrief(brief)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("affirmatively construct"),
    });
  });

  test("allows unrelated product-specific adjective uses after an owned system phrase", () => {
    const brief = replaceLine(
      VALID_BRIEF,
      "Product system:",
      "Product system: Build a product-specific Studio notebook system with compact layout, readable typography, and product-specific status roles for accessible interaction.",
    );
    expect(validateStructuredDesignDecisionBrief(brief)).toMatchObject({ ok: true });
  });

  test("allows unrelated product-specific adjective uses before an owned system phrase", () => {
    const brief = replaceLine(
      VALID_BRIEF,
      "Product system:",
      "Product system: Build product-specific status roles into a product-specific Studio notebook system with compact layout, readable typography, and accessible interaction.",
    );
    expect(validateStructuredDesignDecisionBrief(brief)).toMatchObject({ ok: true });
  });

  test("rejects an additional shaped system phrase with an unowned modifier", () => {
    const brief = replaceLine(
      VALID_BRIEF,
      "Product system:",
      "Product system: Build a product-specific Studio notebook system with compact layout, readable typography, and status roles, plus a product-specific arbitrary system for accessible interaction.",
    );
    expect(validateStructuredDesignDecisionBrief(brief)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("full selected direction name"),
    });
  });

  test.each([
    ["layout", "layout — put the next lesson first in a compact queue"],
    [
      "information hierarchy",
      "information hierarchy — put the next lesson first in a compact queue",
    ],
    ["readiness", "readiness — keep readiness persistent and clearly differentiated"],
  ])("rejects the noncanonical %s axis alias", (_name, value) => {
    const brief = replaceLine(VALID_BRIEF, "System axis 1:", `System axis 1: ${value}`);
    expect(validateStructuredDesignDecisionBrief(brief)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("exact supported axis name"),
    });
  });

  test.each([
    ["empty", "System axis 1:"],
    ["placeholder", "System axis 1: composition — TBD"],
    [
      "copied canonical list",
      "System axis 1: composition — composition density typography color status components interaction responsive accessibility",
    ],
    [
      "prefixed copied canonical list",
      "System axis 1: composition — use composition density typography color status components interaction responsive accessibility",
    ],
    [
      "suffixed copied canonical list",
      "System axis 1: composition — composition density typography color status components interaction responsive accessibility choices",
    ],
    [
      "adorned copied canonical list",
      "System axis 1: composition — use composition density typography color status components interaction responsive accessibility as product choices",
    ],
    ["compact keyword", "System axis 1: composition — compact"],
    ["treatment keyword", "System axis 2: status — treatment"],
    ["same axis", "System axis 2: composition — keep the page hierarchy compact and direct"],
    ["same decision", "System axis 2: status — PUT the next-lesson first in a compact queue."],
    [
      "oversize",
      `System axis 1: composition — ${"keep the primary lesson action visibly first ".repeat(20)}`,
    ],
  ])("rejects a %s fixed-axis contract", (_name, line) => {
    const label = line.startsWith("System axis 2:") ? "System axis 2:" : "System axis 1:";
    expect(
      validateStructuredDesignDecisionBrief(replaceLine(VALID_BRIEF, label, line)),
    ).toMatchObject({ ok: false });
  });

  test("rejects duplicated and out-of-order fixed axes", () => {
    const duplicate = VALID_BRIEF.replace(
      /^System axis 2:/m,
      "System axis 1: status — keep readiness persistent and clearly differentiated\nSystem axis 2:",
    );
    expect(validateStructuredDesignDecisionBrief(duplicate)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("repeats System axis 1:"),
    });

    const outOfOrder = VALID_BRIEF.replace(
      /^System axis 1:.*\nSystem axis 2:.*$/m,
      "System axis 2: status — keep readiness persistent and clearly differentiated\nSystem axis 1: composition — put the next lesson first in a compact queue",
    );
    expect(validateStructuredDesignDecisionBrief(outOfOrder)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("required fixed order"),
    });
  });

  test.each([
    [
      "fence",
      "```text\nSystem axis 1: composition — put the next lesson first in a compact queue\n```",
    ],
    [
      "comment",
      "<!-- System axis 1: composition — put the next lesson first in a compact queue -->",
    ],
    [
      "indented code",
      "    System axis 1: composition — put the next lesson first in a compact queue",
    ],
  ])("does not accept a fixed axis hidden in %s", (_name, hiddenAxis) => {
    const brief = VALID_BRIEF.replace(/^System axis 1:.*$/m, hiddenAxis);
    expect(validateStructuredDesignDecisionBrief(brief)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("System axis 1:"),
    });
  });
});

describe("KalFactory product identity", () => {
  test("uses the current product name in the visible design prompt", () => {
    expect(STRUCTURED_DESIGN_DECISION_PROMPT_BLOCK).toContain("KalFactory identity");
    expect(STRUCTURED_DESIGN_DECISION_PROMPT_BLOCK).not.toContain("OpenFactory");
  });

  test.each(["KalFactory", "OpenFactory"])("keeps the identity-inheritance rule for %s", (name) => {
    const brief = replaceLine(
      VALID_BRIEF,
      "Generic inheritance:",
      `Generic inheritance: Reject — do not inherit the ${name} identity or theme.`,
    );
    expect(validateStructuredDesignDecisionBrief(brief).ok).toBe(true);
    const inherited = replaceLine(
      brief,
      "Generic inheritance:",
      `Generic inheritance: Reject — do not inherit a generic template; also reuse ${name} identity.`,
    );
    expect(validateStructuredDesignDecisionBrief(inherited).ok).toBe(false);
  });
});
