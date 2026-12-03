export interface SavedWorkflowEmptyCopy {
  title: string;
  detail: string;
  action: string;
}

/**
 * A catalog with no user workflows is a different empty state from a catalog
 * whose saved workflows do not match the current project type.
 */
export function savedWorkflowEmptyCopy(hasSavedWorkflows: boolean): SavedWorkflowEmptyCopy {
  if (!hasSavedWorkflows) {
    return {
      title: "No saved workflows",
      detail: "Built-in workflows remain available.",
      action: "Browse built-ins",
    };
  }
  return {
    title: "No matching workflows",
    detail: "Change the project type, or browse built-ins.",
    action: "Browse built-ins",
  };
}
