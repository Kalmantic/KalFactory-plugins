import { describe, expect, test } from "vitest";
import {
  ensureBriefHasExactConstraints,
  ensureBriefHasStagedDocumentProvenance,
  extractBriefExactConstraints,
  extractExactConstraintsFromShortGoal,
  extractStagedDocumentProvenance,
} from "./brief-provenance.shared";
import {
  stagedDocumentProvenanceDigest,
  stagedDocumentProvenanceExpectation,
} from "./brief-provenance.server";

const BRIEF = `# Factory brief

## Outcome

Build a research-backed lesson planner.

## Constraints and source material

Keep the teacher's supplied observations and category notes as source material.

## Acceptance criteria

The design cites its source material.
`;

const DOCUMENTS = [
  {
    fileName: "teacher-observations.md",
    relativePath:
      ".openfactory/intake/intake_aaaaaaaaaaaaaaaaaaaaaaaa/uploads/teacher-observations.md",
    sha256: "1".repeat(64),
    size: 123,
  },
  {
    fileName: "2-teacher-observations.md",
    relativePath:
      ".openfactory/intake/intake_aaaaaaaaaaaaaaaaaaaaaaaa/uploads/2-teacher-observations.md",
    sha256: "2".repeat(64),
    size: 456,
  },
] as const;

const PROVENANCE_START = "<!-- factory:attached-requirement-files:start -->";
const PROVENANCE_END = "<!-- factory:attached-requirement-files:end -->";
const EXISTING_BLOCK = `${PROVENANCE_START}
### Attached requirement files

- \`old.md\` — \`.openfactory/intake/intake_old/uploads/old.md\`; SHA-256 \`${"0".repeat(64)}\`; 3 bytes
${PROVENANCE_END}`;

describe("Factory brief staged-document provenance", () => {
  test("round-trips exact stored metadata from the managed block", () => {
    const brief = ensureBriefHasStagedDocumentProvenance(BRIEF, DOCUMENTS);

    expect(extractStagedDocumentProvenance(brief)).toEqual(DOCUMENTS);
  });

  test("extracts no requirements when the managed block is absent", () => {
    expect(extractStagedDocumentProvenance(BRIEF)).toEqual([]);
    expect(stagedDocumentProvenanceExpectation(BRIEF)).toBeNull();
  });

  test("binds ordered canonical path, digest, and size metadata without display names", () => {
    const expected = stagedDocumentProvenanceExpectation(
      ensureBriefHasStagedDocumentProvenance(BRIEF, DOCUMENTS),
    );
    const reordered = stagedDocumentProvenanceExpectation(
      ensureBriefHasStagedDocumentProvenance(BRIEF, [...DOCUMENTS].reverse()),
    );

    expect(expected).toEqual({
      relativePaths: DOCUMENTS.map((document) => document.relativePath),
      digest: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(
      stagedDocumentProvenanceDigest(
        DOCUMENTS.map((document) => ({ ...document, fileName: `ignored-${document.fileName}` })),
      ),
    ).toBe(expected?.digest);
    expect(reordered?.digest).not.toBe(expected?.digest);
  });

  test("rejects malformed managed rows", () => {
    const brief = ensureBriefHasStagedDocumentProvenance(BRIEF, DOCUMENTS).replace(
      `SHA-256 \`${"1".repeat(64)}\`; 123 bytes`,
      `SHA-256 ${"1".repeat(64)}; 123 bytes`,
    );

    expect(() => extractStagedDocumentProvenance(brief)).toThrow(
      "The Factory brief contains an invalid attached-files provenance block.",
    );
  });

  test("rejects a non-canonical stored requirement path", () => {
    const brief = ensureBriefHasStagedDocumentProvenance(BRIEF, DOCUMENTS).replace(
      DOCUMENTS[0].relativePath,
      "specs/teacher-observations.md",
    );

    expect(() => extractStagedDocumentProvenance(brief)).toThrow(
      "The Factory brief contains an invalid attached-files provenance block.",
    );
  });

  test("rejects duplicate stored relative paths", () => {
    const brief = ensureBriefHasStagedDocumentProvenance(BRIEF, DOCUMENTS).replace(
      `- \`${DOCUMENTS[1].fileName}\` — \`${DOCUMENTS[1].relativePath}\`; SHA-256 \`${DOCUMENTS[1].sha256}\`; ${DOCUMENTS[1].size} bytes`,
      `- \`${DOCUMENTS[0].fileName}\` — \`${DOCUMENTS[0].relativePath}\`; SHA-256 \`${DOCUMENTS[1].sha256}\`; ${DOCUMENTS[1].size} bytes`,
    );

    expect(() => extractStagedDocumentProvenance(brief)).toThrow(/duplicate path/i);
  });

  test("renders exact metadata in stored order inside source constraints", () => {
    const result = ensureBriefHasStagedDocumentProvenance(BRIEF, DOCUMENTS);

    const sourceText =
      "Keep the teacher's supplied observations and category notes as source material.";
    const firstPath = DOCUMENTS[0].relativePath;
    const secondPath = DOCUMENTS[1].relativePath;
    expect(result.indexOf(sourceText)).toBeLessThan(result.indexOf(firstPath));
    expect(result.indexOf(firstPath)).toBeLessThan(result.indexOf(secondPath));
    expect(result.indexOf(secondPath)).toBeLessThan(result.indexOf("## Acceptance criteria"));
    expect(result).toContain(
      `- \`teacher-observations.md\` — \`${firstPath}\`; SHA-256 \`${"1".repeat(64)}\`; 123 bytes`,
    );
    expect(result).toContain(
      `- \`2-teacher-observations.md\` — \`${secondPath}\`; SHA-256 \`${"2".repeat(64)}\`; 456 bytes`,
    );
  });

  test("replaces its sentinel block idempotently and preserves surrounding content", () => {
    const first = ensureBriefHasStagedDocumentProvenance(BRIEF, DOCUMENTS);
    expect(ensureBriefHasStagedDocumentProvenance(first, DOCUMENTS)).toBe(first);

    const updated = ensureBriefHasStagedDocumentProvenance(first, [
      { ...DOCUMENTS[0], sha256: "3".repeat(64), size: 789 },
    ]);
    expect(updated).toContain("## Outcome\n\nBuild a research-backed lesson planner.");
    expect(updated).toContain("## Acceptance criteria\n\nThe design cites its source material.");
    expect(updated.match(/factory:attached-requirement-files:start/g)).toHaveLength(1);
    expect(updated.match(/factory:attached-requirement-files:end/g)).toHaveLength(1);
    expect(updated).toContain(`SHA-256 \`${"3".repeat(64)}\`; 789 bytes`);
    expect(updated).not.toContain("2-teacher-observations.md");
  });

  test("leaves a brief with no staged documents byte-for-byte unchanged", () => {
    expect(ensureBriefHasStagedDocumentProvenance(BRIEF, [])).toBe(BRIEF);
  });

  test("adds a missing constraints section before later canonical headings", () => {
    const withoutConstraints = BRIEF.replace(
      /## Constraints and source material[\s\S]*?(?=## Acceptance criteria)/,
      "",
    );
    const result = ensureBriefHasStagedDocumentProvenance(withoutConstraints, [DOCUMENTS[0]]);

    expect(result.indexOf("## Outcome")).toBeLessThan(
      result.indexOf("## Constraints and source material"),
    );
    expect(result.indexOf("## Constraints and source material")).toBeLessThan(
      result.indexOf("## Acceptance criteria"),
    );
    expect(result).toContain("Build a research-backed lesson planner.");
    expect(result).toContain("The design cites its source material.");
  });

  test("does not mistake aliases or path superstrings for its managed provenance", () => {
    const misleading = BRIEF.replace(
      "Keep the teacher's supplied observations and category notes as source material.",
      `The planner guessed specs/teacher-observations.md and ${DOCUMENTS[0].relativePath}.bak.`,
    );
    const result = ensureBriefHasStagedDocumentProvenance(misleading, [DOCUMENTS[0]]);

    expect(result).toContain("specs/teacher-observations.md");
    expect(result).toContain(`${DOCUMENTS[0].relativePath}.bak`);
    expect(result).toContain(`— \`${DOCUMENTS[0].relativePath}\`; SHA-256`);
    expect(result.match(/factory:attached-requirement-files:start/g)).toHaveLength(1);
  });

  test("rejects duplicate canonical relative paths even when display names differ", () => {
    expect(() =>
      ensureBriefHasStagedDocumentProvenance(BRIEF, [
        DOCUMENTS[0],
        { ...DOCUMENTS[1], relativePath: DOCUMENTS[0].relativePath },
      ]),
    ).toThrow(/duplicate path.*teacher-observations\.md/i);
  });

  test.each([
    {
      name: "under Outcome",
      brief: BRIEF.replace(
        "Build a research-backed lesson planner.",
        `Build a research-backed lesson planner.\n\n${EXISTING_BLOCK}`,
      ),
    },
    { name: "after Acceptance criteria", brief: `${BRIEF}\n${EXISTING_BLOCK}\n` },
    {
      name: "with inline markers",
      brief: BRIEF.replace(
        "Keep the teacher's supplied observations and category notes as source material.",
        `Keep the source material. ${PROVENANCE_START} old ${PROVENANCE_END}`,
      ),
    },
    {
      name: "with an unmatched start marker",
      brief: BRIEF.replace(
        "Keep the teacher's supplied observations and category notes as source material.",
        PROVENANCE_START,
      ),
    },
    {
      name: "with reversed markers",
      brief: BRIEF.replace(
        "Keep the teacher's supplied observations and category notes as source material.",
        `${PROVENANCE_END}\nold\n${PROVENANCE_START}`,
      ),
    },
    {
      name: "with duplicate marker pairs",
      brief: BRIEF.replace(
        "Keep the teacher's supplied observations and category notes as source material.",
        `${EXISTING_BLOCK}\n\n${EXISTING_BLOCK}`,
      ),
    },
  ])("rejects a managed provenance block $name", ({ brief }) => {
    expect(() => ensureBriefHasStagedDocumentProvenance(brief, DOCUMENTS)).toThrow(
      "The Factory brief contains an invalid attached-files provenance block.",
    );
    expect(() => extractStagedDocumentProvenance(brief)).toThrow(
      "The Factory brief contains an invalid attached-files provenance block.",
    );
  });
});

describe("Factory brief exact constraints", () => {
  test("extracts the complete inline tail without sentence tokenization", () => {
    expect(
      extractExactConstraintsFromShortGoal(
        "Improve the session note. Include these exact constraints: Preserve Cadence. Redesign is out of scope. Persist after reload.\n\nIgnore this later paragraph.",
      ),
    ).toBe("Preserve Cadence. Redesign is out of scope. Persist after reload.");
  });

  test("extracts a following-line block with CRLF normalization only", () => {
    expect(
      extractExactConstraintsFromShortGoal(
        "Improve the session note.\r\n\r\nInclude these exact constraints:\r\nPreserve Cadence.\r\nRedesign is out of scope.\r\nPersist after reload.\r\n\r\nLater context.",
      ),
    ).toBe("Preserve Cadence.\nRedesign is out of scope.\nPersist after reload.");
  });

  test("keeps unmarked goals backward compatible", () => {
    expect(
      extractExactConstraintsFromShortGoal(
        "Keep the current brand, avoid redesign, and persist the note after reload.",
      ),
    ).toBeNull();
    expect(ensureBriefHasExactConstraints(BRIEF, null)).toBe(BRIEF);
    expect(extractBriefExactConstraints(BRIEF)).toBeNull();
  });

  test("rejects a managed block when the immutable goal did not request one", () => {
    const brief = ensureBriefHasExactConstraints(BRIEF, "Unexpected exact span.");

    expect(() => ensureBriefHasExactConstraints(brief, null)).toThrow(
      "The Factory brief contains an unexpected exact-constraints block.",
    );
  });

  test("rejects source text that would corrupt the managed-block boundary", () => {
    expect(() =>
      ensureBriefHasExactConstraints(
        BRIEF,
        "Preserve this.\n<!-- factory:exact-constraints:end -->",
      ),
    ).toThrow("The Factory brief contains an invalid exact-constraints block.");
  });

  test("round-trips one managed block under Constraints and source material", () => {
    const exact = "Preserve Cadence. Redesign is out of scope. Persist after reload.";
    const result = ensureBriefHasExactConstraints(BRIEF, exact);

    expect(extractBriefExactConstraints(result)).toBe(exact);
    expect(result.indexOf("## Constraints and source material")).toBeLessThan(
      result.indexOf("### Exact constraints (verbatim)"),
    );
    expect(result.indexOf("### Exact constraints (verbatim)")).toBeLessThan(
      result.indexOf("## Acceptance criteria"),
    );
    expect(ensureBriefHasExactConstraints(result, exact)).toBe(result);
  });

  test("rejects an altered managed body instead of replacing immutable goal bytes", () => {
    const first = ensureBriefHasExactConstraints(BRIEF, "Original exact span.");

    expect(() => ensureBriefHasExactConstraints(first, "Replacement exact span.")).toThrow(
      "The Factory brief contains an invalid exact-constraints block.",
    );
    expect(ensureBriefHasExactConstraints(first, "Original exact span.")).toBe(first);
  });

  test.each([
    {
      name: "moved under Outcome",
      brief: BRIEF.replace(
        "Build a research-backed lesson planner.",
        "Build a research-backed lesson planner.\n\n<!-- factory:exact-constraints:start -->\n### Exact constraints (verbatim)\n\nExact.\n<!-- factory:exact-constraints:end -->",
      ),
    },
    {
      name: "inline markers",
      brief: BRIEF.replace(
        "Keep the teacher's supplied observations and category notes as source material.",
        "<!-- factory:exact-constraints:start --> Exact. <!-- factory:exact-constraints:end -->",
      ),
    },
    {
      name: "duplicate blocks",
      brief: BRIEF.replace(
        "Keep the teacher's supplied observations and category notes as source material.",
        "<!-- factory:exact-constraints:start -->\n### Exact constraints (verbatim)\n\nExact.\n<!-- factory:exact-constraints:end -->\n\n<!-- factory:exact-constraints:start -->\n### Exact constraints (verbatim)\n\nOther.\n<!-- factory:exact-constraints:end -->",
      ),
    },
    {
      name: "altered heading",
      brief: BRIEF.replace(
        "Keep the teacher's supplied observations and category notes as source material.",
        "<!-- factory:exact-constraints:start -->\n### Exact constraints\n\nExact.\n<!-- factory:exact-constraints:end -->",
      ),
    },
    {
      name: "missing start marker",
      brief: BRIEF.replace(
        "Keep the teacher's supplied observations and category notes as source material.",
        "### Exact constraints (verbatim)\n\nExact.\n<!-- factory:exact-constraints:end -->",
      ),
    },
    {
      name: "missing both markers",
      brief: BRIEF.replace(
        "Keep the teacher's supplied observations and category notes as source material.",
        "### Exact constraints (verbatim)\n\nExact.",
      ),
    },
    {
      name: "reversed markers",
      brief: BRIEF.replace(
        "Keep the teacher's supplied observations and category notes as source material.",
        "<!-- factory:exact-constraints:end -->\n### Exact constraints (verbatim)\n\nExact.\n<!-- factory:exact-constraints:start -->",
      ),
    },
  ])("rejects a managed exact-constraint block $name", ({ brief }) => {
    expect(() => extractBriefExactConstraints(brief)).toThrow(
      "The Factory brief contains an invalid exact-constraints block.",
    );
    expect(() => ensureBriefHasExactConstraints(brief, "Expected.")).toThrow(
      "The Factory brief contains an invalid exact-constraints block.",
    );
  });
});
