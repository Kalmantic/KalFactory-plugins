import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  FactoryRunReportSchema,
  RUN_REPORT_RELATIVE,
  type FactoryRunReport,
  type UpgradeVerificationEvidence,
} from "../projections/run-report.shared";
import {
  applyUpgradeVerification,
  persistUpgradeVerificationReport,
} from "./upgrade-report.server";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function report(options: { markerless?: boolean } = {}): FactoryRunReport {
  return FactoryRunReportSchema.parse({
    chains: [
      {
        id: "station_checking",
        label: "Integrated product",
        makerName: "Integrator",
        makerProvider: options.markerless ? "not recorded" : "codex/gpt-5.4",
        checkerName: "Checker",
        checkerProvider: "codex/gpt-5.4",
        ...(options.markerless ? {} : { bindingEvidence: "resolved" as const }),
        independence: "single_path",
        verdict: "accept",
        bounceCount: 1,
        excerpt: "The original same-class Checker accepted.",
      },
    ],
    catches: [
      {
        gate: "Integrated product",
        checkerName: "Checker",
        checkerProvider: "codex/gpt-5.4",
        makerName: "Integrator",
        makerProvider: "codex/gpt-5.4",
        bindingEvidence: "resolved",
        summary: "A prior issue was corrected.",
        outcome: "bounce",
      },
    ],
    catchCount: 1,
    verified: ["Integrated product", "Wide and compact UI"],
    pending: [],
    notVerified: [],
    humanCounterfactual: "Prior history remains visible.",
    visual: [
      {
        id: "look",
        title: "Wide and compact UI",
        status: "verified",
        detail: "Existing host evidence.",
        path: ".openfactory/artifacts/look.png",
      },
    ],
    docs: [
      {
        id: "wiki",
        title: "Wiki",
        status: "verified",
        detail: "Existing documentation evidence.",
        path: "openwiki/overview.md",
      },
    ],
    runSteps: ["npm start"],
    deploySteps: [],
  });
}

function evidence(
  override: Partial<UpgradeVerificationEvidence> = {},
): UpgradeVerificationEvidence {
  return {
    schemaVersion: 1,
    factoryId: "factory_upgrade",
    capture: {
      stationId: "station_documentation",
      commit: "a".repeat(40),
      digest: "b".repeat(40),
    },
    reviewedOutputs: [
      {
        checkerStationId: "station_checking",
        authorStationId: "station_integration",
      },
    ],
    checker: {
      provider: "claude/opus",
      independenceClass: "anthropic-claude",
      agentId: "agent_upgrade_checker",
      generation: 1,
    },
    authors: [
      {
        stationId: "station_integration",
        binding: {
          provider: "codex/gpt-5.4",
          independenceClass: "openai-codex",
          agentId: "agent_integration",
          generation: 2,
        },
      },
    ],
    verdict: "accept",
    blocking: [],
    rawText: '{"verdict":"accept","blocking":[]}',
    ...override,
  };
}

describe("upgrade verification run report", () => {
  test("updates only the matching chain and preserves prior and host evidence", () => {
    const before = report();
    const upgraded = applyUpgradeVerification(before, evidence());

    expect(upgraded.chains[0]).toMatchObject({
      makerProvider: "codex/gpt-5.4",
      checkerProvider: "claude/opus",
      bindingEvidence: "resolved",
      independence: "independent",
      verdict: "accept",
    });
    expect(upgraded.catches).toEqual(before.catches);
    expect(upgraded.catchCount).toBe(1);
    expect(upgraded.visual).toEqual(before.visual);
    expect(upgraded.docs).toEqual(before.docs);
    expect(upgraded.runSteps).toEqual(before.runSteps);
    expect(upgraded.deploySteps).toEqual(before.deploySteps);
    expect(upgraded.verificationUpgrades).toEqual([evidence()]);
  });

  test("repairs a markerless legacy chain from the mapped actual author binding", () => {
    const upgraded = applyUpgradeVerification(report({ markerless: true }), evidence());

    expect(upgraded.chains[0]).toMatchObject({
      makerProvider: "codex/gpt-5.4",
      checkerProvider: "claude/opus",
      bindingEvidence: "resolved",
      independence: "independent",
      verdict: "accept",
    });
  });

  test("deduplicates exact evidence", () => {
    const once = applyUpgradeVerification(report(), evidence());
    const twice = applyUpgradeVerification(once, evidence());
    expect(twice.verificationUpgrades).toHaveLength(1);
  });

  test.each([
    [
      "unknown Checker class",
      evidence({ checker: { ...evidence().checker, independenceClass: "unknown" } }),
    ],
    [
      "non-canonical unknown author class",
      evidence({
        authors: [
          {
            ...evidence().authors[0]!,
            binding: { ...evidence().authors[0]!.binding, independenceClass: " unknown " },
          },
        ],
      }),
    ],
    [
      "same author class",
      evidence({ checker: { ...evidence().checker, independenceClass: "openai-codex" } }),
    ],
    [
      "missing chain",
      evidence({
        reviewedOutputs: [
          { checkerStationId: "station_missing", authorStationId: "station_integration" },
        ],
      }),
    ],
    [
      "missing author mapping",
      evidence({
        reviewedOutputs: [
          { checkerStationId: "station_checking", authorStationId: "station_missing" },
        ],
      }),
    ],
    [
      "ambiguous author mapping",
      evidence({ authors: [...evidence().authors, evidence().authors[0]!] }),
    ],
    [
      "duplicate Checker mapping",
      evidence({
        reviewedOutputs: [
          { checkerStationId: "station_checking", authorStationId: "station_integration" },
          { checkerStationId: "station_checking", authorStationId: "station_integration" },
        ],
      }),
    ],
  ])("rejects %s", (_label, invalid) => {
    expect(() => applyUpgradeVerification(report(), invalid)).toThrow();
  });

  test("persists through an exclusive synced mode-0600 atomic replacement", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-upgrade-report-"));
    directories.push(cwd);
    const target = path.join(cwd, RUN_REPORT_RELATIVE);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, `${JSON.stringify(report())}\n`);

    const persisted = await persistUpgradeVerificationReport({ cwd, evidence: evidence() });
    expect(FactoryRunReportSchema.parse(JSON.parse(await readFile(target, "utf8")))).toEqual(
      persisted,
    );
    expect((await stat(target)).mode & 0o777).toBe(0o600);
    expect((await readdir(path.dirname(target))).filter((name) => name.endsWith(".tmp"))).toEqual(
      [],
    );
  });

  test("does not overwrite the existing report when validation fails", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-upgrade-report-invalid-"));
    directories.push(cwd);
    const target = path.join(cwd, RUN_REPORT_RELATIVE);
    await mkdir(path.dirname(target), { recursive: true });
    const original = `${JSON.stringify(report(), null, 2)}\n`;
    await writeFile(target, original);

    await expect(
      persistUpgradeVerificationReport({
        cwd,
        evidence: evidence({
          reviewedOutputs: [
            { checkerStationId: "station_missing", authorStationId: "station_integration" },
          ],
        }),
      }),
    ).rejects.toThrow();
    expect(await readFile(target, "utf8")).toBe(original);
    expect((await readdir(path.dirname(target))).filter((name) => name.endsWith(".tmp"))).toEqual(
      [],
    );
  });
});
