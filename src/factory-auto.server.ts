import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import type { openKalsApi } from "@openkals/client";
import { pickAutoPr, resolvePriorityPrUrls, type AutoPrCandidate } from "./factory-auto.shared";
import { githubRepoFromRemote } from "./factory-prepare-pr.shared";
import { prepareFactoryPrWorkspace, readGitOriginUrl } from "./factory-prepare-pr.server";
import { prepareFactoryWorkspace } from "./factory-prepare.server";
import type { FactoryReloadGuardResult } from "./factory-reload.shared";
import { FactoryServiceError } from "./factory-service.server";
import type { PrListFailureCode } from "./factory-pr-onboarding.shared";

const execFileAsync = promisify(execFile);

const GitHubLabelSchema = z.object({ name: z.string() });
const GitHubPrListItemSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  isDraft: z.boolean().optional(),
  labels: z.array(GitHubLabelSchema).optional(),
  additions: z.number().optional(),
  deletions: z.number().optional(),
  reviewDecision: z.string().nullable().optional(),
  statusCheckRollup: z.unknown().optional(),
});

export const AUTO_PR_DEFAULT_GOAL = "Finish this pull request without waiting on a human.";

export interface FactoryAutomationResult {
  ok: boolean;
  skipped: boolean;
  code: string | null;
  message: string | null;
  workspaceId: string | null;
  cwd: string | null;
  factoryId: string | null;
  prUrl: string | null;
}

export interface FactoryAutoRuntime {
  reloadGuard(): Promise<FactoryReloadGuardResult>;
  parallelCapacity(): Promise<{ ok: boolean; message: string | null }>;
  withHost(api: openKalsApi): FactoryAutoRuntime;
  start(input: {
    cwd: string;
    workspaceId?: string;
    goal: string;
    packId: string;
    defaultMakerProvider?: string;
  }): Promise<FactoryAutoSnapshot>;
  command(input: {
    cwd: string;
    workspaceId: string;
    factoryId: string;
    command: {
      id: string;
      expectedRevision: number;
      kind: "accept_plan";
    };
  }): Promise<FactoryAutoSnapshot>;
}

export interface FactoryAutoSnapshot {
  factoryId: string;
  revision: number;
  status: string;
  pendingDecision?: { id: string; question: string } | null;
}

export function skippedAutomation(message: string): FactoryAutomationResult {
  return {
    ok: true,
    skipped: true,
    code: null,
    message,
    workspaceId: null,
    cwd: null,
    factoryId: null,
    prUrl: null,
  };
}

export function failedAutomation(code: string, message: string): FactoryAutomationResult {
  return {
    ok: false,
    skipped: false,
    code,
    message,
    workspaceId: null,
    cwd: null,
    factoryId: null,
    prUrl: null,
  };
}

export async function runAutoPr(input: {
  openkals: openKalsApi;
  runtime: FactoryAutoRuntime;
  cwd: string;
  goal?: string;
  defaultMakerProvider?: string;
  priorityPrUrls?: readonly string[];
  listPullRequests?: (cwd: string) => Promise<AutoPrCandidate[]>;
  readOriginUrl?: (cwd: string) => Promise<string | null>;
  preparePullRequest?: typeof prepareFactoryPrWorkspace;
}): Promise<FactoryAutomationResult> {
  const capacity = await input.runtime.parallelCapacity();
  if (!capacity.ok) {
    return skippedAutomation(capacity.message ?? "A Factory is already running.");
  }
  const originUrl = await (input.readOriginUrl ?? readGitOriginUrl)(input.cwd);
  const origin = originUrl ? githubRepoFromRemote(originUrl) : null;
  const priorityUrls = resolvePriorityPrUrls({
    lines: input.priorityPrUrls ?? [],
    origin,
  });
  let candidates: AutoPrCandidate[];
  try {
    candidates = await (input.listPullRequests ?? listGitHubPullRequests)(input.cwd);
  } catch (error) {
    return failedAutomation(
      "github_auth",
      error instanceof Error
        ? error.message
        : "Sign in to GitHub with gh before Auto PR can fetch pull requests.",
    );
  }
  const picked = pickAutoPr({ candidates, priorityUrls });
  if (!picked) {
    return skippedAutomation("No unattended pull request.");
  }
  const prepared = await (input.preparePullRequest ?? prepareFactoryPrWorkspace)({
    openkals: input.openkals,
    prUrl: picked.url,
  });
  input.runtime.withHost(input.openkals);
  const started = await input.runtime.start({
    cwd: prepared.cwd,
    workspaceId: prepared.workspaceId,
    goal: input.goal?.trim() || AUTO_PR_DEFAULT_GOAL,
    packId: "pull-request.v1",
    ...(input.defaultMakerProvider ? { defaultMakerProvider: input.defaultMakerProvider } : {}),
  });
  const dispatched = await acceptScheduledFactory({
    kind: "auto-pr",
    runtime: input.runtime,
    started,
    workspaceId: prepared.workspaceId,
    cwd: prepared.cwd,
  });
  if (!dispatched.ok) {
    return needsInputAutomation({
      code: dispatched.code,
      message: dispatched.message,
      workspaceId: prepared.workspaceId,
      cwd: prepared.cwd,
      factoryId: started.factoryId,
      prUrl: picked.url,
    });
  }
  return {
    ok: true,
    skipped: false,
    code: null,
    message: `Started Factory on ${picked.url}`,
    workspaceId: prepared.workspaceId,
    cwd: prepared.cwd,
    factoryId: started.factoryId,
    prUrl: picked.url,
  };
}

export async function runAutoFactory(input: {
  openkals: openKalsApi;
  runtime: FactoryAutoRuntime;
  cwd: string;
  goal: string;
  defaultMakerProvider?: string;
  prepareWorkspace?: typeof prepareFactoryWorkspace;
}): Promise<FactoryAutomationResult> {
  const capacity = await input.runtime.parallelCapacity();
  if (!capacity.ok) {
    return skippedAutomation(capacity.message ?? "A Factory is already running.");
  }
  const prepared = await (input.prepareWorkspace ?? prepareFactoryWorkspace)({
    openkals: input.openkals,
    title: "Auto Factory",
  });
  input.runtime.withHost(input.openkals);
  const started = await input.runtime.start({
    cwd: prepared.cwd,
    workspaceId: prepared.workspaceId,
    goal: input.goal,
    packId: "software-application.v1",
    ...(input.defaultMakerProvider ? { defaultMakerProvider: input.defaultMakerProvider } : {}),
  });
  const dispatched = await acceptScheduledFactory({
    kind: "auto-factory",
    runtime: input.runtime,
    started,
    workspaceId: prepared.workspaceId,
    cwd: prepared.cwd,
  });
  if (!dispatched.ok) {
    return needsInputAutomation({
      code: dispatched.code,
      message: dispatched.message,
      workspaceId: prepared.workspaceId,
      cwd: prepared.cwd,
      factoryId: started.factoryId,
      prUrl: null,
    });
  }
  return {
    ok: true,
    skipped: false,
    code: null,
    message: `Started Factory ${started.factoryId}`,
    workspaceId: prepared.workspaceId,
    cwd: prepared.cwd,
    factoryId: started.factoryId,
    prUrl: null,
  };
}

async function acceptScheduledFactory(input: {
  kind: "auto-pr" | "auto-factory";
  runtime: FactoryAutoRuntime;
  started: FactoryAutoSnapshot;
  workspaceId: string;
  cwd: string;
}): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
  if (input.started.pendingDecision?.id !== "accept_plan") {
    return {
      ok: false,
      code: "factory_needs_input",
      message:
        input.started.pendingDecision?.question ??
        `Factory ${input.started.factoryId} needs input before it can start.`,
    };
  }
  try {
    const accepted = await input.runtime.command({
      cwd: input.cwd,
      workspaceId: input.workspaceId,
      factoryId: input.started.factoryId,
      command: {
        id: `schedule:${input.kind}:${input.started.factoryId}:accept-plan`,
        expectedRevision: input.started.revision,
        kind: "accept_plan",
      },
    });
    if (accepted.status !== "running" || accepted.pendingDecision) {
      return {
        ok: false,
        code: "factory_needs_input",
        message:
          accepted.pendingDecision?.question ??
          `Factory ${accepted.factoryId} needs input before it can start.`,
      };
    }
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      code: error instanceof FactoryServiceError ? error.code : "internal_error",
      message:
        error instanceof Error
          ? `Factory ${input.started.factoryId} was prepared but could not start: ${error.message}`
          : `Factory ${input.started.factoryId} was prepared but could not start.`,
    };
  }
}

function needsInputAutomation(input: {
  code: string;
  message: string;
  workspaceId: string;
  cwd: string;
  factoryId: string;
  prUrl: string | null;
}): FactoryAutomationResult {
  return {
    ok: false,
    skipped: false,
    code: input.code,
    message: input.message,
    workspaceId: input.workspaceId,
    cwd: input.cwd,
    factoryId: input.factoryId,
    prUrl: input.prUrl,
  };
}

export async function listGitHubPullRequests(cwd: string): Promise<AutoPrCandidate[]> {
  try {
    const { stdout } = await execFileAsync(
      "gh",
      [
        "pr",
        "list",
        "--json",
        "number,title,url,isDraft,labels,additions,deletions,reviewDecision,statusCheckRollup",
        "--limit",
        "50",
      ],
      { cwd },
    );
    const parsed = z.array(GitHubPrListItemSchema).parse(JSON.parse(stdout || "[]"));
    return parsed.map((item) => ({
      number: item.number,
      title: item.title,
      url: item.url,
      isDraft: item.isDraft,
      labels: (item.labels ?? []).map((label) => label.name),
      additions: item.additions,
      deletions: item.deletions,
      reviewDecision: item.reviewDecision ?? null,
      statusCheckRollup: rollupState(item.statusCheckRollup),
    }));
  } catch (error) {
    const failure = classifyGitHubListError(error);
    throw new FactoryServiceError(failure.code, failure.message);
  }
}

function rollupState(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  if (value && typeof value === "object" && "state" in value) {
    const state = value.state;
    return typeof state === "string" && state.trim() ? state.trim() : null;
  }
  if (Array.isArray(value)) {
    const first = value[0];
    return rollupState(first);
  }
  return null;
}

export function classifyGitHubListError(error: unknown): {
  code: PrListFailureCode;
  message: string;
} {
  const details = failureDetails(error);
  if (
    details.code === "ENOENT" ||
    /(?:spawn\s+)?gh\s+(?:ENOENT|not found)|gh: command not found/i.test(details.text)
  ) {
    return {
      code: "github_cli_missing",
      message: "GitHub CLI (gh) is not available on this host.",
    };
  }
  if (
    /resource not accessible|forbidden|insufficient (?:scope|permission)|organization sso|sso authorization|authorize sso|requires? .*?(?:scope|permission)/i.test(
      details.text,
    )
  ) {
    return {
      code: "github_permission",
      message: "GitHub CLI does not have access to this repository.",
    };
  }
  if (
    /not logged in|authenticate|authentication|login|gh auth|token .*?(?:invalid|expired)/i.test(
      details.text,
    )
  ) {
    return {
      code: "github_auth",
      message: "GitHub CLI is not signed in for this host.",
    };
  }
  return { code: "github_list_failed", message: "Could not list GitHub pull requests." };
}

function failureDetails(error: unknown): { code: string | null; text: string } {
  if (typeof error !== "object" || error === null) {
    return { code: null, text: "" };
  }
  const candidate = error as { code?: unknown; message?: unknown; stderr?: unknown };
  return {
    code: typeof candidate.code === "string" ? candidate.code : null,
    text: [candidate.message, candidate.stderr]
      .filter((value): value is string => typeof value === "string")
      .join("\n"),
  };
}
