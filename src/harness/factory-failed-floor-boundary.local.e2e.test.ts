import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { resolveOpenkalsHostCheckout } from "../openkals-checkout-path";

const roots: string[] = [];

async function hostTestTools() {
  const pluginRoot = path.resolve(import.meta.dirname, "../..");
  const hostRoot = resolveOpenkalsHostCheckout(pluginRoot);
  if (!hostRoot) throw new Error("The paired openKals host checkout was not found.");
  const [daemonClient, fakeAgentClient, testDaemon] = await Promise.all([
    import(path.join(hostRoot, "packages/server/src/server/test-utils/daemon-client.ts")),
    import(path.join(hostRoot, "packages/server/src/server/test-utils/fake-agent-client.ts")),
    import(path.join(hostRoot, "packages/server/src/server/test-utils/openkals-daemon.ts")),
  ]);
  return {
    DaemonClient: daemonClient.DaemonClient,
    createTestAgentClients: fakeAgentClient.createTestAgentClients,
    createTestopenKalsDaemon: testDaemon.createTestopenKalsDaemon,
  };
}

async function writePublicArtifact(payload: unknown) {
  const directory = process.env.FACTORY_FAILED_FLOOR_ARTIFACT_DIR?.trim();
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, "public-rpc.json"), `${JSON.stringify(payload, null, 2)}\n`);
}

function failedFloorProjection(result: unknown) {
  const snapshot = (
    result as {
      ok?: boolean;
      snapshot?: {
        status?: string;
        error?: string | null;
        pendingDecision?: {
          id?: string;
          options?: Array<{ id?: string; label?: string }>;
        } | null;
        watch?: {
          tasks?: Array<{ id?: string; status?: string; agentActivity?: string }>;
        };
      } | null;
    }
  ).snapshot;
  const discovery = snapshot?.watch?.tasks?.find((task) => task.id === "station_discovery");
  return {
    ok: (result as { ok?: boolean }).ok,
    status: snapshot?.status,
    error: snapshot?.error,
    decisionId: snapshot?.pendingDecision?.id,
    retryOption: snapshot?.pendingDecision?.options?.find((option) => option.id === "retry")?.label,
    failedDiscovery: discovery?.status,
    discoveryAgentActivity: discovery?.agentActivity,
  };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("Failed Floor public boundary", () => {
  test("projects an incomplete station contract as Retry after normal invalid provider turns", async () => {
    const { DaemonClient, createTestAgentClients, createTestopenKalsDaemon } =
      await hostTestTools();
    const providerTurns: string[] = [];
    const project = await mkdtemp(path.join(tmpdir(), "factory-failed-floor-project-"));
    roots.push(project);
    await writeFile(path.join(project, "README.md"), "# Failed Floor fixture\n");
    execFileSync("git", ["init", "-b", "main"], { cwd: project, stdio: "pipe" });
    execFileSync("git", ["config", "user.email", "factory-test@openkals.local"], {
      cwd: project,
      stdio: "pipe",
    });
    execFileSync("git", ["config", "user.name", "Factory Test"], { cwd: project, stdio: "pipe" });
    execFileSync("git", ["add", "."], { cwd: project, stdio: "pipe" });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-m", "fixture"], {
      cwd: project,
      stdio: "pipe",
    });

    const daemon = await createTestopenKalsDaemon({
      mcpEnabled: false,
      agentClients: createTestAgentClients({
        onStartTurn(prompt: unknown) {
          providerTurns.push(typeof prompt === "string" ? prompt : JSON.stringify(prompt));
        },
      }),
    });
    const client = new DaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      appVersion: "0.79.1",
    });

    try {
      await client.connect();
      await client.fetchAgents({ subscribe: { subscriptionId: "factory-failed-floor" } });
      await client.patchDaemonConfig({ pluginsEnabled: true });
      await client.installDirectoryPlugin(path.resolve(import.meta.dirname, "../.."));
      const workspace = await client.createWorkspace({
        source: { kind: "directory", path: project },
        title: "Failed Floor fixture",
      });
      expect(workspace).toMatchObject({ error: null, workspace: { id: expect.any(String) } });
      const workspaceId = workspace.workspace?.id;
      if (!workspaceId) throw new Error(workspace.error ?? "Workspace creation failed");

      const started = await client.invokePluginRpc("software-factory", "factory.start", {
        cwd: project,
        workspaceId,
        goal: "Build a focused fixture that must fail its station contract.",
        packId: "software-application.v1",
        defaultMakerProvider: "codex/gpt-5.4-mini",
        providerPool: ["codex/gpt-5.4-mini"],
      });
      expect(started).toMatchObject({ ok: true, snapshot: { status: "forming" } });
      const snapshot = (started as { snapshot: { factoryId: string; revision: number } }).snapshot;

      const accepted = await client.invokePluginRpc("software-factory", "factory.command", {
        cwd: project,
        workspaceId,
        factoryId: snapshot.factoryId,
        command: {
          id: "cmd_accept_failed_floor",
          kind: "accept_plan",
          expectedRevision: snapshot.revision,
        },
      });

      let observed: unknown = null;
      try {
        await expect
          .poll(
            async () => {
              const result = await client.invokePluginRpc("software-factory", "factory.snapshot", {
                cwd: project,
                workspaceId,
                factoryId: snapshot.factoryId,
              });
              observed = result;
              return failedFloorProjection(result);
            },
            { timeout: 20_000, interval: 100 },
          )
          .toEqual({
            ok: true,
            status: "needs_attention",
            error: expect.stringContaining("incomplete_station_contract"),
            decisionId: "station_failed",
            retryOption: "Retry",
            failedDiscovery: "failed",
            discoveryAgentActivity: "finished",
          });
        expect(
          providerTurns.filter((turn) =>
            turn.includes("Your completed discovery result is not the required contract."),
          ),
        ).toHaveLength(1);
      } finally {
        await writePublicArtifact({ workspace, started, accepted, observed, providerTurns });
      }
    } finally {
      await client.close().catch(() => undefined);
      await daemon.close();
    }
  }, 60_000);
});
