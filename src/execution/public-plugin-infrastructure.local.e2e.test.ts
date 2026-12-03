import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { resolveOpenkalsHostCheckout } from "../openkals-checkout-path";

test(
  "installs the directory plugin and exercises template RPCs through a real daemon",
  { timeout: 60_000 },
  async () => {
    const pluginRoot = await realpath(process.cwd());
    const hostRoot = resolveOpenkalsHostCheckout(pluginRoot);
    if (!hostRoot) throw new Error("missing paired openKals host checkout");
    const hostPackage = JSON.parse(await readFile(path.join(hostRoot, "package.json"), "utf8"));
    if (typeof hostPackage.version !== "string") throw new Error("host version is unavailable");

    const root = await realpath(await mkdtemp(path.join(tmpdir(), "factory-plugin-preflight-")));
    const daemonHome = path.join(root, "daemon-home");
    const ambientHome = path.join(root, "ambient-home");
    const staticDir = path.join(root, "static");
    const projects = path.join(root, "projects");
    await Promise.all([
      mkdir(daemonHome),
      mkdir(ambientHome),
      mkdir(staticDir),
      mkdir(path.join(projects, "already-exists"), { recursive: true }),
    ]);
    vi.stubEnv("OPENKALS_HOME", ambientHome);

    const [{ DaemonClient }, { createTestopenKalsDaemon }] = await Promise.all([
      import(/* @vite-ignore */ path.join(hostRoot, "packages/client/src/daemon-client.ts")),
      import(
        /* @vite-ignore */ path.join(
          hostRoot,
          "packages/server/src/server/test-utils/openkals-daemon.ts",
        )
      ),
    ]);
    let daemon: Awaited<ReturnType<typeof createTestopenKalsDaemon>> | undefined;
    let client: InstanceType<typeof DaemonClient> | undefined;
    try {
      daemon = await createTestopenKalsDaemon({
        cleanup: false,
        mcpEnabled: false,
        openkalsHomeRoot: daemonHome,
        staticDir,
        agentClients: {},
      });
      client = new DaemonClient({
        url: `ws://127.0.0.1:${daemon.port}/ws`,
        appVersion: hostPackage.version,
        clientId: `factory-plugin-preflight-${randomUUID()}`,
      });
      await client.connect();
      await client.fetchAgents({
        subscribe: { subscriptionId: `factory-plugin-preflight-${randomUUID()}` },
      });
      await client.patchDaemonConfig({ pluginsEnabled: true });
      await expect(client.installDirectoryPlugin(pluginRoot)).resolves.toMatchObject({
        id: "software-factory",
        status: "running",
      });

      const listed = await client.invokePluginRpc("software-factory", "factory.template.list", {});
      expect(listed).toMatchObject({ ok: true, templates: expect.any(Array) });
      const builtin = listed.templates.find(
        (entry: any) =>
          entry.readonly === true &&
          entry.runnable === true &&
          entry.template?.executionProfile === "app-maker-checker.v1",
      );
      expect(builtin).toBeTruthy();
      const clone = {
        ...builtin.template,
        id: "public-plugin-preflight.v1",
        revision: 0,
        name: "Public plugin preflight",
        origin: { kind: "user", basedOn: builtin.template.id },
      };
      const saved = await client.invokePluginRpc("software-factory", "factory.template.save", {
        template: clone,
      });
      expect(saved).toMatchObject({
        ok: true,
        template: { id: clone.id, revision: expect.any(Number) },
      });
      const prepared = await client.invokePluginRpc("software-factory", "factory.intake.prepare", {
        requestId: `factory-plugin-preflight-${randomUUID()}`,
        shortGoal: "Prove selected-home custom template lookup before any planner is created.",
        workflow: {
          kind: "catalog",
          templateId: saved.template.id,
          revision: saved.template.revision,
        },
        project: {
          kind: "new",
          name: "already-exists",
          parentDirectory: projects,
        },
      });
      expect({ ok: prepared.ok, code: prepared.code, message: prepared.message }).toMatchObject({
        ok: false,
        code: "target_exists",
      });
    } finally {
      await client?.close().catch(() => undefined);
      await daemon?.close();
      vi.unstubAllEnvs();
    }
  },
);
