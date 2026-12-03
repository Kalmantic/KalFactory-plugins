import { isDeliveredStatus } from "../factory-output-actions.shared";
import { briefReading, doneItemsFrom, modelName } from "./factory-brief-reading.shared";
import type { KnowledgeLink } from "./factory-brief-links.shared";
import type { WikiBlock } from "./factory-knowledge.shared";
import type { FactorySnapshot } from "./factory-snapshot.shared";
import { reviewEvidence, type ReviewEvidenceRow } from "./review-evidence.shared";
import type { FactoryRunReport, RunChangedFiles } from "./run-report.shared";
import {
  headingNamesOutcome,
  isImageEvidencePath,
  verificationBoard,
  type VerificationTab,
} from "./verification-board.shared";
import { hostLabel } from "./watch-squads.shared";

type Chain = FactoryRunReport["chains"][number];

export type VerificationCheckState = "passed" | "failed" | "waiting" | "skipped" | "unavailable";
export type VerificationRequirementState = "verified" | "failed" | "waiting";

/** One check, named in words: a review, a host check, or a documentation file. */
export interface VerificationCheck {
  /** The evidence row id from `reviewEvidence`; the pane's testIDs use it. */
  id: string;
  title: string;
  state: VerificationCheckState;
  stateLabel: string;
  /** What the check found, in a sentence or two. */
  detail: string | null;
  /** Earlier rounds of a review: what the Checker sent back and whether it was fixed. */
  findings: string[];
  /** A receipt, log or screenshot on disk. */
  path: string | null;
  image: boolean;
  opensWiki: boolean;
  /** False for a copy of a receipt recorded twice; it stays visible but is not counted. */
  counted: boolean;
}

/** One thing the brief promised, how it was checked, and where it stands. */
export interface VerificationRequirement {
  id: string;
  label: string;
  state: VerificationRequirementState;
  stateLabel: string;
  /** Why it is not verified, in one line. Null when verified. */
  reason: string | null;
  /** The test case written for it, as Markdown. */
  test: string | null;
  testSource: string | null;
  checks: VerificationCheck[];
}

export type VerificationTone = "verified" | "failed" | "waiting" | "empty";

/** The one-line answer both Verification and Output show. Every count comes from the lists below it. */
export interface VerificationVerdict {
  tone: VerificationTone;
  headline: string;
  lead: string;
  requirements: { total: number; verified: number; failed: number; waiting: number };
  checks: { total: number; passed: number; failed: number; open: number };
}

/** Who built and who checked a part of the work, in plain words. */
export interface VerificationReviewDetail {
  id: string;
  gate: string;
  people: string;
  independence: string;
  found: string;
  outcome: string;
}

export interface VerificationMissing {
  id: string;
  text: string;
}

export interface VerificationReading {
  verdict: VerificationVerdict;
  /** Failed first, then waiting, then verified; the brief's order within each. */
  requirements: VerificationRequirement[];
  /** Host checks on the running app, and reviews that no requirement depends on. */
  productChecks: VerificationCheck[];
  productSummary: string | null;
  /** README, Wiki and docs/. Never counted as a requirement or a check. */
  documentation: VerificationCheck[];
  documentationSummary: string | null;
  /** Sources the run has not recorded yet. */
  missing: VerificationMissing[];
  reviewDetails: VerificationReviewDetail[];
  hasTestPage: boolean;
}

const DOCUMENTATION_IDS = new Set(["readme", "wiki", "docs"]);

const REQUIREMENT_ORDER: Record<VerificationRequirementState, number> = {
  failed: 0,
  waiting: 1,
  verified: 2,
};

const CHECK_ORDER: Record<VerificationCheckState, number> = {
  failed: 0,
  waiting: 1,
  unavailable: 2,
  skipped: 3,
  passed: 4,
};

const GENERIC_EXCERPTS = new Set([
  "Checker accepted.",
  "Checker rejected.",
  "Checker failed before a verdict.",
  "Gate canceled.",
  "Independent verification pending.",
]);

/** A missing source said as what is not there yet. */
const MISSING_TEXT: Record<string, string> = {
  report: "No checks have been recorded for this run yet.",
  agent: "No independent review has been recorded yet.",
  visual: "No check of the running app has been recorded yet.",
  wiki: "No Wiki check has been recorded yet.",
  specs: "The brief has no requirements to check yet.",
};

/**
 * Verification as requirements: what the brief promised, how each was checked, and the result.
 * A requirement's verified state is the Brief's (`doneItemsFrom`), so the tabs agree; this adds
 * why the others are not verified yet. Every evidence row `reviewEvidence` returns lands in one
 * of the lists, so nothing the run recorded becomes unreachable.
 */
export function verificationReading(snapshot: FactorySnapshot | null): VerificationReading {
  const report = snapshot?.runReport;
  const knowledge = snapshot?.knowledge ?? null;
  const evidence = reviewEvidence(snapshot);
  const rows = new Map(evidence.rows.map((row) => [row.id, row]));
  const specs = verificationBoard(report, knowledge).tabs.filter((tab) => tab.kind === "specs");
  const done = doneItemsFrom(snapshot).items;
  const chains = report?.chains ?? [];
  const scoped = chains.filter((chain) => chain.acceptedOutcomeIds !== undefined);
  const finalChain =
    chains.find((chain) => chain.label === "Integrated product") ??
    chains.find((chain) => chain.label === "Implementation") ??
    chains.at(-1);
  const look = rows.get("visual:look");
  const covering = new Set<string>();

  const entries = done.map((item) => {
    const tab =
      specs.find((spec) => spec.id === item.id) ??
      specs.find((spec) => headingNamesOutcome(spec.jobId ?? "", item.id));
    return { item, tab, names: [...new Set([tab?.jobId ?? item.id, item.id])] };
  });
  const allNames = entries.flatMap((entry) => entry.names);
  const requirements = entries.map(({ item, tab, names }): VerificationRequirement => {
    const heading = names[0]!;
    // Every review whose acceptance names this requirement covers it; without such a record,
    // the final product review does.
    const named = scoped.filter((candidate) =>
      candidate.acceptedOutcomeIds?.some((id) => headingNamesOutcome(heading, id)),
    );
    const coveringChains = named.length > 0 ? named : finalChain ? [finalChain] : [];
    for (const candidate of coveringChains) covering.add(candidate.id);
    // The review that found something about this requirement comes first, then the ones that
    // cover it. Each shows only its findings about this requirement or about the whole gate.
    const citing = (report?.catches ?? []).filter((entry) => cites(entry.summary, names));
    const shown = [
      ...citing.map((entry) => chains.find((candidate) => candidate.label === entry.gate)),
      ...coveringChains,
    ].filter((candidate, index, list): candidate is Chain =>
      Boolean(candidate && list.findIndex((other) => other?.id === candidate.id) === index),
    );
    const checks = shown.map((candidate) =>
      reviewCheck(candidate, report, rows.get(`agent:${candidate.id}`), { names, allNames }),
    );
    const coveringChecks = checks.filter((check) =>
      coveringChains.some((candidate) => check.id === `agent:${candidate.id}`),
    );
    // The covering review that is furthest from passing says where the requirement stands.
    const review =
      coveringChecks.find((check) => check.state !== "passed") ?? coveringChecks[0] ?? null;
    const chain = review
      ? coveringChains.find((candidate) => review.id === `agent:${candidate.id}`)
      : undefined;
    const block = tab ? testBlock(tab, knowledge?.wiki ?? []) : null;
    const test = block?.body.trim() && block.body.trim() !== item.label ? block.body.trim() : null;
    const base = {
      id: item.id,
      label: item.label,
      test: test ? clip(test, 900) : null,
      testSource: block?.path ?? null,
      checks,
    };
    if (item.state === "verified") {
      return { ...base, state: "verified", stateLabel: "Verified", reason: null };
    }
    const found = checks
      .flatMap((check) => check.findings)
      .filter((line) => !line.startsWith("Fixed"));
    if (item.state === "human") {
      return {
        ...base,
        state: "failed",
        stateLabel: "Failed",
        reason:
          found.at(-1) ??
          (look?.status === "fail"
            ? `The product look check failed: ${look.detail}`
            : (review?.detail ?? "A check on this requirement failed.")),
      };
    }
    // The Checker sending the work back is the requirement not met. A review that stopped
    // before a verdict checked nothing: it is a failed check, and the requirement stays open.
    if (review && chain?.verdict === "reject") {
      return { ...base, state: "failed", stateLabel: "Failed", reason: review.detail };
    }
    return { ...base, ...waitingReason(review, look, scoped.length > 0) };
  });

  const productChecks: VerificationCheck[] = [];
  const documentation: VerificationCheck[] = [];
  const missing: VerificationMissing[] = [];
  for (const row of evidence.rows) {
    if (row.source === "missing") {
      if (row.sourceId === "specs" && requirements.length > 0) continue;
      missing.push({ id: row.sourceId, text: MISSING_TEXT[row.sourceId] ?? row.detail });
    } else if (row.source === "host") {
      const check = hostCheck(row);
      if (DOCUMENTATION_IDS.has(row.sourceId) && row.group === "artifacts")
        documentation.push(check);
      else productChecks.push(check);
    } else if (row.source === "agent") {
      const chain = chains.find((item) => item.id === row.sourceId);
      if (
        chain &&
        (requirements.length === 0 || !covering.has(chain.id) || chain.verdict === "failed")
      ) {
        productChecks.push(reviewCheck(chain, report, row));
      }
    }
  }
  productChecks.sort((left, right) => CHECK_ORDER[left.state] - CHECK_ORDER[right.state]);
  requirements.sort(
    (left, right) => REQUIREMENT_ORDER[left.state] - REQUIREMENT_ORDER[right.state],
  );

  const counted = productChecks.filter((check) => check.counted);
  const passed = counted.filter((check) => check.state === "passed").length;
  const presentDocs = documentation.filter((check) => check.counted && check.state === "passed");
  const countedDocs = documentation.filter((check) => check.counted);
  return {
    verdict: verdictFrom(snapshot, requirements, counted),
    requirements,
    productChecks,
    productSummary:
      counted.length > 0
        ? `${String(passed)} of ${String(counted.length)} ${counted.length === 1 ? "check" : "checks"} passed`
        : null,
    documentation,
    documentationSummary:
      countedDocs.length > 0
        ? `${String(presentDocs.length)} of ${String(countedDocs.length)} present · not counted as checks`
        : null,
    missing,
    reviewDetails: chains.map((chain) => reviewDetail(chain, report)),
    hasTestPage: Boolean(knowledge?.wiki.find((section) => section.id === "tests")?.blocks.length),
  };
}

function verdictFrom(
  snapshot: FactorySnapshot | null,
  requirements: VerificationRequirement[],
  checks: VerificationCheck[],
): VerificationVerdict {
  const count = (state: VerificationRequirementState) =>
    requirements.filter((item) => item.state === state).length;
  const r = {
    total: requirements.length,
    verified: count("verified"),
    failed: count("failed"),
    waiting: count("waiting"),
  };
  const c = {
    total: checks.length,
    passed: checks.filter((check) => check.state === "passed").length,
    failed: checks.filter((check) => check.state === "failed").length,
    open: 0,
  };
  c.open = c.total - c.passed - c.failed;
  if (r.total === 0 && c.total === 0) {
    return {
      tone: "empty",
      headline: "No verification results yet",
      lead: snapshot
        ? "Requirements and the checks behind them show here once the run records them."
        : "Choose a Factory to see what was checked.",
      requirements: r,
      checks: c,
    };
  }
  const parts: string[] = [];
  if (r.total > 0) {
    parts.push(
      r.verified === r.total
        ? r.total === 1
          ? "The requirement is verified"
          : `All ${String(r.total)} requirements verified`
        : `${String(r.verified)} of ${String(r.total)} ${r.total === 1 ? "requirement" : "requirements"} verified`,
    );
    if (r.failed > 0) parts.push(`${String(r.failed)} failed`);
    const checker = requirements.filter(
      (item) => item.state === "waiting" && item.stateLabel === "Waiting for the Checker",
    ).length;
    if (checker > 0) parts.push(`${String(checker)} waiting for the Checker`);
    if (r.waiting - checker > 0) parts.push(`${String(r.waiting - checker)} still open`);
    if (c.failed > 0)
      parts.push(`${String(c.failed)} ${c.failed === 1 ? "check" : "checks"} failed`);
    else if (r.waiting === 0 && c.open > 0)
      parts.push(`${String(c.open)} ${c.open === 1 ? "check" : "checks"} without a result`);
  } else {
    parts.push(
      `${String(c.passed)} of ${String(c.total)} ${c.total === 1 ? "check" : "checks"} passed`,
    );
    if (c.failed > 0) parts.push(`${String(c.failed)} failed`);
    if (c.open > 0) parts.push(`${String(c.open)} without a result`);
  }
  const failed = r.failed > 0 || c.failed > 0;
  const verified = !failed && r.total > 0 && r.verified === r.total && c.open === 0;
  const tone: VerificationTone = failed ? "failed" : verified ? "verified" : "waiting";
  return {
    tone,
    headline: parts.join(" · "),
    lead:
      tone === "verified"
        ? "Each requirement passed an independent review. Open one to see its evidence."
        : tone === "failed"
          ? r.failed > 0
            ? "Open a failed requirement to see what the Checker found."
            : "Open the failed check to see its evidence."
          : r.total === 0
            ? "The brief lists no requirements; these are the checks the run recorded."
            : "Open a requirement to see how it is checked and what it still needs.",
    requirements: r,
    checks: c,
  };
}

/**
 * A review as a check. Under a requirement (`scope`), its findings are the ones that name that
 * requirement, said without the name, and the ones that name no requirement.
 */
function reviewCheck(
  chain: Chain,
  report: FactoryRunReport | undefined,
  row: ReviewEvidenceRow | undefined,
  scope?: { names: string[]; allNames: string[] },
): VerificationCheck {
  const catches = (report?.catches ?? []).filter((item) => item.gate === chain.label);
  const lastSummary = catches.at(-1)?.summary;
  const excerpt =
    GENERIC_EXCERPTS.has(chain.excerpt) || chain.excerpt === lastSummary ? null : chain.excerpt;
  const bound = chain.bindingEvidence === "resolved";
  let state: VerificationCheckState;
  let stateLabel: string;
  let detail: string;
  if (chain.verdict === "accept" && !bound) {
    state = "waiting";
    stateLabel = "Not confirmed yet";
    detail =
      "The Checker accepted, but the run has not recorded who built and who checked it, so this does not count yet.";
  } else if (chain.verdict === "accept" && chain.independence !== "independent") {
    state = "unavailable";
    stateLabel = "Not independent";
    detail =
      "The Checker ran on the same model family as the Maker, so this is not an independent check.";
  } else if (chain.verdict === "accept") {
    state = "passed";
    stateLabel = "Accepted";
    detail = excerpt ?? "The Checker accepted the work.";
  } else if (chain.verdict === "reject") {
    state = "failed";
    stateLabel = "Sent back";
    detail = excerpt ?? lastSummary ?? "The Checker sent the work back.";
  } else if (chain.verdict === "failed") {
    state = "failed";
    stateLabel = "Stopped before a verdict";
    detail = `The review stopped before the Checker gave a verdict.${excerpt ? ` ${excerpt}` : ""}`;
  } else if (chain.verdict === "canceled") {
    state = "skipped";
    stateLabel = "Canceled";
    detail = "The review was canceled before a verdict.";
  } else {
    state = "waiting";
    stateLabel = "Waiting for the Checker";
    detail = excerpt ?? "The Checker has not reviewed this yet.";
  }
  const accepted = state === "passed";
  // Under a requirement, the review answers for that requirement: a finding about it left
  // unfixed, or an acceptance that names other requirements and not this one.
  if (scope && accepted) {
    const own = catches.filter((item) => cites(item.summary, scope.names));
    const named = chain.acceptedOutcomeIds?.some((id) =>
      scope.names.some((name) => headingNamesOutcome(name, id)),
    );
    if (own.some((item) => item.outcome === "exhausted")) {
      state = "failed";
      stateLabel = "Not fixed";
      detail = "The Checker accepted the rest of the work, not this.";
    } else if (chain.acceptedOutcomeIds !== undefined && !named) {
      state = "waiting";
      stateLabel = "Accepted other requirements";
      detail = "The Checker accepted the work without naming this requirement.";
    } else if (named) {
      detail = excerpt ?? "The Checker accepted this requirement.";
    }
  }
  return {
    id: row?.id ?? `agent:${chain.id}`,
    title: reviewTitle(chain),
    state,
    stateLabel,
    detail,
    findings: catches
      .filter(
        (item) =>
          !scope || cites(item.summary, scope.names) || !cites(item.summary, scope.allNames),
      )
      .map(
        (item) =>
          `${item.outcome === "exhausted" ? "Not fixed" : accepted ? "Fixed after review" : "Sent back"}: ${scope ? withoutName(item.summary, scope.names) : item.summary}`,
      ),
    path: null,
    image: false,
    opensWiki: false,
    counted: row?.counted ?? true,
  };
}

function reviewTitle(chain: Chain): string {
  const who = /^checkers?$/i.test(chain.checkerName.trim())
    ? "the Checker"
    : chain.checkerName.trim();
  return chain.label === "Integrated product" || chain.label === "Implementation"
    ? `Independent review by ${who}`
    : `${chain.label} review by ${who}`;
}

function cites(summary: string, names: readonly string[]): boolean {
  const lower = summary.toLowerCase();
  return names.some((name) => name.trim() && lower.includes(name.toLowerCase()));
}

/** "tasks.delete — Delete a task: it comes back" under that requirement reads "It comes back". */
function withoutName(summary: string, names: readonly string[]): string {
  for (const name of names) {
    if (name.trim() && summary.toLowerCase().startsWith(name.toLowerCase())) {
      const rest = summary.slice(name.length).replace(/^[\s:—–-]+/, "");
      if (rest) return `${rest[0]!.toUpperCase()}${rest.slice(1)}`;
    }
  }
  return summary;
}

function waitingReason(
  review: VerificationCheck | null,
  look: ReviewEvidenceRow | undefined,
  scoped: boolean,
): Pick<VerificationRequirement, "state" | "stateLabel" | "reason"> {
  const waiting = "waiting" as const;
  if (!review) {
    return { state: waiting, stateLabel: "Not checked yet", reason: "No review covers this yet." };
  }
  if (review.stateLabel === "Waiting for the Checker") {
    return {
      state: waiting,
      stateLabel: "Waiting for the Checker",
      reason: "The Checker has not reviewed this yet.",
    };
  }
  if (review.stateLabel === "Accepted other requirements") {
    return { state: waiting, stateLabel: "Not checked yet", reason: review.detail };
  }
  if (review.state === "waiting" || review.state === "unavailable") {
    return { state: waiting, stateLabel: review.stateLabel, reason: review.detail };
  }
  if (review.state !== "passed") {
    return { state: waiting, stateLabel: "Not checked yet", reason: review.detail };
  }
  if (look?.status !== "pass") {
    return {
      state: waiting,
      stateLabel: "Not checked yet",
      reason: look
        ? "Waiting for the check that the product looks finished."
        : "The run has not captured how the product looks yet.",
    };
  }
  return {
    state: waiting,
    stateLabel: "Not checked yet",
    reason: scoped
      ? "The Checker accepted the work without naming this requirement."
      : "The Checker accepted the work, but not yet this requirement on its own.",
  };
}

const HOST_TITLES: Record<string, string> = {
  page: "The submitted build opens",
  shot: "Screenshot of the running app",
  pixels: "Independent look at the running app",
  look: "Looks like a finished product",
  readme: "README",
  wiki: "Wiki",
  docs: "docs/ folder",
};

function hostCheck(row: ReviewEvidenceRow): VerificationCheck {
  const health = /GET (\S+)/.exec(row.title)?.[1];
  const title =
    row.sourceId === "health"
      ? `The app starts and answers ${health ? `GET ${health}` : "its health check"}`
      : (HOST_TITLES[row.sourceId] ?? row.title);
  const documentation = DOCUMENTATION_IDS.has(row.sourceId) && row.group === "artifacts";
  const stateOf: Record<ReviewEvidenceRow["status"], VerificationCheckState> = {
    pass: "passed",
    fail: "failed",
    pending: "waiting",
    not_run: "skipped",
    unavailable: "unavailable",
  };
  const state = stateOf[row.status];
  const labels: Record<VerificationCheckState, string> = documentation
    ? {
        passed: "Present",
        failed: "Missing",
        waiting: "Not there yet",
        skipped: "Skipped",
        unavailable: "Not recorded",
      }
    : {
        passed: "Passed",
        failed: "Failed",
        waiting: "Waiting",
        skipped: row.statusLabel,
        unavailable: "Not recorded",
      };
  return {
    id: row.id,
    // A second copy of one receipt keeps its own title so the two stay told apart.
    title: row.counted || !HOST_TITLES[row.sourceId] ? title : row.title,
    state,
    stateLabel: labels[state],
    detail: row.detail === "shot skipped" ? "No screenshot was captured." : row.detail,
    findings: [],
    path: row.path,
    image: isImageEvidencePath(row.path),
    opensWiki: row.tabId === "wiki",
    counted: row.counted,
  };
}

function reviewDetail(
  chain: Chain,
  report: FactoryRunReport | undefined,
): VerificationReviewDetail {
  const bound = chain.bindingEvidence === "resolved";
  const on = (provider: string) => modelName(provider) ?? hostLabel(provider);
  const people = bound
    ? `Built by ${chain.makerName} on ${on(chain.makerProvider)}. Checked by ${chain.checkerName} on ${on(chain.checkerProvider)}.`
    : chain.assignedPair
      ? `Planned: ${chain.makerName} on ${on(chain.assignedPair.makerProvider)}, checked by ${chain.checkerName} on ${on(chain.assignedPair.checkerProvider)}. The run has not recorded who did the work yet.`
      : "The run has not recorded who built or checked this yet.";
  const independence = !bound
    ? "Until it does, an acceptance here does not count as proof."
    : chain.independence === "independent"
      ? "Different model families, so the check is independent."
      : "Same model family, so the check is not independent.";
  const catches = (report?.catches ?? []).filter((item) => item.gate === chain.label);
  const last = catches.at(-1);
  const found =
    last?.summary ?? (GENERIC_EXCERPTS.has(chain.excerpt) ? "Nothing sent back." : chain.excerpt);
  const rounds = chain.bounceCount === 1 ? "once" : `${String(chain.bounceCount)} times`;
  const outcome =
    chain.verdict === "accept"
      ? chain.bounceCount > 0
        ? `Sent back ${rounds}, then accepted.`
        : "Accepted on the first pass."
      : chain.verdict === "reject" || last?.outcome === "exhausted"
        ? "Still open: the repair budget ran out."
        : chain.verdict === "failed"
          ? "The review stopped before a verdict."
          : chain.verdict === "canceled"
            ? "Canceled."
            : last?.outcome === "bounce"
              ? "Sent back to the Maker."
              : "Waiting for the Checker.";
  return { id: chain.id, gate: chain.label, people, independence, found, outcome };
}

function testBlock(tab: VerificationTab, wiki: readonly { id: string; blocks: WikiBlock[] }[]) {
  for (const id of ["tests", "requirements"]) {
    const block = wiki
      .find((section) => section.id === id)
      ?.blocks.find((item) => item.heading === tab.jobId && item.path === tab.path);
    if (block) return block;
  }
  return null;
}

export interface OutputLeftItem {
  id: string;
  label: string;
  stateLabel: string;
  reason: string | null;
  tone: "failed" | "waiting" | "quiet";
}

export interface OutputChange {
  id: string;
  label: string;
  value: string;
  url: string | null;
}

export interface OutputFile {
  path: string;
  /** Said beside the path; a modified file needs no word. */
  mark: "new" | "removed" | null;
}

export interface OutputFiles {
  /** Product files the run changed, in all. */
  count: number;
  shown: OutputFile[];
  /** The rest the report lists, behind "+N more". */
  hidden: OutputFile[];
  /** Changed but past the report's own cap. */
  unlisted: number;
  /** The Factory's `.openfactory/` contract files, grouped apart. */
  contract: string[];
  /** `git diff` range a person or agent can run to see the rest. */
  range: string;
}

export interface OutputReading {
  title: string;
  /** One sentence: the run's state, then the same verdict Verification shows. */
  state: string;
  tone: VerificationTone;
  changes: OutputChange[];
  /** Null when the report does not record which files changed. */
  files: OutputFiles | null;
  left: OutputLeftItem[];
  leftMore: number;
  /** Nothing left to verify, said once instead of an empty list. */
  nothingLeft: boolean;
}

const LEFT_LIMIT = 6;
const FILES_LIMIT = 10;

/** The run's changed files as Output lists them: the first few, the rest on request. */
export function outputFiles(changed: RunChangedFiles | undefined): OutputFiles | null {
  if (!changed) return null;
  const files = changed.files.map((file) => ({
    path: file.path,
    mark:
      file.status === "added"
        ? ("new" as const)
        : file.status === "deleted"
          ? ("removed" as const)
          : null,
  }));
  return {
    count: changed.fileCount,
    shown: files.slice(0, FILES_LIMIT),
    hidden: files.slice(FILES_LIMIT),
    unlisted: Math.max(0, changed.fileCount - files.length),
    contract: changed.contractFiles,
    range: `${changed.base.slice(0, 12)}..${changed.commit.slice(0, 12)}`,
  };
}

/** Output reads the same verdict as Verification, so the two can never disagree. */
export function outputReading(
  snapshot: FactorySnapshot | null,
  cwd: string,
  verification: VerificationReading = verificationReading(snapshot),
  factoryName?: string | null,
): OutputReading {
  const { verdict } = verification;
  const status = snapshot?.status ?? "";
  const word = isDeliveredStatus(status)
    ? verdict.tone === "verified"
      ? "Ready to use"
      : "Delivered"
    : status === "running" || status === "forming"
      ? "Still being built"
      : status === "needs_attention"
        ? "Needs your attention"
        : status === "waiting_for_provider"
          ? "Waiting for a provider"
          : status === "failed"
            ? "The run failed"
            : status === "archived"
              ? "Stopped"
              : null;
  const verdictLine = verdict.tone === "empty" ? "Nothing is verified yet" : verdict.headline;
  const state = word ? `${word}. ${verdictLine}.` : `${verdictLine}.`;
  const left: OutputLeftItem[] = [
    ...verification.requirements
      .filter((item) => item.state !== "verified")
      .map((item) => ({
        id: `requirement:${item.id}`,
        label: item.label,
        stateLabel: item.stateLabel,
        reason: item.reason,
        tone: item.state === "failed" ? ("failed" as const) : ("waiting" as const),
      })),
    // With requirements, an open check is already said by the requirement waiting on it.
    ...verification.productChecks
      .filter(
        (check) =>
          check.counted &&
          (check.state === "failed" ||
            (verification.requirements.length === 0 && check.state !== "passed")),
      )
      .map((check) => ({
        id: `check:${check.id}`,
        label: check.title,
        stateLabel: check.stateLabel,
        reason: check.detail,
        tone: check.state === "failed" ? ("failed" as const) : ("waiting" as const),
      })),
    ...verification.documentation
      .filter((check) => check.counted && check.state === "failed")
      .map((check) => ({
        id: `docs:${check.id}`,
        label: `Documentation · ${check.title}`,
        stateLabel: check.stateLabel,
        reason: check.detail,
        tone: "quiet" as const,
      })),
  ];
  const changes: OutputChange[] = [];
  if (cwd) changes.push({ id: "folder", label: "Project folder", value: cwd, url: null });
  if (snapshot?.reviewBranch) {
    changes.push({
      id: "branch",
      label: "Review branch",
      value: snapshot.reviewBranch,
      url: null,
    });
  }
  const pull = (snapshot?.knowledge?.links ?? []).find((link: KnowledgeLink) =>
    link.id.startsWith("pull:"),
  );
  if (pull) {
    changes.push({
      id: "pull",
      label: pull.label,
      value: pull.url.replace(/^https?:\/\//, ""),
      url: pull.url,
    });
  }
  return {
    title: briefReading(snapshot, factoryName).title,
    state,
    tone: verdict.tone,
    changes,
    files: outputFiles(snapshot?.runReport?.changedFiles),
    left: left.slice(0, LEFT_LIMIT),
    leftMore: Math.max(0, left.length - LEFT_LIMIT),
    nothingLeft: verdict.tone === "verified" && left.length === 0,
  };
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).replace(/\s+\S*$/, "")}…`;
}
