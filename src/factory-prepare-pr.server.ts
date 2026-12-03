import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import path from "node:path";
import { realpath } from "node:fs/promises";
import { promisify } from "node:util";
import { FactoryServiceError } from "./factory-service.server";
import { resolveGitCommonDir } from "./recovery/git-common-dir.server";
import {
  factoryPrWorkspaceTitle,
  githubRepoFromRemote,
  listGithubPrProjects,
  parseGitHubPullCheckout,
  pickPrCheckoutWorkspace,
  type GithubPrProject,
  type PrCheckoutCandidate,
} from "./factory-prepare-pr.shared";

const execFileAsync = promisify(execFile);

export interface PreparedFactoryPrWorkspace {
  workspaceId: string;
  cwd: string;
  name: string;
}

export interface SelectedFactoryPrProject {
  projectId: string;
  cwd: string;
}

export interface ResolvedFactoryPrProject extends SelectedFactoryPrProject {
  owner: string;
  repo: string;
  displayName: string;
}

export interface PrepareFactoryPrListEntry {
  id: string;
  projectId?: string;
  projectRootPath?: string;
  workspaceDirectory?: string;
  directory?: string | null;
  workspaceKind?: string;
  kind?: string;
  status?: string;
  archivingAt?: string | null;
}

export interface PrepareFactoryPrHost {
  workspaces: {
    create(input: {
      title: string;
      requestId?: string;
      source: {
        kind: "worktree";
        cwd: string;
        projectId?: string;
        action: "checkout";
        checkoutSource: {
          kind: "change_request";
          forge: "github";
          number: number;
        };
        githubPrNumber: number;
        worktreeSlug: string;
      };
    }): Promise<{ id: string; directory?: string | null }>;
    list(): Promise<{ entries: PrepareFactoryPrListEntry[] }>;
  };
}

export async function collectPrCheckoutCandidates(input: {
  openkals: PrepareFactoryPrHost;
  readOriginUrl?: (cwd: string) => Promise<string | null>;
}): Promise<PrCheckoutCandidate[]> {
  const listed = await input.openkals.workspaces.list();
  const readOriginUrl = input.readOriginUrl ?? readGitOriginUrl;
  const candidates: PrCheckoutCandidate[] = [];
  for (const entry of listed.entries) {
    if (entry.status === "archived" || entry.archivingAt) {
      continue;
    }
    const cwd = entry.projectRootPath ?? entry.workspaceDirectory ?? entry.directory;
    if (typeof cwd !== "string" || cwd.length === 0) {
      continue;
    }
    const originUrl = await readOriginUrl(cwd);
    candidates.push({
      id: entry.id,
      cwd,
      projectId: entry.projectId,
      kind: entry.workspaceKind ?? entry.kind,
      archivingAt: entry.archivingAt,
      origin: originUrl ? githubRepoFromRemote(originUrl) : null,
    });
  }
  return candidates;
}

export async function listFactoryPrProjects(input: {
  openkals: PrepareFactoryPrHost;
  readOriginUrl?: (cwd: string) => Promise<string | null>;
}): Promise<GithubPrProject[]> {
  return listGithubPrProjects(await collectPrCheckoutCandidates(input));
}

export async function prepareFactoryPrWorkspace(input: {
  openkals: PrepareFactoryPrHost;
  project?: SelectedFactoryPrProject;
  prUrl: string;
  prNumber?: number;
  title?: string;
  entropy?: string;
  requestId?: string;
  readOriginUrl?: (cwd: string) => Promise<string | null>;
}): Promise<PreparedFactoryPrWorkspace> {
  const pull = parseGitHubPullCheckout(input.prUrl);
  if (!pull) {
    throw new FactoryServiceError("invalid_pr_url", "Paste a GitHub pull request URL");
  }
  if (input.prNumber !== undefined && input.prNumber !== pull.number) {
    throw new FactoryServiceError("pr_number_mismatch", "The selected pull request has changed.");
  }
  const match = input.project
    ? await validatedSelectedProject(input.project, pull.owner, pull.repo, input.readOriginUrl)
    : pickPrCheckoutWorkspace(await collectPrCheckoutCandidates(input), pull.owner, pull.repo);
  if (!match) {
    throw new FactoryServiceError("pr_repo_missing", "Choose the GitHub project for this PR.");
  }
  const name = factoryPrWorkspaceTitle({
    title: input.title,
    owner: pull.owner,
    repo: pull.repo,
    number: pull.number,
  });
  const workspace = await input.openkals.workspaces.create({
    title: name,
    ...(input.requestId ? { requestId: `${input.requestId}:workspace` } : {}),
    source: {
      kind: "worktree",
      cwd: match.cwd,
      ...(match.projectId ? { projectId: match.projectId } : {}),
      action: "checkout",
      checkoutSource: {
        kind: "change_request",
        forge: "github",
        number: pull.number,
      },
      githubPrNumber: pull.number,
      worktreeSlug: `pr-${pull.number}-${input.entropy ?? randomEntropy()}`,
    },
  });
  const cwd = workspace.directory?.trim();
  if (!cwd) {
    throw new FactoryServiceError(
      "pr_worktree_missing",
      "Factory could not verify the new PR worktree. The source checkout was left unchanged.",
    );
  }
  const [sourcePath, worktreePath] = await Promise.all([
    realpath(match.cwd).catch(() => path.resolve(match.cwd)),
    realpath(cwd).catch(() => path.resolve(cwd)),
  ]);
  if (sourcePath === worktreePath) {
    throw new FactoryServiceError(
      "pr_worktree_missing",
      "Factory could not verify a separate PR worktree. The source checkout was left unchanged.",
    );
  }
  try {
    const [sourceCommon, worktreeCommon] = await Promise.all([
      resolveGitCommonDir(sourcePath),
      resolveGitCommonDir(worktreePath),
    ]);
    if (sourceCommon !== worktreeCommon) throw new Error("different Git repositories");
  } catch {
    throw new FactoryServiceError(
      "pr_worktree_missing",
      "Factory could not verify that the PR worktree belongs to the selected repository. The source checkout was left unchanged.",
    );
  }
  return { workspaceId: workspace.id, cwd, name };
}

export async function resolveFactoryPrProject(input: {
  project: SelectedFactoryPrProject;
  readOriginUrl?: (cwd: string) => Promise<string | null>;
}): Promise<ResolvedFactoryPrProject> {
  const selectedCwd = input.project.cwd.trim();
  if (!selectedCwd) {
    throw new FactoryServiceError("project_unavailable", "The selected project path is empty.");
  }
  const cwd = path.resolve(selectedCwd);
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--is-inside-work-tree"], { cwd });
    if (stdout.trim() !== "true") throw new Error("not a work tree");
  } catch {
    throw new FactoryServiceError(
      "project_not_git",
      "The selected project is not an available Git repository.",
    );
  }
  const originUrl = await (input.readOriginUrl ?? readGitOriginUrl)(cwd);
  const origin = originUrl ? githubRepoFromRemote(originUrl) : null;
  if (!origin) {
    throw new FactoryServiceError(
      "project_not_github",
      "The selected project does not have a GitHub origin.",
    );
  }
  return {
    projectId: input.project.projectId,
    cwd,
    owner: origin.owner,
    repo: origin.repo,
    displayName: `${origin.owner}/${origin.repo}`,
  };
}

async function validatedSelectedProject(
  project: SelectedFactoryPrProject,
  owner: string,
  repo: string,
  readOriginUrl?: (cwd: string) => Promise<string | null>,
): Promise<PrCheckoutCandidate> {
  const resolved = await resolveFactoryPrProject({ project, readOriginUrl });
  if (
    resolved.owner.toLowerCase() !== owner.toLowerCase() ||
    resolved.repo.toLowerCase() !== repo.toLowerCase()
  ) {
    throw new FactoryServiceError(
      "pr_project_mismatch",
      `That pull request belongs to ${owner}/${repo}, not ${resolved.displayName}.`,
    );
  }
  return {
    id: project.projectId,
    cwd: resolved.cwd,
    projectId: project.projectId,
    kind: "project",
    origin: { owner: resolved.owner, repo: resolved.repo },
  };
}

export async function readGitOriginUrl(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", ["remote", "get-url", "origin"], { cwd });
    const url = stdout.trim();
    return url.length > 0 ? url : null;
  } catch {
    return null;
  }
}

function randomEntropy(): string {
  return randomBytes(2).toString("hex");
}
