export interface FactoryContinueInput {
  workflowNeedsAttention: boolean;
  choosingFolder: boolean;
  formBusy: boolean;
  supportsAgentConversation: boolean;
  goal: string;
  projectKind: "new" | "existing";
  projectName: string;
  parentDirectory: string;
  hasExistingProject: boolean;
}

/**
 * The line under Continue. A disabled button names the missing requirement.
 * A busy button keeps its own progress label, so this line stays the next step.
 */
export function factoryContinueStatus(input: FactoryContinueInput): string {
  if (input.workflowNeedsAttention) return "Workflow needs attention";
  if (input.choosingFolder) return "Choose a folder to continue.";
  if (input.formBusy) return "Next: talk it through and review the brief.";
  if (!input.supportsAgentConversation) {
    return "Update openKals to use planning conversations.";
  }
  if (!input.goal.trim()) {
    return "Continue is unavailable until you say what to build.";
  }
  if (input.projectKind === "new") {
    if (!input.projectName.trim() || !input.parentDirectory.trim()) {
      return "Continue is unavailable until the project name and folder are set.";
    }
  } else if (!input.hasExistingProject) {
    return "Continue is unavailable until you choose a folder.";
  }
  return "Next: talk it through and review the brief.";
}
