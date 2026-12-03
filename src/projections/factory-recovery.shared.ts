import { z } from "zod";
import type { DecisionRequestV1 } from "../contracts.shared";
import type { NativeCheckpointFile } from "../engine/native-checkpoint.shared";
import { parseAutomaticProviderSwitchCommandId } from "../harness/automatic-provider-switch.shared";
import type { FactoryRunReport } from "./run-report.shared";
import { displayNameForStation } from "./watch-squads.shared";

export const RecoveryEvidenceSchema = z
  .object({
    id: z.string().min(1).max(240),
    stationId: z.string().min(1).optional(),
    title: z.string().min(1).max(120),
    detail: z.string().min(1).max(320),
    kind: z.enum(["provider_switch", "review_repair", "skill", "user_input"]),
    state: z.enum(["recorded", "resolved", "waiting"]),
  })
  .strict();

export const FactoryRecoveryEvidenceSchema = z.array(RecoveryEvidenceSchema).max(8);
export type RecoveryEvidence = z.infer<typeof RecoveryEvidenceSchema>;

export type RecoveryCheckpoint = Pick<
  NativeCheckpointFile,
  "factoryId" | "revision" | "commandIds" | "providerSwitchReceipts"
> & {
  tasks: ReadonlyArray<
    Pick<
      NativeCheckpointFile["tasks"][number],
      "id" | "role" | "name" | "skillId" | "provider" | "generation" | "status" | "resolvedBinding"
    >
  >;
};

/** Project recorded harness facts, not AIDA diagnoses or inferred remediation causality. */
export function projectFactoryRecoveryEvidence(input: {
  factoryId: string;
  checkpoint: RecoveryCheckpoint | null;
  pendingDecision?: DecisionRequestV1 | null;
  runReport?: FactoryRunReport;
}): RecoveryEvidence[] {
  const items: RecoveryEvidence[] = [];
  const decision = input.pendingDecision;
  if (decision && !["accept_plan", "archived_restart"].includes(decision.id)) {
    items.push({
      id: bounded(`decision:${decision.id}`, 240),
      kind: "user_input",
      state: "waiting",
      title: "Waiting for your decision",
      detail: bounded(`${decision.question} ${decision.whyNow}`),
    });
  }
  const checkpoint = input.checkpoint?.factoryId === input.factoryId ? input.checkpoint : null;
  const commands = new Set(checkpoint?.commandIds ?? []);
  const seen = new Set<string>();
  for (const receipt of [...(checkpoint?.providerSwitchReceipts ?? [])].reverse()) {
    const change = parseAutomaticProviderSwitchCommandId(receipt.commandId);
    if (
      !checkpoint ||
      !change ||
      seen.has(receipt.commandId) ||
      !commands.has(receipt.commandId) ||
      !/^[a-f0-9]{64}$/.test(receipt.requestDigest) ||
      receipt.resultingRevision > checkpoint.revision
    ) {
      continue;
    }
    const task = checkpoint.tasks.find((candidate) => candidate.id === change.stationId);
    if (!task || task.generation < change.generation) continue;
    seen.add(receipt.commandId);
    const completedOnTarget =
      task.status === "completed" &&
      task.generation > change.generation &&
      task.provider === change.toProvider &&
      task.resolvedBinding?.provider === change.toProvider;
    items.push({
      id: bounded(`provider:${task.id}:${change.generation}:${receipt.resultingRevision}`, 240),
      stationId: task.id,
      kind: "provider_switch",
      state: completedOnTarget ? "resolved" : "recorded",
      title: `${stationName(task)}: provider switched`,
      detail: bounded(
        `${change.fromProvider} → ${change.toProvider}. ${
          completedOnTarget
            ? "The station later completed on the replacement provider; this does not verify the whole product."
            : "The harness recorded the switch. Completion on this provider is not yet confirmed."
        }`,
      ),
    });
  }
  for (const [offset, caught] of [...(input.runReport?.catches ?? [])].reverse().entries()) {
    const index = (input.runReport?.catches.length ?? 0) - offset - 1;
    items.push({
      id: `review:${index}:${caught.outcome}`,
      kind: "review_repair",
      state: "recorded",
      title:
        caught.outcome === "exhausted" ? "Repair limit reached" : "Reviewer requested a repair",
      detail: bounded(`${caught.checkerName} → ${caught.makerName}: ${caught.summary}`),
    });
  }
  // A skill in the checkpoint proves configuration, not that AIDA added it or fixed a blocker.
  const affected = checkpoint?.tasks.find(
    (task) => task.status === "failed" || task.status === "waiting",
  );
  if (affected) {
    items.push({
      id: bounded(`skill:${affected.id}:${affected.skillId}`, 240),
      stationId: affected.id,
      kind: "skill",
      state: "recorded",
      title: `${stationName(affected)}: configured skill`,
      detail: bounded(
        `${affected.skillId}. This is the station's saved skill, not a newly installed recovery skill.`,
      ),
    });
  }
  return items.slice(0, 8);
}

function stationName(task: RecoveryCheckpoint["tasks"][number]): string {
  return bounded(task.name ?? displayNameForStation(task.role, task.id), 80);
}

function bounded(text: string, limit = 320): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line;
}
