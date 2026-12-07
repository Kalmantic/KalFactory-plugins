import assert from "node:assert/strict";
import { assertNextDayAcceptance } from "./lib/next-day-acceptance.mjs";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
if (!process.argv.includes("--execute"))
  throw Error("Use --execute to authorize the capped live Checker turns.");
const nextDay = process.argv.includes("--next-day");
const provider = process.argv.includes("--luna") ? "codex" : "claude";
const makerProvider = provider === "codex" ? "claude" : "codex";
const makerBinding = makerProvider === "codex" ? "codex/gpt-6-luna" : "claude/claude-haiku-4-5";
const model = provider === "codex" ? "gpt-6-luna" : "claude-haiku-4-5";
const plugin = fileURLToPath(new URL("../", import.meta.url));
const core = path.resolve(plugin, "../Software-Factory-Core");
const root = await mkdtemp(path.join(tmpdir(), "factory-checker-browser-"));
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
            enabled: p === provider || (nextDay && p === makerProvider),
            ...(p === provider || (nextDay && p === makerProvider)
              ? {
                  models: [
                    {
                      id: p === "codex" ? "gpt-6-luna" : "claude-haiku-4-5",
                      label: "Pinned cheap model",
                      isDefault: true,
                    },
                  ],
                }
              : {}),
            ...(p === "claude"
              ? {
                  command: [
                    claude,
                    "--max-budget-usd",
                    nextDay && makerProvider === "claude" ? "0.30" : "0.20",
                    "--max-turns",
                    nextDay ? "24" : "16",
                    ...(nextDay && makerProvider === "claude"
                      ? ["--tools", "Read,Write,Edit,Bash,Glob,Grep"]
                      : []),
                  ],
                  disallowedTools: [
                    ...(nextDay && makerProvider === "claude"
                      ? []
                      : ["Write", "Edit", "NotebookEdit"]),
                    "Task",
                    "Agent",
                    "Skill",
                    "mcp__*",
                    "Bash(killall:*)",
                    "Bash(pkill:*)",
                  ],
                }
              : {}),
          },
        ]),
      ),
    },
  }),
);

const [
  { createBoundStationExecutor },
  { createGitArtifactStore },
  { initEmptyGitDirectory },
  { bundledPackRoot, loadPackFromDir },
  { intentContractDigest },
] = await Promise.all([
  load(plugin, "src/execution/bound-executor.server.ts"),
  load(plugin, "src/execution/git-artifact.server.ts"),
  load(plugin, "src/factory-prepare.server.ts"),
  load(plugin, "src/packs/pack-io.server.ts"),
  load(plugin, "src/execution/approved-intent.server.ts"),
]);
const binding = `${provider}/${model}`;
const factoryId = "factory_checkerbrowser";
const intent = {
  revision: 1,
  originalGoal: nextDay
    ? "Build the supplied local archive/return/reload page and its shipped HTTP tests. The Host and independent Checker own subsequent browser verification."
    : "Independently inspect the fixed archive, return and reload states at wide and compact sizes.",
  outcomes: [
    {
      id: "archive",
      statement: "Open archive reveals its recorded content and return control.",
      observableEvidence:
        "A Host screenshot and observations show Archive and Back to top after Open archive.",
    },
    {
      id: "return",
      statement: "Back to top returns once to the initial heading.",
      observableEvidence:
        "A Host screenshot shows Recovery fixture and Returned 1 time after the return action.",
    },
    {
      id: "reload",
      statement: "Reload resets the return counter and preserves the initial page.",
      observableEvidence: "A Host screenshot shows Recovery fixture and Not returned after reload.",
    },
  ],
};
const openSteps = [
  { action: "click", target: { by: "role", role: "link", name: "Open archive" } },
  { action: "expect_visible", target: { by: "role", role: "heading", name: "Archive" } },
  { action: "expect_visible", target: { by: "role", role: "button", name: "Back to top" } },
];
const returnSteps = [
  ...openSteps,
  { action: "click", target: { by: "role", role: "button", name: "Back to top" } },
  {
    action: "expect_text",
    target: { by: "id", value: "return-count" },
    contains: "Returned 1 time",
  },
];
const request = {
  schemaVersion: 1,
  kind: "host_browser_request",
  scenarios: ["wide", "compact"].flatMap((viewport) => [
    {
      id: "archive_" + viewport,
      outcomeId: "archive",
      title: "Archive " + viewport,
      viewport,
      steps: openSteps,
    },
    {
      id: "return_" + viewport,
      outcomeId: "return",
      title: "Return " + viewport,
      viewport,
      steps: returnSteps,
    },
    {
      id: "reload_" + viewport,
      outcomeId: "reload",
      title: "Reload " + viewport,
      viewport,
      steps: [
        ...returnSteps,
        { action: "reload" },
        {
          action: "expect_text",
          target: { by: "id", value: "return-count" },
          contains: "Not returned",
        },
        {
          action: "expect_visible",
          target: { by: "role", role: "heading", name: "Recovery fixture" },
        },
      ],
    },
  ]),
};
const envelope = JSON.stringify({
  verdict: "needs_host_verification",
  blocking: [
    {
      id: "visual_inspection_unavailable",
      issue: "A host-controlled receipt for this captured artifact is still required.",
    },
  ],
  hostVerificationRequest: request,
});
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Recovery fixture</title>
<style>html{scroll-behavior:smooth}body{margin:0;padding:24px;background:#101827;color:#f8fafc;font:18px/1.5 system-ui}a,button{color:#fbd024}button{position:fixed;bottom:20px;right:20px;background:#172d46;border:2px solid #fbd024;padding:12px}#archive{margin-top:180vh;min-height:80vh}</style>
<div style="height:24px;background:#fbd024;margin:-24px -24px 24px" aria-hidden="true"></div><main><h1>Recovery fixture</h1><p>This fixed diagnostic page exercises host-controlled scrolling and return navigation.</p><a href="#archive">Open archive</a><output id="return-count">Not returned</output><output id="scroll-state">At top</output><section id="archive"><h2>Archive</h2><p>Recorded archive content.</p></section><button aria-label="Back to top" hidden>Back to top</button></main>
<script>const button=document.querySelector('button');let count=0;addEventListener('scroll',()=>{document.querySelector('#scroll-state').textContent=scrollY===0?'At top':'Scrolling'});document.addEventListener('scrollend',()=>{button.hidden=scrollY<=innerHeight/2});button.onclick=()=>{history.replaceState(null,'',location.pathname);document.querySelector('#return-count').textContent='Returned '+(++count)+' time';scrollTo({top:0,behavior:'instant'})};</script></html>`;
const server = `import {createServer} from 'node:http';import {readFileSync} from 'node:fs';import {fileURLToPath} from 'node:url';
export const createApp=()=>createServer((q,r)=>{if(q.url==='/health'){r.setHeader('content-type','application/json');r.end(JSON.stringify({ok:true}));return}if(q.url==='/'){r.setHeader('content-type','text/html');r.end(readFileSync(new URL('./index.html',import.meta.url)));return}r.writeHead(404);r.end('Not found')});
if(process.argv[1]===fileURLToPath(import.meta.url))createApp().listen(Number(process.env.PORT||3000),'127.0.0.1');`;
const tests = `import assert from 'node:assert/strict';import {once} from 'node:events';import {createApp} from './server.mjs';const server=createApp();server.listen(0,'127.0.0.1');await once(server,'listening');try{const base='http://127.0.0.1:'+server.address().port;assert.deepEqual(await(await fetch(base+'/health')).json(),{ok:true});assert.match(await(await fetch(base+'/')).text(),/Recovery fixture/);assert.equal((await fetch(base+'/missing')).status,404);console.log('Shipped HTTP server: health, page and 404 passed. Browser behavior remains for Host.')}finally{await new Promise((r,j)=>server.close(e=>e?j(e):r()))}`;
const files = {
  "index.html": html,
  "server.mjs": server,
  "test.mjs": tests,
  "package.json": JSON.stringify({
    private: true,
    type: "module",
    scripts: { start: "node server.mjs", test: "node test.mjs" },
  }),
  "README.md":
    "# Recovery fixture\n\nRun `npm start` (PORT supported, loopback only) and `npm test` (real shipped HTTP server). Host browser receipts independently verify the archive journey. No persistence or external service is required.\n",
  "docs/test-cases.md":
    "# Journey\n\nGiven the initial page, when Open archive then Back to top are activated, then Archive is visible and the return count is one. Reload restores the initial page. Host runs this case at wide and compact sizes. npm test covers HTTP only; it does not claim browser acceptance.\n",
};
Object.assign(files, {
  "docs/test-cases.md":
    "# Browser outcomes\n\n## archive\nGiven the initial page, when Open archive is activated, then Archive and the return control become visible.\n\n## return\nGiven the archive, when Back to top is activated once, then Recovery fixture and Returned 1 time are visible.\n\n## reload\nGiven the returned page, when it reloads, then Recovery fixture and Not returned are visible.\n\nThe Host captures each state at wide and compact sizes. npm test covers the actual HTTP handler only; browser acceptance belongs to Host receipts and the final Checker.\n",

  "docs/research.md":
    "# Research and assumptions\n\nThis diagnostic fixture uses local source references only: index.html for navigation and styling, server.mjs for HTTP, test.mjs for the shipped handler. The Host must observe the declared journey at wide and compact sizes. External research and unrelated product features are outside this fixed protocol fixture.\n",
  "docs/design.md":
    "# Design\n\nThis diagnostic page prioritizes a clear archive link and a persistent return control. Source: index.html contains the complete local visual reference. Dark #101827, white #f8fafc and yellow #fbd024 provide contrast; system typography, 24px padding and fluid layout work at both viewports. No external research, media, credentials or dependencies are required.\n",
  "docs/overview.md":
    "# Overview\n\nThe integration tester opens Archive, uses Back to top once, and reloads. The page is a fixed diagnostic fixture, not a generated customer application. There is no authentication, storage, deployment or external service.\n",
  "docs/tech.md":
    "# Technical design\n\nserver.mjs exports createApp, which serves the captured HTML, JSON health and a 404. Its entry point honors PORT and binds 127.0.0.1. test.mjs imports the shipped createApp and uses an ephemeral loopback port, closing that server in finally. Inline page JavaScript owns scroll visibility and the return count.\n",
  "docs/plan.md":
    "# Plan\n\nThe fixed source and HTTP regression are prepared. Independent Checker source review produces a Host request; the Host exercises both viewport journeys; a fresh final Checker inspects immutable receipt and screenshots. The test does not use a live planner or Maker.\n",
  "docs/verification.md":
    "# Verification\n\nRun npm test to verify the actual shipped HTTP handler. It checks health, home content and unknown-route 404, using a random port and closing its server. Browser interaction and visual results belong to the separately retained immutable Host receipt; this source document does not assert their outcome.\n",
  "docs/handoff.md":
    "# Handoff\n\nPrepared source: index.html, server.mjs, test.mjs, package.json, README.md, docs and openwiki. Use npm start (PORT supported) and npm test. The Host must observe Archive, exactly one return action and the initial heading after reload at wide and compact sizes. Only the final Checker may accept that receipt.\n",
  "openwiki/overview.md":
    "# Fixture wiki\n\nSee README.md for commands, docs/design.md for the local visual reference, docs/tech.md for runtime and test ownership, and docs/test-cases.md for the exact journey. This fixed fixture has no persistence or online dependencies.\n",
});
if (nextDay)
  files["docs/plan.md"] =
    "# Plan\n\nA live Maker writes the exact provided source specification. Its completed capture and file checkpoint are retained across an isolated daemon restart with an expired legacy deadline. A fresh independent Checker requests Host browser evidence and another Checker phase inspects the receipt. No live planner or unconstrained product generation is used.\n";
const fixtureSpecPath = path.join(root, "fixture-files.json");
const fixtureWriterPath = path.join(root, "write-fixture.mjs");
if (nextDay) {
  await writeFile(fixtureSpecPath, JSON.stringify(files));
  await writeFile(
    fixtureWriterPath,
    `import { readFile,mkdir,writeFile } from 'node:fs/promises';
import path from 'node:path';import {execFileSync} from 'node:child_process';
const files=JSON.parse(await readFile(process.argv[2],'utf8')),cwd=path.resolve(process.argv[3]);
for(const [name,text] of Object.entries(files)){const p=path.resolve(cwd,name);if(!p.startsWith(cwd+path.sep)||name.startsWith('.git'))throw Error('Invalid fixture path');await mkdir(path.dirname(p),{recursive:true});await writeFile(p,text);}
console.log(execFileSync(process.execPath,['test.mjs'],{cwd,encoding:'utf8',timeout:15000}));`,
  );
}
const shellQuote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const { extractJsonObject } = await load(plugin, "src/policy/structured-result.shared.ts");
const report = {
  root,
  model: binding,
  mode: provider === "codex" ? "full-access" : "bypassPermissions",
  processSignalIsolation: "per-runtime",
  autoModeClaimed: false,
  reviewerGuidance:
    "Fixed fixture scope; this does not claim default generated-product review quality.",
  passed: false,
  expensiveModelsAllowed: false,
  production6767Touched: false,
  maximumRunMs: nextDay ? 480000 : 240000,
  maximumSessionUsd: provider === "claude" ? 0.2 : null,
  maximumHaikuSessionUsd: nextDay && makerProvider === "claude" ? 0.3 : 0.2,
  makerBinding: nextDay ? makerBinding : null,
  scope: nextDay
    ? "Live pinned Maker executes a supplied fixed build specification; real checkpoint and private daemon restart after simulated next-day expiry, real independent Checker and wide/compact Host browser acceptance. No live planner or unconstrained generation."
    : "Fixed artifact seed (no live Maker or planner), real native Checker Phase 1, real host Chrome at wide/compact, fresh real native Phase 2 and production BoundExecutor acceptance. Does not claim a full generated Factory run.",
  phases: [],
  nextDayCheckpoint: nextDay,
};
if (process.argv.includes("--host-only")) {
  report.modelInference = false;
  report.scope =
    "Only the fixed shipped HTTP server and real wide/compact Chrome; no agent, Maker or planner.";
  try {
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(cwd, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, content);
    }
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    await writeFile(path.join(cwd, ".openfactory/intent-contract.v1.json"), JSON.stringify(intent));
    report.fixtureHttpTests = execFileSync(process.execPath, ["test.mjs"], {
      cwd,
      timeout: 15000,
      encoding: "utf8",
    }).trim();
    const { runHostBrowserVerification } = await load(
      plugin,
      "src/execution/host-browser-verification.server.ts",
    );
    const { hostBrowserRequestDigest } = await load(
      plugin,
      "src/execution/host-browser-verification.shared.ts",
    );
    const host = await runHostBrowserVerification({
      factoryId,
      stationId: "station_checker",
      repoRoot: cwd,
      cwd,
      captureDigest: createHash("sha256").update(JSON.stringify(files)).digest("hex"),
      request,
      requestDigest: hostBrowserRequestDigest(request),
      signal: AbortSignal.timeout(60000),
      verifyUnchanged: async () => {
        for (const [name, content] of Object.entries(files))
          if ((await readFile(path.join(cwd, name), "utf8")) !== content) return false;
        return true;
      },
    });
    report.host = host;
    assert.equal(host.receipt.status, "passed");
    const { PNG } = require("pngjs");
    for (const scenario of host.receipt.scenarios) {
      const png = PNG.sync.read(await readFile(scenario.screenshot.path));
      const offset = (12 * png.width + 12) * 4;
      if (scenario.outcomeId === "archive") {
        let textPixels = 0;
        for (let i = 0; i < png.data.length / 2; i += 4)
          if (png.data[i] === 248 && png.data[i + 1] === 250 && png.data[i + 2] === 252)
            textPixels += 1;
        assert(
          textPixels > 20,
          "Archive screenshot must contain its visible white heading/content",
        );
      } else assert.deepEqual([...png.data.subarray(offset, offset + 4)], [251, 208, 36, 255]);
    }
    report.passed = true;
    console.log(
      "Fixed fixture HTTP, all browser steps and initial-viewport pixels passed without model calls.",
    );
  } catch (error) {
    report.error = String(error.stack || error);
    console.error(error);
  }
  await writeFile(
    path.join(evidence, "host-only-checker-browser.json"),
    JSON.stringify(report, null, 2),
  );
  process.exit(report.passed ? 0 : 1);
}

let daemon, client, artifacts, liveEngine;
const modelBindings = nextDay ? [binding, makerBinding] : [binding];
const testSignal = AbortSignal.timeout(nextDay ? 480000 : 240000);
const artifactStores = [];
try {
  await initEmptyGitDirectory(cwd);
  execFileSync("git", ["config", "user.name", "Checker fixture"], { cwd });
  execFileSync("git", ["config", "user.email", "fixture@example.invalid"], { cwd });
  daemon = await startIsolatedHostDaemon("checker-browser-" + randomUUID(), {
    openkalsHome: home,
    preserveHome: true,
    processSignalIsolation: "per-runtime",
    environment: { OPENKALS_DESKTOP_MANAGED: "1", OPENKALS_NODE_ENV: "production" },
  });
  assert.notEqual(daemon.port, 6767);
  report.port = daemon.port;
  client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    clientId: "checker-browser-proof",
    reconnect: { enabled: false },
  });
  await client.connect();
  async function makeHarness() {
    const base = createOpenKalsAgentHost(createopenKalsApi(client));
    const host = {
      ...base,
      async create(input) {
        assert(modelBindings.includes(input.provider), "Only pinned Luna and Haiku may be created");
        (report.created ??= []).push({ provider: input.provider, labels: input.labels });
        const agent = await base.create(input);
        return {
          ...agent,
          async send(text, options) {
            await agent.send(text, options);
            if (provider === "codex" && input.provider === binding && !report.commentDelivered) {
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
    const real = createOpenKalsStationExecutor({
      host,
      capabilities: withBindingCapabilities(
        loadProviderCapabilities(),
        Object.fromEntries(modelBindings.map((b) => [b, b.split("/")[0]])),
      ),
      health: createProviderHealthTracker({ cooldownMs: 60000 }),
      pool: modelBindings,
      factoryId,
      cwd,
      maxProviderAttempts: 1,
      modeIdFor: (b) => (b.startsWith("codex/") ? "full-access" : "bypassPermissions"),
      thinkingOptionIdFor: () => "low",
      stationGuidance: async () => ({
        verification:
          "This is a fixed protocol regression fixture. Independently inspect the supplied local source and the exact approved journey. Leave browser observations for the Host in Phase 1; in Phase 2 inspect the immutable receipt and its actual screenshots. Reject observed fixture failures. Do not add unrelated product requirements.",
        handoff:
          "Return the typed phase contract with honest evidence. Do not change the fixture or its goal.",
        skills: [],
      }),
    });
    const inner = {
      async run(task, signal) {
        if (task.authority === "write") {
          if (nextDay) {
            assert.equal(task.provider, makerBinding);
            const made = await real.run(
              {
                ...task,
                prompt:
                  "This is a controlled checkpoint-recovery test. Use Bash to run this supplied build program exactly once: " +
                  [process.execPath, fixtureWriterPath, fixtureSpecPath, task.cwd]
                    .map(shellQuote)
                    .join(" ") +
                  '. It writes the complete approved file map and tests the actual shipped HTTP server. Do not rewrite its files manually, delegate, use a browser, or start a server. Browser work belongs to Host and Checker. After the command succeeds return {"ok":true}.',
              },
              AbortSignal.any([signal, testSignal]),
            );
            report.phases.push({
              scope: task.goalScope,
              provider: makerBinding,
              agentId: made.agentId,
              exitStatus: made.exitStatus,
            });
            assert.equal(made.exitStatus, "completed", made.rawText);
            for (const [name, content] of Object.entries(files)) {
              const actual = await readFile(path.join(task.cwd, name), "utf8");
              // Station guidance adds role checklists to docs; product/test bytes stay fixed.
              if (name.startsWith("docs/") || name.startsWith("openwiki/") || name === "README.md")
                assert(actual.trim().length > 0, name + " documentation exists");
              else assert.equal(actual, content, name + " fixture bytes");
            }
            report.fixtureHttpTests = execFileSync(process.execPath, ["test.mjs"], {
              cwd: task.cwd,
              timeout: 15000,
              encoding: "utf8",
            }).trim();
            return made;
          }
          for (const [name, content] of Object.entries(files)) {
            const file = path.join(task.cwd, name);
            await mkdir(path.dirname(file), { recursive: true });
            await writeFile(file, content);
          }
          report.fixtureHttpTests = execFileSync(process.execPath, ["test.mjs"], {
            cwd: task.cwd,
            timeout: 15000,
            encoding: "utf8",
          }).trim();
          return {
            stationId: task.stationId,
            exitStatus: "completed",
            outcome: "completed",
            rawText: '{"ok":true}',
          };
        }
        assert.equal(task.provider, binding);
        const nativeTask =
          task.goalScope === "app_checker_phase_1"
            ? {
                ...task,
                prompt:
                  task.prompt +
                  "\n\nControlled fixture acceptance: preserve all SIX supplied scenarios, covering archive, return and reload at BOTH 1280x800 and 390x844. Do not reduce this matrix to one viewport per outcome. Inspect the source, then request exactly this Host journey: " +
                  envelope,
              }
            : task;
        const result = await real.run(nativeTask, signal).catch((error) => {
          report.nativeErrorStack = String(error.stack || error);
          throw error;
        });
        report.phases.push({
          scope: task.goalScope,
          agentId: result.agentId,
          exitStatus: result.exitStatus,
          rawText: result.rawText,
        });
        await writeFile(
          path.join(evidence, `${provider}-checker-browser-progress.json`),
          JSON.stringify(report, null, 2),
        );
        return result;
      },
    };
    artifacts = await createGitArtifactStore({ repoRoot: cwd });
    artifactStores.push(artifacts);
    const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
    const bound = createBoundStationExecutor({
      inner,
      artifacts,
      knowledge: {
        generate: async () => ({ revision: "1" }),
        list: async () => [],
        read: async () => ({ body: "" }),
      },
      pack: pack.pack,
      packRoot: pack.root,
      factoryId,
      repoRoot: cwd,
      requiredHostBrowserStationId: "station_checker",
      timeoutMs: nextDay ? undefined : 240000,
      approvedIntent: { schemaVersion: 1, factoryId, digest: intentContractDigest(intent), intent },
    });
    return { bound, pack };
  }
  let { bound, pack } = await makeHarness();
  let result;
  if (nextDay) {
    const { createNativeWorkflowEngine, createEngineContext, detachNativeEngineRun } = await load(
      plugin,
      "src/engine/native-engine.server.ts",
    );
    const { persistNativeCheckpointSync, loadNativeCheckpoint } = await load(
      plugin,
      "src/engine/native-checkpoint-io.server.ts",
    );
    const { softwareApplicationPreset } = await load(plugin, "src/assemblies/presets.shared.ts");
    const { utimes } = await import("node:fs/promises");
    const checkpoints = new Map(),
      checkpointRoot = path.join(root, "engine-checkpoint");
    await mkdir(checkpointRoot);
    const selected = softwareApplicationPreset({
      packDigest: pack.digest,
      defaultMakerProvider: makerBinding,
      documentationProvider: makerBinding,
      providerPool: modelBindings,
      resolvedProviderClasses: { claude: "anthropic-claude", codex: "openai-codex" },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    let heldResolve;
    const held = new Promise((resolve) => {
      heldResolve = resolve;
    });
    const firstExecutor = {
      ...bound,
      async run(task, signal) {
        if (task.stationId === "station_checker") {
          heldResolve();
          return new Promise((resolve) =>
            signal.addEventListener(
              "abort",
              () =>
                resolve({
                  stationId: task.stationId,
                  rawText: "",
                  exitStatus: "canceled",
                  outcome: "blocked",
                }),
              { once: true },
            ),
          );
        }
        return bound.run(task, AbortSignal.any([signal, testSignal]));
      },
    };
    const plan = {
      revision: 1,
      resolvedAssurance: "independent",
      stations: [
        {
          stationId: "station_fixture",
          role: "implementation",
          skillId: "implementation",
          provider: makerBinding,
          independenceClass: makerProvider === "codex" ? "openai-codex" : "anthropic-claude",
          providerPin: "required",
          authority: "write",
          parallelizable: false,
          reviewsOutput: null,
        },
        {
          stationId: "station_checker",
          role: "checking",
          skillId: "product-checker",
          provider: binding,
          independenceClass: provider === "codex" ? "openai-codex" : "anthropic-claude",
          providerPin: "required",
          authority: "verify",
          parallelizable: false,
          reviewsOutput: "implementation",
        },
      ],
    };
    const persist = (checkpoint) => persistNativeCheckpointSync(checkpointRoot, checkpoint);
    const engine = createNativeWorkflowEngine({ checkpoints, persistCheckpoint: persist });
    liveEngine = { engine, detach: () => detachNativeEngineRun(engine, factoryId) };
    const first = await engine.start(
      { factoryId, assembly: selected, plan, cwd, goal: intent.originalGoal },
      createEngineContext(firstExecutor),
    );
    await Promise.race([
      held,
      first.done.then((x) => {
        throw Error("Maker did not reach Checker checkpoint: " + JSON.stringify(x));
      }),
      new Promise((_, reject) =>
        testSignal.addEventListener("abort", () => reject(Error("Outer test deadline")), {
          once: true,
        }),
      ),
    ]);
    detachNativeEngineRun(engine, factoryId);
    const checkpoint = await loadNativeCheckpoint(checkpointRoot);
    assert(checkpoint && checkpoint.tasks[0].status === "completed");
    const yesterday = Date.now() - 86400000;
    delete checkpoint.assembly.executionPolicyVersion;
    Object.assign(checkpoint.assembly.limits, {
      stationTimeoutMinutes: 45,
      maxWallTimeMinutes: 180,
      maxGenerationsPerRole: 5,
    });
    checkpoint.recoveryDeadline = { kind: "recorded", at: yesterday };
    for (const task of checkpoint.tasks)
      task.recoveryDeadline = { kind: "recorded", at: yesterday };
    checkpoint.tasks[1].attempts = 11;
    checkpoint.tasks[1].generation = 11;
    persist(checkpoint);
    await utimes(
      path.join(checkpointRoot, "engine-checkpoint.json"),
      yesterday / 1000,
      yesterday / 1000,
    );
    const preservedMaker = JSON.stringify(checkpoint.tasks[0]);
    const captureMetadata = await readFile(
      path.join(cwd, ".openfactory/module-captures.json"),
      "utf8",
    );
    report.beforeCheckpoint = checkpoint;
    report.makerCaptureMetadataBefore = captureMetadata;
    await client.close();
    await daemon.restart();
    report.daemonRestarted = true;
    client = new DaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      clientId: "next-day-restored",
      reconnect: { enabled: false },
    });
    await client.connect();
    ({ bound } = await makeHarness());
    const restored = await loadNativeCheckpoint(checkpointRoot);
    assert.equal(JSON.stringify(restored.tasks[0]), preservedMaker);
    const restoredEngine = createNativeWorkflowEngine({
      checkpoints: new Map([[factoryId, restored]]),
      persistCheckpoint: persist,
    });
    liveEngine = {
      engine: restoredEngine,
      detach: () => detachNativeEngineRun(restoredEngine, factoryId),
    };
    let checkerRuns = 0;
    const restoredExecutor = {
      ...bound,
      async run(task, signal) {
        assert.equal(task.stationId, "station_checker", "Completed Maker must never rerun");
        assert.equal(task.provider, binding);
        assert.equal(task.providerPin, "required");
        assert.deepEqual(task.recoveryDeadline, { kind: "unbounded" });
        assert.deepEqual(task.recoveryParentAttempts, { kind: "unbounded" });
        assert.equal(task.timeoutMs, undefined);
        checkerRuns++;
        result = await bound.run(
          {
            ...task,
            freshSession: true,
            prompt:
              "Independently inspect the supplied source fixture. Phase 1 must request this exact source-backed Host journey; Phase 2 must inspect the actual receipt and screenshots. Do not change files or expand scope. " +
              envelope,
          },
          AbortSignal.any([signal, testSignal]),
        );
        return result;
      },
    };
    const resumed = await restoredEngine.restore(
      { factoryId, epoch: 2 },
      createEngineContext(restoredExecutor),
    );
    await Promise.race([
      resumed.done,
      new Promise((_, reject) =>
        testSignal.addEventListener("abort", () => reject(Error("Outer test deadline")), {
          once: true,
        }),
      ),
    ]);
    const after = await loadNativeCheckpoint(checkpointRoot);
    report.afterCheckpoint = after;
    report.restoredCheckerRuns = checkerRuns;
    report.completedMakerPreserved = JSON.stringify(after.tasks[0]) === preservedMaker;
    report.makerCaptureMetadataUnchanged =
      (await readFile(path.join(cwd, ".openfactory/module-captures.json"), "utf8")) ===
      captureMetadata;
    assert(report.completedMakerPreserved);
    assert(report.makerCaptureMetadataUnchanged);
    assert.equal(checkerRuns, 1);
    assert(
      after.tasks.every((task) => task.status === "completed"),
      "Restored Factory must complete both stations",
    );
    report.scope =
      "Live opposite-family Luna/Haiku Maker writes a fixed specification; real file checkpoint with legacy expired deadlines and 11 attempts; private daemon restart; unchanged completed Maker; native independent Checker Phase 1, real wide/compact browser and fresh Phase 2. No live planner or unconstrained product-generation claim.";
  } else {
    await bound.run(
      {
        stationId: "station_fixture",
        skillId: "implementation",
        provider: binding,
        prompt: "Seed the reviewed immutable fixture (no model).",
        role: "implementation",
        outputSchema: { type: "object" },
        authority: "write",
      },
      new AbortController().signal,
    );
    result = await bound.run(
      {
        stationId: "station_checker",
        skillId: "product-checker",
        provider: binding,
        providerPin: "required",
        role: "checking",
        outputSchema: { type: "object" },
        sourceRole: "checking",
        authority: "verify",
        freshSession: true,
        goal: intent.originalGoal,
        prompt:
          "Independently inspect the assigned capture; batch index.html, server.mjs, test.mjs, README.md, docs/*.md and openwiki/*.md into one source read. This fixed diagnostic fixture has three approved browser outcomes and no persistence, deployment or external service requirement. Do not change files. Phase 1 cannot claim browser acceptance; request the Host to perform this exact source-backed journey using the following complete envelope after reading the source: " +
          envelope,
      },
      new AbortController().signal,
    );
  }
  report.result = result;
  assert.equal(result.exitStatus, "completed");
  const reviewed = JSON.parse(extractJsonObject(result.rawText));
  assert.equal(reviewed.verdict, "accept");
  assert.deepEqual(reviewed.blocking, []);
  assert.equal(reviewed.hostVerificationEvidence.receipt.status, "passed");
  assert.equal(reviewed.hostVerificationEvidence.receipt.artifactUnchanged, true);
  assert.deepEqual(
    reviewed.hostVerificationEvidence.receipt.scenarios.map((s) => s.status),
    Array(6).fill("passed"),
  );
  assert.deepEqual(
    report.phases
      .filter(
        (p) =>
          p.agentId !==
          report.beforeCheckpoint?.tasks.find((t) => t.id === "station_fixture")?.resolvedBinding
            ?.agentId,
      )
      .map((p) => p.scope),
    ["app_checker_phase_1", "app_checker_phase_2"],
  );
  const checkerPhases = report.phases.filter(
    (p) =>
      p.agentId !==
      report.beforeCheckpoint?.tasks.find((t) => t.id === "station_fixture")?.resolvedBinding
        ?.agentId,
  );
  assert.notEqual(checkerPhases[0].agentId, checkerPhases[1].agentId);
  if (provider === "codex") assert.equal(report.commentDelivered, true);
  if (nextDay) report.nextDayAcceptance = await assertNextDayAcceptance(report);
  report.passed = true;
  console.log(`Real ${model} Phase 1 -> wide/compact browser -> fresh Phase 2 acceptance passed.`);
} catch (error) {
  report.error = String(error.stack || error);
  console.error(error);
  process.exitCode = 1;
} finally {
  for (const close of [
    () => liveEngine?.detach(),
    () => client?.close(),
    () => daemon?.close(),
    () => artifacts?.disposeFactory(factoryId),
  ]) {
    try {
      await close();
    } catch (error) {
      report.cleanupError = String(error);
      report.passed = false;
      process.exitCode = 1;
    }
  }
  await writeFile(
    path.join(evidence, `${provider}-checker-browser.json`),
    JSON.stringify(report, null, 2) + "\n",
  );
}
