import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const pluginRoot = fileURLToPath(new URL("../", import.meta.url));
const suffix = path.basename(pluginRoot).replace(/^Software-Factory-Plugins/, "");
const hostRoot =
  process.env.OPENKALS_ROOT ?? path.join(path.dirname(pluginRoot), `openKals${suffix}`);
const hostRequire = createRequire(path.join(hostRoot, "package.json"));
const { build } = hostRequire("esbuild");
const { chromium } = hostRequire("playwright");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const repository = (host = "host-a", workspace = "workspace-a", cwd = "/owned/a") =>
  JSON.stringify([host, workspace, cwd]);
const A = "factory_aaaaaaaaaaaa",
  B = "factory_bbbbbbbbbbbb";
const report = (state, generatedAt = null) => ({
  state,
  generatedAt,
  coverage: null,
  readiness: null,
  findings: [],
  error: null,
});

async function render(page, changes = {}) {
  await page.evaluate((input) => window.factoryAidaLifecycleProbe.render(input), {
    scope: repository(),
    factoryId: null,
    sourceReady: false,
    checkpointToken: null,
    checkpointLabel: "Controlled checkpoint input, not saved workers",
    supported: true,
    ...changes,
  });
}
async function stateIs(page, kind) {
  await page.waitForFunction(
    (value) => document.querySelector('[data-testid="lifecycle-state"]')?.textContent === value,
    kind,
    { timeout: 1500 },
  );
}
async function calls(page, operation) {
  return page.evaluate(
    (kind) =>
      window.factoryAidaLifecycleProbe.calls().filter((call) => !kind || call.operation === kind),
    operation,
  );
}
async function count(page, operation, expected) {
  await page.waitForFunction(
    ({ operation, expected }) =>
      window.factoryAidaLifecycleProbe.calls().filter((call) => call.operation === operation)
        .length === expected,
    { operation, expected },
    { timeout: 4500 },
  );
}
async function resolve(page, id, value) {
  await page.evaluate(({ id, value }) => window.factoryAidaLifecycleProbe.resolve(id, value), {
    id,
    value,
  });
}
async function reject(page, id) {
  await page.evaluate(
    (id) => window.factoryAidaLifecycleProbe.reject(id, "CONTROLLED late old rejection"),
    id,
  );
}
async function paint(page) {
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
}
async function click(page) {
  const expectedStarts = (await calls(page, "start")).length + 1;
  await page.getByRole("button", { name: "Run inspection" }).click();
  await count(page, "start", expectedStarts);
  return (await calls(page, "start")).at(-1);
}
async function initializeWithoutCachedReport(page, changes = {}) {
  await render(page, changes);
  await count(page, "status", 1);
  const initial = (await calls(page, "status"))[0];
  await resolve(page, initial.id, report("error"));
  await paint(page);
  return initial;
}
async function staysReport(page, generatedAt) {
  await paint(page);
  await stateIs(page, "report");
  const parsed = JSON.parse(await page.getByTestId("lifecycle-report").textContent());
  assert.equal(parsed.report.generatedAt, generatedAt);
}

test(
  "Inspector binding adoption preserves accepted work while true ownership changes fence it",
  { timeout: 45000 },
  async () => {
    const sourcePaths = [
      "src/factory-aida-session.client.ts",
      "src/factory-ui.client.tsx",
      "src/test-fixtures/factory-aida-session.lifecycle.tsx",
    ].map((file) => path.join(pluginRoot, file));
    const inputs = Object.fromEntries(
      await Promise.all(sourcePaths.map(async (file) => [file, sha(await readFile(file))])),
    );
    const artifactDir =
      process.env.FACTORY_AIDA_BINDING_ARTIFACT_DIR ??
      (await mkdtemp(path.join(tmpdir(), "factory-aida-binding-")));
    if (process.env.FACTORY_AIDA_BINDING_ARTIFACT_DIR) await mkdir(artifactDir);
    const receipt = {
      scope:
        "Controlled typed repoInsights port, actual hook/fixture, real ReactDOM and Chromium. Not actual repository, provider, saved-worker checkpoint or packaged RPC proof.",
      inputSha256: inputs,
      stages: [],
      errors: [],
      blockedRequests: [],
      passed: false,
    };
    const bundle = await build({
      stdin: {
        contents: `import {createRoot} from "react-dom/client";import {flushSync} from "react-dom";import {mountLifecycleProbe} from ${JSON.stringify(sourcePaths[2])};mountLifecycleProbe({createRoot,flushSync});`,
        resolveDir: hostRoot,
        sourcefile: "actual-inspector-binding-entry.tsx",
        loader: "tsx",
      },
      bundle: true,
      write: false,
      platform: "browser",
      format: "iife",
      jsx: "transform",
      define: { "process.env.NODE_ENV": '"development"' },
      plugins: [
        {
          name: "one-real-react",
          setup(builder) {
            builder.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/ }, ({ path: name }) => ({
              path: hostRequire.resolve(name),
            }));
          },
        },
      ],
    });
    const browser = await chromium.launch({
      headless: true,
      ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
    });
    receipt.browserVersion = browser.version();
    const contexts = [];
    const pageFor = async () => {
      const context = await browser.newContext({ serviceWorkers: "block" });
      contexts.push(context);
      const page = await context.newPage();
      page.on("pageerror", (error) => receipt.errors.push(error.message));
      await page.route("**/*", async (route) => {
        receipt.blockedRequests.push(route.request().url());
        await route.abort();
      });
      await page.setContent('<div id="root"></div>');
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      return page;
    };
    const capture = async (page, label) => {
      const file = path.join(artifactDir, `${label}.png`);
      const bytes = await page.screenshot({ path: file });
      receipt.stages.push({
        label,
        passed: true,
        calls: await calls(page),
        state: await page.getByTestId("lifecycle-state").textContent(),
        reason: await page.getByTestId("lifecycle-reason").textContent(),
        screenshot: { file, sha256: sha(bytes) },
      });
    };
    try {
      const heldStart = await pageFor();
      await initializeWithoutCachedReport(heldStart);
      const heldStartCall = await click(heldStart);
      await render(heldStart, { factoryId: A });
      await stateIs(heldStart, "analyzing");
      assert.equal(
        await heldStart.getByRole("button", { name: "Run inspection" }).isDisabled(),
        true,
      );
      await resolve(heldStart, heldStartCall.id, report("pending"));
      await count(heldStart, "status", 2);
      await resolve(heldStart, (await calls(heldStart, "status"))[1].id, report("ready", 11));
      await staysReport(heldStart, 11);
      assert.equal((await calls(heldStart, "start")).length, 1);
      await capture(heldStart, "adoption-while-start-unresolved");

      const heldPoll = await pageFor();
      await initializeWithoutCachedReport(heldPoll);
      const heldPollStart = await click(heldPoll);
      await resolve(heldPoll, heldPollStart.id, report("pending"));
      await count(heldPoll, "status", 2);
      const activePoll = (await calls(heldPoll, "status"))[1];
      await render(heldPoll, { factoryId: A });
      await resolve(heldPoll, activePoll.id, report("ready", 12));
      await staysReport(heldPoll, 12);
      assert.equal((await calls(heldPoll, "start")).length, 1);
      assert.equal((await calls(heldPoll, "status")).length, 2);
      await capture(heldPoll, "adoption-while-status-unresolved");

      const ready = await pageFor();
      await initializeWithoutCachedReport(ready);
      const readyStart = await click(ready);
      await resolve(ready, readyStart.id, report("ready", 13));
      await staysReport(ready, 13);
      await render(ready, { factoryId: A });
      await staysReport(ready, 13);
      assert.equal((await calls(ready, "start")).length, 1);
      assert.equal((await calls(ready, "status")).length, 1);
      await capture(ready, "adoption-preserves-ready-report");

      for (const [label, next] of [
        ["factory", { factoryId: B }],
        ["host", { scope: repository("host-b"), factoryId: A }],
        ["workspace", { scope: repository("host-a", "workspace-b"), factoryId: A }],
        ["cwd", { scope: repository("host-a", "workspace-a", "/owned/b"), factoryId: A }],
      ]) {
        for (const outcome of ["success", "error"]) {
          const page = await pageFor();
          await initializeWithoutCachedReport(page, { factoryId: A });
          const oldStart = await click(page);
          await render(page, next);
          await stateIs(page, "waiting");
          await count(page, "status", 2);
          await resolve(page, (await calls(page, "status"))[1].id, report("error"));
          const currentStart = await click(page);
          await resolve(page, currentStart.id, report("ready", 20));
          await staysReport(page, 20);
          if (outcome === "success") await resolve(page, oldStart.id, report("ready", 999));
          else await reject(page, oldStart.id);
          await staysReport(page, 20);
          assert.equal((await calls(page, "start")).length, 2);
          assert.equal((await calls(page, "status")).length, 2);
          await capture(page, `true-${label}-change-fences-start-${outcome}`);
        }
      }

      for (const outcome of ["success", "error"]) {
        const page = await pageFor();
        await initializeWithoutCachedReport(page, { factoryId: A });
        const oldStart = await click(page);
        await resolve(page, oldStart.id, report("pending"));
        await count(page, "status", 2);
        const oldPoll = (await calls(page, "status"))[1];
        await render(page, { factoryId: B });
        await count(page, "status", 3);
        await resolve(page, (await calls(page, "status"))[2].id, report("error"));
        const newer = await click(page);
        await resolve(page, newer.id, report("ready", 21));
        if (outcome === "success") await resolve(page, oldPoll.id, report("ready", 999));
        else await reject(page, oldPoll.id);
        await staysReport(page, 21);
        assert.equal((await calls(page, "status")).length, 3);
        await capture(page, `factory-change-fences-inflight-poll-${outcome}`);
      }

      const cleared = await pageFor();
      await initializeWithoutCachedReport(cleared, { factoryId: A });
      const oldFactoryStart = await click(cleared);
      await render(cleared, { factoryId: null });
      await stateIs(cleared, "waiting");
      await count(cleared, "status", 2);
      await resolve(cleared, (await calls(cleared, "status"))[1].id, report("error"));
      await paint(cleared);
      const noFactoryStart = await click(cleared);
      await render(cleared, { factoryId: B });
      await reject(cleared, oldFactoryStart.id);
      await stateIs(cleared, "analyzing");
      await resolve(cleared, noFactoryStart.id, report("ready", 30));
      await staysReport(cleared, 30);
      assert.equal((await calls(cleared, "start")).length, 2);
      await capture(cleared, "clear-invalidates-A-fresh-manual-adopts-B");

      const capability = await pageFor();
      await initializeWithoutCachedReport(capability, { factoryId: A });
      const capabilityStart = await click(capability);
      await render(capability, { factoryId: A, supported: false });
      await stateIs(capability, "unsupported");
      await resolve(capability, capabilityStart.id, report("ready", 999));
      await paint(capability);
      await stateIs(capability, "unsupported");
      await render(capability, { factoryId: A });
      await count(capability, "status", 2);
      await resolve(capability, (await calls(capability, "status"))[1].id, report("error"));
      await stateIs(capability, "waiting");
      assert.equal((await calls(capability, "start")).length, 1);
      const capabilityRetry = await click(capability);
      await resolve(capability, capabilityRetry.id, report("ready", 31));
      await staysReport(capability, 31);
      await capture(capability, "capability-restore-never-revives-old-generation");

      const checkpoint = await pageFor();
      await initializeWithoutCachedReport(checkpoint);
      const checkpointStart = await click(checkpoint);
      await resolve(checkpoint, checkpointStart.id, report("pending"));
      const bound = {
        factoryId: A,
        sourceReady: true,
        checkpointToken: "controlled-two",
        checkpointLabel: "CONTROLLED two stations input",
      };
      await render(checkpoint, bound);
      await render(checkpoint, bound);
      await render(checkpoint, {
        ...bound,
        checkpointToken: "controlled-four",
        checkpointLabel: "CONTROLLED four stations input",
      });
      assert.equal((await calls(checkpoint, "start")).length, 1);
      await count(checkpoint, "status", 2);
      await resolve(checkpoint, (await calls(checkpoint, "status"))[1].id, report("ready", 40));
      await count(checkpoint, "start", 2);
      assert.equal(
        await checkpoint.getByTestId("lifecycle-reason").textContent(),
        "CONTROLLED four stations input",
      );
      await resolve(checkpoint, (await calls(checkpoint, "start"))[1].id, report("ready", 41));
      await staysReport(checkpoint, 41);
      await render(checkpoint, {
        ...bound,
        checkpointToken: "controlled-four",
        checkpointLabel: "CONTROLLED four stations input",
      });
      await render(checkpoint, bound);
      assert.equal((await calls(checkpoint, "start")).length, 2);
      await click(checkpoint);
      await render(checkpoint, {
        ...bound,
        checkpointToken: "controlled-six",
        checkpointLabel: "CONTROLLED six stations input",
      });
      const oldManual = (await calls(checkpoint, "start"))[2];
      await render(checkpoint, { factoryId: B });
      await resolve(checkpoint, oldManual.id, report("ready", 999));
      await paint(checkpoint);
      await stateIs(checkpoint, "waiting");
      assert.equal((await calls(checkpoint, "start")).length, 3);
      await capture(checkpoint, "adoption-checkpoint-latest-coalesces-switch-cancels");

      const prEpoch = await pageFor();
      await render(prEpoch, { sourceReady: true, factoryId: A });
      await count(prEpoch, "status", 1);
      await resolve(prEpoch, (await calls(prEpoch, "status"))[0].id, report("error"));
      await count(prEpoch, "start", 1);
      await stateIs(prEpoch, "analyzing");
      assert.equal(
        await prEpoch.getByTestId("lifecycle-reason").textContent(),
        "Repository opened",
      );
      await resolve(prEpoch, (await calls(prEpoch, "start"))[0].id, report("pending"));
      await count(prEpoch, "status", 2);
      const stalePrPoll = (await calls(prEpoch, "status"))[1];
      await render(prEpoch, { sourceReady: true, factoryId: B });
      await count(prEpoch, "status", 3);
      await resolve(prEpoch, (await calls(prEpoch, "status"))[2].id, report("error"));
      await count(prEpoch, "start", 2);
      await stateIs(prEpoch, "analyzing");
      assert.equal(
        await prEpoch.getByTestId("lifecycle-reason").textContent(),
        "Repository opened",
      );
      await resolve(prEpoch, stalePrPoll.id, report("ready", 999));
      await paint(prEpoch);
      await stateIs(prEpoch, "analyzing");
      const newPrStart = (await calls(prEpoch, "start"))[1];
      await resolve(prEpoch, newPrStart.id, report("pending"));
      // The state kind and reason never change across this ownership switch.
      // Only the effective ownership epoch can establish B's fresh polling lifetime.
      await count(prEpoch, "status", 4);
      const newPrPoll = (await calls(prEpoch, "status"))[3];
      assert.notEqual(newPrPoll.id, stalePrPoll.id);
      await resolve(prEpoch, newPrPoll.id, report("ready", 49));
      await staysReport(prEpoch, 49);
      assert.equal((await calls(prEpoch, "start")).length, 2);
      await capture(prEpoch, "PR-true-factory-change-same-analyzing-reason-new-poll-epoch");

      const pr = await pageFor();
      await render(pr, { sourceReady: true });
      await count(pr, "status", 1);
      await resolve(pr, (await calls(pr, "status"))[0].id, report("error"));
      await stateIs(pr, "analyzing");
      assert.equal((await calls(pr, "start")).length, 1);
      await render(pr, { sourceReady: true, factoryId: A });
      assert.equal((await calls(pr, "start")).length, 1);
      await resolve(pr, (await calls(pr, "start"))[0].id, report("ready", 50));
      await staysReport(pr, 50);
      await capture(pr, "PR-initial-auto-scan-adopts-without-duplicate");

      const strict = await pageFor();
      await render(strict, { strictMode: true });
      await stateIs(strict, "waiting");
      await strict.waitForFunction(
        () => window.factoryAidaLifecycleProbe.calls().some((call) => call.operation === "status"),
        null,
        { timeout: 4500 },
      );
      for (const status of await calls(strict, "status")) {
        await resolve(strict, status.id, report("error"));
      }
      await strict.getByRole("button", { name: "Run inspection" }).evaluate((button) => {
        button.click();
        button.click();
      });
      await stateIs(strict, "analyzing");
      assert.equal((await calls(strict, "start")).length, 1);
      await render(strict, { strictMode: true, factoryId: A });
      await resolve(strict, (await calls(strict, "start"))[0].id, report("ready", 51));
      await staysReport(strict, 51);
      await capture(strict, "StrictMode-manual-busy-and-initial-adoption");

      assert.deepEqual(receipt.errors, []);
      assert.deepEqual(receipt.blockedRequests, []);
      receipt.passed = true;
    } catch (error) {
      receipt.errors.push(error.stack ?? String(error));
      throw error;
    } finally {
      for (const context of contexts) await context.close();
      await browser.close();
      for (const [file, expected] of Object.entries(inputs))
        assert.equal(
          sha(await readFile(file)),
          expected,
          "Reviewed input changed during regression",
        );
      await writeFile(
        path.join(artifactDir, "receipt.json"),
        `${JSON.stringify(receipt, null, 2)}\n`,
        { flag: "wx" },
      );
    }
  },
);
