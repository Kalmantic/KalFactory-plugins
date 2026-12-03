import { decisionBody } from "../governor/decisions.shared";
import type { FactorySnapshot } from "./factory-snapshot.shared";
import {
  displayNameForStation,
  governorControlLabel,
  watchTaskPresentation,
} from "./watch-squads.shared";

export const FLOOR_SEAT_ROLES = ["governor", "design", "architecture"] as const;

export type FloorSeatRole = (typeof FLOOR_SEAT_ROLES)[number];

export interface FactorySeat {
  role: FloorSeatRole;
  label: string;
  doing: string;
  agentId: string | null;
  block: string | null;
}

function decisionSeatBlock(decision: { question: string; whyNow: string; id: string }): string {
  const body = decisionBody(decision);
  if (body === decision.question) {
    return body;
  }
  return `${decision.question} ${body}`;
}

export { governorControlLabel } from "./watch-squads.shared";

export function seatsFromSnapshot(snapshot: FactorySnapshot): FactorySeat[] {
  return FLOOR_SEAT_ROLES.map((role) => {
    const task = snapshot.watch.tasks.find((item) => item.role === role);
    const block =
      role === "governor" && snapshot.pendingDecision
        ? decisionSeatBlock(snapshot.pendingDecision)
        : null;
    const statusLabel = task
      ? watchTaskPresentation(task, false, snapshot.pendingDecision?.id === "archived_restart")
          .statusLabel
      : "waiting";
    return {
      role,
      label: displayNameForStation(role, task?.id ?? `station_${role}`),
      doing: role === "governor" ? governorControlLabel(statusLabel) : statusLabel,
      agentId: task?.agentId ?? null,
      block,
    };
  });
}
