import type { FloorHeroMetric, FloorStat } from "../factory-viz.shared";
import type { FactoryKnowledge } from "./factory-knowledge.shared";
import type { FactoryRunReport, VisualCheck } from "./run-report.shared";
import { hostLabel, makerHostLabel, modelLine } from "./watch-squads.shared";

export type VerificationBucket = "verified" | "human";
export type VerificationGroupId = "artifacts" | "agent" | "specs" | "visual";

export interface VerificationTab {
  id: string;
  title: string;
  bucket: VerificationBucket;
  status: VisualCheck["status"] | "accept" | "reject" | "canceled" | "failed" | "pending";
  detail: string;
  path: string | null;
  kind: "chain" | "catch" | "visual" | "docs" | "specs";
  jobId?: string;
}

export function verificationTabStatus(tab: Pick<VerificationTab, "status">): string {
  if (tab.status === "skipped") {
    return "shot skipped";
  }
  if (tab.status === "accept" || tab.status === "verified") {
    return "verified";
  }
  return "for humans";
}

export interface VerificationGroup {
  id: VerificationGroupId;
  title: string;
  summary: string;
  tabs: VerificationTab[];
}

export interface VerificationBoard {
  verifiedCount: number;
  humanCount: number;
  tabs: VerificationTab[];
  groups: VerificationGroup[];
}

export interface VerificationMiss {
  makerHost: string;
  checkerHost: string;
  gate: string;
  summary: string;
  outcome: "bounce" | "exhausted";
}

export interface VerificationPairRow {
  id: string;
  creator: string;
  reviewer: string;
  observation: string;
  fix: string;
}

export type VerificationFindingStatus = "open" | "resolved" | "exhausted";

export interface VerificationFindingRow {
  id: string;
  gate: string;
  creatorHost: string;
  reviewerHost: string;
  creator: string;
  reviewer: string;
  independence: "independent" | "same family" | "verification pending";
  observation: string;
  status: VerificationFindingStatus;
}

export const MAKER_CHECKER_FINDINGS_HEADING = "## Maker and Checker findings";

export interface VerificationSummary {
  title: string;
  detail: string;
  banner: string;
  tests: number;
  hostChecks: number;
  hostPassed: number;
  iterations: number;
  findings: number;
  correctionRounds: number;
  screenshots: number;
  providers: string[];
  misses: VerificationMiss[];
  openJobs: string[];
}

const WIKI_TAB: VerificationTab = {
  id: "wiki",
  title: "Wiki",
  bucket: "human",
  status: "failed",
  detail: "OpenWiki tree is not in the workspace yet.",
  path: null,
  kind: "docs",
};

export function verificationBoard(
  report: FactoryRunReport | undefined,
  knowledge: Pick<FactoryKnowledge, "wiki"> | null = null,
): VerificationBoard {
  const tabs: VerificationTab[] = [];
  if (report) {
    for (const chain of report.chains) {
      const verified = executionProvenAcceptance(chain);
      const rounds = chain.bounceCount === 1 ? "round" : "rounds";
      const providers = verificationProviders(chain);
      tabs.push({
        id: chain.id,
        title: chain.label,
        bucket: verified ? "verified" : "human",
        status: chain.verdict === "accept" && !verified ? "pending" : chain.verdict,
        detail:
          chain.bindingEvidence === "resolved"
            ? `${providers.makerHost} wrote as ${chain.makerName}. ${providers.checkerHost} checked as ${chain.checkerName}. ${String(chain.bounceCount)} correction ${rounds}. ${chain.excerpt}`
            : assignedProviderDetail(chain, providers),
        path: null,
        kind: "chain",
      });
    }
    for (const [index, item] of report.catches.entries()) {
      tabs.push(catchTab(item, index, report, originalJobIds(knowledge)));
    }
    for (const item of report.visual) {
      tabs.push(tabFromCheck(item, "visual"));
    }
    for (const item of report.docs ?? []) {
      tabs.push(tabFromCheck(item, "docs"));
    }
  }
  if (!tabs.some((tab) => tab.id === "wiki")) {
    tabs.push({ ...WIKI_TAB });
  }
  for (const spec of specTabs(knowledge, report)) {
    if (!tabs.some((tab) => tab.id === spec.id)) {
      tabs.push(spec);
    }
  }
  return {
    verifiedCount: tabs.filter((tab) => tab.bucket === "verified").length,
    humanCount: tabs.filter((tab) => tab.bucket === "human").length,
    tabs,
    groups: verificationGroups(tabs),
  };
}

export function defaultVerificationGroupId(_board: VerificationBoard): VerificationGroupId {
  return "artifacts";
}

export function verificationSummary(input: {
  report: FactoryRunReport | undefined;
  knowledge: FactoryKnowledge | null;
}): VerificationSummary {
  const report = input.report;
  const specs = specTabs(input.knowledge, report);
  const hostItems = [...(report?.visual ?? []), ...(report?.docs ?? [])];
  const hostPassed = hostItems.filter((item) => item.status === "verified").length;
  const screenshots = (report?.visual ?? []).filter((item) =>
    isImageEvidencePath(item.path),
  ).length;
  const providers = uniqueProviders(report);
  const misses = missesFrom(report);
  const namedFindings = report?.catches ?? [];
  const correctionRounds = (report?.chains ?? []).reduce(
    (sum, chain) => sum + chain.bounceCount,
    0,
  );
  const independentPending = (report?.chains ?? []).some(
    (chain) => chain.independence === "independent" && chain.verdict === "pending",
  );
  const allHostPassed = hostItems.length > 0 && hostPassed === hostItems.length;
  let banner = "Open Agent, Specs, or Visual when you need the exact proof.";
  const look = report?.visual.find((item) => item.id === "look");
  const product = report?.chains.find((chain) => chain.label === "Integrated product");
  if (namedFindings.length > 0) {
    const first = namedFindings[0];
    const jobs = originalJobIds(input.knowledge);
    const jobBit = jobs.length > 0 ? ` (${jobs.join(", ")})` : "";
    banner = `${hostLabel(first.makerProvider)} vs ${hostLabel(first.checkerProvider)} on ${first.gate}${jobBit}: ${first.summary}`;
    if (namedFindings.length > 1) {
      banner = `${banner} · ${String(namedFindings.length - 1)} more.`;
    }
  } else if (misses.length > 0) {
    const first = misses[0];
    const jobs = originalJobIds(input.knowledge);
    const jobBit = jobs.length > 0 ? ` (${jobs.join(", ")})` : "";
    banner = `${first.makerHost} missed ${first.gate}${jobBit}: ${first.summary}`;
    if (misses.length > 1) {
      banner = `${banner} · ${String(misses.length - 1)} more on Agent.`;
    }
  } else if (look?.status === "failed") {
    banner = `${makerHostLabel(product?.makerProvider)} missed product look: ${look.detail}`;
  } else if (independentPending) {
    banner = `${String(hostPassed)}/${String(hostItems.length)} host checks passed. Independent review is still pending; human testing is optional.`;
  } else if (allHostPassed && (report?.chains ?? []).some((chain) => chain.verdict === "accept")) {
    banner = `${String(hostPassed)}/${String(hostItems.length)} host checks passed. Checkers accepted without a bounce — open Specs to confirm the original jobs.`;
  } else if (hostItems.length > 0) {
    banner = `${String(hostPassed)}/${String(hostItems.length)} host checks passed.`;
  }
  return {
    title: input.knowledge?.requirementTitle || "Verification summary",
    detail: input.knowledge?.requirementBody || "Specs and host receipts land as the Factory runs.",
    banner,
    tests: specs.length,
    hostChecks: hostItems.length,
    hostPassed,
    iterations: Math.max(1, (report?.catchCount ?? 0) + 1),
    findings: report?.catches.length ?? 0,
    correctionRounds,
    screenshots,
    providers,
    misses,
    openJobs: specs
      .filter((tab) => tab.bucket === "human")
      .map((tab) => tab.jobId)
      .filter((id): id is string => Boolean(id)),
  };
}

export function verificationHero(summary: VerificationSummary): FloorHeroMetric {
  if (summary.hostChecks > 0) {
    return {
      kicker: "Host checks",
      value: String(summary.hostPassed),
      unit: `of ${String(summary.hostChecks)}`,
      ratio: summary.hostPassed / summary.hostChecks,
      caption: summary.banner,
    };
  }
  return {
    kicker: "Specs",
    value: String(summary.tests),
    unit: summary.tests === 1 ? "criterion" : "criteria",
    ratio: 0,
    caption: summary.banner,
  };
}

export function verificationPairRows(report: FactoryRunReport | undefined): VerificationPairRow[] {
  if (!report) {
    return [];
  }
  return report.chains.map((chain) => {
    const lastCatch = [...(report.catches ?? [])]
      .reverse()
      .find((item) => item.gate === chain.label);
    const providers = verificationProviders(chain);
    const observation =
      chain.bindingEvidence === "resolved"
        ? (lastCatch?.summary ?? chain.excerpt)
        : "Execution binding pending.";
    return {
      id: chain.id,
      creator: `${chain.makerName} (${providers.makerModel}) · ${chain.label}`,
      reviewer: `${chain.checkerName} (${providers.checkerModel}) · ${reviewStationForGate(chain.label)}`,
      observation,
      fix: fixForChain(chain, lastCatch),
    };
  });
}

export function verificationFindingRows(
  report: FactoryRunReport | undefined,
): VerificationFindingRow[] {
  if (!report) {
    return [];
  }
  return report.chains.map((chain) => {
    const lastCatch = [...(report.catches ?? [])]
      .reverse()
      .find((item) => item.gate === chain.label);
    const providers = verificationProviders(chain);
    const independence =
      chain.bindingEvidence !== "resolved"
        ? ("verification pending" as const)
        : chain.independence === "independent"
          ? ("independent" as const)
          : ("same family" as const);
    let status: VerificationFindingStatus = "open";
    if (lastCatch?.outcome === "exhausted") {
      status = "exhausted";
    } else if (executionProvenAcceptance(chain)) {
      status = "resolved";
    }
    return {
      id: chain.id,
      gate: chain.label,
      creatorHost: providers.makerHost,
      reviewerHost: providers.checkerHost,
      creator: `${chain.makerName} (${providers.makerModel})`,
      reviewer: `${chain.checkerName} (${providers.checkerModel})`,
      independence,
      observation:
        chain.bindingEvidence === "resolved"
          ? (lastCatch?.summary ?? chain.excerpt)
          : "Execution binding pending.",
      status,
    };
  });
}

/**
 * The card's line: only a finding the run has observed. "Assigned, pending" is
 * the same on every station until review happens, so it stays in the station
 * detail instead of repeating on every card.
 */
export function watchCardFindingLine(
  task: { id: string; role: string },
  report: FactoryRunReport | undefined,
): string | null {
  const row = watchFindingRow(task, report);
  if (!row) return null;
  const chain = report?.chains.find((item) => item.id === row.id);
  if (chain?.bindingEvidence !== "resolved") return null;
  return watchFindingLine(task, report);
}

export function watchFindingLine(
  task: { id: string; role: string },
  report: FactoryRunReport | undefined,
): string | null {
  const row = watchFindingRow(task, report);
  if (!row) {
    return null;
  }
  const chain = report?.chains.find((item) => item.id === row.id);
  if (chain?.bindingEvidence !== "resolved") {
    const assigned = chain?.assignedPair;
    if (!assigned) {
      return PROVIDER_BINDING_PENDING;
    }
    return `${hostLabel(assigned.makerProvider)} → ${hostLabel(assigned.checkerProvider)} · ${assigned.differentClasses ? "different families assigned" : "same family assigned"} · verification pending`;
  }
  return `${row.creatorHost} → ${row.reviewerHost} · ${row.independence} · ${row.observation} (${row.status})`;
}

export function watchFindingSummary(
  task: { id: string; role: string },
  report: FactoryRunReport | undefined,
): string | null {
  const row = watchFindingRow(task, report);
  if (!row) {
    return null;
  }
  const chain = report?.chains.find((item) => item.id === row.id);
  if (chain?.bindingEvidence !== "resolved") {
    return watchFindingLine(task, report);
  }
  return `${row.creatorHost} → ${row.reviewerHost} · ${row.independence} · ${row.status}`;
}

function watchFindingRow(
  task: { id: string; role: string },
  report: FactoryRunReport | undefined,
): VerificationFindingRow | undefined {
  return verificationFindingRows(report).find((row) => rowForTask(row, task));
}

export function renderMakerCheckerFindingsMarkdown(
  rows: readonly VerificationFindingRow[],
): string {
  if (rows.length === 0) {
    return "";
  }
  const lines = [
    MAKER_CHECKER_FINDINGS_HEADING,
    "",
    ...rows.map(
      (row) =>
        `- ${row.creatorHost} → ${row.reviewerHost} · ${row.independence} · ${row.gate}: ${row.observation} (${row.status})`,
    ),
  ];
  return `${lines.join("\n")}\n`;
}

export function upsertMakerCheckerFindings(existing: string, section: string): string {
  const body = existing.replace(/\s+$/, "");
  const heading = MAKER_CHECKER_FINDINGS_HEADING;
  const start = body.indexOf(heading);
  if (start === -1) {
    if (!body) {
      return `# Verification summary\n\n${section}`;
    }
    return `${body}\n\n${section}`;
  }
  const after = start + heading.length;
  const next = body.slice(after).search(/\n## /);
  const end = next === -1 ? body.length : after + next;
  return `${body.slice(0, start)}${section}${body.slice(end).replace(/^\n+/, "")}`;
}

export function isImageEvidencePath(path: string | null | undefined): boolean {
  return Boolean(path && /\.(png|jpe?g|webp|gif)$/i.test(path.split("?")[0] ?? path));
}

export function artifactFileUri(cwd: string, relative: string): string {
  const trimmed = relative.replace(/^\.\//, "");
  const abs = trimmed.startsWith("/") ? trimmed : `${cwd.replace(/\/+$/, "")}/${trimmed}`;
  if (abs.startsWith("/")) {
    return `file://${abs}`;
  }
  return `file:///${abs}`;
}

export function verificationStats(summary: VerificationSummary): FloorStat[] {
  return [
    { id: "specs", value: String(summary.tests), label: "SPECS" },
    { id: "shots", value: String(summary.screenshots), label: "SHOTS" },
    { id: "loops", value: String(summary.correctionRounds), label: "LOOPS" },
    { id: "findings", value: String(summary.findings), label: "FINDINGS" },
  ];
}

function rowForTask(row: VerificationFindingRow, task: { id: string; role: string }): boolean {
  if (row.id === task.id) {
    return true;
  }
  return makerGateLabels(task.role).has(row.gate);
}

function makerGateLabels(role: string): Set<string> {
  if (role === "architecture") {
    return new Set(["Architecture"]);
  }
  if (role === "approach") {
    return new Set(["Approach"]);
  }
  if (role === "implementation") {
    return new Set(["Implementation"]);
  }
  if (role === "integration") {
    return new Set(["Integrated product"]);
  }
  return new Set();
}

function reviewStationForGate(label: string): string {
  if (label === "Approach") {
    return "Approach review";
  }
  if (label === "Architecture") {
    return "Architecture review";
  }
  if (label === "Integrated product") {
    return "Independent review";
  }
  if (label === "Implementation") {
    return "Independent review";
  }
  return `${label} review`;
}

function fixForChain(
  chain: FactoryRunReport["chains"][number],
  lastCatch: FactoryRunReport["catches"][number] | undefined,
): string {
  if (chain.bindingEvidence !== "resolved") {
    return "Execution binding pending";
  }
  if (chain.verdict === "failed") {
    return "Station failed";
  }
  if (chain.verdict === "canceled") {
    return "Gate canceled";
  }
  if (lastCatch?.outcome === "exhausted" || chain.verdict === "reject") {
    return "Still open — exhausted";
  }
  if (chain.verdict === "accept") {
    if (chain.bounceCount > 0) {
      return "Creator revised; checker accepted";
    }
    return "None — accepted first pass";
  }
  if (lastCatch?.outcome === "bounce") {
    return "Sent back to creator";
  }
  return "Waiting on checker";
}

function executionProvenAcceptance(chain: FactoryRunReport["chains"][number]): boolean {
  return chain.bindingEvidence === "resolved" && chain.verdict === "accept";
}

function assignedProviderDetail(
  chain: FactoryRunReport["chains"][number],
  providers: ReturnType<typeof verificationProviders>,
): string {
  if (!chain.assignedPair) {
    return `${PROVIDER_BINDING_PENDING}.`;
  }
  return `Assigned providers: ${providers.makerHost} for ${chain.makerName}; ${providers.checkerHost} for ${chain.checkerName}. Execution binding pending.`;
}

function catchTab(
  item: FactoryRunReport["catches"][number],
  index: number,
  report: FactoryRunReport,
  jobs: string[],
): VerificationTab {
  const chain = report.chains.find((gate) => gate.label === item.gate);
  const exhausted = item.outcome === "exhausted";
  const fixed = chain?.verdict === "accept";
  const jobBit = jobs.length > 0 ? ` Original jobs: ${jobs.join(", ")}.` : "";
  return {
    id: `catch:${String(index)}`,
    title: `${hostLabel(item.makerProvider)} missed ${item.gate}`,
    bucket: exhausted || !fixed ? "human" : "verified",
    status: exhausted ? "reject" : fixed ? "accept" : "pending",
    detail: `${hostLabel(item.checkerProvider)} (${item.checkerName}) sent work back to ${hostLabel(item.makerProvider)} (${item.makerName}): ${item.summary}${jobBit}`,
    path: null,
    kind: "catch",
  };
}

function originalJobIds(knowledge: Pick<FactoryKnowledge, "wiki"> | null | undefined): string[] {
  const tests = knowledge?.wiki.find((section) => section.id === "tests");
  return (tests?.blocks ?? [])
    .map((block) => block.heading.trim())
    .filter((heading) => heading.length > 0);
}

function missesFrom(report: FactoryRunReport | undefined): VerificationMiss[] {
  return (report?.catches ?? [])
    .filter((item) => {
      if (item.outcome === "exhausted") {
        return true;
      }
      const chain = report?.chains.find((entry) => entry.label === item.gate);
      return chain?.verdict !== "accept";
    })
    .map((item) => ({
      makerHost: hostLabel(item.makerProvider),
      checkerHost: hostLabel(item.checkerProvider),
      gate: item.gate,
      summary: item.summary,
      outcome: item.outcome,
    }));
}

function uniqueProviders(report: FactoryRunReport | undefined): string[] {
  const tags = new Set<string>();
  for (const chain of report?.chains ?? []) {
    const providers = verificationProviders(chain);
    if (providers.makerProvider) tags.add(providerTag(providers.makerProvider));
    if (providers.checkerProvider) tags.add(providerTag(providers.checkerProvider));
  }
  return [...tags].filter((tag) => tag !== "UNASSIGNED");
}

const PROVIDER_BINDING_PENDING = "Provider binding pending";

function verificationProviders(chain: FactoryRunReport["chains"][number]): {
  makerProvider: string | null;
  checkerProvider: string | null;
  makerHost: string;
  checkerHost: string;
  makerModel: string;
  checkerModel: string;
} {
  const pair =
    chain.bindingEvidence === "resolved"
      ? { makerProvider: chain.makerProvider, checkerProvider: chain.checkerProvider }
      : chain.assignedPair;
  if (!pair) {
    return {
      makerProvider: null,
      checkerProvider: null,
      makerHost: PROVIDER_BINDING_PENDING,
      checkerHost: PROVIDER_BINDING_PENDING,
      makerModel: PROVIDER_BINDING_PENDING,
      checkerModel: PROVIDER_BINDING_PENDING,
    };
  }
  return {
    ...pair,
    makerHost: hostLabel(pair.makerProvider),
    checkerHost: hostLabel(pair.checkerProvider),
    makerModel: modelLine(pair.makerProvider),
    checkerModel: modelLine(pair.checkerProvider),
  };
}

function providerTag(ref: string): string {
  const vendor = ref.split("/")[0]?.trim() ?? ref;
  return vendor.replaceAll("-", " ").toUpperCase();
}

export function defaultVerificationTabId(board: VerificationBoard): string | null {
  return board.tabs.find((tab) => tab.bucket === "human")?.id ?? board.tabs[0]?.id ?? null;
}

function tabFromCheck(item: VisualCheck, kind: "visual" | "docs"): VerificationTab {
  const verified = item.status === "verified";
  return {
    id: item.id,
    title: item.id === "wiki" ? "Wiki" : item.title,
    bucket: verified ? "verified" : "human",
    status: item.status,
    detail: item.detail,
    path: item.path,
    kind,
  };
}

function specTabs(
  knowledge: Pick<FactoryKnowledge, "wiki"> | null,
  report?: FactoryRunReport,
): VerificationTab[] {
  const tests = knowledge?.wiki.find((section) => section.id === "tests");
  const requirements = knowledge?.wiki.find((section) => section.id === "requirements");
  const source = tests && tests.blocks.length > 0 ? tests : requirements;
  if (!source || source.blocks.length === 0) {
    return [];
  }
  return source.blocks.map((block, index) => {
    const evidence = specEvidence(block, report);
    return {
      id: `spec:${block.path}:${String(index)}`,
      title: `Criterion ${String(index + 1).padStart(2, "0")}`,
      bucket: evidence.bucket,
      status: evidence.status,
      detail: evidence.detail,
      path: block.path,
      kind: "specs" as const,
      jobId: block.heading,
    };
  });
}

function specEvidence(
  block: { heading: string; body: string },
  report: FactoryRunReport | undefined,
): { bucket: VerificationBucket; status: VerificationTab["status"]; detail: string } {
  const base = `${block.heading}\n${block.body}`;
  const cited = (report?.catches ?? []).find((item) =>
    item.summary.toLowerCase().includes(block.heading.toLowerCase()),
  );
  // A finding the Maker fixed and the same Checker then accepted no longer holds the job open;
  // the job is judged like any other, by the acceptance that names it.
  const citedGate = cited ? report?.chains.find((chain) => chain.label === cited.gate) : undefined;
  const fixed =
    cited?.outcome === "bounce" &&
    citedGate?.verdict === "accept" &&
    citedGate.bindingEvidence === "resolved";
  if (cited && !fixed) {
    return {
      bucket: "human",
      status: cited.outcome === "exhausted" ? "reject" : "pending",
      detail: `${hostLabel(cited.makerProvider)} missed this job. ${cited.summary}\n${base}`,
    };
  }
  // Outcome-scoped receipts name exactly which jobs this Checker accepted. A
  // template's display label and additional Wiki headings are not proof of a job.
  const scopedChains =
    report?.chains.filter((chain) => chain.acceptedOutcomeIds !== undefined) ?? [];
  const checking =
    scopedChains.length > 0
      ? scopedChains.find((chain) =>
          chain.acceptedOutcomeIds?.some((id) => headingNamesOutcome(block.heading, id)),
        )
      : report?.chains.find((chain) => chain.label === "Integrated product");
  const look = report?.visual.find((item) => item.id === "look");
  if (
    !checking ||
    checking.verdict !== "accept" ||
    (scopedChains.length > 0 &&
      (checking.bindingEvidence !== "resolved" || checking.independence !== "independent"))
  ) {
    return {
      bucket: "human",
      status: "pending",
      detail: `Still open. Independent checking has not accepted this job.\n${base}`,
    };
  }
  if (!look || look.status !== "verified") {
    return {
      bucket: "human",
      status: look?.status === "failed" ? "failed" : "pending",
      detail: `Still open. ${look?.detail ?? "Product look has not been captured."}\n${base}`,
    };
  }
  return {
    bucket: "verified",
    status: "verified",
    detail: base,
  };
}

/** A test-case heading names an outcome by its id, alone or before a dash and a title. */
export function headingNamesOutcome(heading: string, outcomeId: string): boolean {
  if (heading === outcomeId) return true;
  if (!heading.startsWith(outcomeId)) return false;
  return /^\s+[—–-]\s+/.test(heading.slice(outcomeId.length));
}

function verificationGroups(tabs: VerificationTab[]): VerificationGroup[] {
  return [
    groupOf(
      "artifacts",
      "Artifacts",
      "The summary. Host checks and submitted files. Open Agent, Specs, or Visual for the proof.",
      tabs.filter((tab) => tab.kind === "docs"),
    ),
    groupOf(
      "agent",
      "Agent",
      "Independent models: maker then checker. One catches what the other missed.",
      tabs.filter((tab) => tab.kind === "chain" || tab.kind === "catch"),
    ),
    groupOf(
      "specs",
      "Specs",
      "User intent. A host pass that misses these fails the checker.",
      tabs.filter((tab) => tab.kind === "specs"),
    ),
    groupOf(
      "visual",
      "Visual",
      "Screenshots bound to this run.",
      tabs.filter((tab) => tab.kind === "visual"),
    ),
  ];
}

function groupOf(
  id: VerificationGroupId,
  title: string,
  summary: string,
  tabs: VerificationTab[],
): VerificationGroup {
  const human = tabs.filter((tab) => tab.bucket === "human").length;
  const verified = tabs.filter((tab) => tab.bucket === "verified").length;
  const count =
    tabs.length === 0 ? summary : `${String(verified)} verified · ${String(human)} for humans`;
  return { id, title, summary: count, tabs };
}
