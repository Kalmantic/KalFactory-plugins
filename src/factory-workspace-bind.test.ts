import { describe, expect, test } from "vitest";
import {
  createFactoryBindLogger,
  createIntervalGate,
  EXECUTION_WORKSPACE_DIRECTORY_GONE_MESSAGE,
  EXECUTION_WORKSPACE_GONE_MESSAGE,
  EXECUTION_WORKSPACE_LOOKUP_FAILED_CODE,
  EXECUTION_WORKSPACE_LOOKUP_FAILED_MESSAGE,
  FACTORY_BIND_LOG_PREFIX,
  floorPollErrorCopy,
  floorPollFailureUsage,
  formatFactoryBindLog,
  hideHostWorkspaceListMiss,
  keepFloorOverlayOnWorkspacePollError,
} from "./factory-workspace-bind.shared";

describe("Floor workspace-list poll", () => {
  test("keeps a live overlay on a host-list miss", () => {
    expect(
      keepFloorOverlayOnWorkspacePollError({
        message: EXECUTION_WORKSPACE_GONE_MESSAGE,
        hasLiveSnapshot: true,
      }),
    ).toBe(true);
    expect(
      keepFloorOverlayOnWorkspacePollError({
        code: EXECUTION_WORKSPACE_LOOKUP_FAILED_CODE,
        message: EXECUTION_WORKSPACE_LOOKUP_FAILED_MESSAGE,
        hasLiveSnapshot: true,
      }),
    ).toBe(true);
  });

  test("still surfaces a deleted project folder", () => {
    expect(
      keepFloorOverlayOnWorkspacePollError({
        message: EXECUTION_WORKSPACE_DIRECTORY_GONE_MESSAGE,
        hasLiveSnapshot: true,
      }),
    ).toBe(false);
  });

  test("does not hide a list miss on an empty start Floor", () => {
    expect(
      keepFloorOverlayOnWorkspacePollError({
        message: EXECUTION_WORKSPACE_GONE_MESSAGE,
        hasLiveSnapshot: false,
      }),
    ).toBe(false);
  });

  test("strips list-miss copy from Floor error even when the poll already kept the overlay", () => {
    expect(hideHostWorkspaceListMiss(EXECUTION_WORKSPACE_GONE_MESSAGE)).toBeNull();
    expect(hideHostWorkspaceListMiss(EXECUTION_WORKSPACE_LOOKUP_FAILED_MESSAGE)).toBeNull();
    expect(hideHostWorkspaceListMiss(EXECUTION_WORKSPACE_DIRECTORY_GONE_MESSAGE)).toBe(
      EXECUTION_WORKSPACE_DIRECTORY_GONE_MESSAGE,
    );
  });

  test("listed_path_gone bind records stay lookup_skipped so cwd-alive Floors are not soft-miss blocked", () => {
    const line = formatFactoryBindLog({
      kind: "lookup_skipped",
      cause: "listed_path_gone",
      op: "start",
      workspaceId: "wks_selected",
      factoryId: "factory_1",
      cwdName: "FashionShop",
      requireListedHost: true,
      listed: true,
    });
    const record = JSON.parse(line.slice(FACTORY_BIND_LOG_PREFIX.length + 1)) as {
      kind: string;
      cause: string;
    };
    expect(record.kind).toBe("lookup_skipped");
    expect(record.cause).toBe("listed_path_gone");
    expect(hideHostWorkspaceListMiss(EXECUTION_WORKSPACE_LOOKUP_FAILED_MESSAGE)).toBeNull();
    expect(hideHostWorkspaceListMiss(EXECUTION_WORKSPACE_DIRECTORY_GONE_MESSAGE)).toBe(
      EXECUTION_WORKSPACE_DIRECTORY_GONE_MESSAGE,
    );
  });
});

describe("factory.bind log", () => {
  test("writes JSON without a project path", () => {
    const line = formatFactoryBindLog({
      kind: "lookup_skipped",
      cause: "refresh_miss",
      op: "snapshot",
      workspaceId: "wks_selected",
      factoryId: "factory_1",
      cwdName: "CoffeeLeela",
      requireListedHost: false,
      listed: false,
    });
    expect(line.startsWith(`${FACTORY_BIND_LOG_PREFIX} `)).toBe(true);
    const record = JSON.parse(line.slice(FACTORY_BIND_LOG_PREFIX.length + 1)) as {
      cwdName: string;
      kind: string;
    };
    expect(record.kind).toBe("lookup_skipped");
    expect(record.cwdName).toBe("CoffeeLeela");
    expect(line).not.toContain("/Users/");
    expect(line).not.toContain("CoffeeLeela/");
  });

  test("rate-limits repeats and reports the suppressed count", () => {
    const lines: string[] = [];
    let now = 1_000;
    const logger = createFactoryBindLogger({
      write: (line) => lines.push(line),
      now: () => now,
      minIntervalMs: 30_000,
    });
    const record = {
      kind: "lookup_skipped" as const,
      cause: "refresh_miss" as const,
      op: "snapshot",
      workspaceId: "wks_selected",
      factoryId: "factory_1",
      cwdName: "CoffeeLeela",
      requireListedHost: false,
      listed: false,
    };
    expect(logger.record(record)).toEqual({ wrote: true, suppressed: 0 });
    expect(logger.record(record)).toEqual({ wrote: false, suppressed: 1 });
    now = 20_000;
    expect(logger.record(record)).toEqual({ wrote: false, suppressed: 2 });
    now = 32_000;
    expect(logger.record(record)).toEqual({ wrote: true, suppressed: 2 });
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('"suppressed":2');
  });
});

describe("Floor poll usage", () => {
  test("keeps overlay as a listed operation.failed event without paths", () => {
    expect(
      floorPollFailureUsage({
        keptOverlay: true,
        code: EXECUTION_WORKSPACE_LOOKUP_FAILED_CODE,
        message: EXECUTION_WORKSPACE_LOOKUP_FAILED_MESSAGE,
      }),
    ).toEqual({
      name: "operation.failed",
      properties: {
        surface: "floor",
        component: "factory.floor.poll",
        error_code: EXECUTION_WORKSPACE_LOOKUP_FAILED_CODE,
        recovery_action: "keep_overlay",
      },
    });
  });

  test("maps a banner to show_banner", () => {
    expect(
      floorPollFailureUsage({
        keptOverlay: false,
        message: EXECUTION_WORKSPACE_DIRECTORY_GONE_MESSAGE,
      }),
    ).toEqual({
      name: "operation.failed",
      properties: {
        surface: "floor",
        component: "factory.floor.poll",
        error_code: "workspace_poll",
        recovery_action: "show_banner",
      },
    });
  });

  test("does not emit the same poll outcome every second", () => {
    const gate = createIntervalGate(30_000);
    expect(gate.shouldPass("a", 1_000)).toBe(true);
    expect(gate.shouldPass("a", 2_000)).toBe(false);
    expect(gate.shouldPass("b", 2_000)).toBe(true);
    expect(gate.shouldPass("a", 32_000)).toBe(true);
  });
});

describe("what the Floor says when its refresh fails", () => {
  test("a dropped connection reads as the host not answering, not as client error text", () => {
    for (const raw of [
      "Transport not connected (status: disconnected)",
      "Transport not connected",
      "factory.snapshot timed out after 30000 ms",
      "connect ECONNREFUSED 127.0.0.1:6767",
    ]) {
      expect(floorPollErrorCopy(raw)).toBe("The host is not answering. Trying again.");
    }
  });

  test("any other failure keeps the Factory's own words", () => {
    expect(floorPollErrorCopy("Saved Factory progress does not match.")).toBe(
      "Saved Factory progress does not match.",
    );
  });
});
