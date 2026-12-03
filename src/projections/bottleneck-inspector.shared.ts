/**
 * The Bottleneck Inspector's four questions, answered from what the run already recorded:
 * the snapshot (receipts, run report, watch handoffs, recovery evidence, Medic's line), each
 * station's control state (rounds, stalls, failed attempts) and plan, the repository
 * inspection, and the host Skills library.
 *
 * Every row is a recorded fact said in words. A fact the run does not record is a gap line
 * ("… not recorded for this run"), never a guess and never a number the run did not write.
 */
import type { PluginRepoInsightsResult } from "@openkals/plugin";
import { stationLeaves } from "../execution/earlier-stations.shared";
import type { StationFailureRecord } from "../engine/native-checkpoint.shared";
import type { FactoryStationControlState } from "../factory-station-control.shared";
import { parseStationFailure } from "../medic/run-health.shared";
import { providerRetryMessage } from "../provider-retry.shared";
import { modelName } from "./factory-brief-reading.shared";
import type { FactorySnapshot, WatchProjection } from "./factory-snapshot.shared";
import { factoryStuckCause } from "./factory-stuck-cause.shared";
import { verificationReading } from "./factory-verification-reading.shared";
import type { FactoryRunReport, RunSkillFile, RunTestRun } from "./run-report.shared";
import { stationElapsedMinutes, type StationPlan } from "./station-plan.shared";
import { displayNameForStation, displayNameForTask, hostLabel } from "./watch-squads.shared";

export type InspectorTabId = "repo" | "held" | "evals" | "models";
export type InspectorTone = "good" | "attention" | "problem" | "neutral";

export interface InspectorRow {
  id: string;
  title: string;
  detail: string | null;
  tone: InspectorTone;
}

export interface InspectorSection {
  id: string;
  title: string;
  rows: InspectorRow[];
  /** Facts this section would show that the run does not record, one quiet line each. */
  gaps: string[];
  /** A note under the rows, e.g. that suggestions have no approval path. */
  note?: string;
}

export interface InspectorTab {
  id: InspectorTabId;
  /** The short visible label on wide layouts. */
  label: string;
  /** The question the tab answers; its accessible label and heading. */
  question: string;
  /** One line under the heading. */
  summary: string;
  /** Rows that need a look. */
  attention: number;
  sections: InspectorSection[];
}

export type InspectorAidaCheck = NonNullable<
  PluginRepoInsightsResult["readiness"]
>["checks"][number];

export interface InspectorSkill {
  name: string;
  description: string;
}

export interface BottleneckInspectorInput {
  snapshot: FactorySnapshot | null | undefined;
  /**
   * Station control state; its generation counts each launch and restart. Stalls and failures
   * are absent on runs that started before they were recorded.
   */
  controls?: readonly InspectorControl[];
  plans?: ReadonlyMap<string, StationPlan>;
  /** The latest repository inspection, when one finished. */
  report?: PluginRepoInsightsResult | null;
  /** Enabled host skills; null when the host did not answer. */
  skills?: readonly InspectorSkill[] | null;
  now: number;
}

export type InspectorControl = Pick<
  FactoryStationControlState,
  "stationId" | "generation" | "provider"
> &
  Partial<Pick<FactoryStationControlState, "stalls" | "failures">>;

export interface BottleneckInspector {
  tabs: InspectorTab[];
  /** Repository readiness checks that no topical section claimed, in returned order. */
  otherChecks: InspectorAidaCheck[];
}

export const NOT_RECORDED = "not recorded for this run.";

/** One gap line: "Stalls: not recorded for this run." */
export function gapLine(fact: string): string {
  return `${fact}: ${NOT_RECORDED}`;
}

/** The repository inspection's checks the Repo tab places under a topic, by label. */
const AIDA_TOPICS = {
  tests: /^A change can be verified$/i,
  size: /^(Files fit in context|The tree is navigable|Generated content is ignored)$/i,
  setup: /^Setup is reproducible$/i,
} as const;

/** Codes a station failure carries when a receipt or contract broke the protocol. */
const PROTOCOL_CODES = new Set([
  "incomplete_handoff",
  "incomplete_station_contract",
  "missing_intent_contract",
  "host_verification_required",
  "host_verification_request_exhausted",
]);
const PROTOCOL_CODE = /(receipt|contract|protocol|schema|handoff)/;

/** A docs page a station leaves, by the Wiki section that reports whether it exists. */
const PAGE_SECTION: Record<string, string> = {
  "docs/requirements.md": "requirements",
  "docs/design.md": "design",
  "docs/plan.md": "plan",
  "docs/test-cases.md": "tests",
};

type Task = WatchProjection["tasks"][number];

interface StationFacts {
  task: Task;
  name: string;
  provider: string | undefined;
  model: string;
  /** Launches and restarts; null when no control state was read. */
  rounds: number | null;
  repairs: number;
  switches: number;
  minutes: number | null;
  planSteps: number | null;
  /** Stall watch actions; null when the run does not record them. */
  stalls: number | null;
  /** Failed attempts, oldest first; null when the run does not record them. */
  failures: readonly StationFailureRecord[] | null;
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

function minutesText(minutes: number): string {
  const whole = Math.max(1, Math.round(minutes));
  if (whole < 60) return `${String(whole)} min`;
  const rest = whole % 60;
  return `${String(Math.floor(whole / 60))} h${rest ? ` ${String(rest).padStart(2, "0")} min` : ""}`;
}

function clip(text: string, max = 220): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** "MiniMax-M2.7", "GPT-5.4"; the host name when the binding names no model. */
export function inspectorModelLabel(provider: string | undefined): string {
  if (!provider) return "Unassigned";
  return modelName(provider) ?? hostLabel(provider);
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function workers(snapshot: FactorySnapshot | null | undefined): Task[] {
  return (snapshot?.watch.tasks ?? []).filter((task) => task.role !== "governor");
}

/** A Maker's name in the run report, as the report wrote it. */
function namesFor(task: Task): Set<string> {
  return new Set(
    [task.identity?.name, displayNameForTask(task), displayNameForStation(task.role, task.id)]
      .filter((name): name is string => Boolean(name?.trim()))
      .map((name) => name.trim()),
  );
}

function stationFacts(input: BottleneckInspectorInput): StationFacts[] {
  const snapshot = input.snapshot;
  if (!snapshot) return [];
  const controls = new Map((input.controls ?? []).map((control) => [control.stationId, control]));
  const chains = snapshot.runReport?.chains ?? [];
  const spent = new Map(
    (snapshot.workEstimate?.stations ?? []).map((station) => [station.id, station.spentMinutes]),
  );
  return workers(snapshot).map((task) => {
    const control = controls.get(task.id);
    const provider = control?.provider ?? task.provider;
    const names = namesFor(task);
    const repairs = chains
      .filter((chain) => names.has(chain.makerName))
      .reduce((total, chain) => total + chain.bounceCount, 0);
    const switches = (snapshot.recoveryEvidence ?? []).filter(
      (item) => item.kind === "provider_switch" && item.stationId === task.id,
    ).length;
    const minutes =
      spent.get(task.id) ??
      stationElapsedMinutes(snapshot.watch.spans, task.id, task.status, input.now);
    const plan = input.plans?.get(task.id);
    return {
      task,
      name: displayNameForTask(task),
      provider,
      model: inspectorModelLabel(provider),
      rounds: control ? control.generation : null,
      repairs,
      switches,
      minutes: minutes ?? null,
      planSteps: plan ? plan.steps.length : null,
      stalls: control?.stalls ?? null,
      failures: control?.failures ?? null,
    };
  });
}

/** Extra rounds or repairs, whichever is larger: how much a station looped. */
function loops(facts: StationFacts): number {
  return Math.max(facts.repairs, facts.rounds === null ? 0 : Math.max(0, facts.rounds - 1));
}

function countAttention(sections: readonly InspectorSection[]): number {
  return sections.reduce(
    (total, section) =>
      total +
      section.rows.filter((row) => row.tone === "attention" || row.tone === "problem").length,
    0,
  );
}

function tabSummary(
  sections: readonly InspectorSection[],
  attention: number,
  recorded: boolean,
): string {
  if (attention > 0) return `${plural(attention, "thing")} to look at`;
  if (recorded || sections.some((section) => section.rows.length > 0)) return "Nothing to look at";
  return "Not recorded for this run";
}

/** `extra` counts facts the tab shows outside its sections, e.g. the inspection's other checks. */
function tab(
  id: InspectorTabId,
  label: string,
  question: string,
  sections: InspectorSection[],
  extra: { attention: number; recorded: boolean } = { attention: 0, recorded: false },
): InspectorTab {
  const attention = countAttention(sections) + extra.attention;
  return {
    id,
    label,
    question,
    summary: tabSummary(sections, attention, extra.recorded),
    attention,
    sections,
  };
}

function checkRow(id: string, check: InspectorAidaCheck): InspectorRow {
  return {
    id,
    title: check.label,
    detail: check.note?.trim() || null,
    tone: check.pass ? "good" : "attention",
  };
}

// ── Repo ready? ─────────────────────────────────────────────────────────────

function repoSections(
  input: BottleneckInspectorInput,
  checks: readonly InspectorAidaCheck[],
): InspectorSection[] {
  const snapshot = input.snapshot;
  const scanned = Boolean(input.report?.readiness);
  const fromScan = (fact: string) =>
    scanned ? gapLine(fact) : `${gapLine(fact)} Run the inspection to read it.`;

  const testCheck = checks.find((check) => AIDA_TOPICS.tests.test(check.label));
  const testRun = snapshot?.runReport?.testRun;
  const testCommandRecorded = Boolean(testCheck || testRun);
  const tests: InspectorSection = {
    id: "tests",
    title: "Tests",
    rows: [
      ...(testCheck
        ? [
            {
              id: "tests:command",
              title: testCheck.pass ? "A test or build command exists" : "No test or build command",
              detail: testCheck.note?.trim() || null,
              tone: testCheck.pass ? ("good" as const) : ("attention" as const),
            },
          ]
        : []),
      ...(testRun !== undefined ? [testRunRow(testRun)] : []),
    ],
    gaps: [
      ...(testCommandRecorded ? [] : [fromScan("Test command")]),
      ...(testRun === undefined ? [gapLine("Whether the run ran the tests")] : []),
    ],
  };

  const sizeChecks = checks.filter((check) => AIDA_TOPICS.size.test(check.label));
  const changed = snapshot?.runReport?.changedFiles;
  const size: InspectorSection = {
    id: "size",
    title: "Size and indexing",
    rows: [
      ...sizeChecks.map((check, index) => checkRow(`size:${String(index)}`, check)),
      ...(changed
        ? [
            {
              id: "size:changed",
              title: `This run changed ${plural(changed.fileCount, "file")}`,
              detail: null,
              tone: "neutral" as const,
            },
          ]
        : []),
    ],
    gaps: sizeChecks.length ? [] : [fromScan("Repository size")],
  };

  const setupCheck = checks.find((check) => AIDA_TOPICS.setup.test(check.label));
  const links = snapshot?.knowledge?.links ?? [];
  const dependencies: InspectorSection = {
    id: "dependencies",
    title: "Dependencies and related repos",
    rows: [
      ...(setupCheck ? [checkRow("dependencies:setup", setupCheck)] : []),
      ...links.map((link) => ({
        id: `dependencies:link:${link.id}`,
        title: link.label,
        detail: "Named in the brief. The run does not open it.",
        tone: "neutral" as const,
      })),
      // No run step checks reachability, so the row says that instead of a gap that implies a
      // record could exist. The `dependency` receipt only marks that the app check ran.
      ...(snapshot
        ? [
            {
              id: "dependencies:reachability",
              title: "The run does not check reachability",
              detail:
                "The host never installs the dependencies or opens the related repos itself, so it cannot say whether they were reachable.",
              tone: "neutral" as const,
            },
          ]
        : []),
    ],
    gaps: [
      ...(setupCheck ? [] : [fromScan("Lockfile and setup")]),
      ...(snapshot ? [] : [gapLine("Whether related repos and dependencies were reachable")]),
    ],
  };

  const runnable = snapshot?.runnable ?? null;
  const visual = (snapshot?.runReport?.visual ?? []).filter(
    (item) => item.id === "health" || item.id === "page",
  );
  const startRows: InspectorRow[] = [];
  if (runnable) {
    const command = runnable.startCommand.join(" ");
    if (runnable.ready && !runnable.crashed) {
      startRows.push({
        id: "start:runnable",
        title: "The app started",
        detail: `${command} · GET ${runnable.primaryPath} → ${String(runnable.httpStatus ?? "no response")}`,
        tone: "good",
      });
    } else {
      const how = runnable.crashed
        ? `crashed${runnable.exitCode !== null ? ` with exit code ${String(runnable.exitCode)}` : ""}${runnable.signal ? ` (${runnable.signal})` : ""}`
        : "did not answer its health check";
      startRows.push({
        id: "start:runnable",
        title: "The app did not start",
        detail: `${command} ${how}.`,
        tone: "problem",
      });
    }
  }
  for (const item of visual) {
    startRows.push({
      id: `start:${item.id}`,
      title: item.title,
      detail: item.detail,
      tone: item.status === "verified" ? "good" : item.status === "failed" ? "problem" : "neutral",
    });
  }
  const start: InspectorSection = {
    id: "start",
    title: "Build and dev server",
    rows: startRows,
    gaps: runnable ? [] : [gapLine("Whether a build or dev server starts")],
  };

  return [tests, size, dependencies, start];
}

/** "2026-11-14 10:20 UTC"; the run report keeps ISO times. */
function utcMinute(iso: string): string {
  const time = Date.parse(iso);
  return Number.isNaN(time)
    ? iso
    : `${new Date(time).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function testRunRow(run: RunTestRun | null): InspectorRow {
  if (run === null) {
    return {
      id: "tests:run",
      title: "This run's checks do not run the tests",
      detail: "Only the app team's Checker has the host run `npm test`.",
      tone: "neutral",
    };
  }
  const command = run.command.join(" ");
  if (!run.ran) {
    return {
      id: "tests:run",
      title: "The host could not run the tests",
      detail: run.detail ?? `${command} did not run.`,
      tone: "attention",
    };
  }
  const facts = factsLine([
    command,
    run.exitCode !== null ? `exit ${String(run.exitCode)}` : null,
    run.at ? utcMinute(run.at) : null,
  ]);
  return {
    id: "tests:run",
    title: run.passed
      ? "The host ran the tests and they passed"
      : "The host ran the tests and they failed",
    detail: facts,
    tone: run.passed ? "good" : "problem",
  };
}

// ── What held agents back ───────────────────────────────────────────────────

function nowSection(snapshot: FactorySnapshot | null | undefined): InspectorSection {
  const rows: InspectorRow[] = [];
  if (snapshot) {
    const cause = factoryStuckCause(snapshot);
    if (cause) {
      rows.push({ id: "now:blocker", title: cause.title, detail: cause.detail, tone: "problem" });
    }
    const issue = snapshot.providerRetryIssue ?? snapshot.lastStationProviderIssue ?? null;
    if (snapshot.status === "waiting_for_provider" || issue) {
      rows.push({
        id: "now:provider",
        title:
          snapshot.status === "waiting_for_provider"
            ? "Waiting for a provider"
            : "A station's provider failed",
        detail: issue ? providerRetryMessage(issue) : null,
        tone: "attention",
      });
    }
    if (snapshot.medic) {
      rows.push({
        id: "now:medic",
        title:
          snapshot.medic.state === "needs_you"
            ? "Factory Medic needs you"
            : snapshot.medic.state === "healing"
              ? "Factory Medic is healing the run"
              : "Factory Medic healed the run",
        detail: clip(snapshot.medic.line),
        tone: snapshot.medic.state === "needs_you" ? "problem" : "neutral",
      });
    }
  }
  return { id: "now", title: "Right now", rows, gaps: [] };
}

function stationsSection(
  input: BottleneckInspectorInput,
  facts: readonly StationFacts[],
): InspectorSection {
  const rows: InspectorRow[] = [];
  let quiet = 0;
  for (const station of facts) {
    const parts: string[] = [];
    let tone: InspectorTone = "neutral";
    if (station.task.status === "failed") {
      const parsed = parseStationFailure(input.snapshot?.error);
      parts.push(parsed?.role === station.task.role ? `stopped: ${parsed.code}` : "stopped");
      tone = "problem";
    }
    if (station.task.agentActivity === "permission" || station.task.attentionReason) {
      parts.push("waiting for permission");
      tone = tone === "problem" ? tone : "attention";
    }
    if (station.rounds !== null && station.rounds > 1) {
      parts.push(
        `${plural(station.rounds - 1, "retry", "retries")} (${String(station.rounds)} rounds)`,
      );
      tone = tone === "problem" ? tone : "attention";
    }
    if (station.repairs > 0) {
      parts.push(plural(station.repairs, "repair"));
      tone = tone === "problem" ? tone : "attention";
    }
    if (station.stalls) {
      parts.push(`stalled ${station.stalls === 1 ? "once" : `${String(station.stalls)} times`}`);
      tone = tone === "problem" ? tone : "attention";
    }
    const earlier = station.failures?.length ?? 0;
    if (earlier > 0) {
      parts.push(plural(earlier, "failed attempt"));
      tone = tone === "problem" ? tone : "attention";
    }
    if (station.switches > 0) {
      parts.push(
        `provider switched ${station.switches === 1 ? "once" : `${String(station.switches)} times`}`,
      );
      tone = tone === "problem" ? tone : "attention";
    }
    if (parts.length === 0) {
      quiet += 1;
      continue;
    }
    const sentence = parts.join(" · ");
    rows.push({
      id: `station:${station.task.id}`,
      title: `${station.name}`,
      detail: `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}`,
      tone,
    });
  }
  if (rows.length > 0 && quiet > 0) {
    rows.push({
      id: "station:quiet",
      title: `${plural(quiet, "other station")} recorded no holdup`,
      detail: null,
      tone: "neutral",
    });
  } else if (rows.length === 0 && facts.length > 0) {
    rows.push({
      id: "station:quiet",
      title: `No holdup recorded on ${plural(facts.length, "station")}`,
      detail: null,
      tone: "good",
    });
  }
  if (!input.snapshot) {
    return { id: "stations", title: "Per station", rows, gaps: [gapLine("Stations")] };
  }
  const gaps: string[] = [];
  if (facts.every((station) => station.stalls === null)) gaps.push(gapLine("Stalls"));
  if (facts.length > 0 && facts.every((station) => station.rounds === null)) {
    gaps.push(gapLine("Retries per station"));
  }
  return { id: "stations", title: "Per station", rows, gaps };
}

function handoffSection(
  input: BottleneckInspectorInput,
  facts: readonly StationFacts[],
): InspectorSection {
  const snapshot = input.snapshot;
  if (!snapshot) {
    return { id: "handoffs", title: "Handoffs", rows: [], gaps: [gapLine("Handoffs")] };
  }
  const tasks = workers(snapshot);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const rows: InspectorRow[] = [];
  const wiki = snapshot?.knowledge?.wiki ?? null;

  // A station finished without a page it leaves, and stations that read it went on without it.
  if (wiki) {
    for (const task of tasks) {
      if (task.status !== "completed") continue;
      for (const page of stationLeaves(task.role)) {
        const sectionId = PAGE_SECTION[page];
        if (!sectionId) continue;
        const section = wiki.find((item) => item.id === sectionId);
        if (section?.status !== "missing") continue;
        const readers = tasks
          .filter((other) => other.dependsOn.includes(task.id))
          .map(displayNameForTask);
        rows.push({
          id: `handoff:missing:${task.id}:${page}`,
          title: `${displayNameForTask(task)} finished without ${page}`,
          detail: readers.length
            ? `${readers.join(", ")} went on without it.`
            : "No later station depends on it.",
          tone: "attention",
        });
      }
    }
  }

  // A station that did not finish while later stations went on.
  for (const task of tasks) {
    if (task.status !== "failed" && task.status !== "canceled") continue;
    const readers = tasks.filter(
      (other) =>
        other.dependsOn.includes(task.id) &&
        (other.status === "started" || other.status === "completed"),
    );
    if (readers.length === 0) continue;
    rows.push({
      id: `handoff:unfinished:${task.id}`,
      title: `${displayNameForTask(task)} did not finish`,
      detail: `${readers.map(displayNameForTask).join(", ")} went on without its pages.`,
      tone: "attention",
    });
  }

  // A station started from an earlier round of its source's contract.
  const handoffs = snapshot?.watch.handoffs ?? [];
  const generation = new Map(
    (input.controls ?? []).map((control) => [control.stationId, control.generation]),
  );
  const latest = new Map<string, (typeof handoffs)[number]>();
  for (const receipt of handoffs) {
    const key = `${receipt.sourceStationId}\u0000${receipt.targetStationId}`;
    const previous = latest.get(key);
    if (!previous || receipt.targetGeneration >= previous.targetGeneration) {
      latest.set(key, receipt);
    }
  }
  for (const receipt of latest.values()) {
    const current = generation.get(receipt.sourceStationId);
    if (current === undefined || current <= receipt.sourceGeneration) continue;
    const source = byId.get(receipt.sourceStationId);
    const target = byId.get(receipt.targetStationId);
    if (!source || !target) continue;
    rows.push({
      id: `handoff:stale:${receipt.sourceStationId}:${receipt.targetStationId}`,
      title: `${displayNameForTask(target)} works from an older ${displayNameForTask(source)} contract`,
      detail: `It received round ${String(receipt.sourceGeneration)}; ${displayNameForTask(source)} is on round ${String(current)}.`,
      tone: "attention",
    });
  }

  // A station whose own plan wrote a page another role leaves.
  for (const station of facts) {
    const plan = input.plans?.get(station.task.id);
    if (!plan) continue;
    const own = new Set(stationLeaves(station.task.role));
    for (const owner of tasks) {
      if (owner.id === station.task.id || owner.role === station.task.role) continue;
      for (const page of stationLeaves(owner.role)) {
        if (own.has(page) || !page.startsWith("docs/")) continue;
        const step = plan.steps.find((item) => item.text.includes(page));
        if (!step) continue;
        rows.push({
          id: `handoff:redo:${station.task.id}:${page}`,
          title: `${station.name} wrote ${page} itself`,
          detail: `${displayNameForTask(owner)} owns that page. Plan step: ${clip(step.text, 160)}`,
          tone: "attention",
        });
      }
    }
  }

  if (handoffs.length > 0) {
    rows.push({
      id: "handoff:accepted",
      title: `${plural(handoffs.length, "handoff")} accepted with named source files`,
      detail: null,
      tone: "neutral",
    });
  }

  const gaps: string[] = [];
  if (!wiki) gaps.push(gapLine("Missing upstream pages"));
  if (handoffs.length === 0) gaps.push(gapLine("Handoff receipts"));
  else if (!input.controls?.length) gaps.push(gapLine("Stale contracts"));
  if (!input.plans || input.plans.size === 0) gaps.push(gapLine("Upstream work redone"));
  return { id: "handoffs", title: "Handoffs", rows, gaps };
}

function harnessSection(snapshot: FactorySnapshot | null | undefined): InspectorSection {
  const evidence = snapshot?.recoveryEvidence ?? [];
  return {
    id: "harness",
    title: "Recorded harness actions",
    rows: evidence.map((item) => ({
      id: `harness:${item.id}`,
      title: item.title,
      detail: item.detail,
      tone: item.state === "resolved" ? "good" : item.state === "waiting" ? "attention" : "neutral",
    })),
    gaps: [],
    note: evidence.length
      ? "Recorded harness actions are separate from Bottleneck Inspector recommendations. A switch or configured skill alone does not prove a fix."
      : undefined,
  };
}

function skillSuggestions(
  input: BottleneckInspectorInput,
  checks: readonly InspectorAidaCheck[],
): InspectorRow[] {
  const rows: InspectorRow[] = [];
  const failed = (pattern: RegExp) =>
    checks.find((check) => pattern.test(check.label) && !check.pass);
  const tests = failed(AIDA_TOPICS.tests);
  if (tests) {
    rows.push({
      id: "skill:tests",
      title: "A skill that runs this repo's tests",
      detail: `The inspection found ${tests.note?.trim() || "no test or build command"}, so stations cannot check a change on their own.`,
      tone: "neutral",
    });
  }
  const conventions = failed(/^Conventions are written down$/i);
  if (conventions) {
    rows.push({
      id: "skill:conventions",
      title: "A skill with this repo's conventions",
      detail: `The inspection found ${conventions.note?.trim() || "no written conventions"}.`,
      tone: "neutral",
    });
  }
  const runnable = input.snapshot?.runnable;
  if (runnable && (runnable.crashed || !runnable.ready)) {
    rows.push({
      id: "skill:start",
      title: "A skill that starts this app",
      detail: `${runnable.startCommand.join(" ")} did not start the app. A skill with the start command and what it needs saves each station from finding it again.`,
      tone: "neutral",
    });
  }
  for (const chain of input.snapshot?.runReport?.chains ?? []) {
    if (chain.bounceCount < 2) continue;
    rows.push({
      id: `skill:review:${chain.id}`,
      title: `A checklist skill for the ${chain.label} review`,
      detail: `${chain.checkerName} sent ${chain.makerName}'s work back ${String(chain.bounceCount)} times. A checklist of what it checks lets the Maker meet it first time.`,
      tone: "neutral",
    });
  }
  return rows;
}

/** One row per station that wrote skill files, and one for files no station capture names. */
function writtenSkillRows(
  files: readonly RunSkillFile[],
  facts: readonly StationFacts[],
): InspectorRow[] {
  if (files.length === 0) {
    return [
      {
        id: "skill:written:none",
        title: "No station wrote a skill",
        detail: null,
        tone: "neutral",
      },
    ];
  }
  const names = new Map(facts.map((station) => [station.task.id, station.name]));
  const byStation = new Map<string, RunSkillFile[]>();
  for (const file of files) {
    const key = file.stationId ?? "";
    byStation.set(key, [...(byStation.get(key) ?? []), file]);
  }
  return [...byStation.entries()].map(([stationId, written]) => {
    const what = plural(written.length, "skill file");
    const detail = written
      .map((file) => (file.status === "modified" ? file.path : `${file.path} (${file.status})`))
      .join(", ");
    return {
      id: `skill:written:${stationId || "run"}`,
      title: stationId
        ? `${names.get(stationId) ?? stationId} wrote ${what}`
        : `The run changed ${what} no station capture names`,
      detail,
      tone: "neutral" as const,
    };
  });
}

function skillsSection(
  input: BottleneckInspectorInput,
  checks: readonly InspectorAidaCheck[],
  facts: readonly StationFacts[],
): InspectorSection {
  const written = input.snapshot?.runReport?.skillFiles;
  const rows: InspectorRow[] = written ? writtenSkillRows(written, facts) : [];
  const gaps = written ? [] : [gapLine("Skills and tools the run developed")];
  if (input.skills === null || input.skills === undefined) {
    gaps.push(gapLine("Skills on this host"));
  } else if (input.skills.length === 0) {
    rows.push({
      id: "skill:none",
      title: "No skills are enabled on this host",
      detail: null,
      tone: "neutral",
    });
  } else {
    rows.push({
      id: "skill:available",
      title: `${plural(input.skills.length, "skill")} offered to every station`,
      detail: input.skills.map((skill) => skill.name).join(", "),
      tone: "neutral",
    });
  }
  const suggestions = skillSuggestions(input, checks);
  return {
    id: "skills",
    title: "Skills and tools",
    rows: [...rows, ...suggestions],
    gaps,
    note: suggestions.length
      ? "Suggestions only. Add a skill in Settings → Skills to offer it to later runs."
      : undefined,
  };
}

// ── How good are the evals ──────────────────────────────────────────────────

function isProtocolCode(code: string): boolean {
  return PROTOCOL_CODES.has(code) || PROTOCOL_CODE.test(code);
}

/** Each station's protocol mistakes from its recorded failures, by code, oldest first. */
function protocolHistoryRows(facts: readonly StationFacts[]): InspectorRow[] {
  const rows: InspectorRow[] = [];
  for (const station of facts) {
    const mistakes = (station.failures ?? []).filter((failure) => isProtocolCode(failure.code));
    if (mistakes.length === 0) continue;
    const counts = new Map<string, number>();
    for (const mistake of mistakes) counts.set(mistake.code, (counts.get(mistake.code) ?? 0) + 1);
    const codes = [...counts.entries()]
      .map(([code, count]) => (count > 1 ? `${code} ×${String(count)}` : code))
      .join(", ");
    rows.push({
      id: `evals:protocol-history:${station.task.id}`,
      title: `${station.name} broke the receipt protocol ${mistakes.length === 1 ? "once" : `${String(mistakes.length)} times`}`,
      detail: `${codes} · last ${utcMinute(mistakes.at(-1)!.at)}`,
      tone: "attention",
    });
  }
  return rows;
}

function evalSections(
  snapshot: FactorySnapshot | null | undefined,
  facts: readonly StationFacts[],
): InspectorSection[] {
  if (!snapshot) {
    return [
      {
        id: "coverage",
        title: "Requirements and checks",
        rows: [],
        gaps: [gapLine("Requirements and checks")],
      },
    ];
  }
  const report: FactoryRunReport | undefined = snapshot?.runReport;
  const reading = verificationReading(snapshot);
  const { requirements: r, checks: c } = reading.verdict;

  const coverageRows: InspectorRow[] = [];
  if (r.total > 0) {
    coverageRows.push({
      id: "evals:requirements",
      title: `${String(r.verified)} of ${plural(r.total, "requirement")} verified`,
      detail:
        [
          r.failed ? `${String(r.failed)} failed` : null,
          r.waiting ? `${String(r.waiting)} open` : null,
        ]
          .filter(Boolean)
          .join(" · ") || null,
      tone: r.failed ? "problem" : r.verified === r.total ? "good" : "attention",
    });
    for (const requirement of reading.requirements) {
      if (requirement.checks.length > 0) continue;
      coverageRows.push({
        id: `evals:unchecked:${requirement.id}`,
        title: `No check ran for “${clip(requirement.label, 80)}”`,
        detail: requirement.reason,
        tone: "attention",
      });
    }
  }
  if (c.total > 0) {
    coverageRows.push({
      id: "evals:checks",
      title: `${String(c.passed)} of ${plural(c.total, "check")} passed`,
      detail:
        [
          c.failed ? `${String(c.failed)} failed` : null,
          c.open ? `${String(c.open)} without a result` : null,
        ]
          .filter(Boolean)
          .join(" · ") || null,
      tone: c.failed ? "problem" : c.open ? "attention" : "good",
    });
  }
  const coverage: InspectorSection = {
    id: "coverage",
    title: "Requirements and checks",
    rows: coverageRows,
    gaps: [
      ...(r.total === 0 ? [gapLine("Requirements")] : []),
      ...(c.total === 0 ? [gapLine("Checks")] : []),
    ],
  };

  const visual = report?.visual ?? [];
  const running: InspectorSection = {
    id: "running",
    title: "Checks on the running app",
    rows: visual.map((item) => ({
      id: `evals:visual:${item.id}`,
      title: item.title,
      detail: item.detail,
      tone:
        item.status === "verified"
          ? "good"
          : item.status === "failed"
            ? "problem"
            : item.status === "skipped"
              ? "attention"
              : "neutral",
    })),
    gaps: visual.length ? [] : [gapLine("Checks on the running app")],
  };

  const catches = report?.catches ?? [];
  const findingRows: InspectorRow[] = [];
  if (catches.length) {
    findingRows.push({
      id: "evals:real",
      title: `Checkers sent work back ${catches.length === 1 ? "once" : `${String(catches.length)} times`}`,
      detail: "Each is a finding about the work, not about the protocol.",
      tone: "neutral",
    });
    for (const [index, caught] of catches.slice(-5).entries()) {
      findingRows.push({
        id: `evals:catch:${String(index)}`,
        title: `${caught.checkerName} → ${caught.makerName}`,
        detail: clip(caught.summary),
        tone: caught.outcome === "exhausted" ? "problem" : "neutral",
      });
    }
  }
  const failure = parseStationFailure(snapshot?.error);
  if (failure && isProtocolCode(failure.code)) {
    findingRows.push({
      id: "evals:protocol",
      title: `Protocol mistake: ${failure.code}`,
      detail: clip(failure.message || `${failure.role} broke the receipt protocol.`),
      tone: "problem",
    });
  }
  findingRows.push(...protocolHistoryRows(facts));
  const findings: InspectorSection = {
    id: "findings",
    title: "Real findings and protocol mistakes",
    rows: findingRows,
    gaps: [
      ...(report ? [] : [gapLine("Checker findings")]),
      ...(facts.some((station) => station.failures !== null)
        ? []
        : [gapLine("Protocol mistakes before the latest failure")]),
    ],
  };

  const chains = report?.chains ?? [];
  const single = chains.filter((chain) => chain.independence === "single_path");
  const independence: InspectorSection = {
    id: "independence",
    title: "Independence",
    rows: [
      ...single.map((chain) => ({
        id: `evals:single:${chain.id}`,
        title: `${chain.label} review ran single-path`,
        detail: `${chain.makerName} and ${chain.checkerName} ran on the same model family, so the check is not independent.`,
        tone: "attention" as const,
      })),
      ...(chains.length > single.length
        ? [
            {
              id: "evals:independent",
              title: `${plural(chains.length - single.length, "review")} ran on a different model family`,
              detail: null,
              tone: "good" as const,
            },
          ]
        : []),
    ],
    gaps: chains.length ? [] : [gapLine("Review gates")],
  };

  // Sources the run has not recorded at all are the gap lines of the sections above.
  const unverified: InspectorSection = {
    id: "unverified",
    title: "Not verified",
    rows: (report?.notVerified ?? []).map((text, index) => ({
      id: `evals:not:${String(index)}`,
      title: text,
      detail: null,
      tone: "attention" as const,
    })),
    gaps: report?.notVerified ? [] : [gapLine("What was left unverified")],
  };

  return [coverage, running, findings, independence, unverified];
}

// ── Model fit ───────────────────────────────────────────────────────────────

function factsLine(parts: (string | null)[]): string | null {
  const line = parts.filter(Boolean).join(" · ");
  return line || null;
}

function modelSections(facts: readonly StationFacts[]): InspectorSection[] {
  const roundsKnown = facts.some((station) => station.rounds !== null);
  const timeKnown = facts.some((station) => station.minutes !== null);

  const byModel = new Map<string, StationFacts[]>();
  for (const station of facts) {
    const list = byModel.get(station.model) ?? [];
    list.push(station);
    byModel.set(station.model, list);
  }
  const modelRows: InspectorRow[] = [...byModel.entries()].map(([model, stations]) => {
    const rounds = stations.reduce((total, station) => total + (station.rounds ?? 0), 0);
    const repairs = stations.reduce((total, station) => total + station.repairs, 0);
    const minutes = stations.reduce((total, station) => total + (station.minutes ?? 0), 0);
    return {
      id: `models:model:${model}`,
      title: model,
      detail: factsLine([
        plural(stations.length, "station"),
        roundsKnown ? plural(rounds, "round") : null,
        plural(repairs, "repair"),
        timeKnown && minutes > 0 ? minutesText(minutes) : null,
      ]),
      tone: "neutral",
    };
  });

  const stationRows: InspectorRow[] = facts.map((station) => ({
    id: `models:station:${station.task.id}`,
    title: `${station.name} · ${station.model}`,
    detail: factsLine([
      station.rounds !== null ? plural(station.rounds, "round") : null,
      plural(station.repairs, "repair"),
      station.switches ? plural(station.switches, "provider switch", "provider switches") : null,
      station.minutes !== null ? minutesText(station.minutes) : null,
      station.planSteps !== null ? `plan of ${plural(station.planSteps, "step")}` : null,
    ]),
    tone: loops(station) >= 2 ? "attention" : "neutral",
  }));

  const recommendations: InspectorRow[] = [];
  for (const station of facts) {
    const peers = facts.filter((other) => other !== station).map(loops);
    if (peers.length === 0) continue;
    const own = loops(station);
    const typical = median(peers);
    if (own < 2 || own < typical + 2) continue;
    const what =
      station.repairs >= own ? plural(station.repairs, "repair") : plural(own, "extra round");
    recommendations.push({
      id: `models:recommend:${station.task.id}`,
      title: `${station.name} on ${station.model} took ${what}; a more detailed slice or a stronger model would cut that.`,
      detail: `Other stations took ${String(typical)} at the median.`,
      tone: "attention",
    });
  }
  // A model whose stations looped more than the run's other models did.
  if (byModel.size > 1) {
    for (const [model, stations] of byModel) {
      const others = facts.filter((station) => station.model !== model);
      const own = stations.reduce((total, station) => total + loops(station), 0) / stations.length;
      const rest = others.reduce((total, station) => total + loops(station), 0) / others.length;
      if (own < 1 || own < rest + 1) continue;
      if (
        recommendations.some((row) => stations.some((station) => row.id.endsWith(station.task.id)))
      ) {
        continue;
      }
      recommendations.push({
        id: `models:model-loops:${model}`,
        title: `${model} needed more loops than the other models`,
        detail: `${round(own)} extra rounds or repairs per station against ${round(rest)}. More detailed instructions or a stronger model for its stations would cut that.`,
        tone: "attention",
      });
    }
  }

  const gaps: string[] = [];
  if (facts.length === 0) gaps.push(gapLine("Models used"));
  else {
    if (!roundsKnown) gaps.push(gapLine("Loops and generations"));
    if (!timeKnown) gaps.push(gapLine("Time per station"));
  }
  return [
    { id: "by-model", title: "By model", rows: modelRows, gaps },
    { id: "by-station", title: "By station", rows: stationRows, gaps: [] },
    {
      id: "recommendations",
      title: "Recommendations",
      rows: recommendations,
      gaps: [],
      note:
        facts.length > 1 && recommendations.length === 0
          ? "No station looped noticeably more than its peers."
          : undefined,
    },
  ];
}

function round(value: number): string {
  return String(Math.round(value * 10) / 10);
}

/** The four tabs, each a list of sections built only from recorded facts. */
export function bottleneckInspector(input: BottleneckInspectorInput): BottleneckInspector {
  const checks = input.report?.readiness?.checks ?? [];
  const topical = Object.values(AIDA_TOPICS);
  const otherChecks = checks.filter(
    (check) => !topical.some((pattern) => pattern.test(check.label)),
  );
  const facts = stationFacts(input);
  const held = [
    nowSection(input.snapshot),
    stationsSection(input, facts),
    handoffSection(input, facts),
    harnessSection(input.snapshot),
    skillsSection(input, checks, facts),
  ];
  return {
    tabs: [
      tab("repo", "Repo ready?", "Is the repo ready?", repoSections(input, checks), {
        attention: otherChecks.filter((check) => !check.pass).length,
        recorded: checks.length > 0,
      }),
      tab("held", "Held back", "What held agents back", held),
      tab("evals", "Evals", "How good are the evals", evalSections(input.snapshot, facts)),
      tab("models", "Model fit", "Model fit", modelSections(facts)),
    ],
    otherChecks,
  };
}
