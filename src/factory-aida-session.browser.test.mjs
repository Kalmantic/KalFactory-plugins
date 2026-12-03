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
let artifactDir;
if (process.env.FACTORY_AIDA_LIFECYCLE_ARTIFACT_DIR) {
  artifactDir = process.env.FACTORY_AIDA_LIFECYCLE_ARTIFACT_DIR;
  await mkdir(artifactDir);
} else {
  artifactDir = await mkdtemp(path.join(tmpdir(), "factory-aida-lifecycle-"));
}

function report(state, generatedAt = state === "pending" ? null : 1, findings = []) {
  return {
    state,
    generatedAt,
    coverage: null,
    readiness: null,
    findings,
    error: null,
  };
}

async function stateIs(page, kind) {
  await page.waitForFunction(
    (expected) =>
      document.querySelector('[data-testid="lifecycle-state"]')?.textContent === expected,
    kind,
    { timeout: 4_000 },
  );
}

async function render(
  page,
  scope,
  sourceReady,
  checkpointToken = null,
  checkpointLabel = "2 stations completed",
  supported = true,
) {
  await page.evaluate((input) => window.factoryAidaLifecycleProbe.render(input), {
    scope,
    sourceReady,
    checkpointToken,
    checkpointLabel,
    supported,
  });
}

async function afterPaint(page) {
  await page.evaluate(
    () =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
}

async function calls(page, operation = "start") {
  return page.evaluate(
    (kind) => window.factoryAidaLifecycleProbe.calls().filter((call) => call.operation === kind),
    operation,
  );
}

async function resolve(page, id, response) {
  await page.evaluate(
    ({ callId, response }) => window.factoryAidaLifecycleProbe.resolve(callId, response),
    { callId: id, response },
  );
}

async function waitForCallCount(page, operation, count) {
  await page.waitForFunction(
    ({ operation, count }) =>
      window.factoryAidaLifecycleProbe.calls().filter((call) => call.operation === operation)
        .length === count,
    { operation, count },
    { timeout: 4_500 },
  );
}

async function assertReport(page, generatedAt, findings, error = null) {
  await stateIs(page, "report");
  if (error !== null) {
    await page.waitForFunction(
      (expected) => {
        const text = document.querySelector('[data-testid="lifecycle-report"]')?.textContent;
        return text ? JSON.parse(text).report?.error === expected : false;
      },
      error,
      { timeout: 2_000 },
    );
  }
  const state = JSON.parse(await page.getByTestId("lifecycle-report").textContent());
  assert.equal(state.report.generatedAt, generatedAt);
  assert.deepEqual(state.report.findings, findings);
  assert.equal(state.report.error, error);
}

async function initializeWithoutCachedReport(page, scope, sourceReady, checkpointToken = null) {
  await render(page, scope, sourceReady, checkpointToken);
  await waitForCallCount(page, "status", 1);
  const initialStatus = (await calls(page, "status"))[0];
  await resolve(page, initialStatus.id, report("error"));
  await afterPaint(page);
  return initialStatus;
}

test(
  "actual Inspector hook supports bounded manual lifecycle with a controlled port in Chromium",
  {
    timeout: 30_000,
  },
  async () => {
    const sourcePath = path.join(pluginRoot, "src/factory-aida-session.client.ts");
    const source = await readFile(sourcePath);
    const sourceSha256 = createHash("sha256").update(source).digest("hex");
    const bundle = await build({
      stdin: {
        contents: `import {createRoot} from "react-dom/client";
import {flushSync} from "react-dom";
import {mountLifecycleProbe} from ${JSON.stringify(path.join(pluginRoot, "src/test-fixtures/factory-aida-session.lifecycle.tsx"))};
mountLifecycleProbe({createRoot,flushSync});`,
        resolveDir: hostRoot,
        sourcefile: "real-react-dom-lifecycle-entry.tsx",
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
          name: "one-real-host-react-runtime",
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
    const receipt = {
      scope:
        "Controlled typed repoInsights port; real hook, React and Chromium. Not a packaged RPC or actual repository-scan proof.",
      sourcePath,
      sourceSha256,
      browserVersion: browser.version(),
      passed: false,
      stages: [],
      errors: [],
    };
    const contexts = [];
    async function pageFor(stage) {
      const context = await browser.newContext();
      contexts.push(context);
      const page = await context.newPage();
      page.on("pageerror", (error) => receipt.errors.push(error.message));
      await page.route("**/*", (route) => route.abort());
      await page.setContent('<div id="root"></div>');
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      receipt.stages.push({ stage, calls: [], screenshot: null });
      return page;
    }
    async function capture(page, stage) {
      const screenshot = path.join(artifactDir, `${stage}.png`);
      await page.screenshot({ path: screenshot });
      const observation = receipt.stages.find((entry) => entry.stage === stage);
      observation.calls = await page.evaluate(() => window.factoryAidaLifecycleProbe.calls());
      observation.screenshot = screenshot;
    }
    try {
      const manual = await pageFor("manual-readiness-poll");
      await initializeWithoutCachedReport(manual, "new-build", false);
      await stateIs(manual, "waiting");
      assert.deepEqual(
        await calls(manual, "start"),
        [],
        "Early New Build does not automatically start an inspection.",
      );
      await manual.getByRole("button", { name: "Run inspection" }).evaluate((button) => {
        button.click();
        button.click();
      });
      assert.deepEqual(
        await calls(manual, "start"),
        [{ id: 2, scope: "new-build", operation: "start", options: { refresh: true } }],
        "Manual inspection before source readiness must call refresh:true exactly once.",
      );
      await stateIs(manual, "analyzing");
      assert.equal(await manual.getByRole("button", { name: "Run inspection" }).isDisabled(), true);
      await resolve(manual, 2, report("pending"));
      await render(manual, "new-build", true, "real-two-station-checkpoint");
      assert.equal(
        (await calls(manual)).length,
        1,
        "A real source checkpoint arriving during the pending manual scan must not cancel or duplicate it.",
      );
      await waitForCallCount(manual, "status", 2);
      const poll = (await calls(manual, "status"))[1];
      await resolve(manual, poll.id, report("ready", 10));
      await waitForCallCount(manual, "start", 2);
      assert.deepEqual((await calls(manual, "start"))[1], {
        id: 4,
        scope: "new-build",
        operation: "start",
        options: { refresh: true },
      });
      assert.equal(
        await manual.getByTestId("lifecycle-reason").textContent(),
        "2 stations completed",
      );
      await resolve(manual, 4, report("ready", 20));
      await stateIs(manual, "report");
      await render(manual, "new-build", true, "real-two-station-checkpoint");
      assert.equal(
        (await calls(manual, "start")).length,
        2,
        "The same real checkpoint cannot start another scan.",
      );
      await capture(manual, "manual-readiness-poll");

      const retry = await pageFor("failure-retry");
      await initializeWithoutCachedReport(retry, "retry-new-build", false);
      await stateIs(retry, "waiting");
      await retry.getByRole("button", { name: "Run inspection" }).click();
      const firstRetryStart = (await calls(retry, "start"))[0];
      await retry.evaluate(
        (id) => window.factoryAidaLifecycleProbe.reject(id, "Controlled failure"),
        firstRetryStart.id,
      );
      await stateIs(retry, "error");
      assert.match(
        await retry.getByTestId("lifecycle-report").textContent(),
        /could not start\. Try again/,
      );
      assert.equal(await retry.getByRole("button", { name: "Run inspection" }).isEnabled(), true);
      await retry.getByRole("button", { name: "Run inspection" }).click();
      assert.deepEqual(await calls(retry, "start"), [
        { id: 2, scope: "retry-new-build", operation: "start", options: { refresh: true } },
        { id: 3, scope: "retry-new-build", operation: "start", options: { refresh: true } },
      ]);
      await resolve(retry, 3, report("ready", 30));
      await stateIs(retry, "report");
      await capture(retry, "failure-retry");

      const restored = await pageFor("cached-status-restore");
      await render(restored, "cached-restore", false);
      await waitForCallCount(restored, "status", 1);
      await resolve(
        restored,
        (await calls(restored, "status"))[0].id,
        report("ready", 101, ["cached finding"]),
      );
      await assertReport(restored, 101, ["cached finding"]);
      assert.equal(
        (await calls(restored, "start")).length,
        0,
        "A cached ready status hydrates without starting a new inspection.",
      );
      assert.equal(await restored.getByTestId("lifecycle-refreshing").textContent(), "idle");
      await capture(restored, "cached-status-restore");

      const pendingRerun = await pageFor("pending-rerun-preserves-cached-report");
      await render(pendingRerun, "pending-rerun", false);
      await waitForCallCount(pendingRerun, "status", 1);
      await resolve(
        pendingRerun,
        (await calls(pendingRerun, "status"))[0].id,
        report("ready", 111, ["kept finding"]),
      );
      await assertReport(pendingRerun, 111, ["kept finding"]);
      await pendingRerun.getByRole("button", { name: "Run inspection" }).click();
      await assertReport(pendingRerun, 111, ["kept finding"]);
      assert.equal(
        await pendingRerun.getByTestId("lifecycle-refreshing").textContent(),
        "refreshing",
      );
      const rerun = (await calls(pendingRerun, "start"))[0];
      await resolve(pendingRerun, rerun.id, report("pending", 111, ["kept finding"]));
      await assertReport(pendingRerun, 111, ["kept finding"]);
      assert.equal(
        await pendingRerun.getByTestId("lifecycle-refreshing").textContent(),
        "refreshing",
      );
      await waitForCallCount(pendingRerun, "status", 2);
      const rerunPoll = (await calls(pendingRerun, "status"))[1];
      await resolve(pendingRerun, rerunPoll.id, report("pending", 111, ["kept finding"]));
      await assertReport(pendingRerun, 111, ["kept finding"]);
      await capture(pendingRerun, "pending-rerun-preserves-cached-report");

      const failedRerun = await pageFor("failed-rerun-keeps-cached-report");
      await render(failedRerun, "failed-rerun", false);
      await waitForCallCount(failedRerun, "status", 1);
      await resolve(
        failedRerun,
        (await calls(failedRerun, "status"))[0].id,
        report("ready", 121, ["old finding"]),
      );
      await failedRerun.getByRole("button", { name: "Run inspection" }).click();
      const failedRerunStart = (await calls(failedRerun, "start"))[0];
      await failedRerun.evaluate(
        (id) => window.factoryAidaLifecycleProbe.reject(id, "Controlled rerun failure"),
        failedRerunStart.id,
      );
      await assertReport(
        failedRerun,
        121,
        ["old finding"],
        "The repo analysis could not start. Try again.",
      );
      assert.equal(await failedRerun.getByTestId("lifecycle-refreshing").textContent(), "idle");
      assert.match(
        await failedRerun.getByTestId("lifecycle-report").textContent(),
        /"generatedAt":121/,
      );
      await capture(failedRerun, "failed-rerun-keeps-cached-report");

      const staleHydration = await pageFor("stale-status-completion-is-fenced");
      await render(staleHydration, "status-owner-a", false);
      await waitForCallCount(staleHydration, "status", 1);
      const staleStatus = (await calls(staleHydration, "status"))[0];
      await render(staleHydration, "status-owner-b", false);
      await waitForCallCount(staleHydration, "status", 2);
      const currentStatus = (await calls(staleHydration, "status"))[1];
      await resolve(staleHydration, currentStatus.id, report("ready", 131, ["current owner"]));
      await assertReport(staleHydration, 131, ["current owner"]);
      await resolve(staleHydration, staleStatus.id, report("ready", 999, ["stale owner"]));
      await afterPaint(staleHydration);
      await assertReport(staleHydration, 131, ["current owner"]);
      assert.equal((await calls(staleHydration, "start")).length, 0);
      await capture(staleHydration, "stale-status-completion-is-fenced");

      const scoped = await pageFor("scope-fence");
      await render(scoped, "old-workspace", true);
      await waitForCallCount(scoped, "status", 1);
      const oldOwnerStatus = (await calls(scoped, "status"))[0];
      await resolve(scoped, oldOwnerStatus.id, report("error"));
      await waitForCallCount(scoped, "start", 1);
      assert.deepEqual(
        await calls(scoped, "start"),
        [{ id: 2, scope: "old-workspace", operation: "start", options: null }],
        "PR source-ready initialization retains the original automatic start path.",
      );
      await render(scoped, "old-workspace", true, "old-queued-checkpoint");
      await render(scoped, "new-workspace", false);
      await stateIs(scoped, "waiting");
      await waitForCallCount(scoped, "status", 2);
      const newOwnerStatus = (await calls(scoped, "status"))[1];
      await resolve(scoped, newOwnerStatus.id, report("error"));
      await afterPaint(scoped);
      await scoped.getByRole("button", { name: "Run inspection" }).click();
      const newOwnerManual = (await calls(scoped, "start"))[1];
      await resolve(scoped, newOwnerManual.id, report("ready", 40));
      await stateIs(scoped, "report");
      await resolve(scoped, 2, { ...report("error"), error: "Late old workspace failure" });
      await afterPaint(scoped);
      assert.equal(await scoped.getByTestId("lifecycle-state").textContent(), "report");
      assert.match(await scoped.getByTestId("lifecycle-report").textContent(), /"generatedAt":40/);
      assert.doesNotMatch(await scoped.getByTestId("lifecycle-report").textContent(), /Late old/);
      assert.equal(
        (await calls(scoped, "start")).length,
        2,
        "A queued old-workspace checkpoint cannot dispatch in the new scope.",
      );
      await capture(scoped, "scope-fence");
      const archived = await pageFor("archive-cancels-queued-checkpoint");
      await render(archived, "archive-run", true);
      await waitForCallCount(archived, "status", 1);
      const archiveInitialStatus = (await calls(archived, "status"))[0];
      await resolve(archived, archiveInitialStatus.id, report("error"));
      await waitForCallCount(archived, "start", 1);
      const archiveStart = (await calls(archived, "start"))[0];
      await resolve(archived, archiveStart.id, report("pending"));
      await stateIs(archived, "analyzing");
      await render(archived, "archive-run", true, "archive-real-checkpoint");
      await render(archived, "archive-run", true);
      await waitForCallCount(archived, "status", 2);
      const archivePoll = (await calls(archived, "status"))[1];
      await resolve(archived, archivePoll.id, report("ready", 50));
      await stateIs(archived, "report");
      await afterPaint(archived);
      assert.equal(
        (await calls(archived, "start")).length,
        1,
        "Removing an archived run's queued checkpoint must not start another inspection.",
      );
      await capture(archived, "archive-cancels-queued-checkpoint");

      const failedCheckpoint = await pageFor("failed-checkpoint-no-automatic-retry");
      await render(failedCheckpoint, "failed-run", true, "same-failed-checkpoint");
      await waitForCallCount(failedCheckpoint, "status", 1);
      await resolve(
        failedCheckpoint,
        (await calls(failedCheckpoint, "status"))[0].id,
        report("error"),
      );
      await waitForCallCount(failedCheckpoint, "start", 1);
      await failedCheckpoint.evaluate(() =>
        window.factoryAidaLifecycleProbe.reject(2, "Controlled checkpoint failure"),
      );
      await stateIs(failedCheckpoint, "error");
      await render(failedCheckpoint, "failed-run", true, "same-failed-checkpoint");
      await afterPaint(failedCheckpoint);
      assert.equal(
        (await calls(failedCheckpoint, "start")).length,
        1,
        "A failed checkpoint must stay actionable without silently retrying the same checkpoint.",
      );
      await failedCheckpoint.getByRole("button", { name: "Run inspection" }).click();
      assert.equal((await calls(failedCheckpoint, "start")).length, 2);
      await resolve(failedCheckpoint, 3, report("ready", 60));
      await stateIs(failedCheckpoint, "report");
      await capture(failedCheckpoint, "failed-checkpoint-no-automatic-retry");

      const milestones = await pageFor("latest-checkpoint-coalesces");
      await render(milestones, "milestone-run", true);
      await waitForCallCount(milestones, "status", 1);
      await resolve(milestones, (await calls(milestones, "status"))[0].id, report("error"));
      await waitForCallCount(milestones, "start", 1);
      const milestoneStart = (await calls(milestones, "start"))[0];
      await resolve(milestones, milestoneStart.id, report("pending"));
      await stateIs(milestones, "analyzing");
      await render(milestones, "milestone-run", true, "two-completed");
      await render(milestones, "milestone-run", true, "four-completed", "4 stations completed");
      assert.equal((await calls(milestones)).length, 1);
      await waitForCallCount(milestones, "status", 2);
      const milestonePoll = (await calls(milestones, "status"))[1];
      await resolve(milestones, milestonePoll.id, report("ready", 70));
      await waitForCallCount(milestones, "start", 2);
      assert.equal(
        await milestones.getByTestId("lifecycle-reason").textContent(),
        "4 stations completed",
      );
      await resolve(milestones, 4, report("ready", 80));
      await stateIs(milestones, "report");
      await render(milestones, "milestone-run", true, "two-completed");
      await afterPaint(milestones);
      assert.equal((await calls(milestones, "start")).length, 2);
      await capture(milestones, "latest-checkpoint-coalesces");

      const pollFailure = await pageFor("pending-poll-failure-retry");
      await initializeWithoutCachedReport(pollFailure, "poll-failure", false);
      await stateIs(pollFailure, "waiting");
      await pollFailure.getByRole("button", { name: "Run inspection" }).click();
      const pollFailureStart = (await calls(pollFailure, "start"))[0];
      await resolve(pollFailure, pollFailureStart.id, report("pending"));
      await waitForCallCount(pollFailure, "status", 2);
      const failedPoll = (await calls(pollFailure, "status"))[1];
      await pollFailure.evaluate(
        (id) => window.factoryAidaLifecycleProbe.reject(id, "Controlled status failure"),
        failedPoll.id,
      );
      await stateIs(pollFailure, "error");
      assert.match(
        await pollFailure.getByTestId("lifecycle-report").textContent(),
        /could not finish\. Try again/,
      );
      await pollFailure.getByRole("button", { name: "Run inspection" }).click();
      await resolve(pollFailure, 4, report("ready", 90));
      await stateIs(pollFailure, "report");
      await capture(pollFailure, "pending-poll-failure-retry");

      const automatic = await pageFor("automatic-first-source-without-manual");
      await initializeWithoutCachedReport(automatic, "automatic-new-build", false);
      await stateIs(automatic, "waiting");
      assert.deepEqual(await calls(automatic, "start"), []);
      await render(automatic, "automatic-new-build", true);
      assert.deepEqual(
        await calls(automatic, "start"),
        [{ id: 2, scope: "automatic-new-build", operation: "start", options: { refresh: true } }],
        "The first source-readiness transition automatically requests one fresh scan without a manual action.",
      );
      await resolve(automatic, 2, report("ready", 95));
      await stateIs(automatic, "report");
      await render(automatic, "automatic-new-build", true);
      await afterPaint(automatic);
      assert.equal(
        (await calls(automatic, "start")).length,
        1,
        "Repeated readiness renders do not restart inspection.",
      );
      await capture(automatic, "automatic-first-source-without-manual");

      const unsupported = await pageFor("unsupported-host");
      await render(unsupported, "unsupported", true, null, "2 stations completed", false);
      await stateIs(unsupported, "unsupported");
      await unsupported.getByRole("button", { name: "Run inspection" }).click();
      await afterPaint(unsupported);
      assert.deepEqual(await calls(unsupported), [], "Unsupported hosts cannot start analysis.");
      await capture(unsupported, "unsupported-host");
      assert.deepEqual(receipt.errors, []);
      assert.equal(
        createHash("sha256")
          .update(await readFile(sourcePath))
          .digest("hex"),
        sourceSha256,
        "Production hook bytes must remain unchanged during a lifecycle proof.",
      );
      receipt.passed = true;
    } catch (error) {
      receipt.errors.push(error.stack ?? String(error));
      for (const context of contexts) {
        for (const page of context.pages()) {
          await page.screenshot({ path: path.join(artifactDir, "failure.png") });
        }
      }
      throw error;
    } finally {
      for (const context of contexts) await context.close();
      await browser.close();
      await writeFile(
        path.join(artifactDir, "receipt.json"),
        `${JSON.stringify(receipt, null, 2)}\n`,
        { flag: "wx" },
      );
    }
  },
);
