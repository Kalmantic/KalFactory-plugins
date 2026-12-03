import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { VISIBLE_FACTORY_DOCS } from "../factory-wiki-path.shared";
import type { IntentContractV1 } from "../execution/station-contracts.shared";
import type { FactoryRunReport } from "../projections/run-report.shared";
import {
  renderMakerCheckerFindingsMarkdown,
  verificationFindingRows,
  upsertMakerCheckerFindings,
} from "../projections/verification-board.shared";

export async function materializeVisibleFactoryDocs(input: {
  cwd: string;
  goal: string;
  intent?: IntentContractV1 | null;
  report?:
    | Pick<FactoryRunReport, "verified" | "pending" | "runSteps">
    | (Pick<FactoryRunReport, "verified" | "pending" | "runSteps"> &
        Partial<Pick<FactoryRunReport, "chains" | "catches">>)
    | null;
}): Promise<void> {
  await mkdir(path.join(input.cwd, "docs"), { recursive: true });
  const docs = await lstat(path.join(input.cwd, "docs"));
  if (docs.isSymbolicLink() || !docs.isDirectory())
    throw new Error("Factory documents require a regular docs directory.");
  const goal = input.intent?.originalGoal.trim() || input.goal.trim();
  await writeIfMissing(input.cwd, VISIBLE_FACTORY_DOCS.brief, briefMarkdown(goal));
  await writeIfMissing(
    input.cwd,
    VISIBLE_FACTORY_DOCS.requirements,
    requirementsMarkdown(input.intent),
  );
  await writeIfMissing(input.cwd, VISIBLE_FACTORY_DOCS.design, designMarkdown());
  await writeIfMissing(input.cwd, VISIBLE_FACTORY_DOCS.plan, planMarkdown(goal));
  await writeIfMissing(input.cwd, VISIBLE_FACTORY_DOCS.tests, testCasesMarkdown(input.intent));
  await writeIfMissing(
    input.cwd,
    VISIBLE_FACTORY_DOCS.verification,
    verificationMarkdown(input.report),
  );
  await writeIfMissing(input.cwd, VISIBLE_FACTORY_DOCS.handoff, handoffMarkdown(input.report));
  await upsertMakerCheckerFindingsDoc(input.cwd, input.report);
}

async function upsertMakerCheckerFindingsDoc(
  cwd: string,
  report:
    | Pick<FactoryRunReport, "verified" | "pending" | "runSteps">
    | (Pick<FactoryRunReport, "verified" | "pending" | "runSteps"> &
        Partial<Pick<FactoryRunReport, "chains" | "catches">>)
    | null
    | undefined,
): Promise<void> {
  if (!report || !("chains" in report) || !report.chains) {
    return;
  }
  const rows = verificationFindingRows({
    ...report,
    chains: report.chains,
    catches: report.catches ?? [],
  } as FactoryRunReport);
  if (rows.length === 0) {
    return;
  }
  const section = renderMakerCheckerFindingsMarkdown(rows);
  const target = path.join(cwd, VISIBLE_FACTORY_DOCS.verification);
  let existing = "";
  try {
    existing = await readFile(target, "utf8");
  } catch {
    existing = verificationMarkdown(report);
  }
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, upsertMakerCheckerFindings(existing, section));
}

async function writeIfMissing(cwd: string, relative: string, body: string): Promise<void> {
  const target = path.join(cwd, relative);
  await mkdir(path.dirname(target), { recursive: true });
  try {
    // Create-only writes preserve approved Game Plans and author documents under races.
    await writeFile(target, body, { flag: "wx" });
  } catch (error) {
    if (typeof error !== "object" || !error || !("code" in error) || error.code !== "EEXIST")
      throw error;
  }
}

function briefMarkdown(goal: string): string {
  return `# Brief\n\n${goal || "Build the approved app."}\n`;
}

function requirementsMarkdown(intent?: IntentContractV1 | null): string {
  const outcomes = intent?.outcomes ?? [];
  if (outcomes.length === 0) {
    return "# Requirements\n\nDeliver the reviewed Factory brief as a working app.\n";
  }
  const rows = outcomes.map(
    (outcome) =>
      `- **${outcome.id}**: ${outcome.statement}\n  Evidence: ${outcome.observableEvidence}`,
  );
  return `# Requirements\n\n${rows.join("\n")}\n`;
}

function designMarkdown(): string {
  return `# Recipe\n\nRecord the approved user problem and journey, then connect layout, hierarchy, typography, feedback, recovery, accessibility, and visual direction to that context. Separate supplied evidence, design tradeoffs, and assumptions.\n`;
}

function planMarkdown(goal: string): string {
  return `# Project plan\n\n1. Implement ${goal || "the reviewed app"}.\n2. Cover the primary journey with tests and host browser checks.\n3. Leave human-readable notes in \`docs/\`.\n`;
}

function testCasesMarkdown(intent?: IntentContractV1 | null): string {
  const outcomes = intent?.outcomes ?? [];
  if (outcomes.length === 0) {
    return `# Test cases\n\n## working_app\n\n- Given the app is running\n- When a stranger opens the primary page\n- Then they can finish the reviewed job\n`;
  }
  const cases = outcomes.map(
    (outcome) =>
      `## ${outcome.id}\n\n- Given the reviewed app is running\n- When a stranger tries this job\n- Then ${outcome.observableEvidence}\n`,
  );
  return `# Test cases\n\n${cases.join("\n")}`;
}

function verificationMarkdown(
  report?: Pick<FactoryRunReport, "verified" | "pending"> | null,
): string {
  const verified = report?.verified ?? [];
  const pending = report?.pending ?? [];
  const passed =
    verified.length > 0
      ? verified.map((item) => `- ${item}`).join("\n")
      : "- Host browser and tests for the primary page.";
  const open = pending.length > 0 ? pending.map((item) => `- ${item}`).join("\n") : "- None.";
  return `# Verification summary\n\n## Passed\n\n${passed}\n\n## Open\n\n${open}\n`;
}

function handoffMarkdown(report?: Pick<FactoryRunReport, "runSteps"> | null): string {
  const steps =
    report?.runSteps && report.runSteps.length > 0
      ? report.runSteps.map((step) => `- \`${step}\``).join("\n")
      : "- `npm start`\n- `npm test`";
  return `# Handoff\n\nRun the captured app from this folder:\n\n${steps}\n`;
}
