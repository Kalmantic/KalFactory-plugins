import { describe, expect, it } from "vitest";
import { factoryContinueStatus, type FactoryContinueInput } from "./factory-continue-reason.shared";

function ready(overrides: Partial<FactoryContinueInput> = {}): FactoryContinueInput {
  return {
    workflowNeedsAttention: false,
    choosingFolder: false,
    formBusy: false,
    supportsAgentConversation: true,
    goal: "A task board",
    projectKind: "new",
    projectName: "Board",
    parentDirectory: "/tmp/boards",
    hasExistingProject: false,
    ...overrides,
  };
}

describe("factoryContinueStatus", () => {
  it("names the missing goal", () => {
    expect(factoryContinueStatus(ready({ goal: "  " }))).toBe(
      "Continue is unavailable until you say what to build.",
    );
  });

  it("names the missing project folder", () => {
    expect(factoryContinueStatus(ready({ parentDirectory: "" }))).toBe(
      "Continue is unavailable until the project name and folder are set.",
    );
  });

  it("names the next step once Continue can run", () => {
    expect(factoryContinueStatus(ready())).toBe("Next: talk it through and review the brief.");
  });
});
