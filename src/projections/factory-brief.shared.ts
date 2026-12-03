import type { FloorHeroMetric, FloorStat } from "../factory-viz.shared";
import type { FactorySnapshot } from "./factory-snapshot.shared";
import {
  customerGoal,
  type FactoryKnowledge,
  type KnowledgeContinueTarget,
} from "./factory-knowledge.shared";
import { unfinishedFloorTasks, workerStationTasks } from "./watch-squads.shared";
import { verificationBoard } from "./verification-board.shared";

export type BriefContinueTarget = KnowledgeContinueTarget;

export interface FactoryBriefContinueItem {
  id: string;
  title: string;
  target: BriefContinueTarget;
}

export interface FactoryBriefChip {
  id: string;
  label: string;
}

export interface FactoryBrief {
  goal: string;
  status: string;
  statusLabel: string;
  deliveryLabel: string | null;
  lastBuilt: { label: string } | null;
  stationsDone: number;
  stationsTotal: number;
  verifiedCount: number;
  humanCount: number;
  continueCount: number;
  continueItems: FactoryBriefContinueItem[];
  moreContinues: FactoryBriefContinueItem[];
  requirementTitle: string;
  requirementBody: string;
  proofLabel: string;
  proofDetail: string;
  proofChips: FactoryBriefChip[];
  nextDecisionTitle: string;
  nextDecisionDetail: string;
  nextDecisionTarget: BriefContinueTarget;
  insights: string[];
  designVsShipped: FactoryKnowledge["designVsShipped"];
}

export function shortBriefTitle(title: string, factoryName?: string | null): string {
  const named = factoryName?.trim();
  const firstSentence =
    title
      .trim()
      .match(/^.*?[.!?](?:\s|$)/)?.[0]
      ?.trim() || title.trim();
  const text = named || firstSentence || "Project brief";
  if (text.length <= 64) return text;
  const shortened = text.slice(0, 61).replace(/\s+\S*$/, "");
  return `${shortened || text.slice(0, 61)}…`;
}

export function factoryBrief(snapshot: FactorySnapshot | null): FactoryBrief {
  const board = verificationBoard(snapshot?.runReport);
  const tasks = workerStationTasks(snapshot?.watch.tasks ?? []);
  const continueItems = continueFrom(snapshot, board.tabs);
  const knowledge = snapshot?.knowledge;
  const last = lastBuilt(snapshot);
  const asked = customerGoal(snapshot?.goal ?? "");
  const nextDecisionTitle =
    knowledge?.nextDecisionTitle ?? continueItems[0]?.title ?? "Nothing left on this Factory.";
  const nextDecisionTarget = knowledge?.nextDecisionTarget ?? continueItems[0]?.target ?? "wiki";
  const moreContinues = continueItems.filter((item) => item.title !== nextDecisionTitle);
  const proofLabel = knowledge?.proofLabel ?? proofFallback(snapshot);
  const proofDetail =
    knowledge?.proofDetail ??
    `${String(board.verifiedCount)} verified · ${String(board.humanCount)} for humans`;
  return {
    goal: oneLine(asked || snapshot?.goal || ""),
    status: snapshot?.status ?? "",
    statusLabel: statusLabel(snapshot),
    deliveryLabel: snapshot?.deliveryLabel ?? null,
    lastBuilt: last,
    stationsDone: tasks.filter((task) => task.status === "completed").length,
    stationsTotal: tasks.length,
    verifiedCount: board.verifiedCount,
    humanCount: board.humanCount,
    continueCount: continueItems.length,
    continueItems,
    moreContinues,
    requirementTitle: knowledge?.requirementTitle || oneLine(asked, 80) || "What should we build?",
    requirementBody:
      asked || knowledge?.requirementBody || "Share the outcome on Start, then Agent Squad runs.",
    proofLabel,
    proofDetail,
    proofChips: proofChips({
      proofLabel,
      verifiedCount: board.verifiedCount,
      humanCount: board.humanCount,
      last,
    }),
    nextDecisionTitle,
    nextDecisionDetail:
      knowledge?.nextDecisionDetail ??
      (continueItems[0]
        ? "Open the next Agent Squad or Verification item."
        : "Open Wiki for the recorded plan."),
    nextDecisionTarget,
    insights: knowledge?.insights ?? insightFallback(snapshot, last),
    designVsShipped: knowledge?.designVsShipped ?? null,
  };
}

export function briefHero(brief: FactoryBrief): FloorHeroMetric {
  if (brief.stationsTotal > 0) {
    return {
      kicker: "Agent Squad",
      value: String(brief.stationsDone),
      unit: `of ${String(brief.stationsTotal)}`,
      ratio: brief.stationsDone / brief.stationsTotal,
      caption: `${String(brief.stationsDone)} of ${String(brief.stationsTotal)} Agent Squad stations done.`,
    };
  }
  const proofTotal = brief.verifiedCount + brief.humanCount;
  if (proofTotal > 0) {
    return {
      kicker: "Proof",
      value: String(brief.verifiedCount),
      unit: `of ${String(proofTotal)}`,
      ratio: brief.verifiedCount / proofTotal,
      caption: brief.proofDetail,
    };
  }
  return {
    kicker: "Agent Squad",
    value: "0",
    unit: "stations",
    ratio: 0,
    caption: brief.proofDetail,
  };
}

export function briefStats(brief: FactoryBrief): FloorStat[] {
  const stats: FloorStat[] = [
    { id: "verified", value: String(brief.verifiedCount), label: "VERIFIED" },
    { id: "human", value: String(brief.humanCount), label: "FOR HUMANS" },
    { id: "open", value: String(brief.continueCount), label: "OPEN" },
  ];
  if (brief.lastBuilt) {
    stats.push({
      id: "last",
      value: lastName(brief.lastBuilt.label),
      label: "LAST BUILT",
    });
  }
  return stats;
}

export function briefInsights(brief: FactoryBrief): string[] {
  const hero = briefHero(brief);
  const last = brief.lastBuilt ? `Last built ${brief.lastBuilt.label}.` : "";
  return brief.insights.filter((item) => item !== hero.caption && item !== last);
}

function lastName(label: string): string {
  const parts = label.trim().split(/\s+/);
  return parts[parts.length - 1] ?? label;
}

function continueFrom(
  snapshot: FactorySnapshot | null,
  tabs: ReturnType<typeof verificationBoard>["tabs"],
): FactoryBriefContinueItem[] {
  const items: FactoryBriefContinueItem[] = [];
  const seen = new Set<string>();
  function push(item: FactoryBriefContinueItem): void {
    if (seen.has(item.id)) {
      return;
    }
    seen.add(item.id);
    items.push(item);
  }
  if (snapshot?.error) {
    push({ id: "error", title: snapshot.error, target: "floor" });
  }
  for (const task of unfinishedFloorTasks(snapshot?.watch.tasks ?? [])) {
    push({ id: task.id, title: task.label, target: "floor" });
  }
  for (const tab of tabs) {
    if (tab.bucket === "human") {
      push({
        id: tab.id,
        title: tab.title,
        target: tab.id === "wiki" ? "wiki" : "verification",
      });
    }
  }
  return items;
}

function lastBuilt(snapshot: FactorySnapshot | null): { label: string } | null {
  if (!snapshot) {
    return null;
  }
  const completed = workerStationTasks(snapshot.watch.tasks).filter(
    (task) => task.status === "completed",
  );
  if (completed.length === 0) {
    return null;
  }
  const endedAt = new Map<string, string>();
  for (const span of snapshot.watch.spans) {
    if (span.endedAt) {
      endedAt.set(span.stationId, span.endedAt);
    }
  }
  let picked = completed[completed.length - 1];
  let latest = endedAt.get(picked.id) ?? "";
  for (const task of completed) {
    const at = endedAt.get(task.id);
    if (at && at >= latest) {
      picked = task;
      latest = at;
    }
  }
  return { label: picked.label };
}

function statusLabel(snapshot: FactorySnapshot | null): string {
  const raw = snapshot?.deliveryLabel || snapshot?.status || "";
  return raw.replaceAll("_", " ");
}

function proofChips(input: {
  proofLabel: string;
  verifiedCount: number;
  humanCount: number;
  last: { label: string } | null;
}): FactoryBriefChip[] {
  const chips: FactoryBriefChip[] = [{ id: "proof", label: input.proofLabel }];
  if (input.verifiedCount > 0) {
    chips.push({ id: "verified", label: `${String(input.verifiedCount)} verified` });
  }
  if (input.humanCount > 0) {
    chips.push({ id: "human", label: `${String(input.humanCount)} for humans` });
  }
  if (input.last) {
    chips.push({ id: "last", label: `Last built ${input.last.label}` });
  }
  return chips;
}

function proofFallback(snapshot: FactorySnapshot | null): string {
  if (snapshot?.deliveryLabel) {
    return snapshot.deliveryLabel.replaceAll("_", " ");
  }
  if (snapshot?.status) {
    return snapshot.status.replaceAll("_", " ");
  }
  return "No prove yet";
}

function insightFallback(
  snapshot: FactorySnapshot | null,
  last: { label: string } | null,
): string[] {
  if (!snapshot) {
    return [];
  }
  const items: string[] = [];
  const tasks = workerStationTasks(snapshot.watch.tasks);
  const done = tasks.filter((task) => task.status === "completed").length;
  if (tasks.length > 0) {
    items.push(`${String(done)} of ${String(tasks.length)} Agent Squad stations done.`);
  }
  if (last) {
    items.push(`Last built ${last.label}.`);
  }
  return items;
}

function oneLine(text: string, max = 140): string {
  const line = text.split(/\r?\n/)[0]?.trim() ?? "";
  if (line.length <= max) {
    return line;
  }
  return `${line.slice(0, max - 1)}...`;
}
