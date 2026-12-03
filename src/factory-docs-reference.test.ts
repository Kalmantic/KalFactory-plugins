import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { resolveOpenkalsHostCheckout } from "./openkals-checkout-path";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hostRoot = resolveOpenkalsHostCheckout(pluginRoot);

/**
 * The design docs point at the code they describe. A reference that no longer
 * resolves is a design that has drifted from the product, and this test is what
 * catches it.
 */
const DESIGN_DOCS = [
  "docs/throughput.md",
  "docs/dynamic-team.md",
  "docs/proposal-surface.md",
  "docs/architecture.md",
  "docs/working-with-factory.md",
] as const;

/**
 * A reference is a `path` or a `path:line` inside backticks. The path is
 * plugin-relative (`src/`, `docs/`), host-relative (`openKals/`) or prefixed
 * with the sibling repository name.
 */
const LINE_REFERENCE =
  /`([A-Za-z0-9_./-]+\.(?:ts|tsx|mts|js|mjs|json|md|ya?ml)):(\d+)(?:-(\d+))?`/g;

/**
 * A pointer with no line number. Only repo-rooted paths are checked; a path
 * like `openwiki/requirements.md` points inside the user's project, not here.
 */
const BARE_REFERENCE = /`((?:src|docs|openKals)\/[A-Za-z0-9_./-]+)`/g;

/**
 * Pages a Factory station writes inside the user's project. They are not
 * repository documents, so the checker does not resolve them here.
 */
const PROJECT_ARTIFACTS = new Set(["docs/verification.md", "docs/handoff.md"]);

/** An identifier in backticks, used as the claim a reference makes. */
const IDENTIFIER = /`([A-Za-z_][A-Za-z0-9_]*)`/g;

function resolveReference(reference: string): string | null {
  if (reference.startsWith("Software-Factory-Plugins/")) {
    return path.join(pluginRoot, reference.slice("Software-Factory-Plugins/".length));
  }
  if (reference.startsWith("openKals/")) {
    return hostRoot ? path.join(hostRoot, reference.slice("openKals/".length)) : null;
  }
  if (reference.startsWith("packages/")) {
    return hostRoot ? path.join(hostRoot, reference) : null;
  }
  if (reference.startsWith("src/") || reference.startsWith("docs/")) {
    return path.join(pluginRoot, reference);
  }
  return null;
}

/**
 * The claim a reference makes is the identifier named in the prose right before
 * it. `reviewedProviderSelection` (`src/intake/service.server.ts:3248`) claims
 * that line 3029 names that function.
 */
function claimedIdentifier(textBefore: string): string | null {
  const cut = Math.max(
    textBefore.lastIndexOf(". "),
    textBefore.lastIndexOf("\n"),
    textBefore.lastIndexOf("|"),
    textBefore.lastIndexOf(";"),
  );
  const segment = textBefore.slice(cut + 1);
  const identifiers = [...segment.matchAll(IDENTIFIER)]
    .map((match) => match[1])
    .filter((value) => !/[./]/.test(value) && value.length > 2);
  return identifiers.length ? identifiers[identifiers.length - 1] : null;
}

function mentionsIdentifier(cited: string, identifier: string): boolean {
  const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`).test(cited);
}

interface Landmark {
  reference: string;
  contains: string;
}

/**
 * The claims the design rests on. Each one names the code that has to keep
 * saying what the doc says it says.
 */
const LANDMARKS: Landmark[] = [
  { reference: "src/factory-recover.shared.ts:43", contains: "diagnoseFloorRecover" },
  { reference: "src/factory-recover.shared.ts:5", contains: "FloorRecoverAction" },
  { reference: "src/harness/failure-class.shared.ts:39", contains: "classifyProviderFailure" },
  { reference: "src/harness/failover.server.ts:22", contains: "nextBinding" },
  { reference: "src/harness/factory-pool.shared.ts:208", contains: "rebaseFactoryPoolToLive" },
  { reference: "src/harness/factory-pool.shared.ts:24", contains: "selectLiveMaker" },
  { reference: "src/intake/start-readiness.shared.ts:1", contains: "startProviderRecheck" },
  { reference: "src/intake/service.server.ts:3248", contains: "reviewedProviderSelection" },
  { reference: "src/intake/service.server.ts:257", contains: "intake_pr_workflow_required" },
  { reference: "src/intake/service.server.ts:1755", contains: "design system" },
  { reference: "src/intake/service.server.ts:3026", contains: "expected" },
  { reference: "src/templates/providers.server.ts:51", contains: "signedOutProviders" },
  {
    reference: "src/intake/team-recommendation.shared.ts:46",
    contains: "FactoryReadyTeamRecommendationV1Schema",
  },
  {
    reference: "src/intake/team-compiler.shared.ts:20",
    contains: "materializeRecommendedTeamTemplate",
  },
  { reference: "src/intake/template-choice.shared.ts:15", contains: "compatibleIntakeTemplates" },
  { reference: "src/intake/template-choice.shared.ts:10", contains: "intakeTemplateTarget" },
  { reference: "src/formation/form-team.shared.ts:113", contains: "formTeam" },
  { reference: "src/ports.shared.ts:196", contains: "ResolvedStationBinding" },
  { reference: "src/ports.shared.ts:205", contains: "StationRunResult" },
  { reference: "src/ports.shared.ts:270", contains: "StationExecutor" },
  { reference: "src/execution/openkals-station.server.ts:1363", contains: "incomplete_handoff" },
  { reference: "src/engine/native-engine.server.ts:102", contains: "NativeCheckpoint" },
  { reference: "src/factory-runtime.server.ts:2984", contains: "expectedProviderSelection" },
  { reference: "src/projections/project-floor.shared.ts:133", contains: "GOVERNOR_TASK_ID" },
  { reference: "src/governor/adaptive-governor.server.ts:30", contains: "proposeInitialPlan" },
  { reference: "src/governor/governor-agent.server.ts:23", contains: "emitGovernorPlan" },
  {
    reference: "src/factory-diagnostics-package.shared.ts:150",
    contains: "buildFactoryDiagnosticsEntries",
  },
  {
    reference: "src/factory-diagnostics-package.shared.ts:192",
    contains: "buildFactoryDiagnosticsFailureSummary",
  },
  { reference: "src/factory-diagnostics-package.shared.ts:1004", contains: "zipStoreEntries" },
  { reference: "src/factory-prepare.server.ts:77", contains: "prepareFactoryWorkspace" },
  { reference: "src/factory-prepare.server.ts:119", contains: "prepareRequirementPrWorkspace" },
  { reference: "src/intake/contracts.shared.ts:319", contains: "goal" },
  { reference: "src/intake/service.server.ts:2543", contains: "initialBriefText" },
  { reference: "src/recovery/ledger-state.shared.ts:50", contains: "goal" },
  {
    reference: "src/intake/contracts.shared.ts:479",
    contains: "factory.intake.provider_readiness",
  },
  { reference: "src/intake/contracts.shared.ts:493", contains: "factory.intake.provider_pool" },
  { reference: "src/intake/contracts.shared.ts:515", contains: "factory.intake.station.edit" },
  { reference: "src/intake/contracts.shared.ts:567", contains: "factory.intake.template.select" },
  {
    reference: "src/intake/contracts.shared.ts:584",
    contains: "factory.intake.execution_strategy.select",
  },
  { reference: "src/factory-rpc.shared.ts:394", contains: "factory.template.save" },
  { reference: "src/templates/catalog.shared.ts:299", contains: "PULL_REQUEST_SHAPED_TEMPLATE" },
  { reference: "src/templates/catalog.shared.ts:511", contains: "APP_MAKER_CHECKER_TEMPLATE" },
  { reference: "src/templates/role-prompts.shared.ts:27", contains: "applyRolePromptsToTemplate" },
  { reference: "src/station-identity.shared.ts:47", contains: "stationIdentityWithLayers" },
  { reference: "src/projections/watch-squads.shared.ts:352", contains: "displayNameForStation" },
];

function readLines(file: string): string[] {
  return readFileSync(file, "utf8").split("\n");
}

describe("design doc references", () => {
  for (const doc of DESIGN_DOCS) {
    test(`${doc} only cites code that exists`, () => {
      const file = path.join(pluginRoot, doc);
      expect(existsSync(file)).toBe(true);
      const source = readFileSync(file, "utf8");
      const problems: string[] = [];

      for (const match of source.matchAll(LINE_REFERENCE)) {
        const raw = match[0];
        const reference = match[1];
        const start = Number(match[2]);
        const end = Number(match[3] ?? match[2]);
        const resolved = resolveReference(reference);
        if (!resolved) {
          if (reference.startsWith("packages/") && !hostRoot) {
            continue;
          }
          problems.push(`${doc} cites ${raw} — unresolved path`);
          continue;
        }
        if (!existsSync(resolved)) {
          problems.push(`${doc} cites ${raw} — no such file`);
          continue;
        }
        const lines = readLines(resolved);
        if (start < 1 || end > lines.length) {
          problems.push(`${doc} cites ${raw} — line out of range`);
          continue;
        }
        const cited = lines.slice(start - 1, end).join("\n");
        if (!cited.trim()) {
          problems.push(`${doc} cites ${raw} — points at a blank line`);
          continue;
        }
        const claimed = claimedIdentifier(source.slice(0, match.index));
        if (claimed && !mentionsIdentifier(cited, claimed)) {
          problems.push(`${doc} cites ${raw} for "${claimed}" — that line does not name it`);
        }
      }

      expect(problems).toEqual([]);
    });

    test(`${doc} only points at paths that exist`, () => {
      const file = path.join(pluginRoot, doc);
      const source = readFileSync(file, "utf8");
      const problems: string[] = [];

      for (const match of source.matchAll(BARE_REFERENCE)) {
        const reference = match[1];
        if (PROJECT_ARTIFACTS.has(reference)) {
          continue;
        }
        const resolved = resolveReference(reference);
        if (!resolved) {
          if (reference.startsWith("openKals/") && !hostRoot) {
            continue;
          }
          problems.push(`${doc} points at ${reference} — unresolved path`);
          continue;
        }
        if (!existsSync(resolved)) {
          problems.push(`${doc} points at ${reference} — no such file`);
        }
      }

      expect(problems).toEqual([]);
    });
  }

  test("every landmark still names the code the design rests on", () => {
    const problems: string[] = [];

    for (const landmark of LANDMARKS) {
      const [reference, line] = landmark.reference.split(":");
      const resolved = resolveReference(reference);
      if (!resolved || !existsSync(resolved)) {
        problems.push(`${landmark.reference} — no such file`);
        continue;
      }
      const lines = readLines(resolved);
      const index = Number(line) - 1;
      if (index < 0 || index >= lines.length) {
        problems.push(`${landmark.reference} — line out of range`);
        continue;
      }
      if (!lines[index].includes(landmark.contains)) {
        problems.push(
          `${landmark.reference} no longer names "${landmark.contains}" — it reads "${lines[index].trim()}"`,
        );
      }
    }

    expect(problems).toEqual([]);
  });
});
