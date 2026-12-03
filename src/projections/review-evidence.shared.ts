import type { FactorySnapshot } from "./factory-snapshot.shared";
import type { FactoryRunReport, VisualCheck } from "./run-report.shared";
import { verificationBoard, type VerificationGroupId } from "./verification-board.shared";

export type ReviewEvidenceStatus = "pass" | "fail" | "pending" | "not_run" | "unavailable";

export interface ReviewEvidenceRow {
  id: string;
  /** Original board tab identity for opening retained evidence, not the graph identity. */
  tabId: string | null;
  title: string;
  status: ReviewEvidenceStatus;
  statusLabel: string;
  detail: string;
  path: string | null;
  group: VerificationGroupId;
  source: "host" | "agent" | "spec" | "finding" | "missing";
  sourceId: string;
  sourceStatus: string;
  counted: boolean;
  bindingEvidence: "resolved" | "missing" | null;
  independence: "independent" | "single_path" | null;
}

export interface ReviewEvidence {
  rows: ReviewEvidenceRow[];
  counts: {
    pass: number;
    fail: number;
    pending: number;
    notRun: number;
    unavailable: number;
    total: number;
  };
  denominatorLabel: "evidence items";
  passedRatio: number | null;
}

/**
 * Counts retained host receipts and agent review gates, never test assertions.
 * Specs reuse these receipts and historical catches describe a gate's earlier
 * rounds, so both remain inspectable without inflating the graph denominator.
 * Missing-source placeholders are also excluded: absence is not a new check.
 */
export function reviewEvidence(
  snapshot: Pick<FactorySnapshot, "runReport" | "knowledge"> | null,
): ReviewEvidence {
  const report = snapshot?.runReport;
  const board = verificationBoard(report, snapshot?.knowledge ?? null);
  const rows: ReviewEvidenceRow[] = [];
  for (const chain of report?.chains ?? []) {
    const tab = board.tabs.find((item) => item.kind === "chain" && item.id === chain.id);
    const outcome = chainOutcome(chain);
    rows.push({
      id: `agent:${chain.id}`,
      tabId: chain.id,
      title: chain.label,
      ...outcome,
      detail: `${tab?.detail ?? chain.excerpt}${chain.bindingEvidence === "resolved" ? ` ${chain.independence === "independent" ? "Independent reviewer execution recorded." : "Maker and reviewer are from the same provider family; independent acceptance is not established."}` : " Execution identity has not been resolved."}`,
      path: null,
      group: "agent",
      source: "agent",
      sourceId: chain.id,
      sourceStatus: chain.verdict,
      counted: true,
      bindingEvidence: chain.bindingEvidence ?? "missing",
      independence: chain.bindingEvidence === "resolved" ? chain.independence : null,
    });
  }

  const receipts = new Map<string, ReviewEvidenceRow>();
  for (const [kind, checks] of [
    ["visual", report?.visual ?? []],
    ["docs", report?.docs ?? []],
  ] as const) {
    for (const check of checks) {
      // The same receipt can be listed in both sections. A shared path alone
      // does not deduplicate distinct checks recorded inside one receipt file.
      const identity = JSON.stringify([check.id, check.path]);
      const previous = receipts.get(identity);
      const outcome = checkOutcome(check);
      const counted = !previous || statusPriority(outcome.status) > statusPriority(previous.status);
      if (previous && counted) previous.counted = false;
      const baseId = `${kind}:${check.id}`;
      const priorCopies = rows.filter(
        (item) => item.id === baseId || item.id.startsWith(`${baseId}:copy:`),
      ).length;
      const row: ReviewEvidenceRow = {
        id: priorCopies === 0 ? baseId : `${baseId}:copy:${String(priorCopies)}`,
        tabId: check.id,
        title: check.title,
        ...outcome,
        detail: check.detail,
        path: check.path,
        group: kind === "visual" ? "visual" : "artifacts",
        source: "host",
        sourceId: check.id,
        sourceStatus: check.status,
        counted,
        bindingEvidence: null,
        independence: null,
      };
      rows.push(row);
      if (counted) receipts.set(identity, row);
    }
  }

  for (const tab of board.tabs) {
    if (tab.kind !== "specs" && tab.kind !== "catch") continue;
    const isSpec = tab.kind === "specs";
    const original = normalizedStatus(tab.status);
    // Legacy board mapping may infer spec acceptance from an unbound gate.
    // A display projection must not upgrade that inference into verified proof.
    const hasAcceptedGate = isSpec && specAccepted(tab.jobId, report);
    const status =
      isSpec && original.status === "pass" && !hasAcceptedGate
        ? { status: "pending" as const, statusLabel: "Independent acceptance pending" }
        : tab.kind === "catch"
          ? catchOutcome(tab.id, report)
          : original;
    rows.push({
      id: tab.id,
      tabId: tab.id,
      title: isSpec && tab.jobId ? tab.jobId : tab.title,
      ...status,
      detail: `${tab.detail}${isSpec ? " Criterion status reuses review and host evidence; it is not an additional executed test." : " Historical finding; the current review gate is counted separately."}`,
      path: tab.path,
      group: isSpec ? "specs" : "agent",
      source: isSpec ? "spec" : "finding",
      sourceId: tab.jobId ?? tab.id,
      sourceStatus: tab.status,
      counted: false,
      bindingEvidence: null,
      independence: null,
    });
  }

  if (!report) {
    rows.push(
      missingRow("report", "Run evidence", "No run report has been recorded yet.", "artifacts"),
    );
  }
  if (report && report.chains.length === 0) {
    rows.push(
      missingRow(
        "agent",
        "Independent review",
        "No agent review gate has been recorded in this run report.",
        "agent",
      ),
    );
  }
  if (report && report.visual.length === 0) {
    rows.push(
      missingRow(
        "visual",
        "Visual evidence",
        "No host visual check or scenario receipt has been recorded in this run report.",
        "visual",
      ),
    );
  }
  if (!(report?.docs ?? []).some((check) => check.id === "wiki")) {
    rows.push(
      missingRow(
        "wiki",
        "Wiki verification",
        "No host Wiki verification receipt has been recorded. Wiki document availability alone does not prove verification.",
        "artifacts",
        "wiki",
      ),
    );
  }
  if (!board.tabs.some((tab) => tab.kind === "specs")) {
    rows.push(
      missingRow(
        "specs",
        "Acceptance criteria",
        "No acceptance criteria source is available in the run's knowledge.",
        "specs",
      ),
    );
  }
  const counts = { pass: 0, fail: 0, pending: 0, notRun: 0, unavailable: 0, total: 0 };
  for (const row of rows) {
    if (!row.counted) continue;
    counts.total += 1;
    if (row.status === "not_run") counts.notRun += 1;
    else counts[row.status] += 1;
  }
  return {
    rows,
    counts,
    denominatorLabel: "evidence items",
    passedRatio: counts.total === 0 ? null : counts.pass / counts.total,
  };
}

function normalizedStatus(status: string): Pick<ReviewEvidenceRow, "status" | "statusLabel"> {
  switch (status) {
    case "verified":
    case "accept":
      return { status: "pass", statusLabel: "Passed" };
    case "failed":
    case "reject":
      return { status: "fail", statusLabel: status === "reject" ? "Changes requested" : "Failed" };
    case "skipped":
      return { status: "not_run", statusLabel: "Skipped" };
    case "canceled":
      return { status: "not_run", statusLabel: "Canceled" };
    default:
      return { status: "pending", statusLabel: "Pending" };
  }
}

function chainOutcome(
  chain: FactoryRunReport["chains"][number],
): Pick<ReviewEvidenceRow, "status" | "statusLabel"> {
  if (chain.verdict !== "accept") return normalizedStatus(chain.verdict);
  if (chain.bindingEvidence !== "resolved") {
    return { status: "pending", statusLabel: "Execution binding pending" };
  }
  if (chain.independence !== "independent") {
    return { status: "unavailable", statusLabel: "Independent review unavailable" };
  }
  return { status: "pass", statusLabel: "Independently accepted" };
}

function checkOutcome(check: VisualCheck): Pick<ReviewEvidenceRow, "status" | "statusLabel"> {
  return normalizedStatus(check.status);
}

function statusPriority(status: ReviewEvidenceStatus): number {
  // Conflicting copies of a receipt must never let the earlier pass hide a
  // failure or incomplete result. Both original rows remain inspectable.
  return { pass: 0, pending: 1, not_run: 2, unavailable: 3, fail: 4 }[status];
}

function catchOutcome(
  id: string,
  report: FactoryRunReport | undefined,
): Pick<ReviewEvidenceRow, "status" | "statusLabel"> {
  const item = report?.catches[Number(id.replace("catch:", ""))];
  if (!item) return { status: "unavailable", statusLabel: "Finding unavailable" };
  if (item.outcome === "exhausted") return { status: "fail", statusLabel: "Correction exhausted" };
  const chain = report?.chains.find((entry) => entry.label === item.gate);
  if (chain && chainOutcome(chain).status === "pass") {
    return { status: "pass", statusLabel: "Resolved in accepted review" };
  }
  return { status: "pending", statusLabel: "Correction not verified" };
}

function specAccepted(heading: string | undefined, report: FactoryRunReport | undefined): boolean {
  if (!report) return false;
  if (
    [...report.visual, ...(report.docs ?? [])].some(
      (check) => check.id === "look" && check.status !== "verified",
    )
  )
    return false;
  const scoped = report.chains.filter((chain) => chain.acceptedOutcomeIds !== undefined);
  return (
    scoped.length > 0
      ? scoped
      : report.chains.filter((chain) => chain.label === "Integrated product")
  ).some(
    (chain) =>
      chainOutcome(chain).status === "pass" &&
      (scoped.length === 0 ||
        chain.acceptedOutcomeIds?.some(
          (id) =>
            heading === id ||
            Boolean(heading?.startsWith(id) && /^\s+[—–-]\s+/.test(heading.slice(id.length))),
        )),
  );
}

function missingRow(
  id: string,
  title: string,
  detail: string,
  group: VerificationGroupId,
  tabId: string | null = null,
): ReviewEvidenceRow {
  return {
    id: `missing:${id}`,
    tabId,
    title,
    detail,
    group,
    status: "unavailable",
    statusLabel: "Source unavailable",
    path: null,
    source: "missing",
    sourceId: id,
    sourceStatus: "missing",
    counted: false,
    bindingEvidence: null,
    independence: null,
  };
}
