import { describe, expect, test, vi } from "vitest";

vi.mock("@openkals/plugin/server", () => ({
  defineRpc: <T>(contract: T): T => contract,
}));

import {
  factoryBuilderGetRpc,
  factoryCommandRpc,
  factorySavedRunsQuarantineRpc,
  factorySavedRunsRestoreRpc,
  factoryPreflightRpc,
  factoryPreviewStopRpc,
  factoryRunRpc,
  factorySeatsRpc,
  factoryStartRpc,
} from "./factory-rpc.shared";

describe("Factory workspace ownership RPC inputs", () => {
  test("accepts the selected workspace when starting a Factory", () => {
    expect(
      factoryStartRpc.input.safeParse({
        cwd: "/tmp/project",
        workspaceId: "wks_selected",
        goal: "Build a timer",
        packId: "app-maker-checker.v1",
      }).success,
    ).toBe(true);
    expect(
      factoryCommandRpc.input.safeParse({
        cwd: "/tmp/project",
        workspaceId: "wks_selected",
        factoryId: "factory_aaaaaaaaaaaa",
        command: {
          id: "cmd_recover_1",
          expectedRevision: 1,
          kind: "recover",
        },
      }).success,
    ).toBe(true);
    expect(
      factoryCommandRpc.input.safeParse({
        cwd: "/tmp/project",
        workspaceId: "wks_selected",
        factoryId: "factory_aaaaaaaaaaaa",
        command: {
          id: "cmd_pause_1",
          expectedRevision: 1,
          kind: "pause",
        },
      }).success,
    ).toBe(true);
    expect(
      factoryCommandRpc.input.safeParse({
        cwd: "/tmp/project",
        workspaceId: "wks_selected",
        factoryId: "factory_aaaaaaaaaaaa",
        command: {
          id: "cmd_resume_1",
          expectedRevision: 1,
          kind: "resume",
        },
      }).success,
    ).toBe(true);
  });

  test("keeps a missing workspace id readable for legacy starts and commands", () => {
    expect(
      factoryStartRpc.input.safeParse({
        cwd: "/tmp/project",
        goal: "Build a timer",
        packId: "app-maker-checker.v1",
      }).success,
    ).toBe(true);
    expect(
      factoryCommandRpc.input.safeParse({
        cwd: "/tmp/project",
        factoryId: "factory_aaaaaaaaaaaa",
        command: {
          id: "cmd_archive_1",
          expectedRevision: 1,
          kind: "archive",
        },
      }).success,
    ).toBe(true);
  });

  test("accepts workspace scope on every existing-Factory read and mutation", () => {
    const input = {
      cwd: "/tmp/project",
      workspaceId: "wks_selected",
      factoryId: "factory_aaaaaaaaaaaa",
    };
    expect(factoryBuilderGetRpc.input.safeParse(input).success).toBe(true);
    expect(factorySeatsRpc.input.safeParse(input).success).toBe(true);
    expect(factoryRunRpc.input.safeParse(input).success).toBe(true);
    expect(factoryPreviewStopRpc.input.safeParse(input).success).toBe(true);
    expect(
      factoryPreflightRpc.output.safeParse({
        ok: true,
        code: null,
        message: null,
        snapshot: null,
        health: "valid",
        factoryIds: ["factory_aaaaaaaaaaaa", "factory_cccccccccccc"],
        cleanupCandidateIds: ["factory_cccccccccccc"],
        primaryFactoryId: "factory_aaaaaaaaaaaa",
        savedRuns: [
          {
            factoryId: "factory_aaaaaaaaaaaa",
            status: "running",
            goal: "Build a timer",
            revision: 2,
            createdAt: "2026-09-17T14:00:00.000Z",
            chronology: "recorded",
          },
          {
            factoryId: "factory_cccccccccccc",
            status: "archived",
            goal: "Earlier timer",
            revision: 9,
            createdAt: null,
            chronology: "legacy_unknown",
          },
        ],
        quarantinedRuns: [
          {
            schemaVersion: 1,
            factoryId: "factory_dddddddddddd",
            quarantineId: "quarantine_00000000-0000-4000-8000-000000000001",
            reason: "saved_run_cleanup",
            quarantinedAt: "2026-09-17T13:00:00.000Z",
            workspaceId: "wks_selected",
            revision: 3,
            status: "archived",
            goal: "Preserved timer",
          },
        ],
        damagedFactories: [
          {
            factoryId: "factory_bbbbbbbbbbbb",
            health: "corrupt",
            ownership: "unknown",
          },
        ],
        resume: "exact",
      }).success,
    ).toBe(true);
  });

  test("saved-run cleanup requires an explicit workspace and returns recovery receipts", () => {
    const input = {
      cwd: "/tmp/project",
      workspaceId: "wks_selected",
      runs: [{ factoryId: "factory_aaaaaaaaaaaa", expectedRevision: 4 }],
    };
    expect(factorySavedRunsQuarantineRpc.input.safeParse(input).success).toBe(true);
    expect(
      factorySavedRunsQuarantineRpc.input.safeParse({
        cwd: input.cwd,
        runs: input.runs,
      }).success,
    ).toBe(false);
    expect(
      factorySavedRunsQuarantineRpc.output.safeParse({
        ok: true,
        code: null,
        message: null,
        receipts: [
          {
            schemaVersion: 1,
            factoryId: "factory_aaaaaaaaaaaa",
            quarantineId: "quarantine_00000000-0000-4000-8000-000000000000",
            reason: "saved_run_cleanup",
            quarantinedAt: "2026-09-17T14:30:00.000Z",
            workspaceId: "wks_selected",
            revision: 4,
            status: "archived",
            goal: "Earlier timer",
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      factorySavedRunsRestoreRpc.input.safeParse({
        cwd: input.cwd,
        workspaceId: input.workspaceId,
        quarantineId: "quarantine_00000000-0000-4000-8000-000000000000",
        expectedRevision: 4,
      }).success,
    ).toBe(true);
  });

  test("requires an exact workspace scope to stop only its owned preview", () => {
    expect(
      factoryPreviewStopRpc.input.safeParse({
        cwd: "/tmp/project",
        factoryId: "factory_aaaaaaaaaaaa",
      }).success,
    ).toBe(false);
  });
});
