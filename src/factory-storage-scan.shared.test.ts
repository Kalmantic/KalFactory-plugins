import { describe, expect, it } from "vitest";
import { FACTORY_LABEL_FACTORY_ID } from "./recovery/ledger-state.shared";
import {
  applyFactoryArchive,
  classifyFactoryStorage,
  countFactoryAgents,
  deleteFactoryFilesDecision,
  ledgerWorkspaceCount,
} from "./factory-storage-scan.shared";

const now = Date.parse("2026-09-27T00:00:00.000Z");
const old = "2026-07-01T00:00:00.000Z";
const recent = "2026-09-20T00:00:00.000Z";

function record(
  lifecycle: string,
  extra: Partial<{
    factoryId: string;
    name: string;
    ownership: "known" | "unknown";
    cwd: string | null;
    updatedAt: string | null;
  }> = {},
) {
  return {
    factoryId: extra.factoryId ?? "fac_1",
    name: extra.name ?? "Atlas",
    lifecycle,
    ownership: extra.ownership ?? "known",
    cwd: extra.cwd === undefined ? "/Users/example/Factories/atlas" : extra.cwd,
    updatedAt: extra.updatedAt === undefined ? old : extra.updatedAt,
    agentCount: 2,
    workspaceCount: 1,
    estimatedBytes: 100,
  };
}

describe("classifyFactoryStorage", () => {
  it("suggests an old delivered Factory and does not select it for deletion by itself", () => {
    const scan = classifyFactoryStorage({
      nowMs: now,
      thresholdDays: 30,
      records: [record("delivered_single_path")],
    });
    expect(scan.suggested[0]?.selected).toBe(true);
    expect(scan.suggested[0]?.selectable).toBe(true);
    expect(scan.keep).toHaveLength(0);
  });

  it("keeps a running Factory without a selection control", () => {
    const scan = classifyFactoryStorage({
      nowMs: now,
      thresholdDays: 30,
      records: [record("running", { updatedAt: old })],
    });
    expect(scan.keep[0]?.status).toBe("running");
    expect(scan.keep[0]?.selectable).toBe(false);
    expect(scan.keep[0]?.selected).toBe(false);
  });

  it("keeps damaged ownership unknown and unselected", () => {
    const scan = classifyFactoryStorage({
      nowMs: now,
      thresholdDays: 30,
      records: [record("damaged", { ownership: "unknown", cwd: null, updatedAt: old })],
    });
    expect(scan.keep[0]?.status).toBe("damaged");
    expect(scan.keep[0]?.selectable).toBe(false);
  });

  it("marks an archived ledger and leaves a failed ledger eligible only for archive", () => {
    const scan = classifyFactoryStorage({
      nowMs: now,
      thresholdDays: 30,
      records: [
        record("archived", { factoryId: "fac_arch" }),
        record("failed", { factoryId: "fac_fail" }),
      ],
    });
    const archived = scan.suggested.find((row) => row.factoryId === "fac_arch");
    const failed = scan.suggested.find((row) => row.factoryId === "fac_fail");
    expect(archived?.status).toBe("stopped");
    expect(archived?.archived).toBe(true);
    expect(failed?.archived).toBe(false);
    expect(failed?.selectable).toBe(true);
  });

  it("does not preselect a recent delivered Factory", () => {
    const scan = classifyFactoryStorage({
      nowMs: now,
      thresholdDays: 30,
      records: [record("delivered_single_path", { updatedAt: recent })],
    });
    expect(scan.suggested[0]?.selected).toBe(false);
    expect(scan.suggested[0]?.selectable).toBe(true);
  });
});

describe("storage record counts", () => {
  it("counts labeled agents and distinct ledger workspaces", () => {
    const counts = countFactoryAgents([
      { labels: { [FACTORY_LABEL_FACTORY_ID]: "fac_1" } },
      { labels: { [FACTORY_LABEL_FACTORY_ID]: "fac_1" } },
      { labels: {} },
    ]);
    expect(counts.get("fac_1")).toBe(2);
    expect(counts.has("fac_missing")).toBe(false);
    expect(
      ledgerWorkspaceCount({
        sourceWorkspaceId: "wks_source",
        executionWorkspaceId: "wks_source",
      }),
    ).toBe(1);
    expect(ledgerWorkspaceCount({ sourceWorkspaceId: null, executionWorkspaceId: null })).toBe(0);
  });
});

describe("applyFactoryArchive", () => {
  it("archives only selectable Factories and continues after one failure", async () => {
    const scan = classifyFactoryStorage({
      nowMs: now,
      thresholdDays: 30,
      records: [
        record("delivered_single_path", { factoryId: "fac_old" }),
        record("running", { factoryId: "fac_live", name: "Live" }),
      ],
    });
    const archived: string[] = [];
    const result = await applyFactoryArchive({
      factoryIds: ["fac_old", "fac_live", "fac_missing", "fac_old"],
      records: [...scan.suggested, ...scan.keep],
      archiveOne: async (factoryId) => {
        if (factoryId === "fac_old") {
          archived.push(factoryId);
          return;
        }
        throw new Error("still running");
      },
    });
    expect(archived).toEqual(["fac_old"]);
    expect(result.completed).toEqual(["fac_old"]);
    expect(result.untouched).toEqual([
      { factoryId: "fac_live", reason: "not_selectable" },
      { factoryId: "fac_missing", reason: "unknown" },
    ]);
  });

  it("reports a selectable Factory as unchanged when the archive write fails", async () => {
    const scan = classifyFactoryStorage({
      nowMs: now,
      thresholdDays: 30,
      records: [record("delivered_single_path")],
    });
    const result = await applyFactoryArchive({
      factoryIds: ["fac_1"],
      records: scan.suggested,
      archiveOne: async () => {
        throw new Error("agents still active");
      },
    });
    expect(result.completed).toEqual([]);
    expect(result.untouched).toEqual([{ factoryId: "fac_1", reason: "unchanged" }]);
  });
});

describe("deleteFactoryFilesDecision", () => {
  it("rejects deletion before archive and rejects a path escape", () => {
    expect(
      deleteFactoryFilesDecision({
        archived: false,
        cwd: "/Users/example/Factories/atlas",
        approvedRoots: ["/Users/example/Factories"],
      }).ok,
    ).toBe(false);
    const escaped = deleteFactoryFilesDecision({
      archived: true,
      cwd: "/Users/example/Factories/../etc",
      approvedRoots: ["/Users/example/Factories"],
    });
    expect(escaped).toEqual({ ok: false, reason: "outside_root" });
  });
});
