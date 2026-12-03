import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import type { openKalsApi } from "@openkals/client";
import { softwarePrPreset } from "../assemblies/presets.shared";
import { createEngineContext, createNativeWorkflowEngine } from "../engine/native-engine.server";
import {
  loadNativeCheckpoint,
  persistNativeCheckpointDurablySync,
} from "../engine/native-checkpoint-io.server";
import {
  loadProviderCapabilities,
  withBindingCapabilities,
} from "../harness/provider-capabilities.server";
import { createProviderHealthTracker } from "../harness/provider-health.server";
import { resolveOpenkalsHostCheckout } from "../openkals-checkout-path";
import { createOpenKalsAgentHost } from "./openkals-agent-host.server";
import { createOpenKalsStationExecutor } from "./openkals-station.server";
import { createBoundStationExecutor } from "./bound-executor.server";
import { createGitArtifactStore } from "./git-artifact.server";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import { intentContractDigest } from "./approved-intent.server";

let isolatedRoot: string | undefined;
let safeToRemoveRoot = true;
afterEach(async () => {
  vi.unstubAllEnvs();
  if (isolatedRoot && safeToRemoveRoot) {
    await rm(isolatedRoot, { recursive: true, force: true });
  } else if (isolatedRoot) {
    console.error(`Preserved test state for manual process cleanup: ${isolatedRoot}`);
  }
  isolatedRoot = undefined;
  safeToRemoveRoot = true;
});

// Opt-in: requires a host checkout and installed Pi. Inference is served only by the local synthetic server.
test.skipIf(process.env.OPENKALS_PARALLEL_PR_E2E !== "1")(
  "two PR factories overlap in one repo and complete maker/checker handoffs via real Pi/daemon",
  async () => {
    const pluginRoot = process.cwd(),
      hostRoot = resolveOpenkalsHostCheckout(pluginRoot);
    if (!hostRoot) throw Error("missing host source");
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "factory-parallel-pr-")));
    isolatedRoot = root;
    const home = path.join(root, "home"),
      temp = path.join(root, "tmp");
    await Promise.all([mkdir(home), mkdir(temp)]);
    // The host and Pi start subprocesses. Do not inherit real provider credentials,
    // custom commands, user configuration, proxy settings, or session locations.
    const allowedEnv = new Set([
      "PATH",
      "SYSTEMROOT",
      "WINDIR",
      "NODE_ENV",
      "VITEST",
      "VITEST_WORKER_ID",
      "VITEST_POOL_ID",
    ]);
    for (const key of Object.keys(process.env)) {
      if (!allowedEnv.has(key)) vi.stubEnv(key, undefined);
    }
    for (const [key, value] of Object.entries({
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: path.join(home, "config"),
      XDG_CACHE_HOME: path.join(home, "cache"),
      XDG_DATA_HOME: path.join(home, "data"),
      XDG_STATE_HOME: path.join(home, "state"),
      TMPDIR: temp,
      TMP: temp,
      TEMP: temp,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
    }))
      vi.stubEnv(key, value);
    const [
      { createopenKalsApi },
      { DaemonClient },
      { createTestopenKalsDaemon },
      { PiRpcAgentClient },
      { default: pino },
      { AGENT_PROVIDER_DEFINITIONS },
    ] = await Promise.all([
      import(/* @vite-ignore */ path.join(hostRoot, "packages/client/src/index.ts")),
      import(/* @vite-ignore */ path.join(hostRoot, "packages/client/src/daemon-client.ts")),
      import(
        /* @vite-ignore */ path.join(
          hostRoot,
          "packages/server/src/server/test-utils/openkals-daemon.ts",
        )
      ),
      import(
        /* @vite-ignore */ path.join(
          hostRoot,
          "packages/server/src/server/agent/providers/pi/agent.ts",
        )
      ),
      import(/* @vite-ignore */ path.join(hostRoot, "node_modules/pino/pino.js")),
      import(/* @vite-ignore */ path.join(hostRoot, "packages/protocol/src/provider-manifest.ts")),
    ]);
    const repo = path.join(root, "repo"),
      staticDir = path.join(root, "static"),
      agentDir = path.join(root, "pi-agent");
    await Promise.all([mkdir(repo), mkdir(staticDir), mkdir(agentDir)]);
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
    git(repo, "init", "-q");
    const plan = "# Project plan\n\n## Checklist\n\n- [ ] Build slice artifact (app + tests/)\n";
    await writeFile(path.join(repo, "README.md"), "Synthetic test repository\n");
    // Model the planning station's committed handoff before starting at implementation.
    await mkdir(path.join(repo, "docs"));
    await writeFile(path.join(repo, "docs", "plan.md"), plan);
    git(repo, "add", "README.md", "docs/plan.md");
    git(
      repo,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "initial",
    );
    await writeFile(path.join(repo, "source-only.txt"), "Untracked user work\n");
    const pr1 = path.join(root, "pr101"),
      pr2 = path.join(root, "pr102");
    git(repo, "worktree", "add", "-qb", "pr-101", pr1);
    git(repo, "worktree", "add", "-qb", "pr-102", pr2);
    const firstSeen = new Set<string>(),
      histories: string[] = [],
      toolChecks: { which: string; content: string }[] = [],
      activeAtBarrier: string[] = [];
    let release!: () => void;
    let barrierReleasedByBoth = false,
      barrierTimedOut = false;
    const barrier = new Promise<void>((r) => (release = r));
    let releaseTimeout: ReturnType<typeof setTimeout> | undefined;
    const server = createServer((req, res) => {
      let data = "";
      req.setEncoding("utf8");
      req.on("data", (c) => (data += c));
      req.on("end", async () => {
        if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
          res.writeHead(404).end();
          return;
        }
        let body: any;
        try {
          body = JSON.parse(data);
        } catch {
          res.writeHead(400).end();
          return;
        }
        const messages = body.messages || [],
          all = JSON.stringify(messages),
          which = all.includes("PR101_MARKER")
            ? "101"
            : all.includes("PR102_MARKER")
              ? "102"
              : "unknown";
        const checker = all.includes("CHECKER_MARKER");
        const out = messages
          .filter((m: any) => m.role === "tool")
          .map((m: any) => JSON.stringify(m.content));
        histories.push(`${which}:${checker ? "checker" : "maker"}:${out.length}`);
        if (which === "unknown") {
          await writeFile(path.join(root, "unknown-request.json"), JSON.stringify(body));
          res.writeHead(500).end();
          return;
        }
        if (!checker && !firstSeen.has(which)) {
          firstSeen.add(which);
          activeAtBarrier.push(which);
          if (firstSeen.size === 2) {
            barrierReleasedByBoth = true;
            if (releaseTimeout) clearTimeout(releaseTimeout);
            release();
          } else {
            releaseTimeout = setTimeout(() => {
              barrierTimedOut = true;
              release();
            }, 25000);
            await barrier;
          }
        }
        const calls = messages
          .flatMap((m: any) => (Array.isArray(m.tool_calls) ? m.tool_calls : []))
          .map((x: any) => x.function?.name);
        let call: any = null;
        if (!calls.includes("get_goal")) call = { name: "get_goal", arguments: "{}" };
        else if (!checker && !calls.includes("write"))
          call = {
            name: "write",
            arguments: JSON.stringify({ path: "artifact.txt", content: `artifact PR${which}\n` }),
          };
        else if (checker && !calls.includes("read"))
          call = { name: "read", arguments: JSON.stringify({ path: "artifact.txt" }) };
        if (checker && calls.includes("read"))
          toolChecks.push({ which, content: out.at(-1) || "" });
        const base = {
          id: "parallel-test",
          object: "chat.completion.chunk",
          created: 1,
          model: body.model,
        };
        res.writeHead(200, { "content-type": "text/event-stream" });
        const parts = call
          ? [
              {
                delta: {
                  role: "assistant",
                  tool_calls: [
                    { index: 0, id: `call-${histories.length}`, type: "function", function: call },
                  ],
                },
                finish_reason: null,
              },
              { delta: {}, finish_reason: "tool_calls" },
            ]
          : [
              {
                delta: {
                  role: "assistant",
                  content: checker ? '{"verdict":"accept","blocking":[]}' : '{"ok":true}',
                },
                finish_reason: null,
              },
              { delta: {}, finish_reason: "stop" },
            ];
        for (const p of parts)
          res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, ...p }] })}\n\n`);
        res.end("data: [DONE]\n\n");
      });
    });
    let daemon: any, driver: any, wire: any, hostServer: any;
    const hostsSeen: string[] = [];
    let runError: unknown;
    const cleanupErrors: unknown[] = [];
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const port = (server.address() as any).port;
      const models = Object.fromEntries(
        ["minimax", "zai"].map((provider) => [
          provider,
          {
            baseUrl: `http://127.0.0.1:${port}/v1`,
            api: "openai-completions",
            apiKey: "synthetic",
            models: [{ id: "parallel-model", contextWindow: 32000, maxTokens: 4096 }],
          },
        ]),
      );
      await writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: models }));
      // If startup fails without returning a handle, retain state for inspection.
      safeToRemoveRoot = false;
      daemon = await createTestopenKalsDaemon({
        mcpEnabled: true,
        cleanup: false,
        openkalsHomeRoot: path.join(root, "host"),
        staticDir,
        // A partial agentClients map does not disable built-in discovery.
        providerOverrides: Object.fromEntries(
          AGENT_PROVIDER_DEFINITIONS.filter((provider: { id: string }) => provider.id !== "pi").map(
            (provider: { id: string }) => [provider.id, { enabled: false }],
          ),
        ),
        onTestWebSocketServerReady: (v: any) => (hostServer = v),
        agentClients: {
          pi: new PiRpcAgentClient({
            logger: pino({ level: "silent" }),
            runtimeSettings: {
              env: {
                PI_CODING_AGENT_DIR: agentDir,
                PI_OFFLINE: "1",
                MINIMAX_API_KEY: "synthetic",
                ZAI_API_KEY: "synthetic",
              },
            },
          }),
        },
      });
      wire = new WebSocketServer({ host: "127.0.0.1", port: 0 });
      await once(wire, "listening");
      wire.on(
        "connection",
        (socket: any) => void hostServer.attachPluginSocket("software-factory", socket),
      );
      driver = new DaemonClient({
        url: `ws://127.0.0.1:${wire.address().port}`,
        clientId: "plugin:software-factory",
        appVersion: "1.3.13",
        reconnect: { enabled: false },
        webSocketFactory: (url: string, options: any) =>
          new WebSocket(url, options?.protocols, { headers: options?.headers }),
      });
      await driver.connect();
      const base = createOpenKalsAgentHost(createopenKalsApi(driver) as openKalsApi),
        host = {
          ...base,
          async create(input: any) {
            hostsSeen.push(input.provider);
            return base.create(input);
          },
        };
      const maker = "pi/minimax/parallel-model" as const,
        checker = "pi/zai/parallel-model" as const,
        classes = { [maker]: "minimax", [checker]: "zai-glm" };
      const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
      const intent = {
        revision: 1,
        originalGoal: "Implement an isolated synthetic change",
        outcomes: [
          {
            id: "artifact",
            statement: "Create an artifact",
            observableEvidence: "Checker reads the artifact",
          },
        ],
      };
      async function startFactory(id: string, cwd: string, mark: string) {
        const stateDir = path.join(root, id);
        await mkdir(stateDir);
        const inner = createOpenKalsStationExecutor({
          host,
          capabilities: withBindingCapabilities(loadProviderCapabilities(), classes),
          health: createProviderHealthTracker({ cooldownMs: 60000 }),
          pool: [maker, checker],
          factoryId: id,
          cwd,
          maxProviderAttempts: 1,
        });
        const artifacts = await createGitArtifactStore({ repoRoot: cwd });
        const bound = createBoundStationExecutor({
          inner,
          artifacts,
          pack: pack.pack,
          packRoot: pack.root,
          factoryId: id,
          repoRoot: cwd,
          approvedIntent: {
            schemaVersion: 1,
            factoryId: id,
            digest: intentContractDigest(intent),
            intent,
          },
          knowledge: {
            async generate() {
              return { revision: "1" };
            },
            async list() {
              return [];
            },
            async read() {
              return { body: "" };
            },
          },
        });
        const engine = createNativeWorkflowEngine({
          persistManagedPiCheckpoint(c: any) {
            persistNativeCheckpointDurablySync(stateDir, c);
          },
        });
        const assembly = softwarePrPreset({
          packDigest: pack.digest,
          defaultMakerProvider: maker,
          documentationProvider: maker,
          providerPool: [maker, checker],
          resolvedProviderClasses: classes,
          governorModeId: "read",
          makerModeId: "write",
          checkerModeId: "verify",
        });
        const resultEvents: any[] = [];
        const executor = {
          ...bound,
          async run(req: any, sig: AbortSignal) {
            const value = await bound.run(req, sig);
            resultEvents.push({
              station: req.stationId,
              exit: value.exitStatus,
              binding: value.binding,
              raw: value.rawText,
              managedPiFailure: value.managedPiFailure,
            });
            return value;
          },
        };
        const run = await engine.start(
          {
            factoryId: id,
            assembly,
            cwd,
            goal: `${mark}: create an artifact and have an independent checker read it.`,
            plan: {
              revision: 1,
              resolvedAssurance: "independent",
              stations: [
                {
                  stationId: "station_implementation",
                  role: "implementation",
                  sourceRole: "implementation",
                  skillId: "implementation",
                  provider: maker,
                  independenceClass: "minimax",
                  providerPin: "required",
                  authority: "write",
                  parallelizable: false,
                  reviewsOutput: null,
                  instructions: `${mark} MAKER_MARKER`,
                },
                {
                  stationId: "station_checking",
                  role: "checking",
                  sourceRole: "checking",
                  skillId: "product-checker",
                  provider: checker,
                  independenceClass: "zai-glm",
                  providerPin: "required",
                  authority: "verify",
                  parallelizable: false,
                  reviewsOutput: "implementation",
                  instructions: `${mark} CHECKER_MARKER`,
                },
              ],
            },
          },
          createEngineContext(executor, { artifacts }),
        );
        return { run, done: run.done, events: resultEvents, stateDir, bound };
      }
      const [a, b] = await Promise.all([
        startFactory("factory_parallelpr101", pr1, "PR101_MARKER"),
        startFactory("factory_parallelpr102", pr2, "PR102_MARKER"),
      ]);
      const [ar, br] = await Promise.all([a.done, b.done]);
      expect(firstSeen.size, JSON.stringify({ histories, activeAtBarrier })).toBe(2);
      expect(barrierReleasedByBoth).toBe(true);
      expect(barrierTimedOut).toBe(false);
      expect(ar.managedPiFailure, JSON.stringify({ events: a.events, histories })).toBeUndefined();
      expect(br.managedPiFailure, JSON.stringify({ events: b.events, histories })).toBeUndefined();
      expect(
        a.run.snapshot().tasks.every((x: any) => x.status === "completed"),
        JSON.stringify(a.events),
      ).toBe(true);
      expect(
        b.run.snapshot().tasks.every((x: any) => x.status === "completed"),
        JSON.stringify(b.events),
      ).toBe(true);
      expect(a.events.map((x) => x.binding)).toEqual([maker, checker]);
      expect(b.events.map((x) => x.binding)).toEqual([maker, checker]);
      expect(toolChecks.find((x) => x.which === "101")?.content).toContain("artifact PR101");
      expect(toolChecks.find((x) => x.which === "102")?.content).toContain("artifact PR102");
      expect(hostsSeen.sort()).toEqual([maker, maker, checker, checker].sort());
      const ca = a.bound.lastCapture(),
        cb = b.bound.lastCapture();
      expect(ca?.commit).toBeTruthy();
      expect(cb?.commit).toBeTruthy();
      expect(git(pr1, "show", `${ca!.commit}:artifact.txt`)).toBe("artifact PR101");
      expect(git(pr2, "show", `${cb!.commit}:artifact.txt`)).toBe("artifact PR102");
      expect(await readFile(path.join(repo, "README.md"), "utf8")).toBe(
        "Synthetic test repository\n",
      );
      expect(await readFile(path.join(repo, "source-only.txt"), "utf8")).toBe(
        "Untracked user work\n",
      );
      expect(await readFile(path.join(repo, "docs", "plan.md"), "utf8")).toBe(plan);
      expect(git(repo, "status", "--porcelain")).toBe("?? source-only.txt");
      await expect(stat(path.join(repo, ".git", "openkals", "quarantine"))).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(git(pr1, "rev-parse", "--git-common-dir")).toBe(
        git(pr2, "rev-parse", "--git-common-dir"),
      );
      for (const stateDir of [a.stateDir, b.stateDir]) {
        const attempts = (await loadNativeCheckpoint(stateDir))?.managedPiAttempts;
        expect(attempts?.map((attempt) => [attempt.stationId, attempt.phase])).toEqual([
          ["station_implementation", "completed"],
          ["station_checking", "completed"],
        ]);
      }
      // Built-in discovery must not launch other provider CLIs in this test.
      for (const relative of [
        ".claude",
        ".codex",
        ".copilot",
        ".gemini",
        "config/opencode",
        "data/opencode",
        "state/goose",
      ]) {
        await expect(stat(path.join(home, relative))).rejects.toMatchObject({ code: "ENOENT" });
      }
    } catch (error) {
      runError = error;
    } finally {
      if (releaseTimeout) clearTimeout(releaseTimeout);
      release();
      const close = async (step: () => Promise<void>) => {
        try {
          await step();
        } catch (error) {
          cleanupErrors.push(error);
        }
      };
      if (driver) await close(() => driver.close());
      if (wire) {
        for (const socket of wire.clients) socket.terminate();
        await close(
          () =>
            new Promise<void>((resolve, reject) =>
              wire.close((error: Error | undefined) => (error ? reject(error) : resolve())),
            ),
        );
      }
      if (daemon) {
        // The daemon's stop() logs and suppresses individual closeAgent errors.
        // Close this isolated daemon's agents explicitly so a failed Pi close
        // preserves the test state and fails the test instead of looking clean.
        daemon.daemon.agentManager.prepareForShutdown();
        for (const agent of daemon.daemon.agentManager.listAgents()) {
          await close(() => daemon.daemon.agentManager.closeAgent(agent.id));
        }
        // The test helper's close() suppresses daemon.stop() errors. Use the
        // real stop contract so cleanup failure cannot be reported as success.
        await close(async () => {
          await daemon.daemon.stop();
          safeToRemoveRoot = true;
        });
      }
      if (server.listening) {
        server.closeAllConnections();
        await close(
          () =>
            new Promise<void>((resolve, reject) =>
              server.close((error) => (error ? reject(error) : resolve())),
            ),
        );
      }
      if (cleanupErrors.length) {
        safeToRemoveRoot = false;
      }
    }
    if (cleanupErrors.length) {
      throw new AggregateError(
        runError === undefined ? cleanupErrors : [runError, ...cleanupErrors],
        "Test execution or cleanup failed",
      );
    }
    if (runError !== undefined) throw runError;
    console.log(
      "PASS parallel PR factories: shared git, two distinct worktrees, simultaneous live real-Pi model calls, isolated maker/checker artifact handoffs, exact vendor bindings, managed goals acknowledged. Scope: two-station PR plan; synthetic model; direct native engine, not full six-station launcher.",
    );
  },
  180000,
);
