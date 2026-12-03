import { validatePlaybookV1, type PlaybookV1 } from "../playbooks.shared";
import type { CoworkerConfiguration } from "./contracts.shared";

/**
 * Export a saved AI CoWorker configuration as a playbook. The coworker's
 * instructions, checklist and deliverables become one work step's goal; a
 * checking step verifies the finished work so the playbook satisfies the
 * Checker requirement. The exported playbook validates against the pinned v1
 * schema; anything that does not is a bug in this mapping, not user input.
 */
export function coworkerToPlaybook(coworker: CoworkerConfiguration): PlaybookV1 {
  const id = `coworker-${coworker.id}`
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const checklistLines = coworker.checklist
    .map(
      (item, index) => `${item.required ? "Required" : "Optional"} step ${index + 1}: ${item.text}`,
    )
    .join("\n");
  const deliverableLines = coworker.deliverables
    .map((deliverable) => `- ${deliverable.format}: ${deliverable.title} (${deliverable.filename})`)
    .join("\n");
  const goal = [
    coworker.instructions,
    checklistLines ? `## Checklist\n${checklistLines}` : null,
    deliverableLines ? `## Deliverables\n${deliverableLines}` : null,
    coworker.references.length > 0
      ? `## References\n${coworker.references.map((reference) => `- ${reference.kind} asset ${reference.assetId}`).join("\n")}`
      : null,
    `Work in the run folder; the coworker's save folder is ${coworker.saveFolder}.`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const playbook = {
    schemaVersion: 1 as const,
    id,
    name: coworker.name,
    description: coworker.description || `Playbook exported from the ${coworker.name} coworker.`,
    steps: [
      {
        id: "work",
        kind: "station" as const,
        role: "implementation" as const,
        goal,
        ...(coworker.model ? { model: coworker.model } : {}),
      },
      {
        id: "check-work",
        kind: "station" as const,
        role: "checking" as const,
        goal: `Independently verify the ${coworker.name} work: every required checklist item is done and every deliverable exists with real content. Do not edit, create, or delete any file.`,
        needs: ["work"],
      },
    ],
  };
  const result = validatePlaybookV1(playbook);
  if (!result.ok) {
    throw new Error(`Exported coworker playbook is invalid: ${result.issues.join("; ")}`);
  }
  return result.playbook;
}
