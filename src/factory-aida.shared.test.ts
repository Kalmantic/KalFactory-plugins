import { describe, expect, test } from "vitest";
import type { PluginRepoInsightsResult } from "@openkals/plugin";
import greenfield from "./fixtures/greenfield-run.json";
import pr from "./fixtures/pr-run.json";
import {
  aidaCoverageCaveat,
  aidaCoverageLabel,
  aidaStateFromReport,
  sourceReadyForAida,
  factoryAidaCheckpoint,
} from "./factory-aida.shared";
import { FactorySnapshotSchema } from "./projections/factory-snapshot.shared";

const report: PluginRepoInsightsResult = {
  state: "ready",
  generatedAt: 1,
  coverage: {
    sessions: 2,
    scannedRepo: true,
    sources: ["Claude Code", "Codex", "Cursor"],
    caveat: "OpenCode sessions are not included.",
  },
  readiness: { score: 72, checks: [] },
  findings: [],
  error: null,
};

describe("Factory AIDA source gate", () => {
  test("milestones count workers, not Governor or polling revisions; a third completion is quiet", () => {
    const parsed = FactorySnapshotSchema.parse(pr);
    const snapshot = {
      ...parsed,
      watch: {
        ...parsed.watch,
        tasks: ["governor", "discovery", "approach", "implementation", "checking"].map(
          (role, index) => ({ ...parsed.watch.tasks[0]!, id: `task_${index}`, role }),
        ),
      },
    };
    const completed = (count: number) => ({
      ...snapshot,
      watch: {
        ...snapshot.watch,
        tasks: snapshot.watch.tasks.map((task, index) => ({
          ...task,
          status: index < count ? ("completed" as const) : ("accepted" as const),
        })),
      },
      pendingDecision: null,
      deliveryLabel: null,
    });
    const two = completed(3); // Governor + two workers
    expect(sourceReadyForAida("app", two)).toBe(true);
    expect(factoryAidaCheckpoint(completed(2))).toBeNull();
    expect(factoryAidaCheckpoint(two)?.label).toBe("2 stations completed");
    expect(factoryAidaCheckpoint(completed(4))?.token).toBe(factoryAidaCheckpoint(two)?.token);
    expect(factoryAidaCheckpoint({ ...two, revision: two.revision + 1 })).toEqual(
      factoryAidaCheckpoint(two),
    );
    expect(factoryAidaCheckpoint({ ...two, status: "archived" })).toBeNull();
  });

  test("confirmed permission or failure prompts a scan, not an idle duration or plan approval", () => {
    const snapshot = FactorySnapshotSchema.parse(pr);
    const plain = { ...snapshot, pendingDecision: null, deliveryLabel: null };
    expect(factoryAidaCheckpoint(plain)).toBeNull();
    expect(
      factoryAidaCheckpoint({
        ...plain,
        watch: {
          ...plain.watch,
          tasks: plain.watch.tasks.map((task) => ({
            ...task,
            agentActivity: "permission" as const,
          })),
        },
      })?.label,
    ).toBe("Permission checkpoint");
    expect(
      factoryAidaCheckpoint({
        ...plain,
        watch: {
          ...plain.watch,
          tasks: plain.watch.tasks.map((task) => ({ ...task, status: "failed" as const })),
        },
      })?.label,
    ).toBe("Station failure");
    expect(factoryAidaCheckpoint({ ...plain, deliveryLabel: "verified" })?.label).toBe(
      "Delivery checkpoint",
    );
  });
  test("PR scans its existing checkout; New Build waits for a persisted source checkpoint", () => {
    const prSnapshot = FactorySnapshotSchema.parse(pr);
    const newBuild = FactorySnapshotSchema.parse(greenfield);
    expect(sourceReadyForAida("pr", null)).toBe(true);
    expect(sourceReadyForAida("pr", prSnapshot)).toBe(true);
    expect(sourceReadyForAida("app", null)).toBe(false);
    expect(sourceReadyForAida("app", newBuild)).toBe(false);
    expect(
      sourceReadyForAida("app", {
        ...newBuild,
        watch: {
          ...newBuild.watch,
          tasks: newBuild.watch.tasks.map((task) =>
            task.role === "implementation" ? { ...task, status: "completed" } : task,
          ),
        },
      }),
    ).toBe(true);
  });

  test("readiness reports preserve coverage limitations and failure messages", () => {
    expect(aidaStateFromReport({ ...report, state: "pending" })).toEqual({ kind: "analyzing" });
    expect(aidaStateFromReport(report)).toEqual({ kind: "report", report });
    expect(aidaStateFromReport({ ...report, state: "error", error: "No source" })).toEqual({
      kind: "error",
      message: "No source",
    });
    expect(aidaCoverageLabel(report)).toBe("2 agent sessions + repository source");
    expect(aidaCoverageCaveat(report)).toBe("OpenCode sessions are not included.");
    expect(
      aidaCoverageLabel({
        ...report,
        coverage: { ...report.coverage!, sessions: 0, scannedRepo: false },
      }),
    ).toBe("Repository source not scanned");
  });
});
