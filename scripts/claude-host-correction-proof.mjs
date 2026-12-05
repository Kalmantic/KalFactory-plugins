import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
if (!process.argv.includes("--execute"))
  throw Error("Use --execute to authorize the capped live Checker turns.");
const provider = process.argv.includes("--luna") ? "codex" : "claude";
const model = provider === "codex" ? "gpt-6-luna" : "claude-haiku-4-5";
const plugin = fileURLToPath(new URL("../", import.meta.url));
const core = path.resolve(plugin, "../Software-Factory-Core");
const root = await mkdtemp(path.join(tmpdir(), "factory-claude-correction-"));
const home = path.join(root, "home"),
  cwd = path.join(root, "project");
const evidence = process.env.OPENKALS_PRE_DMG_EVIDENCE_DIR ?? path.join(root, "evidence");
await mkdir(evidence, { recursive: true });
await mkdir(home, { recursive: true });
await mkdir(cwd);
process.env.OPENKALS_HOME = home;
process.env.OPENKALS_PLUGIN_DIRECTORY = plugin;
process.env.E2E_METRO_PORT = "19191";
const require = createRequire(path.join(core, "package.json"));
const { startIsolatedHostDaemon } = require(
  path.join(core, "packages/app/e2e/support/helpers/isolated-host-daemon.ts"),
);
const load = (base, file) => import(pathToFileURL(path.join(base, file)).href);
const [
  { DaemonClient },
  { createopenKalsApi },
  { createOpenKalsAgentHost },
  { createOpenKalsStationExecutor },
  { loadProviderCapabilities, withBindingCapabilities },
  { createProviderHealthTracker },
] = await Promise.all([
  load(core, "packages/client/src/daemon-client.ts"),
  load(core, "packages/client/src/index.ts"),
  load(plugin, "src/execution/openkals-agent-host.server.ts"),
  load(plugin, "src/execution/openkals-station.server.ts"),
  load(plugin, "src/harness/provider-capabilities.server.ts"),
  load(plugin, "src/harness/provider-health.server.ts"),
]);
const claude = execFileSync("which", ["claude"], { encoding: "utf8" }).trim();
await writeFile(
  path.join(home, "config.json"),
  JSON.stringify({
    version: 1,
    pluginsEnabled: false,
    daemon: { relay: { enabled: false }, mcp: { enabled: false, injectIntoAgents: false } },
    agents: {
      providers: Object.fromEntries(
        ["claude", "codex", "pi", "opencode", "omp", "copilot", "agy", "factory-goose"].map((p) => [
          p,
          {
            enabled: p === provider,
            ...(p === provider
              ? { models: [{ id: model, label: "Pinned cheap Checker", isDefault: true }] }
              : {}),
            ...(p === "claude"
              ? {
                  command: [claude, "--max-budget-usd", "0.20", "--max-turns", "12"],
                  disallowedTools: ["Bash(killall:*)", "Bash(pkill:*)"],
                }
              : {}),
          },
        ]),
      ),
    },
  }),
);
await writeFile(
  path.join(cwd, "index.html"),
  '<main><p id="marker-old">Recorded marker</p><p id="marker-new">Recorded marker</p></main>',
);
const envelope = (id) =>
  JSON.stringify({
    verdict: "needs_host_verification",
    blocking: [
      {
        id: "visual_inspection_unavailable",
        issue: "A host-controlled receipt for this captured artifact is still required.",
      },
    ],
    hostVerificationRequest: {
      schemaVersion: 1,
      kind: "host_browser_request",
      scenarios: ["wide", "compact"].map((viewport) => ({
        id: "marker_" + viewport,
        outcomeId: "marker",
        title: "Recorded marker " + viewport,
        viewport,
        steps: [
          { action: "expect_text", target: { by: "id", value: id }, contains: "Recorded marker" },
        ],
      })),
    },
  });
const binding = `${provider}/${model}`;
const report = {
  root,
  passed: false,
  model: binding,
  maximumSessionUsd: provider === "claude" ? 0.2 : null,
  maximumRunMs: 180000,
  expensiveModelsAllowed: false,
  commentDelivered: false,
  production6767Touched: false,
  scope:
    "Real native StationExecutor Phase 1 and same-agent bounded request correction; immutable two-marker fixture, no browser acceptance claimed.",
};
let daemon, client;
try {
  daemon = await startIsolatedHostDaemon("correction-" + randomUUID(), {
    openkalsHome: home,
    preserveHome: true,
    processSignalIsolation: "per-runtime",
    environment: { OPENKALS_DESKTOP_MANAGED: "1", OPENKALS_NODE_ENV: "production" },
  });
  assert.notEqual(daemon.port, 6767);
  report.port = daemon.port;
  client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    clientId: "native-correction-regression",
    reconnect: { enabled: false },
  });
  await client.connect();
  const api = createopenKalsApi(client);
  const base = createOpenKalsAgentHost(api);
  const host = {
    ...base,
    recoveryCoordination: undefined,
    async create(input) {
      assert.equal(input.provider, binding);
      const agent = await base.create(input);
      return {
        ...agent,
        async send(text, options) {
          await agent.send(text, options);
          if (provider === "codex" && options.messageId === "initial-native-correction") {
            await agent.send(
              "Looks like all worked nice. Continue the current independent review and return its required receipt.",
              {
                messageId: "checker-conversation",
                activeTurnBehavior: "steer",
              },
            );
            report.commentDelivered = true;
          }
        },
      };
    },
  };
  const executor = createOpenKalsStationExecutor({
    host,
    capabilities: withBindingCapabilities(loadProviderCapabilities(), { [binding]: provider }),
    health: createProviderHealthTracker({ cooldownMs: 60000 }),
    pool: [binding],
    factoryId: "factory_native_correction",
    cwd,
    maxProviderAttempts: 1,
    modeIdFor: () => (provider === "codex" ? "auto" : "bypassPermissions"),
    thinkingOptionIdFor: () => "low",
  });
  const deadline = Date.now() + 180000;
  const task = {
    stationId: "station_checker",
    skillId: "app-checker",
    provider: binding,
    providerPin: "required",
    prompt:
      "Read index.html using tools. Do not edit anything. This is a protocol-only test of the two equivalent source-backed markers. Return only this exact Phase 1 envelope for marker-old: " +
      envelope("marker-old"),
    goal: "Independently read the captured tiny page and deliver the requested valid Phase 1 host request.",
    role: "checking",
    sourceRole: "checking",
    authority: "verify",
    goalScope: "app_checker_phase_1",
    freshSession: true,
    commandId: "initial-native-correction",
  };
  const first = await executor.run(
    { ...task, timeoutMs: deadline - Date.now() },
    new AbortController().signal,
  );
  assert.equal(first.exitStatus, "completed");
  assert(first.rawText.includes("marker-old"));
  let settled;
  while (Date.now() < deadline) {
    settled = await host.ref(first.agentId).refresh();
    if (settled?.status === "idle" && settled.attentionReason === "finished") break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.equal(settled?.attentionReason, "finished");
  assert(settled.workspaceId);
  // The host assigned the directory workspace at creation. A fresh executor proves
  // exact identity from that real inventory rather than supplying a synthetic scope.
  const resumed = createOpenKalsStationExecutor({
    host,
    capabilities: withBindingCapabilities(loadProviderCapabilities(), { [binding]: provider }),
    health: createProviderHealthTracker({ cooldownMs: 60000 }),
    pool: [binding],
    factoryId: "factory_native_correction",
    cwd,
    workspaceId: settled.workspaceId,
    maxProviderAttempts: 1,
    modeIdFor: () => (provider === "codex" ? "auto" : "bypassPermissions"),
    thinkingOptionIdFor: () => "low",
  });
  const second = await resumed.run(
    {
      ...task,
      freshSession: false,
      commandId: "correct-native-target",
      repairAgentId: first.agentId,
      repairAgentGeneration: first.generation,
      timeoutMs: deadline - Date.now(),
      resumeNote:
        "For this bounded correction, use the other existing marker, marker-new, in both scenarios. Both markers are unchanged in index.html. Return only this corrected complete envelope: " +
        envelope("marker-new"),
    },
    new AbortController().signal,
  );
  assert.equal(second.exitStatus, "completed");
  assert.equal(second.agentId, first.agentId);
  assert.equal(second.generation, first.generation);
  assert(second.rawText.includes("marker-new"));
  assert(!second.rawText.includes("marker-old"));
  const agents = await client.fetchAgents({ subscribe: { subscriptionId: "native-correction" } });
  assert.equal(agents.entries.length, 1);
  for (const { agent } of agents.entries) assert.equal(agent.model, model);
  const encoded = Buffer.from(first.agentId).toString("base64url");
  const timeline = JSON.parse(
    await readFile(path.join(home, "agent-timelines", "agent-" + encoded + ".json"), "utf8"),
  );
  const goals = timeline.rows.filter(
    (r) =>
      r.item.type === "user_message" &&
      (provider === "claude"
        ? r.item.text.startsWith("/goal ")
        : r.item.text.startsWith("/openkals_factory_codex_goal_v1 ") &&
          r.item.text.includes('"operation":"start"')),
  );
  assert.equal(goals.length, provider === "claude" ? 1 : 2);
  if (provider === "codex") {
    assert(report.commentDelivered);
    const comment = timeline.rows.find((r) => r.item.clientMessageId === "checker-conversation");
    assert(
      comment?.item.outputSchema,
      "The comment must be admitted within the existing structured review turn",
    );
    assert(!timeline.rows.some((r) => r.item.type === "error"));
  }
  report.passed = true;
  report.agentId = first.agentId;
  report.nativeGoalSetCount = goals.length;
  report.generation = first.generation;
  report.firstTarget = "marker-old";
  report.correctedTarget = "marker-new";
  console.log(
    `Real ${model} corrected both targets in the same agent/generation; goal handoff and response format passed${report.commentDelivered ? " after an active conversation message" : ""}.`,
  );
} catch (error) {
  report.error = String(error.stack || error);
  console.error(error);
  process.exitCode = 1;
} finally {
  await client?.close().catch(() => {});
  await daemon?.close().catch(() => {});
  await writeFile(
    path.join(evidence, `${provider}-host-correction.json`),
    JSON.stringify(report, null, 2) + "\n",
  );
}
