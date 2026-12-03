/**
 * Opt-in paired-checkout integration. Set OPENKALS_REAL_PI_E2E=1 and OPENKALS_ROOT
 * to a built openKals source checkout. Run with an isolated HOME and network
 * policy permitting only loopback: the model below is synthetic.
 * OPENKALS_REAL_PI_E2E_ZAI=1 exercises the Z.ai GLM binding against that same
 * synthetic local endpoint; it never contacts Z.ai or uses a real API key.
 * OPENKALS_REAL_PI_E2E_MINIMAX=1 similarly exercises a synthetic MiniMax binding.
 */
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import type { openKalsApi } from "@openkals/client";
import { softwareApplicationPreset } from "../assemblies/presets.shared";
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
import {
  createBoundStationExecutor,
  type HostBrowserVerificationService,
} from "./bound-executor.server";
import { createGitArtifactStore } from "./git-artifact.server";
import { initEmptyGitDirectory } from "../factory-prepare.server";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import { parseHostBrowserVerificationRequest } from "./host-browser-verification.server";
import { HOST_BROWSER_PHASE_1_BLOCKER } from "./host-browser-verification.shared";
import { intentContractDigest } from "./approved-intent.server";

const enabled = process.env.OPENKALS_REAL_PI_E2E === "1";
const testZai = process.env.OPENKALS_REAL_PI_E2E_ZAI === "1";
const testMinimax = process.env.OPENKALS_REAL_PI_E2E_MINIMAX === "1";
const testProvider = testZai ? "zai" : testMinimax ? "minimax" : "anthropic";
const testModel = testZai ? "glm-5.3" : testMinimax ? "MiniMax-M3" : "mock-model";
const testIndependenceClass = testZai ? "zai-glm" : testMinimax ? "minimax" : "anthropic-claude";

test.skipIf(!enabled).each(["reader", "writer", "browser", "browser-disconnect"] as const)(
  "real Factory %s journals Pi turns and an acknowledged goal over the plugin wire",
  async (kind) => {
    const isBrowser = kind === "browser" || kind === "browser-disconnect";
    const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    const hostRoot = resolveOpenkalsHostCheckout(pluginRoot);
    if (!hostRoot) throw new Error("Set OPENKALS_ROOT to the paired openKals source checkout");
    const [
      { createopenKalsApi },
      { DaemonClient },
      { createTestopenKalsDaemon },
      { PiRpcAgentClient },
      { default: pino },
    ] = await Promise.all([
      import(/* @vite-ignore */ path.join(hostRoot, "packages/client/src/index.ts")) as Promise<{
        createopenKalsApi(driver: unknown): openKalsApi;
      }>,
      import(
        /* @vite-ignore */ path.join(hostRoot, "packages/client/src/daemon-client.ts")
      ) as Promise<{
        DaemonClient: new (input: unknown) => { connect(): Promise<void>; close(): Promise<void> };
      }>,
      import(
        /* @vite-ignore */ path.join(
          hostRoot,
          "packages/server/src/server/test-utils/openkals-daemon.ts",
        )
      ) as Promise<{
        createTestopenKalsDaemon(input: unknown): Promise<{ close(): Promise<void> }>;
      }>,
      import(
        /* @vite-ignore */ path.join(
          hostRoot,
          "packages/server/src/server/agent/providers/pi/agent.ts",
        )
      ) as Promise<{ PiRpcAgentClient: new (input: unknown) => unknown }>,
      import(/* @vite-ignore */ path.join(hostRoot, "node_modules/pino/pino.js")) as Promise<{
        default: (input: unknown) => unknown;
      }>,
    ]);
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "factory-real-pi-")));
    const repo = path.join(root, "repo"),
      agentDir = path.join(root, "pi-agent"),
      staticDir = path.join(root, "static");
    await Promise.all([mkdir(repo), mkdir(agentDir), mkdir(staticDir)]);
    if (kind !== "reader") await initEmptyGitDirectory(repo);
    const intent = {
      revision: 1,
      originalGoal: "Calculate a sum.",
      outcomes: [
        {
          id: "sum",
          statement: "Calculate a sum.",
          observableEvidence: "The Calculate action shows the sum.",
        },
      ],
    };
    const browserRequest = {
      schemaVersion: 1 as const,
      kind: "host_browser_request" as const,
      scenarios: (["wide", "compact"] as const).map((viewport) => ({
        id: `sum-${viewport}`,
        outcomeId: "sum",
        title: `${viewport} sum`,
        viewport,
        steps: [
          {
            action: "expect_visible" as const,
            target: { by: "role" as const, role: "button" as const, name: "Calculate" },
          },
        ],
      })),
    };
    const requestEnvelope = JSON.stringify({
      verdict: "needs_host_verification",
      blocking: [
        { id: HOST_BROWSER_PHASE_1_BLOCKER.id, issue: HOST_BROWSER_PHASE_1_BLOCKER.issue },
      ],
      findings: [],
      hostVerificationRequest: browserRequest,
    });
    let requests = 0;
    const modelBodies: Array<{
      messages: Array<{ role: string; content: unknown }>;
      tools?: Array<{ function?: { name?: string } }>;
    }> = [];
    const model = createServer((req, res) => {
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
        res.writeHead(404).end();
        return;
      }
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (chunk: string) => {
        body += chunk;
      });
      req.on("end", () => {
        requests += 1;
        modelBodies.push(JSON.parse(body));
        const invalidTurn = kind !== "reader" ? 3 : 2;
        let content = requests === invalidTurn ? "I am looking into it." : '{"ok":true}';
        if (isBrowser && requests === 5) content = '{"verdict":"accept","blocking":[]}';
        if (isBrowser && requests === 6) content = requestEnvelope;
        if (isBrowser && requests === 7)
          content = '{"verdict":"accept","blocking":[],"findings":[]}';
        const base = {
          id: "factory-synthetic",
          object: "chat.completion.chunk",
          created: 1,
          model: testModel,
        };
        res.writeHead(200, { "content-type": "text/event-stream" });
        const toolCall =
          requests === 1
            ? { name: "get_goal", arguments: "{}" }
            : kind !== "reader" && requests === 2
              ? {
                  name: "write",
                  arguments: JSON.stringify({
                    path: "server.mjs",
                    content: "export const ready = true;\n",
                  }),
                }
              : null;
        const parts = toolCall
          ? [
              {
                delta: {
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: `synthetic-call-${requests}`,
                      type: "function",
                      function: toolCall,
                    },
                  ],
                },
                finish_reason: null,
              },
              { delta: {}, finish_reason: "tool_calls" },
            ]
          : [
              { delta: { role: "assistant", content }, finish_reason: null },
              { delta: {}, finish_reason: "stop" },
            ];
        for (const part of parts)
          res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, ...part }] })}\n\n`);
        res.end("data: [DONE]\n\n");
      });
    });
    model.listen(0, "127.0.0.1");
    await once(model, "listening");
    const modelPort = (model.address() as { port: number }).port;
    await writeFile(
      path.join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          [testProvider]: {
            baseUrl: `http://127.0.0.1:${modelPort}/v1`,
            api: "openai-completions",
            apiKey: "synthetic",
            models: [{ id: testModel, contextWindow: 32000, maxTokens: 4096 }],
          },
        },
      }),
    );
    let daemon: Awaited<ReturnType<typeof createTestopenKalsDaemon>> | undefined;
    let driver: InstanceType<typeof DaemonClient> | undefined;
    let wire: WebSocketServer | undefined;
    let server: { attachPluginSocket(id: string, socket: WebSocket): Promise<unknown> } | undefined;
    try {
      daemon = await createTestopenKalsDaemon({
        // Exercise the default daemon configuration: its internal MCP endpoint
        // is enabled, but Factory-managed Pi goals request no openKals tools.
        mcpEnabled: true,
        cleanup: false,
        openkalsHomeRoot: path.join(root, "host"),
        staticDir,
        onTestWebSocketServerReady: (value: typeof server) => {
          server = value;
        },
        agentClients: {
          pi: new PiRpcAgentClient({
            logger: pino({ level: "silent" }),
            runtimeSettings: {
              env: {
                PI_CODING_AGENT_DIR: agentDir,
                PI_OFFLINE: "1",
                ...(testZai ? { ZAI_API_KEY: "synthetic" } : {}),
                ...(testMinimax ? { MINIMAX_API_KEY: "synthetic" } : {}),
              },
            },
          }),
        },
      });
      if (!server) throw new Error("Isolated daemon did not expose its test plugin socket");
      const pluginServer = server;
      wire = new WebSocketServer({ host: "127.0.0.1", port: 0 });
      await once(wire, "listening");
      wire.on("connection", (socket) => {
        void pluginServer.attachPluginSocket("software-factory", socket);
      });
      const port = (wire.address() as { port: number }).port;
      driver = new DaemonClient({
        url: `ws://127.0.0.1:${port}`,
        clientId: "plugin:software-factory",
        reconnect: { enabled: false },
        webSocketFactory: (
          url: string,
          options: { protocols?: string[]; headers?: Record<string, string> },
        ) => new WebSocket(url, options?.protocols, { headers: options?.headers }),
      });
      await driver.connect();
      const originalHost = createOpenKalsAgentHost(createopenKalsApi(driver));
      const hostFailures: string[] = [];
      let phaseOneCompletedBeforePhaseTwoCreate = false;
      const host = {
        ...originalHost,
        async create(input: Parameters<typeof originalHost.create>[0]) {
          try {
            if (isBrowser && input.factorySessionAttempt) {
              const checkpoint = await loadNativeCheckpoint(root);
              const creating = checkpoint?.managedPiAttempts?.find(
                (item) => item.attemptId === input.factorySessionAttempt!.attemptId,
              );
              const source = creating?.checkerFinalSource;
              if (source) {
                const phaseOne = checkpoint?.managedPiAttempts?.find(
                  (item) => item.attemptId === source.phase1AttemptId,
                );
                phaseOneCompletedBeforePhaseTwoCreate = Boolean(
                  phaseOne &&
                  phaseOne.phase === "completed" &&
                  phaseOne.artifactCommit === source.captureCommit &&
                  phaseOne.artifactDigest === source.captureDigest &&
                  phaseOne.receiptDigest === source.evidenceDigest,
                );
                if (kind === "browser-disconnect") await driver!.close();
              }
            }
            const agent = await originalHost.create(input);
            if (!agent.managedPi) return agent;
            const managed = agent.managedPi;
            return {
              ...agent,
              managedPi: {
                ...managed,
                async getGoal() {
                  try {
                    return await managed.getGoal();
                  } catch (error) {
                    hostFailures.push(`getGoal: ${String(error)}`);
                    throw error;
                  }
                },
                async startTurn(value: Parameters<typeof managed.startTurn>[0]) {
                  try {
                    return await managed.startTurn(value);
                  } catch (error) {
                    hostFailures.push(`startTurn: ${String(error)}`);
                    throw error;
                  }
                },
                async waitTurn(value: Parameters<typeof managed.waitTurn>[0]) {
                  try {
                    return await managed.waitTurn(value);
                  } catch (error) {
                    hostFailures.push(`waitTurn: ${String(error)}`);
                    throw error;
                  }
                },
                async transitionGoal(value: Parameters<typeof managed.transitionGoal>[0]) {
                  try {
                    return await managed.transitionGoal(value);
                  } catch (error) {
                    hostFailures.push(`transitionGoal: ${String(error)}`);
                    throw error;
                  }
                },
              },
            };
          } catch (error) {
            hostFailures.push(`create: ${String(error)}`);
            throw error;
          }
        },
      };
      expect(await host.supportsManagedPiGoals?.()).toBe(true);
      const binding = `pi/${testProvider}/${testModel}` as const;
      const executor = createOpenKalsStationExecutor({
        host,
        capabilities: withBindingCapabilities(loadProviderCapabilities(), {
          [binding]: testIndependenceClass,
        }),
        health: createProviderHealthTracker({ cooldownMs: 60_000 }),
        pool: [binding],
        factoryId: "factory_realpi",
        cwd: repo,
        maxProviderAttempts: 1,
      });
      const phases: string[] = [];
      const engine = createNativeWorkflowEngine({
        persistManagedPiCheckpoint(checkpoint) {
          phases.push(checkpoint.managedPiAttempts?.[0]?.phase ?? "none");
          persistNativeCheckpointDurablySync(root, checkpoint);
        },
      });
      const pack =
        kind !== "reader"
          ? await loadPackFromDir(
              bundledPackRoot(isBrowser ? "app-maker-checker.v1" : "software-application.v1"),
            )
          : null;
      const artifacts = kind !== "reader" ? await createGitArtifactStore({ repoRoot: repo }) : null;
      let browserRuns = 0;
      let evidenceChecks = 0;
      let browserSawPendingGoal = false;
      const hostBrowserVerification: HostBrowserVerificationService = {
        parse: parseHostBrowserVerificationRequest,
        async load() {
          return null;
        },
        async run(input) {
          browserRuns += 1;
          const checkpoint = await loadNativeCheckpoint(root);
          const checker = checkpoint?.managedPiAttempts?.find(
            (attempt) => attempt.stationId === "station_checking",
          );
          browserSawPendingGoal = Boolean(
            checker &&
            checker.phase !== "completed" &&
            checker.turns.length === 2 &&
            checker.turns.every((turn) => turn.phase === "settled"),
          );
          return {
            receipt: {
              schemaVersion: 1,
              kind: "host_browser_receipt",
              factoryId: input.factoryId,
              stationId: input.stationId,
              captureDigest: input.captureDigest,
              requestDigest: input.requestDigest,
              runner: "chrome-cdp",
              status: "passed",
              start: { command: ["node", "server.mjs"], readyPath: "/", httpStatus: 200 },
              artifactUnchanged: true,
              findings: [],
              appBaseline: {
                profile: "app-maker-checker.v1",
                status: "passed",
                tests: { status: "passed", command: ["npm", "test"], detail: "Synthetic evidence" },
                docs: { status: "passed", paths: ["README.md"], findings: [] },
                productLook: { status: "passed", detail: "Synthetic evidence" },
              },
              scenarios: input.request.scenarios.map((scenario) => ({
                id: scenario.id,
                outcomeId: scenario.outcomeId,
                viewport: { width: scenario.viewport === "wide" ? 1280 : 390, height: 800 },
                status: "passed",
                observations: [{ step: 0, passed: true, detail: "Synthetic evidence" }],
                screenshot: {
                  path: "/tmp/synthetic.png",
                  width: 1280,
                  height: 800,
                  bytes: 1,
                  sha256: "d".repeat(64),
                },
              })),
            },
            receiptPath: "/tmp/synthetic/receipt.v1.json",
            evidence: {
              schemaVersion: 1,
              storeKey: "a".repeat(64),
              request: { path: "/tmp/synthetic-request.json", bytes: 1, sha256: "b".repeat(64) },
              receipt: { path: "/tmp/synthetic/receipt.v1.json", bytes: 1, sha256: "c".repeat(64) },
              screenshots: [],
            },
          };
        },
        async validate() {
          evidenceChecks += 1;
          return true;
        },
      };
      const bound =
        pack && artifacts
          ? createBoundStationExecutor({
              inner: executor,
              artifacts,
              pack: pack.pack,
              packRoot: pack.root,
              factoryId: "factory_realpi",
              repoRoot: repo,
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
              ...(isBrowser
                ? {
                    hostBrowserVerification,
                    approvedIntent: {
                      schemaVersion: 1 as const,
                      factoryId: "factory_realpi",
                      digest: intentContractDigest(intent),
                      intent,
                    },
                  }
                : {}),
            })
          : null;
      let dependentSawCompletedGoal = false;
      const stationResults: Array<{
        stationId: string;
        rawText: string;
        exitStatus: string;
        attemptId?: string;
      }> = [];
      const checkedExecutor = bound
        ? {
            ...bound,
            async run(request: Parameters<typeof bound.run>[0], signal: AbortSignal) {
              if (
                request.stationId === "station_research" ||
                request.stationId === "station_checking"
              ) {
                const checkpoint = await loadNativeCheckpoint(root);
                dependentSawCompletedGoal =
                  checkpoint?.managedPiAttempts?.some(
                    (attempt) =>
                      attempt.stationId === "station_implementation" &&
                      attempt.phase === "completed",
                  ) === true;
              }
              const stationResult = await bound.run(request, signal);
              stationResults.push({
                stationId: request.stationId,
                rawText: stationResult.rawText,
                exitStatus: stationResult.exitStatus,
                attemptId: stationResult.managedPi?.attemptId,
              });
              return stationResult;
            },
          }
        : executor;
      const assembly = softwareApplicationPreset({
        packDigest: `sha256:${"ab".repeat(32)}`,
        defaultMakerProvider: binding,
        documentationProvider: binding,
        providerPool: [binding],
        resolvedProviderClasses: { [binding]: testIndependenceClass },
        governorModeId: "read",
        makerModeId: "write",
        checkerModeId: "verify",
      });
      const run = await engine.start(
        {
          factoryId: "factory_realpi",
          assembly,
          goal: "Review the local product and report what you found.",
          cwd: repo,
          plan: {
            revision: 1,
            resolvedAssurance: "single_path",
            stations: [
              ...(kind !== "reader"
                ? [
                    {
                      stationId: "station_implementation",
                      role: "implementation",
                      skillId: isBrowser ? "app-maker" : "implementation",
                      provider: binding,
                      independenceClass: testIndependenceClass,
                      providerPin: "preferred" as const,
                      authority: "write" as const,
                      parallelizable: false,
                      reviewsOutput: null,
                    },
                  ]
                : []),
              {
                stationId: isBrowser ? "station_checking" : "station_research",
                role: isBrowser ? "checking" : "research",
                skillId: isBrowser
                  ? "app-checker"
                  : kind === "writer"
                    ? "component-research"
                    : "research",
                provider: binding,
                independenceClass: testIndependenceClass,
                providerPin: "preferred",
                authority: isBrowser ? "verify" : "read",
                parallelizable: false,
                reviewsOutput: null,
              },
            ],
          },
        },
        createEngineContext(checkedExecutor, artifacts ? { artifacts } : undefined),
      );
      const result = await run.done;
      if (kind === "browser-disconnect") {
        expect(result.managedPiFailure).toContain("Manual recovery");
        expect(phaseOneCompletedBeforePhaseTwoCreate).toBe(true);
        expect(browserRuns).toBe(1);
        expect(evidenceChecks).toBeGreaterThan(0);
        expect(requests).toBe(6);
        const saved = await loadNativeCheckpoint(root);
        const checkers =
          saved?.managedPiAttempts?.filter((item) => item.stationId === "station_checking") ?? [];
        expect(checkers).toHaveLength(2);
        const first = checkers.find((item) => !item.checkerFinalSource)!;
        const second = checkers.find((item) => item.checkerFinalSource)!;
        expect(first.phase).toBe("completed");
        expect(second.phase).not.toBe("completed");
        expect(second.agentId).toBeUndefined();
        expect(second.turns).toHaveLength(0);
        if (!saved) throw new Error("The real Factory checkpoint was not saved");
        await daemon!.close();
        daemon = await createTestopenKalsDaemon({
          mcpEnabled: true,
          cleanup: false,
          openkalsHomeRoot: path.join(root, "host"),
          staticDir,
          agentClients: {
            pi: new PiRpcAgentClient({
              logger: pino({ level: "silent" }),
              runtimeSettings: { env: { PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" } },
            }),
          },
        });
        const afterRestart = await loadNativeCheckpoint(root);
        expect(afterRestart?.managedPiAttempts).toEqual(saved.managedPiAttempts);
        if (!afterRestart) throw new Error("The Factory checkpoint was lost on daemon restart");
        const recovered = createNativeWorkflowEngine({
          checkpoints: new Map([[afterRestart.factoryId, afterRestart]]),
        });
        await expect(
          recovered.restore(
            { factoryId: afterRestart.factoryId, epoch: afterRestart.epoch + 1 },
            createEngineContext(checkedExecutor, artifacts ? { artifacts } : undefined),
          ),
        ).rejects.toMatchObject({ code: "managed_pi_recovery_required" });
        expect(requests).toBe(6);
        return;
      }
      expect(
        result.managedPiFailure,
        JSON.stringify({ stationResults, hostFailures, requests }),
      ).toBeUndefined();
      expect(run.snapshot().tasks.every((task) => task.status === "completed")).toBe(true);
      expect(requests).toBe(isBrowser ? 7 : kind === "writer" ? 5 : 3);
      expect(modelBodies[0]?.tools?.map((tool) => tool.function?.name)).toContain("get_goal");
      const goalToolOutput = modelBodies[1]?.messages.find((message) => message.role === "tool");
      expect(goalToolOutput).toBeDefined();
      expect(JSON.stringify(goalToolOutput?.content)).toContain("factory_realpi");
      expect(JSON.stringify(goalToolOutput?.content)).toContain(
        kind !== "reader" ? "station_implementation" : "station_research",
      );
      const attempt = (await loadNativeCheckpoint(root))?.managedPiAttempts?.[0];
      expect(attempt).toMatchObject({
        phase: "completed",
        turns: [{ phase: "settled" }, { phase: "settled" }],
      });
      expect(phases.lastIndexOf("receipt_accepted")).toBeLessThan(phases.lastIndexOf("completed"));
      if (kind !== "reader") {
        expect(modelBodies[1]?.tools?.map((tool) => tool.function?.name)).toContain("write");
        expect(dependentSawCompletedGoal).toBe(true);
        const capture = bound?.lastCapture();
        expect(capture?.commit).toBeTruthy();
        expect(
          execFileSync("git", ["show", `${capture!.commit}:server.mjs`], {
            cwd: repo,
            encoding: "utf8",
          }),
        ).toBe("export const ready = true;\n");
        expect(attempt?.artifactCommit).toBe(capture?.commit);
        expect(attempt?.artifactDigest).toBe(capture?.digest);
      }
      if (isBrowser) {
        const checkers =
          (await loadNativeCheckpoint(root))?.managedPiAttempts?.filter(
            (item) => item.stationId === "station_checking",
          ) ?? [];
        expect(checkers).toHaveLength(2);
        const first = checkers.find((item) => !item.checkerFinalSource)!;
        const second = checkers.find((item) => item.checkerFinalSource)!;
        expect(first).toMatchObject({
          phase: "completed",
          turns: [{ phase: "settled" }, { phase: "settled" }],
        });
        expect(second).toMatchObject({
          phase: "completed",
          turns: [{ phase: "settled" }],
          checkerFinalSource: {
            phase1AttemptId: first.attemptId,
            captureCommit: first.artifactCommit,
            captureDigest: first.artifactDigest,
            evidenceDigest: first.receiptDigest,
          },
        });
        expect(second.agentId).not.toBe(first.agentId);
        expect(second.sessionId).not.toBe(first.sessionId);
        expect(second.goalId).not.toBe(first.goalId);
        expect(second.providerGeneration).not.toBe(first.providerGeneration);
        expect(second.factoryId).toBe(first.factoryId);
        expect(second.stationId).toBe(first.stationId);
        expect(second.engineGeneration).toBe(first.engineGeneration);
        expect(new Set([...first.turns, ...second.turns].map((turn) => turn.dispatchId)).size).toBe(
          3,
        );
        expect(phaseOneCompletedBeforePhaseTwoCreate).toBe(true);
        expect(browserRuns).toBe(1);
        expect(browserSawPendingGoal).toBe(true);
        expect(evidenceChecks).toBeGreaterThan(0);
      }
    } finally {
      await driver?.close().catch(() => undefined);
      if (wire) await new Promise<void>((done) => wire!.close(() => done()));
      await daemon?.close();
      await new Promise<void>((done) => model.close(() => done()));
      // The managed Pi runtime only confirms EOF, not full tree exit; keep this
      // scratch directory for inspection rather than deleting live process assets.
    }
  },
  90_000,
);
