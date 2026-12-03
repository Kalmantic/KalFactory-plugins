import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { openKalsApi } from "@openkals/client";
import { expect, test } from "vitest";
import type { AgentHost } from "./execution/agent-host.shared";
import { createFactoryRuntime } from "./factory-runtime.server";
import { providerPreflightClock } from "./test-fixtures/provider-preflight-clock";
import { providerPreflightApi } from "./test-fixtures/provider-preflight-api";

const exec = promisify(execFile);

async function fixture(providers: Partial<openKalsApi["providers"]>) {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-runtime-signed-out-"));
  await exec("git", ["init"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "Controlled sign-in test\n");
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

interface ControlledSnapshot {
  entries: Array<{
    provider: string;
    status: "ready" | "loading" | "unavailable" | "error";
    enabled: boolean;
    authStatus?: "authenticated" | "unauthenticated" | "unknown";
    models: Array<{ id: string }>;
  }>;
}

function snapshotWithAuth(authStatus: "authenticated" | "unauthenticated"): ControlledSnapshot {
  return {
    entries: [
      {
        provider: "claude",
        status: "ready",
        enabled: true,
        authStatus,
        models: [{ id: "claude-opus-5" }],
      },
      {
        provider: "codex",
        status: "ready",
        enabled: true,
        authStatus,
        models: [{ id: "gpt-6-astra" }],
      },
    ],
  };
}

test("a provider the host reports as signed out stops the run before any worker exists", async () => {
  const f = await fixture({
    snapshot: async () => snapshotWithAuth("unauthenticated"),
    listUsage: async () => ({ fetchedAt: "2026-01-01T00:00:00Z", providers: [] }),
  });
  try {
    await expect(
      f.runtime.start({
        cwd: f.cwd,
        goal: "A controlled local notes change",
        packId: "pull-request.v1",
        defaultMakerProvider: "claude/claude-opus-5",
        providerPool: ["claude/claude-opus-5", "codex/gpt-6-astra"],
      }),
    ).rejects.toThrow(/not signed in/i);
    expect(f.creates()).toBe(0);
  } finally {
    await f.close();
  }
});

test("signed-in providers start the run normally", async () => {
  const f = await fixture({
    snapshot: async () => snapshotWithAuth("authenticated"),
    listUsage: async () => ({ fetchedAt: "2026-01-01T00:00:00Z", providers: [] }),
  });
  try {
    const snapshot = await f.runtime.start({
      cwd: f.cwd,
      goal: "A controlled local notes change",
      packId: "pull-request.v1",
      defaultMakerProvider: "claude/claude-opus-5",
      providerPool: ["claude/claude-opus-5", "codex/gpt-6-astra"],
    });
    expect(snapshot.status).toBe("forming");
    expect(snapshot.pendingDecision?.id).toBe("accept_plan");
    expect(f.creates()).toBe(0);
  } finally {
    await f.close();
  }
});
