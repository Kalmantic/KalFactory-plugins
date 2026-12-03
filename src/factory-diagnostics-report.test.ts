import { describe, expect, it } from "vitest";
import { sanitizeFactoryLogText } from "./factory-diagnostics-package.shared";
import {
  buildDiagnosticsReport,
  daemonVersionFromLog,
  projectPlanningDiagnostics,
  providerErrorClass,
  summarizeProviderFailures,
} from "./factory-diagnostics-report.shared";

const snapshotFailure = (provider: string, message: string, cwd: string, time: number) =>
  JSON.stringify({
    level: 40,
    time,
    daemonVersion: "2.2.2",
    module: "provider-snapshot-manager",
    provider,
    cwd,
    err: { message, stack: `Error: ${message}\n    at /Applications/secret/path.js:1:1` },
    msg: "Failed to refresh provider snapshot",
  });

describe("the shareable diagnostics report", () => {
  it("reduces a provider error to its kind, never its text", () => {
    expect(providerErrorClass("spawn pi ENOENT")).toBe("could not start (ENOENT)");
    expect(providerErrorClass("Invalid params")).toBe("rejected the request (Invalid params)");
    expect(providerErrorClass('401: {"code":"1000","message":"身份验证失败"}')).toBe(
      "sign-in failed (401)",
    );
    expect(providerErrorClass("You have hit your usage limit")).toBe("usage limit (429)");
    expect(providerErrorClass("some token sk-abc123 leaked here")).toBe("other error");
  });

  it("groups provider failures and counts the ones in folders that are gone", () => {
    const lines = [
      snapshotFailure("pi", "spawn pi ENOENT", "/gone/a", 1_000),
      snapshotFailure("pi", "spawn pi ENOENT", "/gone/b", 2_000),
      snapshotFailure("factory-goose", "Invalid params", "/here", 3_000),
      JSON.stringify({ level: 30, provider: "pi", err: { message: "spawn pi ENOENT" } }),
      "not json",
    ];
    const summary = summarizeProviderFailures(lines, (cwd) => cwd === "/here");
    expect(summary).toEqual([
      {
        provider: "pi",
        error: "could not start (ENOENT)",
        count: 2,
        lastAt: new Date(2_000).toISOString(),
        inMissingFolder: 2,
      },
      {
        provider: "factory-goose",
        error: "rejected the request (Invalid params)",
        count: 1,
        lastAt: new Date(3_000).toISOString(),
        inMissingFolder: 0,
      },
    ]);
    expect(JSON.stringify(summary)).not.toContain("/gone");
    expect(daemonVersionFromLog(lines)).toBe("2.2.2");
  });

  it("keeps planning state to names and codes", () => {
    const planning = projectPlanningDiagnostics({
      status: "planning",
      plannerAgentId: "agent_1",
      shortGoal: "Build my secret product",
      preferredPlannerProvider: "pi/zai-coding-cn/glm-5.3-flash",
      project: { kind: "existing", cwd: "/Users/k/secret" },
      plannerSwitches: [
        {
          from: "pi/zai-coding-cn/glm-5.3-flash",
          to: "pi/minimax/MiniMax-M3.1-Flash",
          at: "2026-11-08T12:00:00.000Z",
        },
      ],
      buildNow: { phase: "failed", code: "intake_build_now_planner_failed", message: "free text" },
    });
    expect(planning).toMatchObject({
      status: "planning",
      projectKind: "existing",
      plannerRunning: true,
      preferredPlannerProvider: "pi/zai-coding-cn/glm-5.3-flash",
      buildNow: { phase: "failed", code: "intake_build_now_planner_failed" },
    });
    expect(JSON.stringify(planning)).not.toMatch(/secret|free text/);
  });

  it("keeps the new Factory events with their safe fields only", () => {
    const text = sanitizeFactoryLogText(
      [
        `factory.diag ${JSON.stringify({ event: "station_provider_switched", op: "automatic_provider_recovery", stationId: "station_discovery", fromProvider: "pi/zai/glm-5.2", toProvider: "factory-goose/glm-5.3-flash", cwdName: "my-secret-app" })}`,
        `factory.diag ${JSON.stringify({ event: "station_waiting_for_provider", op: "automatic_provider_recovery", reason: "no_eligible_model", count: 0, toProvider: "/Users/k/evil path" })}`,
      ].join("\n"),
    );
    expect(text).toContain('"event":"station_provider_switched"');
    expect(text).toContain('"toProvider":"factory-goose/glm-5.3-flash"');
    expect(text).toContain('"reason":"no_eligible_model"');
    expect(text).not.toMatch(/my-secret-app|evil path/);
  });

  it("says what happened first and what it does not contain last", () => {
    const report = buildDiagnosticsReport({
      kind: "planning",
      collectedAt: "2026-11-08T12:00:00.000Z",
      cwdName: "starwars-fan",
      environment: {
        pluginVersion: "2.2.2",
        daemonVersion: "2.2.2",
        platform: "darwin",
        arch: "arm64",
        node: "22.14.0",
      },
      status: "planning",
      failedStations: [],
      attention: [],
      planning: projectPlanningDiagnostics({
        plannerSwitches: [{ from: "pi/zai/glm-5.3-flash", to: "pi/minimax/MiniMax-M3.1-Flash" }],
      }),
      providers: [
        {
          provider: "pi",
          error: "sign-in failed (401)",
          count: 3,
          lastAt: null,
          inMissingFolder: 0,
        },
      ],
      events: [],
      hints: [],
    });
    expect(report.indexOf("## What happened")).toBeLessThan(report.indexOf("## Versions"));
    expect(report).toContain(
      "The planner moved from `pi/zai/glm-5.3-flash` to `pi/minimax/MiniMax-M3.1-Flash`.",
    );
    expect(report).toContain("**pi** sign-in failed (401), 3×.");
    expect(report).toContain("It does not hold your code, prompts");
  });
});
