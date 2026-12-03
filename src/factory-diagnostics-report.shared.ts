/**
 * The human half of a diagnostics package: a provider-health summary read from
 * the daemon log, and `report.md`, the file someone opens first.
 *
 * Everything here leaves the user's machine when they share the package, so it
 * carries names, codes and counts only. No paths, prompts, file contents,
 * provider responses or credentials.
 */
import { safeBinding } from "./factory-diagnostics-package.shared";

export const FACTORY_DIAGNOSTICS_REPORT_NAME = "report.md";
export const FACTORY_DIAGNOSTICS_PROVIDERS_NAME = "providers.json";
export const FACTORY_DIAGNOSTICS_ENVIRONMENT_NAME = "environment.json";
export const FACTORY_DIAGNOSTICS_PLANNING_NAME = "planning.json";

export interface ProviderFailureSummary {
  provider: string;
  error: string;
  count: number;
  lastAt: string | null;
  /** Failures asked for in a folder that no longer exists. */
  inMissingFolder: number;
}

const PROVIDER_ID = /^[a-z][a-z0-9-]{0,40}$/;

/**
 * A provider error reduced to its kind. The daemon logs the provider's raw
 * message; only a recognised shape is kept, never the text around it.
 */
export function providerErrorClass(message: string): string {
  const text = message.toLowerCase();
  if (/\benoent\b/.test(text)) return "could not start (ENOENT)";
  if (/invalid params/.test(text)) return "rejected the request (Invalid params)";
  if (/\b401\b|unauthori[sz]ed|authentication|sign.?in/.test(text)) return "sign-in failed (401)";
  if (/\b403\b|forbidden|permission/.test(text)) return "not allowed (403)";
  if (/\b429\b|rate limit|quota|usage limit|exhausted/.test(text)) return "usage limit (429)";
  if (/timed? ?out|etimedout|deadline/.test(text)) return "timed out";
  if (/econnrefused|econnreset|enotfound|network|socket/.test(text)) return "connection failed";
  if (/\b5\d\d\b|unavailable|overloaded/.test(text)) return "service unavailable (5xx)";
  if (/not supported|unsupported model|model.*not found/.test(text)) return "model not available";
  return "other error";
}

/** Provider failures in the daemon log, grouped by provider and kind. */
export function summarizeProviderFailures(
  lines: readonly string[],
  folderExists: (cwd: string) => boolean,
): ProviderFailureSummary[] {
  const groups = new Map<string, ProviderFailureSummary>();
  for (const line of lines) {
    if (!line.startsWith("{") || !line.includes('"provider"')) continue;
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const level = typeof row.level === "number" ? row.level : 0;
    const provider = typeof row.provider === "string" ? row.provider : "";
    const err =
      row.err && typeof row.err === "object" ? (row.err as Record<string, unknown>) : null;
    const message = typeof err?.message === "string" ? err.message : "";
    if (level < 40 || !PROVIDER_ID.test(provider) || !message) continue;
    const error = providerErrorClass(message);
    const key = `${provider}\u0000${error}`;
    const group = groups.get(key) ?? {
      provider,
      error,
      count: 0,
      lastAt: null,
      inMissingFolder: 0,
    };
    group.count += 1;
    if (typeof row.time === "number") group.lastAt = new Date(row.time).toISOString();
    if (typeof row.cwd === "string" && !folderExists(row.cwd)) group.inMissingFolder += 1;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count).slice(0, 20);
}

/** The daemon version the log was written by, from its most recent line. */
export function daemonVersionFromLog(lines: readonly string[]): string | null {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = /"daemonVersion":"([0-9A-Za-z.+-]{1,40})"/.exec(lines[index] ?? "");
    if (match?.[1]) return match[1];
  }
  return null;
}

export interface DiagnosticsEnvironment {
  pluginVersion: string | null;
  daemonVersion: string | null;
  platform: string;
  arch: string;
  node: string;
}

export interface PlanningDiagnostics {
  status: string | null;
  projectKind: string | null;
  plannerRunning: boolean;
  preferredPlannerProvider: string | null;
  plannerSwitches: Array<{ from: string | null; to: string | null; at: string | null }>;
  buildNow: { phase: string | null; code: string | null } | null;
  readiness: string | null;
}

/** Planning state with names and codes only: no goal, brief or conversation text. */
export function projectPlanningDiagnostics(
  state: unknown,
  readiness?: unknown,
): PlanningDiagnostics {
  const row = state && typeof state === "object" ? (state as Record<string, unknown>) : {};
  const code = (value: unknown) =>
    typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value) ? value : null;
  const switches = Array.isArray(row.plannerSwitches) ? row.plannerSwitches : [];
  const project =
    row.project && typeof row.project === "object" ? (row.project as Record<string, unknown>) : {};
  const buildNow =
    row.buildNow && typeof row.buildNow === "object"
      ? (row.buildNow as Record<string, unknown>)
      : null;
  const ready =
    readiness && typeof readiness === "object" ? (readiness as Record<string, unknown>) : {};
  return {
    status: code(row.status),
    projectKind: code(project.kind),
    plannerRunning: typeof row.plannerAgentId === "string",
    preferredPlannerProvider: safeBinding(row.preferredPlannerProvider),
    plannerSwitches: switches.slice(-8).map((entry) => {
      const item = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
      return {
        from: safeBinding(item.from),
        to: safeBinding(item.to),
        at: typeof item.at === "string" && !Number.isNaN(Date.parse(item.at)) ? item.at : null,
      };
    }),
    buildNow: buildNow ? { phase: code(buildNow.phase), code: code(buildNow.code) } : null,
    readiness: code(ready.phase),
  };
}

export interface DiagnosticsReportInput {
  kind: "factory" | "planning";
  collectedAt: string;
  cwdName: string;
  environment: DiagnosticsEnvironment;
  /** Factory status, or the planning status. */
  status: string | null;
  failedStations: Array<{ id: string; role?: string; status?: string }>;
  attention: string[];
  planning?: PlanningDiagnostics | null;
  providers: ProviderFailureSummary[];
  /** Sanitized `factory.diag` lines, newest last. */
  events: string[];
  hints: string[];
}

/**
 * `report.md`: what happened, in plain words, then the facts we need to patch
 * it. It is the first file in the package and the one people read.
 */
export function buildDiagnosticsReport(input: DiagnosticsReportInput): string {
  const lines: string[] = [];
  const title = input.kind === "planning" ? "Factory planning diagnostics" : "Factory diagnostics";
  lines.push(`# ${title}`, "");
  lines.push(`Collected ${input.collectedAt} in \`${input.cwdName}\`.`, "");

  lines.push("## What happened", "");
  const happened: string[] = [];
  if (input.status) happened.push(`Status: **${input.status.replaceAll("_", " ")}**.`);
  for (const station of input.failedStations.slice(0, 8)) {
    happened.push(
      `Station \`${station.id}\`${station.role ? ` (${station.role})` : ""} ${station.status ?? "failed"}.`,
    );
  }
  for (const reason of input.attention.slice(0, 6)) happened.push(reason);
  const switches = input.planning?.plannerSwitches ?? [];
  for (const entry of switches) {
    happened.push(
      `The planner moved from \`${entry.from ?? "unknown"}\` to \`${entry.to ?? "another model"}\`.`,
    );
  }
  for (const provider of input.providers.slice(0, 6)) {
    happened.push(
      `**${provider.provider}** ${provider.error}, ${provider.count}×${provider.inMissingFolder ? `, ${provider.inMissingFolder} of them in a folder that no longer exists` : ""}.`,
    );
  }
  lines.push(
    ...(happened.length
      ? happened.map((line) => `- ${line}`)
      : ["- Nothing failed in what this package could read."]),
    "",
  );

  if (input.hints.length) {
    lines.push("## What to try", "", ...input.hints.slice(0, 6).map((hint) => `- ${hint}`), "");
  }

  if (input.events.length) {
    lines.push("## Recent Factory events", "", "```", ...input.events.slice(-30), "```", "");
  }

  const env = input.environment;
  lines.push(
    "## Versions",
    "",
    `- Factory plugin: ${env.pluginVersion ?? "unknown"}`,
    `- openKals daemon: ${env.daemonVersion ?? "unknown"}`,
    `- ${env.platform} ${env.arch}, Node ${env.node}`,
    "",
  );

  lines.push(
    "## Sharing this report",
    "",
    "Attach this zip when you report the problem. It holds run and station status, model names, error kinds and counts.",
    "It does not hold your code, prompts, conversation, file contents, folder paths or keys.",
    "",
  );
  return `${lines.join("\n")}\n`;
}
