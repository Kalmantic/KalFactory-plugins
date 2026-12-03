import { z } from "zod";

export const KNOWLEDGE_LINK_LIMIT = 10;
const TICKET_LINK_LIMIT = 8;
const URL_MAX = 300;
/** Briefs are capped at 512 KB; a link scan never needs more than this. */
const SCAN_MAX = 200_000;

export const KnowledgeLinkSchema = z
  .object({
    id: z.string().min(1).max(160),
    label: z.string().min(1).max(120),
    url: z.string().min(1).max(URL_MAX),
  })
  .strict();

export type KnowledgeLink = z.infer<typeof KnowledgeLinkSchema>;

/**
 * A git remote as a browsable https address, or null when it is not one.
 * Credentials, ports, queries and the `.git` suffix never leave this function.
 */
export function normalizeRepositoryUrl(remote: string | null | undefined): string | null {
  const raw = remote?.trim() ?? "";
  if (!raw || raw.length > 2048 || /\s/.test(raw)) return null;
  const scp = /^(?:[A-Za-z0-9._-]+@)?([A-Za-z0-9.-]+):(?!\/)([^:]+)$/.exec(raw);
  const url = /^(?:https?|ssh|git|git\+ssh):\/\/(?:[^@/]*@)?([A-Za-z0-9.-]+)(?::\d+)?\/(.+)$/i.exec(
    raw,
  );
  const match = url ?? (raw.includes("://") ? null : scp);
  if (!match) return null;
  const host = match[1]!.toLowerCase();
  const repositoryPath = match[2]!
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "");
  if (!validHost(host) || !validPath(repositoryPath)) return null;
  const normalized = `https://${host}/${repositoryPath}`;
  return normalized.length <= URL_MAX ? normalized : null;
}

/**
 * The links a Brief may show: the project repository, then the pull request,
 * then tickets the brief names. Text is only read, never fetched.
 */
export function briefLinks(input: {
  repositoryUrl?: string | null;
  text: string;
}): KnowledgeLink[] {
  const links: KnowledgeLink[] = [];
  const seen = new Set<string>();
  const push = (link: KnowledgeLink | null) => {
    if (!link || seen.has(link.url) || links.length >= KNOWLEDGE_LINK_LIMIT) return;
    seen.add(link.url);
    links.push(link);
  };
  const repository = normalizeRepositoryUrl(input.repositoryUrl);
  if (repository) {
    push({ id: "repository", label: "Project repository", url: repository });
  }
  const referenced = referencedLinks(input.text);
  for (const link of referenced.filter((item) => item.id.startsWith("pull:"))) push(link);
  for (const link of referenced.filter((item) => !item.id.startsWith("pull:"))) push(link);
  return links;
}

function referencedLinks(text: string): KnowledgeLink[] {
  const links: KnowledgeLink[] = [];
  const seen = new Set<string>();
  for (const match of text.slice(0, SCAN_MAX).matchAll(/https?:\/\/[^\s<>()[\]"'`]+/gi)) {
    const link = classify(match[0]);
    if (!link || seen.has(link.url)) continue;
    seen.add(link.url);
    links.push(link);
    if (links.length >= TICKET_LINK_LIMIT) break;
  }
  return links;
}

function classify(candidate: string): KnowledgeLink | null {
  const parsed = /^https?:\/\/(?:[^@/\s]*@)?([A-Za-z0-9.-]+)(?::\d+)?(\/[^?#]*)?/i.exec(candidate);
  if (!parsed) return null;
  const host = parsed[1]!.toLowerCase().replace(/^www\./, "");
  const route = (parsed[2] ?? "").replace(/[.,;:!?*_]+$/, "");
  if (!validHost(host)) return null;
  if (host === "github.com") {
    const github = /^\/([^/]+)\/([^/]+)\/(pull|issues)\/(\d{1,9})(?:\/|$)/.exec(route);
    if (!github) return null;
    const [, owner, name, kind, number] = github;
    const pull = kind === "pull";
    return link(
      `${pull ? "pull" : "issue"}:${owner}/${name}#${number}`,
      pull ? `Pull request #${number}` : `GitHub issue #${number}`,
      `https://github.com/${owner}/${name}/${kind}/${number}`,
    );
  }
  if (host === "linear.app") {
    const linear = /^\/([^/]+)\/issue\/([A-Za-z][A-Za-z0-9]*-\d{1,9})(?:\/|$)/.exec(route);
    if (!linear) return null;
    const key = linear[2]!.toUpperCase();
    return link(`linear:${key}`, `Linear ${key}`, `https://linear.app/${linear[1]}/issue/${key}`);
  }
  const jira = /^((?:\/[^/]+)*?)\/browse\/([A-Z][A-Z0-9]*-\d{1,9})(?:\/|$)/.exec(route);
  if (jira) {
    return link(
      `ticket:${host}:${jira[2]}`,
      `Ticket ${jira[2]}`,
      `https://${host}${jira[1]}/browse/${jira[2]}`,
    );
  }
  return null;
}

function link(id: string, label: string, url: string): KnowledgeLink | null {
  const route = url.replace(/^https:\/\/[^/]+\//, "");
  if (id.length > 160 || label.length > 120 || url.length > URL_MAX || !validPath(route)) {
    return null;
  }
  return { id, label, url };
}

function validHost(host: string): boolean {
  return (
    host.length <= 120 &&
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(host)
  );
}

/** A repository or ticket path: plain segments only, so no `..`, encoded bytes or control text. */
function validPath(value: string): boolean {
  if (!value || value.length > 200) return false;
  return value
    .split("/")
    .every((segment) => /^[A-Za-z0-9._~-]+$/.test(segment) && !/^\.+$/.test(segment));
}
