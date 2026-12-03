import type { FactoryTemplateV1 } from "./templates/template.shared";
import { SOFTWARE_APPLICATION_TEMPLATE } from "./templates/catalog.shared";

export interface FactoryExistingProjectDraft {
  projectId?: string;
  rootPath: string;
  displayName: string;
  projectKind: "git" | "non_git" | "directory";
}

export interface FactoryNewDraft {
  goal: string;
  projectKind: "new" | "existing";
  projectName: string;
  parentDirectory: string;
  existingProject: FactoryExistingProjectDraft | null;
  issueIdentifier?: string;
  template: FactoryTemplateV1 | null;
  workflowTemplate?: FactoryTemplateV1 | null;
  screen: "new" | "workflow";
  expandedStation: string | null;
  advancedStation: string | null;
  showTemplates: boolean;
}

export function createFactoryNewDraft(): FactoryNewDraft {
  return {
    goal: "",
    projectKind: "new",
    projectName: "",
    parentDirectory: "~/Projects",
    existingProject: null,
    template: null,
    // Durable default: fixed Software application graph, not a sized-per-goal recommendation.
    workflowTemplate: SOFTWARE_APPLICATION_TEMPLATE,
    screen: "new",
    expandedStation: null,
    advancedStation: null,
    showTemplates: false,
  };
}

/**
 * Surface components remount when the host switches form factor. Keep a draft
 * only for the current app session and only for the host that owns it.
 */
export function createFactoryNewDraftSession() {
  const byHost = new Map<string, FactoryNewDraft>();
  const requests = new Map<string, { key: string; id: string }>();

  return {
    requestId(hostId: string, key: string, create: () => string): string {
      const previous = requests.get(hostId);
      if (previous?.key === key) return previous.id;
      const id = create();
      requests.set(hostId, { key, id });
      return id;
    },

    completeRequest(hostId: string, requestId: string): void {
      if (requests.get(hostId)?.id === requestId) requests.delete(hostId);
    },

    read(hostId: string): FactoryNewDraft {
      const draft = byHost.get(hostId);
      return draft ? { ...draft } : createFactoryNewDraft();
    },

    write(hostId: string, draft: FactoryNewDraft): void {
      byHost.set(hostId, { ...draft });
    },
  };
}

export const factoryNewDraftSession = createFactoryNewDraftSession();
