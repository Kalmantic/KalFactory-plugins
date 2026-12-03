import { describe, expect, test } from "vitest";
import { formatIntentBrief, jobIdsFromIntent } from "./intent-brief.shared";

describe("formatIntentBrief", () => {
  test("lists the original jobs without telling every station to bounce a maker", () => {
    expect(
      formatIntentBrief({
        originalGoal: "A journal",
        outcomes: [
          {
            id: "save-entry",
            statement: "Save a titled note",
            observableEvidence: "The note is still there after reload",
          },
        ],
      }),
    ).toContain("- save-entry: Save a titled note. Evidence: The note is still there after reload");
    expect(
      formatIntentBrief({
        outcomes: [
          { id: "save-entry", statement: "Save a titled note", observableEvidence: "Kept" },
        ],
      }),
    ).not.toContain("Name that host");
  });

  test("returns null when there are no outcomes", () => {
    expect(formatIntentBrief(null)).toBeNull();
    expect(formatIntentBrief({ outcomes: [] })).toBeNull();
  });

  test("lists original job ids for look-gate and Specs attachment", () => {
    expect(
      jobIdsFromIntent({
        outcomes: [
          { id: "save-entry", statement: "Save a titled note" },
          { id: "reload", statement: "Keep the note after reload" },
        ],
      }),
    ).toEqual(["save-entry", "reload"]);
    expect(jobIdsFromIntent(null)).toEqual([]);
  });

  test("reads outcomes nested under the live intent-contract file", () => {
    expect(
      jobIdsFromIntent({
        version: "1.0",
        intent: {
          outcomes: [
            { id: "add-titled-todo", statement: "Save a titled todo" },
            { id: "see-list-on-open", statement: "See the list on open" },
          ],
        },
      }),
    ).toEqual(["add-titled-todo", "see-list-on-open"]);
  });

  test("reads the live discovery contract shape, not only the schema fields", () => {
    const live = {
      outcomes: [
        {
          id: "save-todo",
          title: "Save a new to-do",
          outcomeStatement:
            "A customer can enter task text and save a new to-do so it appears in the app.",
          observableEvidence: [
            "After save, the task is listed.",
            "After reload, that to-do is still listed.",
          ],
        },
      ],
    };
    expect(formatIntentBrief(live)).toContain("- save-todo: A customer can enter task text");
    expect(formatIntentBrief(live)).toContain("After save, the task is listed.");
    expect(jobIdsFromIntent(live)).toEqual(["save-todo"]);
  });
});
