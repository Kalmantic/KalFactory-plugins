import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { openKalsProviderSnapshot, openKalsWorkspaceHandle } from "@openkals/client";
import { expect, test } from "vitest";
import type { FactoryLaunchService } from "../factory-launch.server";
import { MAINTENANCE_TEMPLATE } from "../templates/catalog.shared";
import { validateFactoryTemplateForHost } from "../templates/validate-host.server";
import { providerPreflightClock } from "../test-fixtures/provider-preflight-clock";
import {
  controlledPlannerHandle,
  providerPreflightApi,
  type ProviderUsageSnapshot,
} from "../test-fixtures/provider-preflight-api";
import type { FactoryIntakeState } from "./contracts.shared";
import type { FactoryIntakePersistence } from "./persistence.server";
import { createFactoryIntakeService, createPlannerAgent } from "./service.server";

const READY: openKalsProviderSnapshot = {
  entries: [
    { provider: "codex", status: "ready", models: [{ id: "gpt-5.4" }] },
    { provider: "claude", status: "ready", models: [{ id: "opus" }] },
  ],
};

async function fixture(initialMode: "catalog" | "usage" | "ready") {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-intake-provider-budget-"));
  const clock = providerPreflightClock();
  const records = new Map<string, FactoryIntakeState>();
  let current: FactoryIntakeState | null = null;
  const persistence: FactoryIntakePersistence = {
    load: async (_cwd, id) => records.get(id) ?? null,
    loadCurrent: async () => current,
    save: async (state) => {
      current = structuredClone(state);
      records.set(state.id, current);
    },
  };
  let mode = initialMode;
  let entered!: () => void;
  const observationStarted = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let resolveDiscovery: (value: openKalsProviderSnapshot) => void = () => {};
  let resolveUsage: (value: ProviderUsageSnapshot) => void = () => {};
  const readinessTimeouts: number[] = [];
  const validationTimeouts: Array<number | undefined> = [];
  const planners: Array<Parameters<openKalsWorkspaceHandle["agents"]["create"]>[0]> = [];
  let launches = 0;
  const launcher: FactoryLaunchService = {
    async launch() {
      launches += 1;
      return {
        ok: false,
        code: "controlled_launch_boundary",
        message: "Stopped at approved launch boundary",
        workspaceId: "wks_controlled",
        cwd,
        name: "Controlled",
        snapshot: null,
      };
    },
  };
  const host = providerPreflightApi({
    providers: {
      snapshot: async () =>
        mode === "catalog" ? { entries: [{ provider: "codex", status: "loading" }] } : READY,
      waitForReady: (options) => {
        readinessTimeouts.push(options?.timeoutMs ?? 0);
        entered();
        return new Promise((resolve) => {
          resolveDiscovery = resolve;
        });
      },
      listUsage: () => {
        if (mode !== "usage")
          return Promise.resolve({ fetchedAt: "2026-01-01T00:00:00Z", providers: [] });
        entered();
        return new Promise((resolve) => {
          resolveUsage = resolve;
        });
      },
      listModes: async () => ({ modes: [] }),
    },
    agents: { list: async () => ({ entries: [] }) },
    workspaces: {
      ref: () => ({
        id: "wks_controlled",
        directory: cwd,
        refresh: async () => ({ id: "wks_controlled", workspaceDirectory: cwd }),
        agents: {
          create: async (request) => {
            planners.push(request);
            return controlledPlannerHandle(`planner_${planners.length}`);
          },
        },
      }),
    },
  });
  const service = createFactoryIntakeService({
    launcher,
    persistence,
    providerPreflightClock: clock,
    // Maintenance is a review workflow: it runs in a Factory-owned worktree. This
    // test is about provider deadlines, so the worktree proof is a fixture.
    prepareProject: async () => ({
      cwd,
      workspaceId: "wks_controlled",
      name: "Controlled",
      ownership: {
        version: 1 as const,
        kind: "factory_owned_review_worktree" as const,
        sourceCwd: cwd,
        sourceRepoRoot: cwd,
        worktreeCwd: cwd,
        worktreeRoot: cwd,
        gitCommonDir: path.join(cwd, ".git"),
        baseCommit: "a".repeat(40),
        requestId: "controlled-planning",
      },
    }),
    verifyReviewWorkspace: async () => undefined,
    plannerStatus: async () => "idle",
    logDiag: () => {},
    templateStore: { get: async () => MAINTENANCE_TEMPLATE },
    validateTemplate: async (input) => {
      validationTimeouts.push(input.providerCatalogTimeoutMs);
      return await validateFactoryTemplateForHost(input);
    },
  });
  const input = {
    requestId: "controlled-planning",
    shortGoal: "Local preview only.",
    project: { kind: "existing" as const, cwd },
  };
  return {
    cwd,
    clock,
    service,
    input,
    host,
    observationStarted,
    readinessTimeouts,
    validationTimeouts,
    planners,
    launches: () => launches,
    current: () => current,
    setMode: (next: typeof mode) => {
      mode = next;
    },
    resolveDiscovery: (value: openKalsProviderSnapshot) => resolveDiscovery(value),
    resolveUsage: (value: ProviderUsageSnapshot) => resolveUsage(value),
    close: async () => {
      await rm(cwd, { recursive: true, force: true });
    },
  };
}

test.each(["prepare", "buildNow"] as const)(
  "public %s returns at the discovery deadline without planning or worker agents",
  async (operation) => {
    const f = await fixture("catalog");
    try {
      const pending =
        operation === "prepare"
          ? f.service.prepare(f.input, f.host)
          : f.service.buildNow(f.input, f.host);
      await f.observationStarted;
      await f.clock.advance(5000);
      const result = await pending;
      expect(result).toMatchObject({ ok: false, code: "waiting_for_provider" });
      expect(f.readinessTimeouts).toEqual([5000]);
      expect(f.planners).toHaveLength(0);
      expect(f.launches()).toBe(0);
      expect(f.current()?.approval).toBeNull();
      f.resolveDiscovery(READY);
      await f.clock.advance(0);
      expect(f.planners).toHaveLength(0);
      expect(f.launches()).toBe(0);
      expect(f.clock.pending()).toBe(0);
      if (operation === "prepare") {
        f.setMode("ready");
        const retry = await f.service.prepare(f.input, f.host);
        expect(retry).toMatchObject({ ok: true, intake: { status: "planning", approval: null } });
        expect(f.planners).toHaveLength(1);
        expect(f.launches()).toBe(0);
      }
    } finally {
      await f.close();
    }
  },
);

test("public planning retains ready models after usage expiry and creates only the PM", async () => {
  const f = await fixture("usage");
  try {
    const pending = f.service.prepare(f.input, f.host);
    await f.observationStarted;
    await f.clock.advance(5000);
    const result = await pending;
    expect(result).toMatchObject({ ok: true, intake: { status: "planning", approval: null } });
    expect(f.planners).toHaveLength(1);
    expect(f.planners[0]!.labels).toEqual({ "openkals.factory.intake-id": result.intake!.id });
    expect(f.launches()).toBe(0);
    f.resolveUsage({
      fetchedAt: "2026-01-01T00:00:00Z",
      providers: [{ providerId: "codex", displayName: "Codex", status: "unavailable" }],
    });
    await f.clock.advance(0);
    expect(f.planners).toHaveLength(1);
    expect(f.launches()).toBe(0);
  } finally {
    await f.close();
  }
});

test("public workflow validation receives the interactive budget, while default planner recovery retains legacy readiness", async () => {
  const f = await fixture("ready");
  try {
    const prepared = await f.service.prepare(
      {
        ...f.input,
        workflow: {
          kind: "catalog",
          templateId: MAINTENANCE_TEMPLATE.id,
          revision: MAINTENANCE_TEMPLATE.revision,
        },
      },
      f.host,
    );
    expect(prepared.ok).toBe(true);
    expect(f.validationTimeouts).toEqual([5000]);
    const state = prepared.intake!;
    const defaultTimeouts: number[] = [];
    const unavailable = providerPreflightApi({
      workspaces: f.host.workspaces,
      providers: {
        snapshot: async () => ({ entries: [{ provider: "codex", status: "loading" }] }),
        waitForReady: async (options) => {
          defaultTimeouts.push(options?.timeoutMs ?? 0);
          throw new Error("Controlled legacy wait");
        },
      },
    });
    await expect(
      createPlannerAgent({ ...state, plannerAgentId: null }, unavailable),
    ).rejects.toMatchObject({ code: "waiting_for_provider" });
    expect(defaultTimeouts).toEqual([30000]);
  } finally {
    await f.close();
  }
});

test("approved launch recheck bounds usage without approving or launching from a late read", async () => {
  const f = await fixture("ready");
  try {
    const prepared = await f.service.prepare(
      {
        ...f.input,
        workflow: {
          kind: "catalog",
          templateId: MAINTENANCE_TEMPLATE.id,
          revision: MAINTENANCE_TEMPLATE.revision,
        },
      },
      f.host,
    );
    const state = prepared.intake!;
    if (state.schemaVersion !== 2) throw new Error("Expected requirements intake");
    const brief =
      "# Factory brief\n\n## Outcome\n\nLocal preview only.\n\n## Open questions\n\nNone.\n\n## Acceptance criteria\n\nLocal preview only.";
    const recommendation = {
      schemaVersion: 1,
      status: "ready",
      openQuestions: [],
      rationale: "A bounded local change.",
      makers: [{ id: "change", name: "Change", responsibility: "Make the bounded change." }],
      checkers: [{ id: "check", name: "Check", responsibility: "Verify independently." }],
      intent: {
        revision: 1,
        originalGoal: "Local preview only.",
        outcomes: [
          {
            id: "local_preview",
            statement: "Local preview only.",
            observableEvidence: "Local preview only.",
          },
        ],
      },
    };
    await writeFile(path.join(f.cwd, state.briefPath), brief);
    await writeFile(path.join(f.cwd, state.recommendationPath), JSON.stringify(recommendation));
    const reviewed = await f.service.review(f.cwd, state.id, f.host);
    expect(reviewed.ok, reviewed.message ?? "review failed").toBe(true);
    if (reviewed.intake?.schemaVersion !== 2 || !reviewed.intake.review)
      throw new Error("Expected review");
    const review = reviewed.intake.review;
    f.setMode("usage");
    const pending = f.service.approve(
      {
        schemaVersion: 2,
        cwd: f.cwd,
        intakeId: state.id,
        expectedRevision: reviewed.intake.revision,
        briefDigest: review.briefDigest,
        recommendationDigest: review.recommendationDigest,
        templateDigest: review.templateDigest,
      },
      f.host,
    );
    await f.observationStarted;
    await f.clock.advance(5000);
    const result = await pending;
    expect(result).toMatchObject({ ok: false, code: "controlled_launch_boundary" });
    expect(f.validationTimeouts).toEqual([5000, 5000]);
    expect(f.launches()).toBe(1);
    expect(f.planners).toHaveLength(1);
    f.resolveUsage({ fetchedAt: "2026-01-01T00:00:00Z", providers: [] });
    await f.clock.advance(0);
    expect(f.launches()).toBe(1);
  } finally {
    await f.close();
  }
});
