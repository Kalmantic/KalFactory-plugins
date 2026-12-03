export interface GitHubPullCheckout {
  owner: string;
  repo: string;
  number: number;
  url: string;
}

export interface GitHubRepoRef {
  owner: string;
  repo: string;
}

export interface PrCheckoutCandidate {
  id: string;
  cwd: string;
  projectId?: string;
  kind?: string;
  archivingAt?: string | null;
  origin: GitHubRepoRef | null;
}

export interface GithubPrProject {
  cwd: string;
  projectId?: string;
  owner: string;
  repo: string;
}

export function parseGitHubPullCheckout(text: string): GitHubPullCheckout | null {
  const match = /https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/i.exec(text);
  if (!match?.[1] || !match[2] || !match[3]) {
    return null;
  }
  const number = Number(match[3]);
  return {
    owner: match[1],
    repo: match[2],
    number,
    url: `https://github.com/${match[1]}/${match[2]}/pull/${number}`,
  };
}

export function githubRepoFromRemote(url: string): GitHubRepoRef | null {
  const trimmed = url.trim().replace(/\/+$/g, "");
  const scp = /^git@github\.com:([^/]+)\/([^/]+?)$/i.exec(trimmed);
  if (scp?.[1] && scp[2]) {
    return normalizeRepo(scp[1], scp[2]);
  }
  const ssh = /^ssh:\/\/(?:git@)?github\.com\/([^/]+)\/([^/]+?)$/i.exec(trimmed);
  if (ssh?.[1] && ssh[2]) {
    return normalizeRepo(ssh[1], ssh[2]);
  }
  const https = /^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+?)$/i.exec(trimmed);
  if (https?.[1] && https[2]) {
    return normalizeRepo(https[1], https[2]);
  }
  return null;
}

export function listGithubPrProjects(
  candidates: readonly PrCheckoutCandidate[],
): GithubPrProject[] {
  const best = new Map<string, PrCheckoutCandidate>();
  for (const candidate of candidates) {
    if (candidate.archivingAt || !candidate.origin || candidate.cwd.length === 0) {
      continue;
    }
    const key = `${candidate.origin.owner}/${candidate.origin.repo}`;
    const current = best.get(key);
    if (!current || kindRank(candidate.kind) < kindRank(current.kind)) {
      best.set(key, candidate);
    }
  }
  return [...best.values()]
    .sort((left, right) => githubProjectKey(left).localeCompare(githubProjectKey(right)))
    .flatMap((candidate) => {
      if (!candidate.origin) {
        return [];
      }
      return [
        {
          cwd: candidate.cwd,
          owner: candidate.origin.owner,
          repo: candidate.origin.repo,
          ...(candidate.projectId ? { projectId: candidate.projectId } : {}),
        },
      ];
    });
}

export function shortProjectPath(cwd: string): string {
  const parts = cwd.split("/").filter((part) => part.length > 0);
  if (parts.length <= 2) {
    return cwd;
  }
  return parts.slice(-2).join("/");
}

export function githubProjectLabel(project: Pick<GithubPrProject, "owner" | "repo">): string {
  return `${project.owner}/${project.repo}`;
}

function githubProjectKey(candidate: PrCheckoutCandidate): string {
  return `${candidate.origin?.owner ?? ""}/${candidate.origin?.repo ?? ""}`;
}

export function pickPrCheckoutWorkspace(
  candidates: readonly PrCheckoutCandidate[],
  owner: string,
  repo: string,
): PrCheckoutCandidate | null {
  const want = normalizeRepo(owner, repo);
  if (!want) {
    return null;
  }
  const matches = candidates.filter((candidate) => {
    if (candidate.archivingAt) {
      return false;
    }
    return (
      candidate.origin?.owner === want.owner &&
      candidate.origin?.repo === want.repo &&
      candidate.cwd.length > 0
    );
  });
  if (matches.length === 0) {
    return null;
  }
  return [...matches].sort((left, right) => kindRank(left.kind) - kindRank(right.kind))[0] ?? null;
}

export function factoryPrWorkspaceTitle(input: {
  title?: string;
  owner: string;
  repo: string;
  number: number;
}): string {
  const titled = input.title?.trim();
  if (titled) {
    return titled;
  }
  return `${input.owner}/${input.repo}#${input.number}`;
}

function normalizeRepo(owner: string, repo: string): GitHubRepoRef | null {
  const normalizedOwner = owner.trim().toLowerCase();
  const normalizedRepo = repo
    .trim()
    .replace(/\.git$/i, "")
    .replace(/\/+$/g, "")
    .toLowerCase();
  if (!normalizedOwner || !normalizedRepo) {
    return null;
  }
  return { owner: normalizedOwner, repo: normalizedRepo };
}

function kindRank(kind: string | undefined): number {
  if (kind === "local_checkout") {
    return 0;
  }
  if (kind === "directory") {
    return 1;
  }
  if (kind === "checkout") {
    return 2;
  }
  return 3;
}
