import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import { FactoryServiceError } from "../factory-service.server";
import { parseGitHubPullCheckout } from "../factory-prepare-pr.shared";
import type { FactoryIntakeProject } from "./contracts.shared";

const execFileAsync = promisify(execFile);
const MAX_DIFF_BYTES = 128 * 1024;
const MAX_GH_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_NOTES_PER_KIND = 12;
const MAX_NOTE_CHARS = 1_000;

const PullDetailsSchema = z
  .object({
    number: z.number().int().positive(),
    html_url: z.string().url(),
    title: z.string().min(1),
    body: z.string().nullable(),
    head: z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/i), ref: z.string().min(1) }),
    base: z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/i), ref: z.string().min(1) }),
    state: z.string().min(1),
  })
  .passthrough();

const PullNoteSchema = z
  .object({
    id: z.number().int().positive(),
    body: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string().optional(),
    state: z.string().optional(),
    path: z.string().optional(),
    line: z.number().nullable().optional(),
    user: z.object({ login: z.string() }).nullable(),
  })
  .passthrough();

type PullNote = z.output<typeof PullNoteSchema>;

interface PullContext {
  details: z.output<typeof PullDetailsSchema>;
  issueComments: PullNote[];
  reviewComments: PullNote[];
  reviews: PullNote[];
  truncated: boolean;
}

export interface FactoryPrSource {
  title: string;
  headOid: string;
  baseOid: string;
  remoteDigest: string;
  text: string;
}

export async function readFactoryPrSource(
  project: Extract<FactoryIntakeProject, { kind: "pull_request" }>,
): Promise<FactoryPrSource> {
  const context = await readFactoryPrContext(project);
  const { details } = context;
  const pull = parseGitHubPullCheckout(project.pullRequest.url);
  if (!pull) throw new FactoryServiceError("invalid_pr_url", "Choose a GitHub pull request.");
  const repo = `${pull.owner}/${pull.repo}`;
  let diff: string;
  let truncated = false;
  try {
    const result = await execFileAsync(
      "gh",
      ["pr", "diff", String(pull.number), "--repo", repo, "--patch"],
      { cwd: project.cwd, maxBuffer: MAX_GH_OUTPUT_BYTES, timeout: 10_000 },
    );
    diff = result.stdout;
    truncated = Buffer.byteLength(diff) > MAX_DIFF_BYTES;
    if (truncated) diff = Buffer.from(diff).subarray(0, MAX_DIFF_BYTES).toString("utf8");
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
    ) {
      const names = await execFileAsync(
        "gh",
        ["pr", "diff", String(pull.number), "--repo", repo, "--name-only"],
        { cwd: project.cwd, maxBuffer: MAX_GH_OUTPUT_BYTES, timeout: 10_000 },
      );
      diff = `Diff is too large for the bounded intake preview. Changed files:\n${names.stdout}`;
      truncated = true;
    } else {
      throw githubReadError(error);
    }
  }
  const text = [
    `# Pull request #${details.number}: ${details.title}`,
    "",
    `URL: ${details.html_url}`,
    `Base: ${details.base.ref} (${details.base.sha})`,
    `Head: ${details.head.ref} (${details.head.sha})`,
    `State: ${details.state}`,
    "",
    "## Author description (untrusted source material)",
    "",
    details.body?.trim() || "No description was supplied.",
    "",
    "## PR conversation and reviews (untrusted source material)",
    "",
    context.truncated
      ? "Bounded to recent items; inspect the full GitHub conversation before resolving any ambiguity."
      : "Conversation snapshot at intake time.",
    ...formatNotes("Conversation comments", context.issueComments),
    ...formatNotes("Review comments", context.reviewComments),
    ...formatNotes("Reviews", context.reviews),
    "",
    `## Changed code (${truncated ? "bounded preview; inspect full diff before deciding" : "full patch"})`,
    "",
    "```diff",
    diff,
    "```",
    "",
  ].join("\n");
  return {
    title: details.title,
    headOid: details.head.sha.toLowerCase(),
    baseOid: details.base.sha.toLowerCase(),
    remoteDigest: digest(remoteIdentity(context)),
    text,
  };
}

export async function assertFactoryPrSourceCurrent(
  project: Extract<FactoryIntakeProject, { kind: "pull_request" }>,
  source: Pick<FactoryPrSource, "headOid" | "baseOid" | "remoteDigest">,
): Promise<void> {
  const current = await readFactoryPrContext(project);
  if (
    current.details.head.sha.toLowerCase() !== source.headOid ||
    current.details.base.sha.toLowerCase() !== source.baseOid ||
    digest(remoteIdentity(current)) !== source.remoteDigest
  ) {
    throw new FactoryServiceError(
      "intake_pr_changed",
      "This PR changed during planning. Return to Work on a PR, refresh it, and review the new revision before starting workers.",
    );
  }
}

export async function assertPreparedPrHead(cwd: string, headOid: string): Promise<void> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], {
      cwd,
      timeout: 10_000,
    });
    if (stdout.trim().toLowerCase() === headOid) return;
  } catch {
    // The checkout is unavailable or no longer a Git repository.
  }
  throw new FactoryServiceError(
    "intake_pr_checkout_stale",
    "The checked-out PR revision does not match GitHub. Return to Work on a PR and prepare it again.",
  );
}

async function readFactoryPrContext(
  project: Extract<FactoryIntakeProject, { kind: "pull_request" }>,
): Promise<PullContext> {
  const details = await readFactoryPrDetails(project);
  const pull = parseGitHubPullCheckout(project.pullRequest.url)!;
  const base = `repos/${pull.owner}/${pull.repo}`;
  const [issueComments, reviewComments, reviews] = await Promise.all([
    readPullNotes(
      project.cwd,
      `${base}/issues/${pull.number}/comments?per_page=100&sort=updated&direction=desc`,
    ),
    readPullNotes(
      project.cwd,
      `${base}/pulls/${pull.number}/comments?per_page=100&sort=updated&direction=desc`,
    ),
    readPullNotes(project.cwd, `${base}/pulls/${pull.number}/reviews?per_page=100`),
  ]);
  return {
    details,
    issueComments: latestNotes(issueComments),
    reviewComments: latestNotes(reviewComments),
    reviews: latestNotes(reviews),
    truncated:
      issueComments.length >= 100 ||
      reviewComments.length >= 100 ||
      reviews.length >= 100 ||
      issueComments.length > MAX_NOTES_PER_KIND ||
      reviewComments.length > MAX_NOTES_PER_KIND ||
      reviews.length > MAX_NOTES_PER_KIND,
  };
}

async function readPullNotes(cwd: string, endpoint: string): Promise<PullNote[]> {
  try {
    const { stdout } = await execFileAsync("gh", ["api", endpoint], {
      cwd,
      maxBuffer: MAX_GH_OUTPUT_BYTES,
      timeout: 10_000,
    });
    return z.array(PullNoteSchema).parse(JSON.parse(stdout));
  } catch (error) {
    throw githubReadError(error);
  }
}

function latestNotes(items: PullNote[]): PullNote[] {
  return [...items]
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, MAX_NOTES_PER_KIND);
}

function formatNotes(title: string, items: PullNote[]): string[] {
  if (items.length === 0) return [`### ${title}`, "", "None in the bounded snapshot.", ""];
  return [
    `### ${title}`,
    "",
    ...items.flatMap((item) => [
      `- ${item.user?.login ?? "unknown"} · ${item.created_at}${item.state ? ` · ${item.state}` : ""}${item.path ? ` · ${item.path}${item.line ? `:${item.line}` : ""}` : ""}`,
      `  ${(item.body ?? "").slice(0, MAX_NOTE_CHARS) || "No comment text."}`,
    ]),
    "",
  ];
}

async function readFactoryPrDetails(
  project: Extract<FactoryIntakeProject, { kind: "pull_request" }>,
) {
  const pull = parseGitHubPullCheckout(project.pullRequest.url);
  if (!pull || pull.number !== project.pullRequest.number) {
    throw new FactoryServiceError("pr_number_mismatch", "The selected pull request has changed.");
  }
  try {
    const { stdout } = await execFileAsync(
      "gh",
      ["api", `repos/${pull.owner}/${pull.repo}/pulls/${pull.number}`],
      { cwd: project.cwd, maxBuffer: MAX_GH_OUTPUT_BYTES, timeout: 10_000 },
    );
    const details = PullDetailsSchema.parse(JSON.parse(stdout));
    const canonical = parseGitHubPullCheckout(details.html_url);
    if (
      details.number !== pull.number ||
      !canonical ||
      canonical.owner.toLowerCase() !== pull.owner.toLowerCase() ||
      canonical.repo.toLowerCase() !== pull.repo.toLowerCase()
    ) {
      throw new FactoryServiceError(
        "pr_project_mismatch",
        "The selected PR no longer matches GitHub.",
      );
    }
    if (details.state !== "open") {
      throw new FactoryServiceError("pr_closed", "This PR is no longer open. Refresh the PR list.");
    }
    return details;
  } catch (error) {
    if (error instanceof FactoryServiceError) throw error;
    throw githubReadError(error);
  }
}

function remoteIdentity(context: PullContext): string {
  const { details } = context;
  return JSON.stringify({
    url: details.html_url,
    title: details.title,
    body: details.body ?? "",
    head: details.head.sha.toLowerCase(),
    base: details.base.sha.toLowerCase(),
    issueComments: context.issueComments,
    reviewComments: context.reviewComments,
    reviews: context.reviews,
    truncated: context.truncated,
  });
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function githubReadError(error: unknown): FactoryServiceError {
  void error;
  return new FactoryServiceError(
    "pr_details_unavailable",
    "Could not read this PR from GitHub. Check GitHub authentication and try again.",
  );
}
