import type { FactoryConfigurationHealth, FactoryStatus } from "./contracts.shared";

export type StartPath = "prototype" | "build" | "pr";
export type StartPackId =
  | "app-maker-checker.v1"
  | "software-application.v1"
  | "pull-request.v1"
  | "pull-request-shaped.v1";
export type StartWorkflow = "app" | "pr";
export type WorkItemSource = "github-pull" | "github-issue" | "linear";

export interface ParsedPrRef {
  number: number;
  url: string | null;
  source: WorkItemSource;
  key: string;
}

export type RecoverChoice = "continue" | "fresh";

export interface StartFollowUpOption {
  id: string;
  label: string;
  tradeoff: string;
}

export interface StartFollowUp {
  id: string;
  question: string;
  whyNow: string;
  options: StartFollowUpOption[];
  recommendation: string;
}

export interface StartRecoverItem {
  factoryId: string;
  status: FactoryStatus;
  goal: string;
  /** Legacy history is attached only after an explicit Continue choice. */
  adoptRevision?: number;
}

export interface ComposeStartGoalInput {
  threadGoal: string;
  audience: string | null;
  path: StartPath;
}

const AUDIENCE_LABEL: Record<string, string> = {
  myself: "just me",
  team: "my team",
  customers: "customers",
};

export function parsePrRef(text: string): ParsedPrRef | null {
  const githubPull = /https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/i.exec(
    text,
  );
  if (githubPull?.[1] && githubPull[2] && githubPull[3]) {
    const number = Number(githubPull[3]);
    return {
      number,
      url: `https://github.com/${githubPull[1]}/${githubPull[2]}/pull/${number}`,
      source: "github-pull",
      key: String(number),
    };
  }
  const githubIssue = /https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)\/issues\/(\d+)/i.exec(
    text,
  );
  if (githubIssue?.[1] && githubIssue[2] && githubIssue[3]) {
    const number = Number(githubIssue[3]);
    return {
      number,
      url: `https://github.com/${githubIssue[1]}/${githubIssue[2]}/issues/${number}`,
      source: "github-issue",
      key: String(number),
    };
  }
  const linear = /https?:\/\/(?:www\.)?linear\.app\/([^/\s]+)\/issue\/([A-Z][A-Z0-9]+-\d+)/i.exec(
    text,
  );
  if (linear?.[1] && linear[2]) {
    const key = linear[2].toUpperCase();
    const digits = /(\d+)$/.exec(key);
    return {
      number: digits ? Number(digits[1]) : 0,
      url: `https://linear.app/${linear[1]}/issue/${key}`,
      source: "linear",
      key,
    };
  }
  const labeled = /\b(?:pull request|PR)\s*#?\s*(\d+)\b/i.exec(text);
  if (labeled?.[1]) {
    return {
      number: Number(labeled[1]),
      url: null,
      source: "github-pull",
      key: labeled[1],
    };
  }
  return null;
}

export function startWorkItemActionLabel(item: ParsedPrRef): string {
  if (item.source === "github-pull") {
    return "Work this PR";
  }
  return "Work this ticket";
}

export function startPackId(
  path: StartPath,
  pendingPackId: StartPackId | null = null,
): StartPackId {
  if (pendingPackId) {
    return pendingPackId;
  }
  if (path === "pr") {
    return "pull-request.v1";
  }
  return "software-application.v1";
}

export function startHintPackId(
  goal: string,
  workflow: StartWorkflow = "app",
  pendingPackId: StartPackId | null = null,
): StartPackId {
  if (pendingPackId) {
    return pendingPackId;
  }
  if (workflow === "pr" || parsePrRef(goal)) {
    return "pull-request.v1";
  }
  return "software-application.v1";
}

export function startLead(goal: string, workflow: StartWorkflow = "app"): string {
  const item = parsePrRef(goal);
  if (item?.source === "github-pull") {
    return "This looks like a pull request. Send it, then Factory sizes the diff and maker-checker solves it.";
  }
  if (item) {
    return "This looks like a ticket. Send it, then Factory sizes the change and maker-checker solves it.";
  }
  if (workflow === "pr") {
    return "Paste a GitHub pull request, GitHub issue, or Linear issue. Factory sizes the local change, then maker-checker on approach and the change.";
  }
  return "Say what to build, or paste a GitHub pull request, GitHub issue, or Linear issue. Factory asks a few choices, then you pick a path.";
}

export function startFollowUps(goal: string, workflow: StartWorkflow = "app"): StartFollowUp[] {
  const text = goal.trim();
  if (!text) {
    return [];
  }
  const skipAudience = workflow === "pr" || Boolean(parsePrRef(text)) || mentionsAudience(text);
  if (skipAudience) {
    return [];
  }
  return [
    {
      id: "audience",
      question: "Who is this for?",
      whyNow: "Design and copy change with the audience. One tap, then pick a path.",
      options: [
        { id: "myself", label: "Just me", tradeoff: "Personal tool" },
        { id: "team", label: "My team", tradeoff: "Shared, keep it simple" },
        { id: "customers", label: "Customers", tradeoff: "Public-facing" },
      ],
      recommendation: "myself",
    },
  ];
}

export function startReplyAfterShare(input: {
  hasFollowUp: boolean;
  goal: string;
  workflow?: StartWorkflow;
}): string {
  const item = parsePrRef(input.goal);
  if (item?.source === "github-pull") {
    return "This is a pull request. Factory sizes the local diff, then maker-checker solves it.";
  }
  if (item) {
    return "This is a ticket. Factory sizes the local change, then maker-checker solves it.";
  }
  if (input.workflow === "pr") {
    return "Factory sizes the local change, then maker-checker on approach and the change.";
  }
  if (input.hasFollowUp) {
    return "A couple of choices, then Prototype first or Build then change.";
  }
  return "Pick a path: Prototype first, or Build then change.";
}

export function composeStartGoal(input: ComposeStartGoalInput): string {
  const lines: string[] = [];
  lines.push(pathLead(input.path));
  const audience = input.audience ? (AUDIENCE_LABEL[input.audience] ?? input.audience) : null;
  if (audience) {
    lines.push(`Who it's for: ${audience}.`);
  }
  lines.push("");
  lines.push(input.threadGoal.trim());
  return lines.join("\n");
}

export function shouldAskRecover(input: {
  health: FactoryConfigurationHealth | null;
  items: readonly StartRecoverItem[];
}): boolean {
  if (input.items.length > 0) {
    return true;
  }
  return (
    input.health === "incomplete" ||
    input.health === "corrupt" ||
    input.health === "unsupported_version"
  );
}

export function recoverCanOpenPrior(health: FactoryConfigurationHealth | null): boolean {
  return health !== "corrupt" && health !== "incomplete" && health !== "unsupported_version";
}

export function recoverLead(
  health: FactoryConfigurationHealth | null,
  status?: FactoryStatus,
): string {
  if (status === "archived") {
    return "This Factory was stopped. Restart from the last checkpoint, or start a new run.";
  }
  if (health === "unsupported_version") {
    return "This Factory uses an unsupported configuration version. Start a new run that keeps the brief and project files. Do not resume the old ledger.";
  }
  if (health === "incomplete" || health === "corrupt") {
    return "Factory history is damaged. Start a new run, then confirm recovery. Do not resume the old ledger.";
  }
  return "A Factory already ran here. Continue it, or start a new run with a new goal.";
}

export function recoverPrimaryLabel(status: FactoryStatus): string {
  if (status === "archived") {
    return "Restart";
  }
  if (status === "failed") {
    return "Resume";
  }
  return "Continue this Factory";
}

function pathLead(path: StartPath): string {
  if (path === "pr") {
    return "Work this pull request with independent maker-checker: approach, then the change.";
  }
  if (path === "prototype") {
    return "Prototype first. After design, show a clickable version, then finish the rest of the squad.";
  }
  return "Build the app, then change it from Agent Squad.";
}

function mentionsAudience(goal: string): boolean {
  return /\b(for|audience|users?|kids?|children|seniors?|customers?|team|myself)\b/i.test(goal);
}
