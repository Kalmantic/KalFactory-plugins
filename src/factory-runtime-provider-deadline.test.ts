import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { openKalsApi, openKalsProviderSnapshot } from "@openkals/client";
import { expect, test } from "vitest";
import type { AgentHost } from "./execution/agent-host.shared";
import { createFactoryRuntime } from "./factory-runtime.server";
import { providerPreflightClock } from "./test-fixtures/provider-preflight-clock";
import {
  providerPreflightApi,
  type ProviderUsageSnapshot,
} from "./test-fixtures/provider-preflight-api";
import { MAINTENANCE_TEMPLATE } from "./templates/catalog.shared";
import {
  loadPendingFactoryTemplate,
  writePendingFactoryTemplate,
} from "./templates/snapshot.server";

const exec = promisify(execFile);
const ready: openKalsProviderSnapshot = {
  entries: [
    { provider: "codex", status: "ready", models: [{ id: "gpt-5.4" }] },
    { provider: "claude", status: "ready", models: [{ id: "opus" }] },
  ],
};

async function fixture(providers: Partial<openKalsApi["providers"]>) {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-runtime-provider-budget-"));
  await exec("git", ["init"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "Controlled pre-approval test\n");
  await exec("git", ["add", "README.md"], { cwd });
  await exec(
    "git",
    ["-c", "user.name=Factory", "-c", "user.email=test@factory", "commit", "-m", "fixture"],
    { cwd },
  );
  let creates = 0;
  const host: AgentHost = {
    create: async () => {
      creates += 1;
      throw new Error("No workers before approval");
    },
    list: async () => [],
    ref: () => {
      throw new Error("No worker exists before approval");
    },
  };
  const clock = providerPreflightClock();
  const runtime = createFactoryRuntime({
    host,
    openkals: providerPreflightApi({ providers }),
    skipLiveModes: true,
    enforceParallelLimit: false,
    providerPreflightClock: clock,
  });
  return {
    cwd,
    runtime,
    clock,
    creates: () => creates,
    close: async () => {
      await runtime.shutdown();
      await rm(cwd, { recursive: true, force: true });
    },
  };
}

test.each(["pull-request.v1", "software-application.v1"])(
  "cold %s with explicit planning bindings returns approval, not agents, at the deadline",
  async (packId) => {
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let finishDiscovery!: (value: openKalsProviderSnapshot) => void;
    let usageCalls = 0;
    const f = await fixture({
      snapshot: async () => ({ entries: [{ provider: "codex", status: "loading" }] }),
      waitForReady: () => {
        entered();
        return new Promise((resolve) => {
          finishDiscovery = resolve;
        });
      },
      listUsage: async () => {
        usageCalls += 1;
        return { fetchedAt: "2026-01-01T00:00:00Z", providers: [] };
      },
    });
    try {
      const operation = f.runtime.start({
        cwd: f.cwd,
        goal: "A controlled local notes change",
        packId,
        defaultMakerProvider: "codex/gpt-5.4",
        providerPool: ["codex/gpt-5.4", "claude/opus"],
      });
      await started;
      await f.clock.advance(5000);
      const snapshot = await operation;
      expect(snapshot).toMatchObject({ status: "forming", pendingDecision: { id: "accept_plan" } });
      expect(f.creates()).toBe(0);
      expect(usageCalls).toBe(0);
      const revision = snapshot.revision;
      finishDiscovery(ready);
      await f.clock.advance(0);
      expect(
        (await f.runtime.snapshot({ cwd: f.cwd, factoryId: snapshot.factoryId })).revision,
      ).toBe(revision);
      expect(f.creates()).toBe(0);
      expect(f.clock.pending()).toBe(0);
    } finally {
      await f.close();
    }
  },
);

test("unknown automatic provider rolls the pending template back and clears the start lock for ready retry", async () => {
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let isReady = false;
  const f = await fixture({
    snapshot: async () =>
      isReady ? ready : { entries: [{ provider: "codex", status: "loading" }] },
    waitForReady: () => {
      entered();
      return new Promise(() => {});
    },
    listUsage: async () => ({ fetchedAt: "2026-01-01T00:00:00Z", providers: [] }),
  });
  try {
    const pending = await writePendingFactoryTemplate(f.cwd, MAINTENANCE_TEMPLATE);
    const operation = f.runtime.start({
      cwd: f.cwd,
      goal: "A controlled repair",
      packId: "pull-request.v1",
    });
    const failure = expect(operation).rejects.toMatchObject({ code: "waiting_for_provider" });
    await started;
    await f.clock.advance(5000);
    await failure;
    expect(await loadPendingFactoryTemplate(f.cwd)).toEqual(pending);
    expect(f.creates()).toBe(0);
    isReady = true;
    const snapshot = await f.runtime.start({
      cwd: f.cwd,
      goal: "A controlled repair",
      packId: "pull-request.v1",
    });
    expect(snapshot.pendingDecision?.id).toBe("accept_plan");
    expect(await loadPendingFactoryTemplate(f.cwd)).toBeNull();
    expect(f.creates()).toBe(0);
    expect(f.clock.pending()).toBe(0);
  } finally {
    await f.close();
  }
});

test("usage deadline preserves real catalog facts and cannot dispatch from a late usage result", async () => {
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let finishUsage!: (value: ProviderUsageSnapshot) => void;
  const f = await fixture({
    snapshot: async () => ready,
    listUsage: () => {
      entered();
      return new Promise((resolve) => {
        finishUsage = resolve;
      });
    },
  });
  try {
    const operation = f.runtime.start({
      cwd: f.cwd,
      goal: "A controlled local app",
      packId: "software-application.v1",
    });
    await started;
    await f.clock.advance(5000);
    const snapshot = await operation;
    expect(snapshot).toMatchObject({ status: "forming", pendingDecision: { id: "accept_plan" } });
    expect(f.creates()).toBe(0);
    finishUsage({
      fetchedAt: "2026-01-01T00:00:00Z",
      providers: [{ providerId: "codex", displayName: "Codex", status: "unavailable" }],
    });
    await f.clock.advance(0);
    const after = await f.runtime.snapshot({ cwd: f.cwd, factoryId: snapshot.factoryId });
    expect(after.revision).toBe(snapshot.revision);
    expect(after.pendingDecision?.id).toBe("accept_plan");
    expect(f.creates()).toBe(0);
  } finally {
    await f.close();
  }
});

test("a known missing required workflow binding fails closed and restores the template", async () => {
  const f = await fixture({
    snapshot: async () => ({
      entries: [{ provider: "codex", status: "ready", models: [{ id: "gpt-5.4" }] }],
    }),
    listUsage: async () => ({ fetchedAt: "2026-01-01T00:00:00Z", providers: [] }),
  });
  try {
    const pending = await writePendingFactoryTemplate(f.cwd, {
      ...MAINTENANCE_TEMPLATE,
      defaultModelChoice: { mode: "require", binding: "claude/opus" },
    });
    await expect(
      f.runtime.start({
        cwd: f.cwd,
        goal: "Controlled required provider",
        packId: "pull-request.v1",
      }),
    ).rejects.toMatchObject({ code: "required_binding_unavailable" });
    expect(await loadPendingFactoryTemplate(f.cwd)).toEqual(pending);
    expect(f.creates()).toBe(0);
  } finally {
    await f.close();
  }
});

test("observed exhausted providers remain blocked rather than becoming unknown availability", async () => {
  const f = await fixture({
    snapshot: async () => ready,
    listUsage: async () => ({
      fetchedAt: "2026-01-01T00:00:00Z",
      // The host reports exhaustion as a usage window at zero. An unreadable
      // usage report ("unavailable") is unknown, not exhausted.
      providers: [
        {
          providerId: "codex",
          displayName: "Codex",
          status: "available",
          windows: [{ id: "session", remainingPct: 0, usedPct: 100 }],
        },
        {
          providerId: "claude",
          displayName: "Claude",
          status: "available",
          windows: [{ id: "session", remainingPct: 0, usedPct: 100 }],
        },
      ],
    }),
  });
  try {
    const pending = await writePendingFactoryTemplate(f.cwd, MAINTENANCE_TEMPLATE);
    await expect(
      f.runtime.start({
        cwd: f.cwd,
        goal: "Controlled exhausted providers",
        packId: "pull-request.v1",
      }),
    ).rejects.toMatchObject({ code: "waiting_for_provider" });
    expect(await loadPendingFactoryTemplate(f.cwd)).toEqual(pending);
    expect(f.creates()).toBe(0);
  } finally {
    await f.close();
  }
});
