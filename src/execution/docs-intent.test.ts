import { describe, expect, test } from "vitest";
import { IntentContractV1Schema } from "./station-contracts.shared";
import { evidenceByOutcomeId, resolveIntentEvidence } from "./docs-intent.shared";

const TEST_CASES = `# Test cases

## working_app

- Given the reviewed app is running
- When a stranger opens the primary page
- Then the app starts and serves its primary page
`;

describe("resolveIntentEvidence", () => {
  test("keeps a fat contract when docs have no Then lines", () => {
    const fat = {
      revision: 1,
      originalGoal: "Keep a small list.",
      outcomes: [
        {
          id: "save-item",
          statement: "Save an item.",
          observableEvidence: "The saved item is visible.",
        },
      ],
    };
    expect(resolveIntentEvidence(fat, "# Test cases\n\nNo cases yet.\n")).toEqual(fat);
    expect(IntentContractV1Schema.parse(fat).outcomes[0]?.observableEvidence).toBe(
      "The saved item is visible.",
    );
  });

  test("fills a thin contract from docs Then lines", () => {
    const thin = {
      revision: 1,
      originalGoal: "Build a tested focus-list app",
      outcomes: [{ id: "working_app" }],
    };
    const resolved = IntentContractV1Schema.parse(resolveIntentEvidence(thin, TEST_CASES));
    expect(resolved.outcomes).toEqual([
      {
        id: "working_app",
        statement: "the app starts and serves its primary page",
        observableEvidence: "the app starts and serves its primary page",
      },
    ]);
  });

  test("judges a fat contract by the docs Then line", () => {
    const fat = {
      revision: 1,
      originalGoal: "Build a tested focus-list app",
      outcomes: [
        {
          id: "working_app",
          statement: "Serve the page.",
          observableEvidence: "Hidden JSON evidence that docs replace.",
        },
      ],
    };
    const resolved = IntentContractV1Schema.parse(resolveIntentEvidence(fat, TEST_CASES));
    expect(resolved.outcomes[0]).toMatchObject({
      statement: "Serve the page.",
      observableEvidence: "the app starts and serves its primary page",
    });
  });

  test("reads Then lines by outcome id", () => {
    expect(evidenceByOutcomeId(TEST_CASES).get("working_app")).toBe(
      "the app starts and serves its primary page",
    );
  });
});
