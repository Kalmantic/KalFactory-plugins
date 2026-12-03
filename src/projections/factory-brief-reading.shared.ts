import { parseInlineMarkdown, parseWikiMarkdown } from "../factory-wiki-markdown.shared";
import { briefSection } from "../intake/brief-review.shared";
import { briefLinks, type KnowledgeLink } from "./factory-brief-links.shared";
import { factoryBrief, shortBriefTitle, type BriefContinueTarget } from "./factory-brief.shared";
import {
  customerGoal,
  type DesignShippedBridge,
  type WikiBlock,
  type WikiSection,
} from "./factory-knowledge.shared";
import type { FactorySnapshot } from "./factory-snapshot.shared";
import { headingNamesOutcome, verificationBoard } from "./verification-board.shared";
import { loopForRole, workerStationTasks } from "./watch-squads.shared";

const CONTINUE_LABELS: Record<BriefContinueTarget, string> = {
  floor: "Open Agent Squad",
  verification: "Open Verification",
  wiki: "Open Wiki",
  output: "Open Output",
  // Saved knowledge may still name the old Prototype tab; Output shows the clickable version.
  prototype: "Open Output",
};

const ACTOR_LIMIT = 8;
/** The planner writes at most three phases; one more is read so a fourth is not lost silently. */
const PHASE_LIMIT = 4;
const DELIVERABLE_LIMIT = 8;
const DELIVERABLE_READ_LIMIT = 24;
const TEAM_LIMIT = 12;
const DONE_LIST_LIMIT = 8;
const NOTE_MAX = 1_500;
const TITLE_MAX = 96;

/**
 * The documents behind the brief. The plan and the test cases have their own
 * link into the Wiki, Todo restates what the report shows, and Docs is the
 * project's library rather than part of this brief.
 */
const SUPPORTING_SECTIONS: ReadonlySet<WikiSection["id"]> = new Set([
  "gamePlan",
  "design",
  "requirements",
  "tech",
]);

/** Text the intake skeleton writes before the planner has anything to say. */
const PLACEHOLDERS = [
  /^to clarify(?: only if material)?\.?$/i,
  /^none\.?$/i,
  /^derive from the pr and repository\.?$/i,
  /^derive focused checks from the pr and regression surface\.?$/i,
  /^derive from the pr's requested behavior and the checked-out diff\.?$/i,
];

/** A list item that labels the section instead of naming a person. */
const SECTION_LABEL =
  /^(?:primary |secondary |core |sole )?(?:audience|users?|jobs?|devices?|assumptions?|notes?|scope|out of scope|explicitly out of scope)\b/i;

export interface BriefActor {
  name: string;
  job: string;
  help: string | null;
}

export type BriefStepState = "done" | "working" | "waiting" | "failed" | "queued";

/** A deliverable as the planner wrote it under Delivery plan. */
export interface BriefDeliverable {
  label: string;
  owner: string | null;
}

/** The brief's `## Delivery plan`, read; prose that fits none of its parts stays in `note`. */
export interface BriefDeliveryPlanText {
  mlp: { summary: string | null; deliverables: BriefDeliverable[] } | null;
  releases: { name: string; summary: string | null; deliverables: BriefDeliverable[] }[];
  howItRuns: string | null;
  note: string | null;
}

export type BriefDeliverableState = "verified" | "working" | "open";

export interface BriefPlanItem extends BriefDeliverable {
  id: string;
  /** Null when neither a checked outcome nor the owner's station says where it stands. */
  state: BriefDeliverableState | null;
}

export interface BriefPhase {
  id: string;
  name: string;
  summary: string | null;
  items: BriefPlanItem[];
  more: number;
  /** The one owner of every item in the phase, said once instead of on each line. */
  owner: string | null;
  checkedBy: string | null;
}

export interface BriefTeamMember {
  id: string;
  name: string;
  role: "builds" | "checks";
  model: string | null;
  state: BriefStepState;
}

export interface BriefPlan {
  /** False when the run has no Delivery plan and the phase is built from its outcomes. */
  fromBrief: boolean;
  phases: BriefPhase[];
  /** A Delivery plan written as prose, shown as formatted text. */
  note: string | null;
  howItRuns: string | null;
  team: BriefTeamMember[];
  teamMore: number;
  verified: number;
  total: number;
  progressLabel: string | null;
  estimateLabel: string | null;
}

export type BriefDoneState = "verified" | "human" | "open";

export interface BriefDoneItem {
  id: string;
  label: string;
  state: BriefDoneState;
}

export interface BriefDone {
  items: BriefDoneItem[];
  more: number;
  verified: number;
  human: number;
  open: number;
  total: number;
  /** Acceptance criteria written as prose, when there is no list to check off. */
  note: string | null;
  gap: string | null;
}

export interface BriefLink extends KnowledgeLink {
  /** The address without its scheme, for a quiet second line. */
  display: string;
}

export interface BriefDetail {
  original: string | null;
  sections: WikiSection[];
  designVsShipped: DesignShippedBridge | null;
  notice: string | null;
}

export const BRIEF_STEP_LABELS: Record<BriefStepState, string> = {
  done: "Done",
  working: "Working",
  waiting: "Waiting",
  failed: "Failed",
  queued: "Queued",
};

export const BRIEF_DELIVERABLE_LABELS: Record<BriefDeliverableState, string> = {
  verified: "Verified",
  working: "In progress",
  open: "Not started",
};

export const BRIEF_DONE_LABELS: Record<BriefDoneState, string> = {
  verified: "Verified",
  human: "For a human",
  open: "Open",
};

/**
 * The Brief as a short report: each fact appears once, and a part with no data
 * is null or empty so the pane leaves it out. A recorded acceptance outcome
 * never becomes a passing check here; its state comes from the run report.
 */
export function briefReading(snapshot: FactorySnapshot | null, factoryName?: string | null) {
  const brief = factoryBrief(snapshot);
  const goal = snapshot?.goal ?? "";
  const pullRequest = snapshot?.mode === "pull_request";
  const built = builtFrom(snapshot, brief.requirementTitle, factoryName);
  const audience = audienceFrom(goal);
  const checklist = doneItemsFrom(snapshot);
  const done = doneFrom(snapshot, checklist);
  return {
    brief,
    builtHeading: pullRequest ? "What changes" : "What is being built",
    actionLabel: CONTINUE_LABELS[brief.nextDecisionTarget],
    title: built.title,
    summary: built.summary,
    hasRequirement: Boolean(goal.trim()),
    statusLine: sentenceCase(brief.statusLabel) || null,
    waitingOn: snapshot?.pendingDecision?.question?.trim() || null,
    personas: audience.actors.map((actor) => actor.name),
    audienceNote: audience.note,
    actors: audience.actors,
    plan: planFrom(snapshot, checklist.items),
    hasPlanPage: hasWikiPage(snapshot, "plan"),
    done,
    hasDonePage: hasWikiPage(snapshot, "tests"),
    links: linksFrom(snapshot),
    detail: detailFrom(snapshot),
  };
}

export type BriefReading = ReturnType<typeof briefReading>;

export function briefSupportingLabel(section: WikiSection): string {
  return `${section.title}${section.status === "gap" ? " · needs attention" : ""}`;
}

/**
 * A supporting block as Markdown under its section title: a block named like
 * its section gets no second heading, and a page's own `# Title` is not repeated.
 */
export function briefBlockMarkdown(section: WikiSection, block: WikiBlock): string {
  const heading = block.heading.replace(/[\r\n]+/g, " ").trim();
  const same = (text: string) => text.trim().toLowerCase() === heading.toLowerCase();
  const title = /^\s*# ([^\n]*)\n+/.exec(block.body);
  const body = title && same(title[1]!) ? block.body.slice(title[0].length) : block.body;
  return same(section.title) ? body : `### ${heading}\n\n${body}`;
}

/**
 * Reads "Audience and jobs". One bullet per persona written as
 * `**Persona** — their job — how the product helps` becomes a row; anything
 * else stays prose in `note`, so a free-form section is never forced into a table.
 */
export function briefAudience(markdown: string | null): {
  actors: BriefActor[];
  note: string | null;
} {
  if (!markdown?.trim()) return { actors: [], note: null };
  const items: string[] = [];
  const prose: string[] = [];
  let open = false;
  for (const raw of markdown.replace(/\r\n/g, "\n").split("\n")) {
    const top = /^(?:[-*+]|\d{1,3}[.)])\s+(.*)$/.exec(raw);
    if (top) {
      items.push(top[1]!.trim());
      open = true;
    } else if (!raw.trim()) {
      open = false;
    } else if (open) {
      // A nested bullet is the next part of its persona; a wrapped line is more of the same part.
      const nested = /^\s+(?:[-*+]|\d{1,3}[.)])\s+(.*)$/.exec(raw);
      items[items.length - 1] += nested ? ` — ${nested[1]!.trim()}` : ` ${raw.trim()}`;
    } else {
      prose.push(raw.trim());
    }
  }
  const actors = items.map(actorFrom);
  if (actors.length === 0 || actors.some((actor) => actor === null)) {
    return { actors: [], note: boundedNote(markdown) };
  }
  return {
    actors: actors.filter((actor): actor is BriefActor => actor !== null).slice(0, ACTOR_LIMIT),
    note: boundedNote(prose.join("\n")),
  };
}

/** Markdown the plain renderer shows correctly: a nested list item becomes a top-level one. */
export function flattenNestedLists(markdown: string): string {
  return markdown
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^[ \t]+(?=(?:[-*+]|\d{1,3}[.)])\s)/, ""))
    .join("\n");
}

function actorFrom(item: string): BriefActor | null {
  const bold = /^(?:\*\*|__)(.+?)(?:\*\*|__)\s*(?:[:—–]|-{1,2}(?=\s))?\s*(.*)$/s.exec(item);
  const dashed = item.split(/\s+[—–]\s+/);
  const name = plainText(bold ? bold[1]! : (dashed[0] ?? "")).replace(/\s*:$/, "");
  const rest = bold ? bold[2]!.trim() : dashed.slice(1).join(" — ");
  if (!name || name.length > 60 || SECTION_LABEL.test(name) || !rest) return null;
  const strict = rest.split(/\s+[—–]\s+/);
  const parts = strict.length > 1 || !bold ? strict : splitOnce(rest, /\s+-{1,2}\s+/);
  const job = actorCell(parts[0] ?? "");
  const help = actorCell(parts.slice(1).join(" — "));
  if (!job) return null;
  return { name, job, help: help || null };
}

function splitOnce(text: string, separator: RegExp): string[] {
  const match = separator.exec(text);
  if (!match) return [text];
  return [text.slice(0, match.index), text.slice(match.index + match[0].length)];
}

function actorCell(text: string): string {
  return sentenceCase(
    clip(
      text
        .trim()
        .replace(
          /^(?:\*\*|__)?(?:their job|jobs?|how (?:it|this|the product) helps|helps?)\s*:(?:\*\*|__)?\s*/i,
          "",
        ),
      240,
    ),
  );
}

function audienceFrom(goal: string): { actors: BriefActor[]; note: string | null } {
  const section = authoredSection(goal, "Audience and jobs");
  if (section) return briefAudience(section);
  // The Floor's start form wrote the audience as one labeled line before briefs had sections.
  const legacy = /^Who it's for:\s*(.+)$/im.exec(goal)?.[1]?.trim();
  return { actors: [], note: legacy ? clip(legacy, 240) : null };
}

function builtFrom(
  snapshot: FactorySnapshot | null,
  recordedTitle: string,
  factoryName?: string | null,
): { title: string; summary: string | null } {
  const goal = snapshot?.goal ?? "";
  const structured = /^#{1,6}\s/m.test(goal);
  const recordedBody = snapshot?.knowledge?.requirementBody ?? "";
  const source =
    authoredSection(goal, "Outcome") ||
    (structured ? "" : customerGoal(goal)) ||
    // Without an intent contract the recorded body is the whole brief on one line.
    (recordedBody.startsWith("#") ? "" : recordedBody);
  const blocks = parseWikiMarkdown(summarySource(source)).filter(
    (block) => block.type === "paragraph" || block.type === "list",
  );
  const first = blocks[0];
  const sentences =
    first?.type === "paragraph"
      ? splitSentences(
          blocks
            .flatMap((block) => (block.type === "paragraph" ? [block.text] : []))
            .join(" ")
            .trim(),
        )
      : [];
  // A recorded title that is a Markdown heading or an already-cut line is not a title.
  const candidate = /^#|\.\.\.$/.test(recordedTitle) ? "" : recordedTitle;
  const lead = plainText(
    candidate || sentences[0] || (first?.type === "list" ? first.items[0] : "") || "",
  );
  // An unnamed run is titled by its opening sentence when that fits a headline. A longer
  // one would be cut short and then said in full underneath, so the run gets a plain title.
  const named = factoryName?.trim() && !BRANCH_NAME.test(factoryName.trim()) ? factoryName : null;
  const title = named
    ? shortBriefTitle("", named)
    : lead && lead.length <= TITLE_MAX
      ? lead.replace(/(?<!\.)\.$/, "")
      : snapshot?.mode === "pull_request"
        ? "Pull request brief"
        : "Project brief";
  if (first?.type === "list") {
    return {
      title,
      summary: first.items
        .slice(0, 3)
        .map((item) => `- ${clip(item, 200)}`)
        .join("\n"),
    };
  }
  // A title taken from the opening sentence is not said again underneath it.
  const said = (text: string) =>
    plainText(text)
      .toLowerCase()
      .replace(/[.!?…]+$/, "");
  const repeats = sentences.length > 0 && said(sentences[0]!) === said(title);
  const said3 = clip((repeats ? sentences.slice(1) : sentences).slice(0, 3).join(" "), 420);
  // A goal typed as a note ("verify the route…") still opens the report with a capital.
  const summary = said3.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
  return { title, summary: summary || null };
}

/**
 * Reads "Delivery plan": a `### Minimum lovable product` part, one part per later release, and
 * `### How the run works`. A deliverable is a bullet that may end in `— owner: <name>`. A plan
 * with no parts or no deliverables stays prose in `note`, so it is never forced into phases.
 */
export function briefDeliveryPlan(markdown: string | null): BriefDeliveryPlanText | null {
  if (!markdown?.trim()) return null;
  const parts: { heading: string | null; lines: string[] }[] = [{ heading: null, lines: [] }];
  for (const raw of markdown.replace(/\r\n/g, "\n").split("\n")) {
    const heading = /^#{3,6}\s+(.+?)\s*#*\s*$/.exec(raw.trim());
    if (heading) parts.push({ heading: plainText(heading[1]!), lines: [] });
    else parts.at(-1)!.lines.push(raw);
  }
  let mlp: BriefDeliveryPlanText["mlp"] = null;
  const releases: BriefDeliveryPlanText["releases"] = [];
  let howItRuns: string | null = null;
  for (const part of parts) {
    if (!part.heading) continue;
    const body = part.lines.join("\n");
    if (/how the run works/i.test(part.heading)) {
      howItRuns = boundedText(body, 600);
      continue;
    }
    const phase = phaseFrom(body);
    if (/minimum lovable product|\bmlp\b/i.test(part.heading) && !mlp) {
      mlp = phase;
    } else if (releases.length < PHASE_LIMIT - 1) {
      releases.push({ name: clip(part.heading, 80), ...phase });
    }
  }
  const deliverables = [mlp, ...releases].reduce(
    (sum, phase) => sum + (phase?.deliverables.length ?? 0),
    0,
  );
  if (deliverables === 0) {
    return { mlp: null, releases: [], howItRuns, note: howItRuns ? null : boundedNote(markdown) };
  }
  return { mlp, releases, howItRuns, note: null };
}

function phaseFrom(body: string): { summary: string | null; deliverables: BriefDeliverable[] } {
  const items = topLevelItems(body);
  const prose = body
    .split("\n")
    .filter((line) => line.trim() && !/^\s*(?:[-*+]|\d{1,3}[.)])\s/.test(line))
    .map((line) => line.trim())
    .join(" ");
  return {
    summary: prose ? clip(plainText(prose), 240) || null : null,
    deliverables: items
      .slice(0, DELIVERABLE_READ_LIMIT)
      .map(deliverableFrom)
      .filter((item) => item.label),
  };
}

const OWNER =
  /\s*(?:[—–]|-{1,2})?\s*\(?(?:\*\*|__)?owners?(?:\*\*|__)?\s*:\s*(?:\*\*|__)?([^)]+?)(?:\*\*|__)?\)?\s*$/i;

function deliverableFrom(item: string): BriefDeliverable {
  const owner = OWNER.exec(item);
  const label = owner ? item.slice(0, owner.index) : item;
  const name = owner ? clip(plainText(owner[1]!), 40).replace(/[.;,]$/, "") : "";
  return {
    label: sentenceCase(clip(plainText(label).replace(/\s*[—–:]$/, ""), 160)),
    owner: name || null,
  };
}

const ROLE_OWNER =
  /^(?:the\s+)?(maker|builder|implementer|developer|checker|reviewer|verifier|tester)s?$/;
const BUILD_OWNER = /^(?:the\s+)?(?:maker|builder|implementer|developer)s?$/;

function planFrom(snapshot: FactorySnapshot | null, checklist: BriefDoneItem[]): BriefPlan | null {
  const team = workerStationTasks(snapshot?.watch.tasks ?? []).map(teamMemberFrom);
  const makers = team.filter((member) => member.role === "builds");
  const checkers = team.filter((member) => member.role === "checks");
  const written = briefDeliveryPlan(authoredSection(snapshot?.goal ?? "", "Delivery plan"));
  const runVerified = snapshot?.status === "verified";
  const anyStarted = team.some((member) => member.state !== "queued");
  // A planner names owners by role as often as by name ("owner: Maker"). A role word means the
  // one station in that role, so the plan says who it is and follows that station's progress.
  const memberFor = (owner: string | null): BriefTeamMember | undefined => {
    if (!owner) return undefined;
    const said = owner.trim().toLowerCase();
    const named = team.find((member) => member.name.toLowerCase() === said);
    if (named) return named;
    const role = ROLE_OWNER.exec(said)?.[1] ? (BUILD_OWNER.test(said) ? makers : checkers) : null;
    return role?.length === 1 ? role[0] : undefined;
  };
  // A checked outcome says where a deliverable stands; otherwise its owner's station does.
  // Only a check, or a run accepted whole, makes a deliverable verified.
  const stateOf = (
    owner: string | null,
    outcome: BriefDoneItem | undefined,
  ): BriefDeliverableState | null => {
    if (outcome?.state === "verified" || runVerified) return "verified";
    const station = memberFor(owner);
    const started = station ? station.state !== "queued" : team.length > 0 ? anyStarted : null;
    if (started === null) return outcome ? "open" : null;
    return started ? "working" : "open";
  };
  const states: (BriefDeliverableState | null)[] = [];
  const phase = (
    id: string,
    name: string,
    summary: string | null,
    deliverables: readonly BriefDeliverable[],
    outcomeOf: (item: BriefDeliverable, index: number) => BriefDoneItem | undefined,
    checkedBy: string | null,
  ): BriefPhase => {
    const items = deliverables.map((item, index) => ({
      ...item,
      owner: memberFor(item.owner)?.name ?? item.owner,
      id: `${id}:${String(index)}`,
      state: stateOf(item.owner, outcomeOf(item, index)),
    }));
    states.push(...items.map((item) => item.state));
    // One owner for every line is said once, under the phase, instead of on each line.
    const owners = new Set(items.map((item) => item.owner));
    const owner = owners.size === 1 ? (items[0]?.owner ?? null) : null;
    return {
      id,
      name,
      summary,
      items: items
        .slice(0, DELIVERABLE_LIMIT)
        .map((item) => (owner ? { ...item, owner: null } : item)),
      more: Math.max(0, items.length - DELIVERABLE_LIMIT),
      owner,
      checkedBy,
    };
  };
  const generated = howItRunsFrom(makers, checkers);
  if (written?.mlp || written?.releases.length || written?.note) {
    const outcomeOf = (item: BriefDeliverable) => matchOutcome(item.label, checklist);
    const phases = [
      ...(written.mlp
        ? [
            phase(
              "mlp",
              "Minimum lovable product",
              written.mlp.summary,
              written.mlp.deliverables,
              outcomeOf,
              null,
            ),
          ]
        : []),
      ...written.releases.map((release, index) =>
        phase(
          `release:${String(index)}`,
          release.name,
          release.summary,
          release.deliverables,
          outcomeOf,
          null,
        ),
      ),
    ];
    return planResult(snapshot, {
      fromBrief: true,
      phases,
      note: written.note,
      howItRuns: written.howItRuns ?? generated,
      team,
      states,
    });
  }
  // A run with no Delivery plan: its acceptance outcomes are the minimum lovable product, built
  // by the Maker whose work the Checker accepts.
  // The outcomes come from the Makers' work together, so the phase names every Maker and a
  // line's state comes from its check and the run, not from one station.
  const builder = makers.length > 0 ? listNames(makers.map((member) => member.name)) : null;
  const checkedBy = checkers.length > 0 ? listNames(checkers.map((member) => member.name)) : null;
  const phases =
    checklist.length > 0
      ? [
          {
            ...phase(
              "mlp",
              snapshot?.mode === "pull_request" ? "This pull request" : "Minimum lovable product",
              null,
              checklist.map((item) => ({ label: item.label, owner: null })),
              (_item, index) => checklist[index],
              checkedBy,
            ),
            owner: builder,
          },
        ]
      : [];
  const howItRuns = written?.howItRuns ?? generated;
  if (phases.length === 0 && !howItRuns) return null;
  return planResult(snapshot, { fromBrief: false, phases, note: null, howItRuns, team, states });
}

function planResult(
  snapshot: FactorySnapshot | null,
  input: {
    fromBrief: boolean;
    phases: BriefPhase[];
    note: string | null;
    howItRuns: string | null;
    team: BriefTeamMember[];
    /** The state of every deliverable, including those past each phase's bound. */
    states: (BriefDeliverableState | null)[];
  },
): BriefPlan {
  const total = input.states.length;
  const verified = input.states.filter((state) => state === "verified").length;
  const estimate = snapshot?.estimateGraphInvalid ? undefined : snapshot?.workEstimate;
  const minutes = estimate?.overallMinutes ?? estimate?.remainingIfResumedMinutes ?? null;
  const finished = input.team.length > 0 && input.team.every((member) => member.state === "done");
  return {
    fromBrief: input.fromBrief,
    phases: input.phases,
    note: input.note,
    howItRuns: input.howItRuns,
    team: input.team.slice(0, TEAM_LIMIT),
    teamMore: Math.max(0, input.team.length - TEAM_LIMIT),
    verified,
    total,
    progressLabel:
      total > 0
        ? `${String(verified)} of ${String(total)} ${total === 1 ? "deliverable" : "deliverables"} verified`
        : null,
    estimateLabel:
      typeof minutes === "number" && minutes > 0 && !finished
        ? `About ${minutesText(minutes)} left`
        : null,
  };
}

const CHECKER_ROLE = /check|review|verif|qa\b/i;

function teamMemberFrom(task: FactorySnapshot["watch"]["tasks"][number]): BriefTeamMember {
  const checks = CHECKER_ROLE.test(task.role) || loopForRole(task.role) === "reviewer";
  return {
    id: task.id,
    name: clip(task.identity?.name?.trim() || task.label, 40),
    role: checks ? "checks" : "builds",
    model: modelName(task.provider),
    state: stepState(task.status),
  };
}

/**
 * How the run goes about the work, in customer terms. The names and models are in the team
 * list and the phase's owner line right beside it, so this says the process once instead.
 */
function howItRunsFrom(makers: BriefTeamMember[], checkers: BriefTeamMember[]): string | null {
  if (makers.length === 0 && checkers.length === 0) return null;
  const review = "You review the result in Verification.";
  if (checkers.length === 0)
    return "Each deliverable is built, then you review it in Verification.";
  const builtOn = new Set(makers.map((member) => member.model));
  const elsewhere =
    makers.length > 0 &&
    checkers.every((member) => member.model !== null && !builtOn.has(member.model)) &&
    !builtOn.has(null);
  const checked = `checked independently${elsewhere ? " on a different model" : ""} before it counts as verified.`;
  return makers.length > 0
    ? `Each deliverable is built, then ${checked} ${review}`
    : `Each deliverable is ${checked} ${review}`;
}

/** "Kent", "Kent and Lisa", "Kent, Lisa and Ravi", then "and 4 others" past three names. */
function listNames(names: string[]): string {
  const unique = [...new Set(names)];
  if (unique.length <= 1) return unique[0] ?? "";
  if (unique.length > 3) {
    return `${unique.slice(0, 2).join(", ")} and ${String(unique.length - 2)} others`;
  }
  return `${unique.slice(0, -1).join(", ")} and ${unique.at(-1)!}`;
}

/**
 * The model a station runs on, as people say it: "pi/minimax/MiniMax-M3" is "MiniMax-M3",
 * "claude/claude-haiku-4-5" is "Claude Haiku 4.5" and "codex/gpt-5.5" is "GPT-5.5".
 */
export function modelName(provider: string | undefined): string | null {
  const id = provider?.split("/").at(-1)?.trim() ?? "";
  if (!id || id === "unassigned" || id === "default") return null;
  if (/[A-Z]/.test(id)) return clip(id, 40);
  const words = id.split(/[-_\s]+/).filter((word) => word && !/^\d{8}$/.test(word));
  const out: string[] = [];
  for (const word of words) {
    const previous = out.at(-1);
    if (/^\d+$/.test(word) && previous && /\d$/.test(previous)) {
      out[out.length - 1] = `${previous}.${word}`;
    } else if (word === "gpt") {
      out.push("GPT");
    } else {
      out.push(/^\d/.test(word) ? word : `${word[0]!.toUpperCase()}${word.slice(1)}`);
    }
  }
  return clip(out.join(" ").replace(/^GPT (?=\d)/, "GPT-"), 40) || null;
}

const STOP_WORDS = new Set([
  "with",
  "that",
  "from",
  "their",
  "they",
  "this",
  "into",
  "each",
  "every",
  "without",
  "when",
  "only",
  "also",
  "them",
  "your",
  "have",
  "will",
  "after",
  "before",
]);

function words(text: string): Set<string> {
  return new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
      (word) => word.length >= 4 && !STOP_WORDS.has(word),
    ),
  );
}

/** The done-checklist line a deliverable delivers: it names the outcome's id, or shares most of its words. */
function matchOutcome(label: string, checklist: BriefDoneItem[]): BriefDoneItem | undefined {
  const lower = label.toLowerCase();
  const named = checklist.find(
    (item) =>
      !item.id.startsWith("criterion:") &&
      /[_.:-]/.test(item.id) &&
      lower.includes(item.id.toLowerCase()),
  );
  if (named) return named;
  const mine = words(label);
  let best: { item: BriefDoneItem; score: number } | null = null;
  for (const item of checklist) {
    const theirs = words(item.label);
    const shared = [...mine].filter((word) => theirs.has(word)).length;
    const score = shared / Math.max(1, Math.min(mine.size, theirs.size));
    if (shared >= 2 && score >= 0.5 && (!best || score > best.score)) best = { item, score };
  }
  return best?.item;
}

function stepState(status: string): BriefStepState {
  if (status === "completed") return "done";
  if (status === "started") return "working";
  if (status === "waiting") return "waiting";
  if (status === "failed") return "failed";
  return "queued";
}

/**
 * Every line of the done checklist, before the report bounds it. Verification reads its
 * requirements from here too, so the two tabs count the same lines as verified.
 */
export function doneItemsFrom(snapshot: FactorySnapshot | null): {
  items: BriefDoneItem[];
  note: string | null;
} {
  const knowledge = snapshot?.knowledge ?? null;
  const specs = verificationBoard(snapshot?.runReport, knowledge).tabs.filter(
    (tab) => tab.kind === "specs",
  );
  const stateOf = (tab: (typeof specs)[number] | undefined): BriefDoneState => {
    if (!tab) return "open";
    if (tab.bucket === "verified") return "verified";
    return tab.status === "failed" || tab.status === "reject" ? "human" : "open";
  };
  let all: BriefDoneItem[] = [];
  let note: string | null = null;
  if (knowledge?.outcomes?.length) {
    all = knowledge.outcomes.map((outcome) => ({
      id: outcome.id,
      label: clip(plainText(outcome.statement), 200),
      state: stateOf(specs.find((tab) => headingNamesOutcome(tab.jobId ?? "", outcome.id))),
    }));
  } else if (specs.length > 0) {
    all = specs.map((tab) => ({
      id: tab.id,
      label: clip(readableName(tab.jobId ?? tab.title), 200),
      state: stateOf(tab),
    }));
  } else {
    const criteria = authoredSection(snapshot?.goal ?? "", "Acceptance criteria");
    const list = criteria ? topLevelItems(criteria) : [];
    all = list.map((item, index) => ({
      id: `criterion:${String(index)}`,
      label: clip(plainText(item), 200),
      state: "open" as const,
    }));
    note = all.length === 0 && criteria ? boundedNote(criteria) : null;
  }
  // A verified run was accepted against every approved outcome. A run from before checks named
  // their outcome has no per-outcome record, and would list them all as open under "Verified".
  const acceptedWhole =
    snapshot?.status === "verified" && all.every((item) => item.state === "open");
  if (acceptedWhole) all = all.map((item) => ({ ...item, state: "verified" as const }));
  return { items: all, note };
}

function doneFrom(
  snapshot: FactorySnapshot | null,
  checklist: { items: BriefDoneItem[]; note: string | null },
): BriefDone | null {
  const { items: all, note } = checklist;
  const gap = snapshot?.knowledge?.designVsShipped?.gap ?? null;
  if (all.length === 0 && !note && !gap) return null;
  const count = (state: BriefDoneState) => all.filter((item) => item.state === state).length;
  return {
    items: all.slice(0, DONE_LIST_LIMIT),
    more: Math.max(0, all.length - DONE_LIST_LIMIT),
    verified: count("verified"),
    human: count("human"),
    open: count("open"),
    total: all.length,
    note,
    gap,
  };
}

/** Top-level list items only; a nested line belongs to the item above it. */
function topLevelItems(markdown: string): string[] {
  const items: string[] = [];
  for (const raw of markdown.replace(/\r\n/g, "\n").split("\n")) {
    const top = /^(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(raw);
    if (top?.[1]?.trim()) items.push(top[1].trim());
  }
  return items;
}

function linksFrom(snapshot: FactorySnapshot | null): BriefLink[] {
  // A snapshot from a daemon that predates `links` still names what its brief cites.
  const links = snapshot?.knowledge?.links ?? briefLinks({ text: snapshot?.goal ?? "" });
  return links.map((link) => ({ ...link, display: link.url.replace(/^https?:\/\//, "") }));
}

function detailFrom(snapshot: FactorySnapshot | null): BriefDetail | null {
  const goal = snapshot?.goal.trim() ?? "";
  const knowledge = snapshot?.knowledge;
  const sections = (knowledge?.wiki ?? [])
    .filter((section) => SUPPORTING_SECTIONS.has(section.id))
    .map((section) => ({
      ...section,
      blocks: section.blocks.filter(
        (block) =>
          !repeatsRequest(block, goal) &&
          // An outcome projected from the contract is already a line of the done checklist.
          !knowledge?.outcomes?.some(
            (outcome) => outcome.id === block.heading && outcome.statement === block.body.trim(),
          ),
      ),
    }))
    .filter((section) => section.blocks.length > 0);
  const detail: BriefDetail = {
    original: goal || null,
    sections,
    designVsShipped: knowledge?.designVsShipped ?? null,
    notice: knowledge?.documentNotice ?? null,
  };
  return detail.original || sections.length > 0 || detail.designVsShipped || detail.notice
    ? detail
    : null;
}

/** The approved brief is published as the Game Plan; it is the original request, not a second document. */
function repeatsRequest(block: WikiBlock, goal: string): boolean {
  if (!goal) return false;
  const body = block.body.trim();
  return block.path === "goal" || body === goal || body === customerGoal(goal);
}

function hasWikiPage(snapshot: FactorySnapshot | null, id: WikiSection["id"]): boolean {
  return Boolean(snapshot?.knowledge?.wiki.find((section) => section.id === id)?.blocks.length);
}

function authoredSection(goal: string, heading: string): string | null {
  const body = briefSection(goal, heading);
  if (!body) return null;
  const line = body.replace(/\s+/g, " ").trim();
  return PLACEHOLDERS.some((pattern) => pattern.test(line)) ? null : body;
}

function boundedText(markdown: string, max: number): string | null {
  const text = flattenNestedLists(markdown).trim();
  if (!text) return null;
  return text.length <= max ? text : `${text.slice(0, max).replace(/\s+\S*$/, "")}…`;
}

function boundedNote(markdown: string): string | null {
  const text = flattenNestedLists(markdown).trim();
  if (!text) return null;
  return text.length <= NOTE_MAX ? text : `${text.slice(0, NOTE_MAX).replace(/\s+\S*$/, "")}…`;
}

/**
 * A workspace named after its branch ("main") says where the run works, not what it builds;
 * docs/factory-floor.md keeps the two apart. The report is then titled by its outcome.
 */
const BRANCH_NAME = /^(?:main|master|develop|dev|trunk|staging|release)$/i;

const LABEL_ONLY = /^[A-Za-z][\w ()'/-]{0,48}:$/;
const LABEL_THEN_QUOTE = /^[A-Za-z][\w ()'/-]{0,48}:\s*(?:>\s*)+/;
const INLINE_REFERENCE_FIELDS = /\s+(?:PR (?:title|URL)|Base|Head)\s*:\s.*$/i;
const REFERENCE_FIELD =
  /^(?:PR(?: title| URL)?|Pull request|Base|Head|Branch|Repository|Ticket|Issue)\s*:/i;

/**
 * The words of an Outcome that say what is built. A planner's notes carry labels ("Original goal
 * (verbatim):"), quote marks, and fields that only point somewhere ("PR URL: …", "Base: main");
 * none of them is the outcome, and Links already carries the addresses.
 */
function summarySource(markdown: string): string {
  return markdown
    .split(/\r?\n/)
    .map((line) => {
      const text = line
        .trim()
        .replace(/^(?:>\s*)+/, "")
        // The same label and fields written on one line: 'Original goal (verbatim): > …  PR URL: …'.
        .replace(LABEL_THEN_QUOTE, "")
        .replace(INLINE_REFERENCE_FIELDS, "");
      if (LABEL_ONLY.test(text) || REFERENCE_FIELD.test(text)) return "";
      // A list keeps its marks; a line that opens with an address keeps the words after it.
      return /^\s*(?:[-*+]|\d+\.)\s/.test(line) ? line : text.replace(/^https?:\/\/\S+\s*/, "");
    })
    .join("\n");
}

/**
 * Sentences end at a stop followed by a space. A stop inside a word is not one: splitting on it
 * cut "https://github.com/…" in two and showed the second half as the summary.
 */
function splitSentences(text: string): string[] {
  return (text.match(/\S[\s\S]*?(?:[.!?]+(?=\s|$)|$)/g) ?? [])
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence && !REFERENCE_LINE.test(sentence));
}

/** A line that only points at the pull request or a ticket; Links carries it. */
const REFERENCE_LINE = /^(?:PR|Pull request|Ticket|Issue|Repository)\s*:\s*https?:\/\//i;

/** Inline Markdown as the words a reader sees, for titles and one-line labels. */
function plainText(markdown: string): string {
  return parseInlineMarkdown(markdown.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1"))
    .map((span) => span.text)
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

/** `time_a_set_with_one_tap` reads as "Time a set with one tap"; a sentence is left alone. */
function readableName(name: string): string {
  const text = plainText(name);
  if (/\s/.test(text) || !/[_.:-]/.test(text)) return text;
  return sentenceCase(text.replace(/[_.:-]+/g, " ").trim());
}

function sentenceCase(text: string): string {
  const trimmed = text.trim();
  return trimmed ? `${trimmed[0]!.toUpperCase()}${trimmed.slice(1)}` : "";
}

function minutesText(minutes: number): string {
  const whole = Math.max(1, Math.round(minutes));
  if (whole < 60) return `${String(whole)} min`;
  const hours = Math.floor(whole / 60);
  const rest = whole % 60;
  return rest === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(rest)} min`;
}

function clip(text: string, max: number): string {
  const trimmed = text.replace(/[ \t]+/g, " ").trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1).replace(/\s+\S*$/, "")}…`;
}
