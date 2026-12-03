import { describe, expect, it } from "vitest";
import { savedWorkflowEmptyCopy } from "./factory-saved-workflow-empty.shared";

describe("savedWorkflowEmptyCopy", () => {
  it("names the next step when nothing has been saved", () => {
    expect(savedWorkflowEmptyCopy(false)).toEqual({
      title: "No saved workflows",
      detail: "Built-in workflows remain available.",
      action: "Browse built-ins",
    });
  });

  it("uses different copy when saved workflows exist but none match", () => {
    expect(savedWorkflowEmptyCopy(true)).toEqual({
      title: "No matching workflows",
      detail: "Change the project type, or browse built-ins.",
      action: "Browse built-ins",
    });
  });
});
