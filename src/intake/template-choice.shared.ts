import { templateRanks } from "../factory-template-editor.shared";
import type { FactoryTemplateCatalogEntry, FactoryTemplateV1 } from "../templates/template.shared";
import type { FactoryIntakeProject } from "./contracts.shared";

/**
 * A catalog choice must target the workspace being planned. This is deliberately
 * separate from structural validation: the server also validates provider
 * availability before it pins a selection into the review.
 */
export function intakeTemplateTarget(project: FactoryIntakeProject): FactoryTemplateV1["target"] {
  if (project.kind === "pull_request") return "pull_request";
  return project.kind === "new" ? "new_workspace" : "existing_workspace";
}

export function compatibleIntakeTemplates(
  entries: readonly FactoryTemplateCatalogEntry[],
  project: FactoryIntakeProject,
): FactoryTemplateCatalogEntry[] {
  const target = intakeTemplateTarget(project);
  return entries.filter((entry) => entry.runnable && entry.template.target === target);
}

export function unavailableIntakeTemplates(
  entries: readonly FactoryTemplateCatalogEntry[],
  project: FactoryIntakeProject,
): FactoryTemplateCatalogEntry[] {
  const target = intakeTemplateTarget(project);
  return entries.filter((entry) => !entry.runnable && entry.template.target === target);
}

/** A compact dependency-ordered description of the graph the user selected. */
export function templateExecutionSummary(template: FactoryTemplateV1): string {
  const ranks = templateRanks(template);
  if (ranks.length === 0) return "Workflow dependencies need attention";
  return ranks.map((rank) => rank.map((station) => station.name).join(" + ")).join(" → ");
}

export function templateWorkerSummary(template: FactoryTemplateV1): string {
  const makers = template.stations.filter((station) => station.role === "maker").length;
  const checkers = template.stations.filter((station) => station.role === "checker").length;
  const parts = [
    `${makers} Maker${makers === 1 ? "" : "s"}`,
    `${checkers} Checker${checkers === 1 ? "" : "s"}`,
  ];
  return parts.join(" · ");
}

export type IntakeTemplateChoice =
  | { readonly kind: "recommended" }
  | { readonly kind: "catalog"; readonly template: FactoryTemplateV1 };

/**
 * The selection request is retriable only while it refers to the same pinned
 * review. A successful selection returns a new revision, which necessarily
 * produces a fresh request identity on the next choice.
 */
export function templateSelectionRequestKey(
  review: Pick<FactoryIntakeProject, "kind"> & {
    readonly intakeId: string;
    readonly revision: number;
  },
  choice: IntakeTemplateChoice,
): string {
  return JSON.stringify({
    intakeId: review.intakeId,
    revision: review.revision,
    kind: choice.kind,
    template:
      choice.kind === "catalog"
        ? { id: choice.template.id, revision: choice.template.revision }
        : null,
  });
}
