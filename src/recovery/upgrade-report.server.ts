import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import {
  FactoryRunReportSchema,
  RUN_REPORT_RELATIVE,
  UpgradeVerificationEvidenceSchema,
  refreshHostEvidence,
  type FactoryRunReport,
  type UpgradeVerificationEvidence,
} from "../projections/run-report.shared";

export function applyUpgradeVerification(
  reportInput: FactoryRunReport,
  evidenceInput: UpgradeVerificationEvidence,
): FactoryRunReport {
  const report = FactoryRunReportSchema.parse(reportInput);
  const evidence = UpgradeVerificationEvidenceSchema.parse(evidenceInput);
  assertKnownClass(evidence.checker.independenceClass, "Checker");
  for (const author of evidence.authors) {
    assertKnownClass(author.binding.independenceClass, `Author ${author.stationId}`);
    if (author.binding.independenceClass === evidence.checker.independenceClass) {
      throw new Error("Upgrade verification is not independent of every product author.");
    }
  }
  const checkerIds = new Set(evidence.reviewedOutputs.map((output) => output.checkerStationId));
  if (checkerIds.size !== evidence.reviewedOutputs.length) {
    throw new Error("Upgrade verification contains duplicate Checker station ids.");
  }
  const authorsByStationId = new Map<string, typeof evidence.authors>();
  for (const author of evidence.authors) {
    const matches = authorsByStationId.get(author.stationId) ?? [];
    matches.push(author);
    authorsByStationId.set(author.stationId, matches);
  }
  const authorBindingByCheckerId = new Map<string, (typeof evidence.authors)[number]["binding"]>();
  for (const output of evidence.reviewedOutputs) {
    if (!report.chains.some((chain) => chain.id === output.checkerStationId)) {
      throw new Error(
        `Upgrade verification has no matching report chain for ${output.checkerStationId}.`,
      );
    }
    const authors = authorsByStationId.get(output.authorStationId) ?? [];
    if (authors.length !== 1) {
      throw new Error(
        `Upgrade verification author ${output.authorStationId} must resolve exactly one binding.`,
      );
    }
    authorBindingByCheckerId.set(output.checkerStationId, authors[0]!.binding);
  }

  const chains = report.chains.map((chain) => {
    const authorBinding = authorBindingByCheckerId.get(chain.id);
    return authorBinding
      ? {
          ...chain,
          makerProvider: authorBinding.provider,
          checkerProvider: evidence.checker.provider,
          bindingEvidence: "resolved" as const,
          independence: "independent" as const,
          verdict: "accept" as const,
          excerpt:
            "Upgrade Checker accepted the unchanged delivered artifact with independently resolved execution evidence.",
        }
      : chain;
  });
  const prior = report.verificationUpgrades ?? [];
  const verificationUpgrades = prior.some((item) => sameEvidence(item, evidence))
    ? prior
    : [...prior, evidence];
  return refreshHostEvidence(
    { ...report, chains, verificationUpgrades },
    report.visual,
    report.docs ?? [],
  );
}

export async function persistUpgradeVerificationReport(input: {
  cwd: string;
  evidence: UpgradeVerificationEvidence;
}): Promise<FactoryRunReport> {
  const target = path.join(input.cwd, RUN_REPORT_RELATIVE);
  const existing = FactoryRunReportSchema.parse(JSON.parse(await readFile(target, "utf8")));
  const next = applyUpgradeVerification(existing, input.evidence);
  const directory = path.dirname(target);
  await mkdir(directory, { recursive: true });
  const temporary = path.join(
    directory,
    `.run-report.upgrade-${randomBytes(8).toString("hex")}.tmp`,
  );
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(`${JSON.stringify(next, null, 2)}\n`, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(temporary, target);
    const directoryHandle = await open(directory, "r");
    try {
      await directoryHandle.sync();
    } finally {
      await directoryHandle.close();
    }
    return next;
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined);
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

function assertKnownClass(value: string, label: string): void {
  const normalized = value.trim();
  if (normalized.length === 0 || normalized !== value || normalized.toLowerCase() === "unknown") {
    throw new Error(`${label} has no known independence class.`);
  }
}

function sameEvidence(
  left: UpgradeVerificationEvidence,
  right: UpgradeVerificationEvidence,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
