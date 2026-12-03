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
const { chromium, expect } = hostRequire("@playwright/test");
const artifactDir = process.env.FACTORY_REVIEW_PANES_ARTIFACT_DIR;
const output = artifactDir
  ? (await mkdir(artifactDir, { recursive: true }), artifactDir)
  : await mkdtemp(path.join(tmpdir(), "factory-review-panes-"));

test(
  "Verification prioritizes unavailable results, startup recovery, and actual evidence",
  { timeout: 60_000 },
  async () => {
    const sourcePaths = [
      "src/factory-verification-reading.client.tsx",
      "src/factory-panes.client.tsx",
      "src/projections/review-evidence.shared.ts",
      "src/test-fixtures/factory-review-panes.presentation.tsx",
    ];
    const sourceHashes = Object.fromEntries(
      await Promise.all(
        sourcePaths.map(async (file) => [
          file,
          createHash("sha256")
            .update(await readFile(path.join(pluginRoot, file)))
            .digest("hex"),
        ]),
      ),
    );
    const bundle = await reviewPresentationBundle();
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const receipt = {
      scope:
        "Controlled synthetic snapshots; real Verification/ActionBar, ReactDOM, RN-Web and Chromium. Not backend, agent, native GUI or packaged-DMG evidence.",
      sourceHashes,
      browserVersion: browser.version(),
      passed: false,
      observations: [],
      errors: [],
    };
    page.on("pageerror", (error) => receipt.errors.push(error.message));
    await page.route("**/*", (route) => route.abort());
    try {
      await page.setContent(
        '<style>html,body{margin:0;height:100%}#root{height:100%}</style><div id="root"></div>',
      );
      await page.addScriptTag({ content: bundle.outputFiles[0].text });
      let input = {
        mode: "pull_request",
        pane: "verification",
        scene: "missing",
        compact: false,
        dark: false,
        uiFamily: "Arial",
        baseSize: 14,
        missing: true,
        busy: false,
        runPending: false,
        runError: null,
        runErrorOperation: null,
        operationError: null,
        actionState: "blocked",
        runnableState: "missing",
        previewUrl: null,
        target: "wiki",
      };
      const pane = page.getByTestId("factory-verification-reading");
      const calls = () => page.evaluate(() => window.factoryReviewPanesPresentation.calls());
      async function render(changes) {
        input = { ...input, ...changes };
        await page.evaluate((next) => window.factoryReviewPanesPresentation.render(next), input);
        await expect(pane).toBeVisible();
        await pane.evaluate((element) => {
          element.scrollTop = 0;
        });
      }
      async function capture(name) {
        const screenshot = path.join(output, `${name}.png`);
        await page.screenshot({ path: screenshot });
        receipt.observations.push({
          name,
          screenshot,
          sha256: createHash("sha256")
            .update(await readFile(screenshot))
            .digest("hex"),
          input: { ...input },
          calls: await calls(),
        });
      }
      async function layout() {
        const bar = page.getByTestId("factory-review-actions"),
          bounds = await bar.boundingBox();
        assert.ok(
          bounds && bounds.y < 80 && bounds.x >= 0 && bounds.x + bounds.width <= input.width,
          "Actions remain first and inside the viewport",
        );
        const families = await pane
          .locator('[dir="auto"]')
          .evaluateAll((elements) => [
            ...new Set(elements.map((element) => getComputedStyle(element).fontFamily)),
          ]);
        assert.deepEqual(families, [input.uiFamily]);
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
          false,
        );
      }
      for (const mode of ["pull_request", "greenfield_product"]) {
        for (const cell of [
          { width: 1280, compact: false, dark: false, uiFamily: "Arial", baseSize: 14 },
          { width: 390, compact: true, dark: true, uiFamily: "Verdana", baseSize: 21 },
        ]) {
          await page.setViewportSize({ width: cell.width, height: 900 });
          await render({
            ...cell,
            mode,
            scene: "missing",
            missing: true,
            busy: false,
            runPending: false,
            runError: null,
            runErrorOperation: null,
            actionState: "blocked",
            runnableState: "missing",
            previewUrl: null,
          });
          await expect(
            page.getByText("No verification results yet", { exact: true }),
          ).toBeVisible();
          await expect(page.getByText(/evidence items/)).toHaveCount(0);
          await expect(page.getByTestId("factory-verification-requirements")).toHaveCount(0);
          await expect(page.getByTestId("factory-verification-empty-state")).toBeVisible();
          await expect(page.getByTestId("factory-verification-results")).toHaveCount(0);
          await expect(
            page
              .getByTestId("factory-verification-supporting-sources")
              .getByTestId("factory-verification-evidence-missing:report"),
          ).toHaveCount(1);
          const beforeEmpty = await calls();
          await page
            .getByTestId("factory-review-actions")
            .getByRole("button", { name: "Open Agent Squad", exact: true })
            .click();
          assert.deepEqual((await calls()).slice(beforeEmpty.length), ["floor"]);
          await layout();
          await capture(`verification-empty-${mode}-${cell.width}`);

          const launchError = "Synthetic local startup failure: EADDRINUSE 127.0.0.1:43210";
          await render({
            runnableState: "crashed",
            runError: launchError,
            runErrorOperation: "start",
          });
          await expect(page.getByRole("alert").filter({ hasText: launchError })).toHaveCount(1);
          await expect(page.getByTestId("factory-review-app-error")).toHaveText(launchError);
          await expect(page.getByText(launchError, { exact: true })).toHaveCount(1);
          const retry = page.getByRole("button", { name: "Retry app startup", exact: true });
          await expect(retry).toBeEnabled();
          await expect(
            page.getByText("Starting the app does not rerun tests or independent review.", {
              exact: true,
            }),
          ).toHaveCount(1);
          const beforeRetry = (await calls()).length;
          await retry.click();
          await retry.focus();
          await page.keyboard.press("Enter");
          assert.deepEqual((await calls()).slice(beforeRetry), ["run", "run"]);
          await expect(page.getByTestId("factory-verification-requirements")).toHaveCount(0);
          await layout();
          await capture(`verification-startup-failed-${mode}-${cell.width}`);

          for (const pending of [
            { busy: true, runPending: false },
            { busy: false, runPending: true },
          ]) {
            await render(pending);
            const before = await calls();
            for (const button of await page
              .getByTestId("factory-review-actions")
              .getByRole("button")
              .all()) {
              await expect(button).toBeDisabled();
              await button.evaluate((element) => element.click());
            }
            assert.deepEqual(await calls(), before);
          }
          await render({ busy: false, runPending: false, runnableState: "missing" });
          await expect(
            page.getByRole("button", { name: "Retry app startup", exact: true }),
          ).toHaveCount(0);
          await expect(page.getByText(launchError, { exact: true })).toHaveCount(1);
          await render({ runnableState: "ready", runErrorOperation: "stop" });
          await expect(
            page.getByRole("button", { name: "Retry app startup", exact: true }),
          ).toHaveCount(0);
          await render({ runErrorOperation: null });
          await expect(
            page.getByRole("button", { name: "Retry app startup", exact: true }),
          ).toHaveCount(0);
          await render({ runErrorOperation: "start", previewUrl: "http://127.0.0.1:43210" });
          await expect(
            page.getByRole("button", { name: "Retry app startup", exact: true }),
          ).toHaveCount(0);
          await expect(
            page.getByRole("button", { name: "Open in browser", exact: true }),
          ).toBeEnabled();
          await render({ runErrorOperation: "stop", previewUrl: null });
          await capture(`verification-stop-not-start-${mode}-${cell.width}`);
        }
      }

      await page.setViewportSize({ width: 1280, height: 900 });
      await render({
        width: 1280,
        mode: "pull_request",
        compact: false,
        dark: false,
        uiFamily: "Arial",
        baseSize: 14,
        scene: "mixed",
        missing: false,
        busy: false,
        runPending: false,
        runError: null,
        runErrorOperation: null,
        actionState: "repair",
        runnableState: "ready",
      });
      await expect(page.getByTestId("factory-verification-verdict")).toHaveText(
        "0 of 3 requirements verified · 3 still open · 2 checks failed",
      );
      const order = await page
        .getByTestId("factory-verification-results")
        .locator('[data-testid^="factory-verification-evidence-"]')
        .evaluateAll((elements) => elements.map((element) => element.getAttribute("data-testid")));
      // Failed first, then waiting, not independent, skipped, passed. The accepted product
      // review sits under each requirement it covers, and the Wiki under Documentation.
      assert.deepEqual(order, [
        "factory-verification-evidence-agent:rejected",
        "factory-verification-evidence-visual:health",
        "factory-verification-evidence-agent:pending",
        "factory-verification-evidence-agent:unbound",
        "factory-verification-evidence-agent:single",
        "factory-verification-evidence-visual:compact",
        "factory-verification-evidence-visual:desktop",
      ]);
      await expect(
        page
          .getByTestId("factory-verification-documentation")
          .getByTestId("factory-verification-evidence-docs:wiki"),
      ).toHaveCount(1);
      await expect(page.getByTestId("factory-verification-reading")).not.toContainText(
        "Claude → Codex",
      );
      await layout();
      await expect(page.getByText("NEXT ACTION", { exact: true })).toHaveCount(1);
      await expect(
        page.getByText(
          "Opens a linked repair run with the original brief and Checker finding for approval.",
          { exact: true },
        ),
      ).toHaveCount(1);
      await capture("verification-mixed-failure-first");
      for (const [scene, verdict] of [
        ["pending", "0 of 3 requirements verified · 3 waiting for the Checker"],
        ["unbound", "0 of 3 requirements verified · 3 still open"],
        ["rejected", "0 of 3 requirements verified · 3 failed"],
        ["passed", "All 7 requirements verified"],
      ]) {
        await render({ scene, actionState: scene === "passed" ? "delivered" : "blocked" });
        await expect(page.getByTestId("factory-verification-verdict")).toHaveText(verdict);
        await capture(`verification-${scene}-actual-result`);
      }
      for (const actionState of ["retry", "stale", "blocked", "host-only", "forming"]) {
        await render({ scene: "rejected", actionState });
        const bar = page.getByTestId("factory-review-actions"),
          fix = bar.getByRole("button", { name: "Fix issues", exact: true });
        const before = (await calls()).length;
        if (actionState === "retry") {
          await expect(fix).toBeEnabled();
          await expect(
            page.getByText(
              "Retries the supported checkpoint; Factory retains its Maker and independent Checker gates.",
              { exact: true },
            ),
          ).toHaveCount(1);
          await fix.click();
          assert.deepEqual((await calls()).slice(before), ["fix"]);
          await render({ busy: true });
          await expect(fix).toBeDisabled();
          await fix.evaluate((element) => element.click());
          assert.deepEqual((await calls()).slice(before), ["fix"]);
          await render({ busy: false });
        } else {
          await expect(fix).toHaveCount(0);
          await bar.getByRole("button", { name: "Open Agent Squad", exact: true }).click();
          assert.deepEqual((await calls()).slice(before), ["floor"]);
        }
        await capture(`verification-fix-authority-${actionState}`);
      }
      for (const [file, hash] of Object.entries(sourceHashes))
        assert.equal(
          createHash("sha256")
            .update(await readFile(path.join(pluginRoot, file)))
            .digest("hex"),
          hash,
        );
      assert.deepEqual(receipt.errors, []);
      receipt.passed = true;
    } catch (error) {
      receipt.errors.push(error.stack ?? String(error));
      await page.screenshot({ path: path.join(output, "verification-priority-failure.png") });
      throw error;
    } finally {
      await context.close();
      await browser.close();
      await writeFile(
        path.join(output, "verification-priority-receipt.json"),
        `${JSON.stringify(receipt, null, 2)}\n`,
      );
      console.log(`Verification priority browser evidence: ${output}`);
    }
  },
);

function reviewPresentationBundle() {
  return build({
    stdin: {
      contents: `import {createRoot} from "react-dom/client"; import {flushSync} from "react-dom"; import {mountReviewPanesPresentation} from ${JSON.stringify(path.join(pluginRoot, "src/test-fixtures/factory-review-panes.presentation.tsx"))}; mountReviewPanesPresentation({createRoot,flushSync});`,
      resolveDir: hostRoot,
      sourcefile: "controlled-review-actions.tsx",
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
        name: "real-rn-web-and-image-read-only-plugin-stub",
        setup(builder) {
          // Shared modules import node:* for server paths the pane never runs.
          builder.onResolve({ filter: /^node:/ }, (args) => ({
            path: args.path,
            namespace: "unused-node",
          }));
          builder.onLoad({ filter: /.*/, namespace: "unused-node" }, () => ({
            contents: "module.exports = {};",
            loader: "js",
          }));
          builder.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/ }, ({ path: name }) => ({
            path: hostRequire.resolve(name),
          }));
          builder.onResolve({ filter: /^react-native$/ }, () => ({
            path: hostRequire.resolve("react-native-web"),
          }));
          builder.onResolve({ filter: /^@openkals\/plugin$/ }, () => ({
            path: "controlled-plugin-bindings",
            namespace: "controlled-review",
          }));
          builder.onLoad({ filter: /.*/, namespace: "controlled-review" }, () => ({
            contents: `const calls=[]; window.factoryReviewImageCalls=calls; const read=async (input)=>{calls.push(input);return {ok:false,uri:null};}; export function useRpc(){return read;} export function bindFactoryFloorStartComposer(){} export function useopenKals(){return {agents:{ref:()=>({timeline:null})}};}`,
            loader: "js",
          }));
          builder.onResolve({ filter: /^@openkals\/plugin\/server$/ }, () => ({
            path: path.join(hostRoot, "packages/plugin/src/server.ts"),
          }));
        },
      },
    ],
  });
}

test(
  "Brief actual RN-Web pane keeps upfront actions, full requirements, truthful sources, and common fonts",
  {
    timeout: 60_000,
    skip: Boolean(
      process.env.FACTORY_REVIEW_PANES_SCOPE && process.env.FACTORY_REVIEW_PANES_SCOPE !== "brief",
    ),
  },
  async () => {
    const sourcePaths = [
      "src/factory-brief-reading.client.tsx",
      "src/factory-brief-visuals.client.tsx",
      "src/projections/factory-brief-reading.shared.ts",
      "src/test-fixtures/factory-review-panes.presentation.tsx",
    ];
    const sourceHashes = Object.fromEntries(
      await Promise.all(
        sourcePaths.map(async (file) => [
          file,
          createHash("sha256")
            .update(await readFile(path.join(pluginRoot, file)))
            .digest("hex"),
        ]),
      ),
    );
    const bundle = await build({
      stdin: {
        contents: `import {createRoot} from "react-dom/client"; import {flushSync} from "react-dom"; import {mountReviewPanesPresentation} from ${JSON.stringify(path.join(pluginRoot, sourcePaths[3]))}; mountReviewPanesPresentation({createRoot,flushSync});`,
        resolveDir: hostRoot,
        sourcefile: "controlled-review-panes.tsx",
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
          name: "real-host-rn-web-and-isolated-plugin-bindings",
          setup(builder) {
            // Shared modules import node:* for server paths the pane never runs.
            builder.onResolve({ filter: /^node:/ }, (args) => ({
              path: args.path,
              namespace: "unused-node",
            }));
            builder.onLoad({ filter: /.*/, namespace: "unused-node" }, () => ({
              contents: "module.exports = {};",
              loader: "js",
            }));
            builder.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/ }, ({ path: name }) => ({
              path: hostRequire.resolve(name),
            }));
            builder.onResolve({ filter: /^react-native$/ }, () => ({
              path: hostRequire.resolve("react-native-web"),
            }));
            builder.onResolve({ filter: /^@openkals\/plugin$/ }, () => ({
              path: path.join(pluginRoot, "src/test-fixtures/openkals-plugin.client.ts"),
            }));
            builder.onResolve({ filter: /^@openkals\/plugin\/server$/ }, () => ({
              path: path.join(hostRoot, "packages/plugin/src/server.ts"),
            }));
          },
        },
      ],
    });
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const receipt = {
      scope:
        "Controlled synthetic snapshot inputs; actual Brief pane, floor kit, ReactDOM, RN-Web, Chromium. Not real backend, mutation, native app, or packaged-DMG proof.",
      sourceHashes,
      browserVersion: browser.version(),
      passed: false,
      observations: [],
      errors: [],
    };
    page.on("pageerror", (error) => receipt.errors.push(error.message));
    await page.route("**/*", (route) => route.abort());
    await page.setContent(
      '<style>html,body{margin:0;height:100%}#root{height:100%}</style><div id="root"></div>',
    );
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    let input = {
      mode: "pull_request",
      compact: false,
      dark: false,
      uiFamily: "Arial",
      baseSize: 14,
      missing: false,
      busy: false,
      target: "wiki",
    };
    async function render(changes) {
      input = { ...input, ...changes };
      await page.evaluate((next) => window.factoryReviewPanesPresentation.render(next), input);
      await expect(page.getByTestId("factory-brief-reading")).toBeVisible();
    }
    async function calls() {
      return page.evaluate(() => window.factoryReviewPanesPresentation.calls());
    }
    async function capture(name) {
      const screenshot = path.join(output, `${name}.png`);
      await page.screenshot({ path: screenshot });
      receipt.observations.push({ name, screenshot, input: { ...input }, calls: await calls() });
    }
    try {
      for (const mode of ["pull_request", "greenfield_product"]) {
        for (const cell of [
          { width: 1280, compact: false, dark: false, uiFamily: "Arial", baseSize: 14 },
          { width: 1280, compact: false, dark: true, uiFamily: "Verdana", baseSize: 21 },
          { width: 320, compact: true, dark: false, uiFamily: "Arial", baseSize: 14 },
          { width: 390, compact: true, dark: true, uiFamily: "Verdana", baseSize: 21 },
        ]) {
          await page.setViewportSize({ width: cell.width, height: 900 });
          await render({ ...cell, mode, missing: false, busy: false, target: "wiki" });
          const pane = page.getByTestId("factory-brief-reading");
          await pane.evaluate((element) => {
            element.scrollTop = 0;
          });
          const action = page.getByTestId("factory-brief-next-action");
          await expect(action).toBeVisible();
          await expect(action).toHaveText("Open Wiki");
          const position = await action.boundingBox();
          assert.ok(
            position &&
              position.y < 150 &&
              position.x >= 0 &&
              position.x + position.width <= cell.width,
            "The next action is upfront and fits without horizontal clipping",
          );
          const oldCalls = (await calls()).length;
          await action.click();
          assert.deepEqual((await calls()).slice(oldCalls), ["wiki"]);
          await action.focus();
          await page.keyboard.press("Enter");
          assert.deepEqual((await calls()).slice(oldCalls), ["wiki", "wiki"]);
          // Each fact is on its tab once: the plan, the open checks, and the one recorded gap.
          await page.getByTestId("factory-brief-tab-plan").click();
          await expect(page.getByTestId("factory-brief-plan-progress")).toHaveText(
            "0 of 3 deliverables verified",
          );
          await expect(page.getByTestId("factory-brief-plan").getByRole("progressbar")).toHaveCount(
            0,
          );
          await page.getByTestId("factory-brief-tab-done").click();
          const done = page.getByTestId("factory-brief-done");
          await expect(done).toContainText("0 of 3 verified");
          await expect(done.getByText("Open", { exact: true })).toHaveCount(3);
          await expect(done.getByText("Verified", { exact: true })).toHaveCount(0);
          await expect(
            page.getByText("No shipped result recorded yet", { exact: true }),
          ).toHaveCount(1);
          for (const gone of ["Planning sources", "Not recorded", "Also open", "Next step"])
            await expect(page.getByText(gone, { exact: true })).toHaveCount(0);
          await page.getByTestId("factory-brief-tab-overview").click();
          await expect(
            page.getByText("Export the current ledger view completely and safely.", {
              exact: false,
            }),
          ).toHaveCount(1);
          const heading = page.getByRole("heading", {
            name: mode === "pull_request" ? "Ledger CSV · PR #39" : "Ledger CSV · New Build",
            exact: true,
          });
          await expect(heading).toHaveCSS("font-family", cell.uiFamily);
          await expect(heading).toHaveCSS(
            "font-size",
            `${((cell.compact ? 26 : 32) * cell.baseSize) / 14}px`,
          );
          const families = await pane
            .locator('[dir="auto"]')
            .evaluateAll((elements) => [
              ...new Set(elements.map((element) => getComputedStyle(element).fontFamily)),
            ]);
          assert.deepEqual(
            families,
            [cell.uiFamily],
            "Every actual pane text follows the shared UI family, not the distinct display/code family",
          );
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            false,
          );
          await action.evaluate((element) => element.blur());
          await capture(`brief-${mode}-${cell.dark ? "dark" : "light"}-${cell.width}`);
          const detail = page.getByTestId("factory-brief-tab-full");
          await expect(detail).toHaveAttribute("aria-selected", "false");
          await expect(
            page.getByText("Scope: the current filtered view only.", { exact: false }),
          ).toHaveCount(0);
          await detail.click();
          await expect(detail).toHaveAttribute("aria-selected", "true");
          await expect(page.getByTestId("factory-brief-original-content")).toContainText(
            "FINAL ORIGINAL REQUIREMENT: preserve every user-provided boundary.",
          );
          const original = await page.evaluate(() =>
            window.factoryReviewPanesPresentation.original(),
          );
          // The original renders as Markdown, so its lines can land in separate text nodes.
          const shown = await page
            .getByTestId("factory-brief-original-content")
            .evaluate((element) => element.textContent ?? "");
          for (const line of original.split("\n")) {
            assert.ok(shown.includes(line), `The original request shows in full: ${line}`);
          }
          await expect(
            page.getByText("Scope: the current filtered view only.", { exact: false }),
          ).toHaveCount(1);
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            false,
          );
          assert.equal(
            (await calls()).length,
            oldCalls + 2,
            "Reading sources never launches agents",
          );
          await page.getByTestId("factory-brief-tab-overview").click();
          await expect(page.getByTestId("factory-brief-detail")).toHaveCount(0);
        }
      }
      await page.setViewportSize({ width: 390, height: 900 });
      await render({
        mode: "pull_request",
        compact: true,
        dark: false,
        uiFamily: "Arial",
        baseSize: 14,
        missing: true,
        busy: true,
      });
      await expect(page.getByTestId("factory-brief-next-action")).toBeDisabled();
      const oldCalls = await calls();
      await page.getByTestId("factory-brief-next-action").evaluate((element) => element.click());
      assert.deepEqual(await calls(), oldCalls);
      // With no recorded knowledge the report keeps what the run itself knows and adds nothing.
      await page.getByTestId("factory-brief-tab-overview").click();
      await expect(page.getByTestId("factory-brief-links")).toHaveCount(0);
      await page.getByTestId("factory-brief-tab-done").click();
      await expect(page.getByTestId("factory-brief-done")).toHaveCount(0);
      await expect(page.getByTestId("factory-brief-empty")).toHaveText(
        "No done checklist recorded yet.",
      );
      await page.getByTestId("factory-brief-tab-plan").click();
      await expect(page.getByTestId("factory-brief-plan")).toBeVisible();
      await capture("brief-missing-sources-busy");
      await render({ missing: false, busy: false, target: "verification" });
      await expect(page.getByTestId("factory-brief-next-action")).toHaveText("Open Verification");
      await page.getByTestId("factory-brief-next-action").click();
      assert.equal((await calls()).at(-1), "verification");
      await capture("brief-real-next-verification-target");
      assert.deepEqual(receipt.errors, []);
      for (const [file, hash] of Object.entries(sourceHashes))
        assert.equal(
          createHash("sha256")
            .update(await readFile(path.join(pluginRoot, file)))
            .digest("hex"),
          hash,
        );
      receipt.passed = true;
    } catch (error) {
      receipt.errors.push(error.stack ?? String(error));
      await page.screenshot({ path: path.join(output, "failure.png") });
      throw error;
    } finally {
      await context.close();
      await browser.close();
      await writeFile(path.join(output, "receipt.json"), `${JSON.stringify(receipt, null, 2)}\n`);
      console.log(`Review pane browser evidence: ${output}`);
    }
  },
);

test(
  "Verification and Output actual RN-Web panes put run/fix first and preserve honest recorded evidence",
  {
    timeout: 90_000,
    skip: Boolean(
      process.env.FACTORY_REVIEW_PANES_SCOPE && process.env.FACTORY_REVIEW_PANES_SCOPE !== "review",
    ),
  },
  async () => {
    const sourcePaths = [
      "src/factory-panes.client.tsx",
      "src/factory-verification-reading.client.tsx",
      "src/projections/review-evidence.shared.ts",
      "src/factory-review-actions.shared.ts",
      "src/factory-floor-kit.client.tsx",
      "src/factory-typography.client.ts",
      "src/test-fixtures/factory-review-panes.presentation.tsx",
    ];
    const sourceHashes = Object.fromEntries(
      await Promise.all(
        sourcePaths.map(async (file) => [
          file,
          createHash("sha256")
            .update(await readFile(path.join(pluginRoot, file)))
            .digest("hex"),
        ]),
      ),
    );
    const bundle = await reviewPresentationBundle();
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const receipt = {
      scope:
        "Controlled synthetic snapshot inputs; actual Verification/Output panes, shared ActionBar, floor kit, ReactDOM, RN-Web, Chromium. Only artifact-image reads are stubbed and unavailable. No backend action, daemon, native app, or DMG proof.",
      sourceHashes,
      browserVersion: browser.version(),
      passed: false,
      observations: [],
      errors: [],
    };
    page.on("pageerror", (error) => receipt.errors.push(error.message));
    await page.route("**/*", (route) => route.abort());
    await page.setContent(
      '<style>html,body{margin:0;height:100%}#root{height:100%}</style><div id="root"></div>',
    );
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    let input = {
      mode: "pull_request",
      pane: "verification",
      scene: "mixed",
      compact: false,
      dark: false,
      uiFamily: "Arial",
      baseSize: 14,
      missing: false,
      busy: false,
      runPending: false,
      runError: null,
      operationError: null,
      target: "wiki",
    };
    async function render(changes) {
      input = { ...input, ...changes };
      await page.evaluate((next) => window.factoryReviewPanesPresentation.render(next), input);
      await expect(page.getByTestId(`factory-${input.pane}-reading`)).toBeVisible();
      await page.getByTestId(`factory-${input.pane}-reading`).evaluate((element) => {
        element.scrollTop = 0;
      });
    }
    async function calls() {
      return page.evaluate(() => window.factoryReviewPanesPresentation.calls());
    }
    async function capture(name) {
      const screenshot = path.join(output, `${name}.png`);
      await page.screenshot({ path: screenshot });
      receipt.observations.push({ name, screenshot, input: { ...input }, calls: await calls() });
    }
    async function assertActionPlacement(pane) {
      const bar = page.getByTestId("factory-review-actions");
      const firstHeading =
        pane === "verification"
          ? page.getByTestId("factory-verification-verdict")
          : page.getByTestId("factory-output-summary");
      assert.ok(
        await bar.evaluate(
          (element, heading) =>
            Boolean(element.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING),
          await firstHeading.elementHandle(),
        ),
        "ActionBar comes before title content",
      );
      const bounds = await bar.boundingBox();
      assert.ok(
        bounds && bounds.y < 80,
        `The real action bar must start upfront, observed ${bounds?.y}`,
      );
    }
    try {
      for (const pane of ["verification", "output"]) {
        for (const mode of ["pull_request", "greenfield_product"]) {
          for (const cell of [
            { width: 1280, compact: false, dark: false, uiFamily: "Arial", baseSize: 14 },
            { width: 1280, compact: false, dark: true, uiFamily: "Verdana", baseSize: 21 },
            { width: 320, compact: true, dark: false, uiFamily: "Arial", baseSize: 14 },
            { width: 390, compact: true, dark: true, uiFamily: "Verdana", baseSize: 21 },
          ]) {
            await page.setViewportSize({ width: cell.width, height: 900 });
            await render({ ...cell, pane, mode, scene: "mixed", busy: false, runPending: false });
            await assertActionPlacement(pane);
            const bar = page.getByTestId("factory-review-actions");
            const run = bar.getByRole("button", { name: "Start this app", exact: true });
            const fix = bar.getByRole("button", { name: "Fix issues", exact: true });
            await expect(run).toBeEnabled();
            await expect(fix).toBeEnabled();
            const old = (await calls()).length;
            await run.click();
            await fix.click();
            assert.deepEqual((await calls()).slice(old), ["run", "fix"]);
            const textFamilies = await page
              .getByTestId(`factory-${pane}-reading`)
              .locator('[dir="auto"]')
              .evaluateAll((elements) => [
                ...new Set(elements.map((element) => getComputedStyle(element).fontFamily)),
              ]);
            assert.deepEqual(
              textFamilies,
              [cell.uiFamily],
              "Closed review/output body and action labels follow configured common UI font",
            );
            assert.equal(
              await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
              false,
            );
            const verdict = "0 of 3 requirements verified · 3 still open · 2 checks failed";
            if (pane === "verification") {
              await expect(page.getByTestId("factory-verification-verdict")).toHaveText(verdict);
            } else {
              // Output says the same verdict and does not repeat the counter strip.
              await expect(page.getByTestId("factory-output-state")).toHaveText(
                `Needs your attention. ${verdict}.`,
              );
            }
            await expect(page.getByText(/evidence items/)).toHaveCount(0);
            await run.evaluate((element) => element.blur());
            await capture(`${pane}-${mode}-${cell.dark ? "dark" : "light"}-${cell.width}`);
          }
        }
      }

      await page.setViewportSize({ width: 1280, height: 900 });
      await render({
        pane: "verification",
        scene: "mixed",
        mode: "pull_request",
        compact: false,
        dark: false,
        uiFamily: "Arial",
        baseSize: 14,
      });
      const unbound = page.getByTestId("factory-verification-evidence-agent:unbound");
      await expect(unbound).toContainText("Not confirmed yet");
      await unbound.getByRole("button").click();
      await expect(unbound).toContainText(
        "the run has not recorded who built and who checked it, so this does not count yet.",
      );
      await page.getByRole("button", { name: "Maker and Checker details", exact: true }).click();
      await expect(page.getByTestId("factory-verification-pair-unbound")).toContainText(
        "The run has not recorded who built or checked this yet.",
      );
      const screenshot = page.getByTestId("factory-verification-evidence-visual:desktop");
      await screenshot.getByRole("button").click();
      await expect(screenshot).toContainText(
        "Recorded screenshot is unavailable. This does not count as passed evidence.",
      );
      assert.deepEqual(await page.evaluate(() => window.factoryReviewImageCalls), [
        { cwd: "/controlled/synthetic-factory", path: "artifacts/wide.png" },
      ]);
      await capture("verification-evidence-filters-disclosures-unavailable-image");
      const wikiCalls = (await calls()).length;
      await page.getByRole("button", { name: "Open test cases in Wiki", exact: true }).click();
      assert.deepEqual((await calls()).slice(wikiCalls), ["wiki"]);

      for (const pane of ["verification", "output"]) {
        await render({ pane, scene: "mixed", busy: true, runPending: false });
        const bar = page.getByTestId("factory-review-actions");
        const old = await calls();
        for (const button of await bar.getByRole("button").all()) {
          await expect(button).toBeDisabled();
          await button.evaluate((element) => element.click());
        }
        assert.deepEqual(await calls(), old);
        await render({ busy: false, runPending: true });
        await expect(bar.getByRole("button", { name: "Starting…", exact: true })).toBeDisabled();
        await expect(bar.getByRole("button", { name: "Fix issues", exact: true })).toBeDisabled();
        await expect(bar).toContainText("Wait for the current operation to finish.");
        await capture(`${pane}-busy-and-run-pending-disabled`);
      }

      for (const scene of ["missing", "pending", "rejected", "unbound"]) {
        await render({
          pane: "verification",
          scene,
          busy: false,
          runPending: false,
          missing: scene === "missing",
        });
        const verdict = page.getByTestId("factory-verification-verdict");
        if (scene === "missing") {
          await expect(verdict).toHaveText("No verification results yet");
          await expect(page.getByTestId("factory-verification-host-summary")).toHaveCount(0);
          await expect(page.getByTestId("factory-verification-evidence-missing:report")).toHaveText(
            "No checks have been recorded for this run yet.",
          );
          await expect(
            page.getByTestId("factory-review-actions").getByRole("button").first(),
          ).toBeDisabled();
        } else if (scene === "rejected") {
          await expect(verdict).toHaveText("0 of 3 requirements verified · 3 failed");
        } else if (scene === "pending") {
          await expect(verdict).toHaveText(
            "0 of 3 requirements verified · 3 waiting for the Checker",
          );
        } else {
          await expect(verdict).toHaveText("0 of 3 requirements verified · 3 still open");
          await expect(
            page
              .getByTestId("factory-verification-requirements")
              .getByText("Not confirmed yet")
              .first(),
          ).toBeVisible();
        }
        await capture(`verification-${scene}-honest-state`);
      }
      await render({
        pane: "output",
        scene: "missing",
        missing: true,
        runError: "Synthetic preview launch failed",
        operationError: "Synthetic repair denied",
      });
      await expect(page.getByText(/evidence items/)).toHaveCount(0);
      await expect(page.getByTestId("factory-output-state")).toHaveText(
        "Still being built. Nothing is verified yet.",
      );
      await expect(page.getByText("Synthetic preview launch failed", { exact: true })).toHaveCount(
        1,
      );
      await expect(page.getByText("Synthetic repair denied", { exact: true })).toHaveCount(1);
      await page.getByRole("button", { name: "Run and deploy instructions", exact: true }).click();
      await expect(page.getByTestId("factory-output-run")).toContainText(
        "Waiting for a crash-free prove.",
      );
      await capture("output-missing-run-proof-visible-errors");
      assert.deepEqual(receipt.errors, []);
      for (const [file, hash] of Object.entries(sourceHashes))
        assert.equal(
          createHash("sha256")
            .update(await readFile(path.join(pluginRoot, file)))
            .digest("hex"),
          hash,
          `Tested source remained unchanged: ${file}`,
        );
      receipt.passed = true;
    } catch (error) {
      receipt.errors.push(error.stack ?? String(error));
      await page.screenshot({ path: path.join(output, "review-failure.png") });
      throw error;
    } finally {
      await context.close();
      await browser.close();
      await writeFile(
        path.join(output, "review-receipt.json"),
        `${JSON.stringify(receipt, null, 2)}\n`,
      );
      console.log(`Review/Output browser evidence: ${output}`);
    }
  },
);

test(
  "Verification check summary deduplicates conflicting receipts in alignment with the verdict",
  {
    timeout: 30_000,
    skip: Boolean(
      process.env.FACTORY_REVIEW_PANES_SCOPE &&
      process.env.FACTORY_REVIEW_PANES_SCOPE !== "summary",
    ),
  },
  async () => {
    const sourcePaths = [
      "src/factory-verification-reading.client.tsx",
      "src/projections/review-evidence.shared.ts",
      "src/test-fixtures/factory-review-panes.presentation.tsx",
    ];
    const sourceHashes = Object.fromEntries(
      await Promise.all(
        sourcePaths.map(async (file) => [
          file,
          createHash("sha256")
            .update(await readFile(path.join(pluginRoot, file)))
            .digest("hex"),
        ]),
      ),
    );
    const bundle = await reviewPresentationBundle();
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    const page = await context.newPage();
    const receipt = {
      scope:
        "Narrow follow-up to green source-browser-review-v4 after host-summary dedup only. Controlled conflicting duplicate host receipts, actual Verification RN-Web component/common fonts. No backend operations.",
      priorMatrix:
        "/Users/k/OpenkTest/factory-review-ui-184/source-browser-review-v4/review-receipt.json",
      sourceHashes,
      passed: false,
      observations: [],
      errors: [],
    };
    page.on("pageerror", (error) => receipt.errors.push(error.message));
    await page.route("**/*", (route) => route.abort());
    await page.setContent(
      '<style>html,body{margin:0;height:100%}#root{height:100%}</style><div id="root"></div>',
    );
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    try {
      for (const mode of ["pull_request", "greenfield_product"]) {
        for (const cell of [
          { width: 1280, compact: false, dark: false, uiFamily: "Arial", baseSize: 14 },
          { width: 390, compact: true, dark: true, uiFamily: "Verdana", baseSize: 21 },
        ]) {
          await page.setViewportSize({ width: cell.width, height: 900 });
          const input = {
            mode,
            ...cell,
            pane: "verification",
            scene: "mixed",
            missing: false,
            busy: false,
            runPending: false,
            target: "wiki",
            hostDuplicate: false,
          };
          await page.evaluate((next) => window.factoryReviewPanesPresentation.render(next), input);
          const host = page.getByTestId("factory-verification-host-summary");
          const verdict = page.getByTestId("factory-verification-verdict");
          await expect(host).toHaveText("1 of 7 checks passed");
          await expect(verdict).toHaveText(
            "0 of 3 requirements verified · 3 still open · 2 checks failed",
          );
          await page.evaluate((next) => window.factoryReviewPanesPresentation.render(next), {
            ...input,
            hostDuplicate: true,
          });
          // The conflicting copy fails the receipt once; the earlier pass stays visible, uncounted.
          await expect(host).toHaveText("0 of 7 checks passed");
          await expect(verdict).toHaveText(
            "0 of 3 requirements verified · 3 still open · 3 checks failed",
          );
          await expect(host).toHaveCSS("font-family", cell.uiFamily);
          await expect(
            page.getByTestId("factory-verification-evidence-visual:desktop"),
          ).toHaveCount(1);
          await expect(page.getByTestId("factory-verification-evidence-docs:desktop")).toHaveCount(
            1,
          );
          await expect(
            page.getByTestId("factory-verification-evidence-docs:desktop"),
          ).toContainText("Desktop receipt conflict");
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            false,
          );
          const pane = page.getByTestId("factory-verification-reading");
          await pane.evaluate((element) => {
            element.scrollTop = 0;
          });
          const screenshot = path.join(output, `summary-conflict-${mode}-${cell.width}.png`);
          await page.screenshot({ path: screenshot });
          receipt.observations.push({
            input: { ...input, hostDuplicate: true },
            hostSummary: await host.textContent(),
            screenshot,
          });
        }
      }
      assert.deepEqual(
        await page.evaluate(() => window.factoryReviewPanesPresentation.calls()),
        [],
      );
      assert.deepEqual(receipt.errors, []);
      for (const [file, hash] of Object.entries(sourceHashes))
        assert.equal(
          createHash("sha256")
            .update(await readFile(path.join(pluginRoot, file)))
            .digest("hex"),
          hash,
        );
      receipt.passed = true;
    } catch (error) {
      receipt.errors.push(error.stack ?? String(error));
      await page.screenshot({ path: path.join(output, "summary-failure.png") });
      throw error;
    } finally {
      await context.close();
      await browser.close();
      await writeFile(
        path.join(output, "summary-receipt.json"),
        `${JSON.stringify(receipt, null, 2)}\n`,
      );
      console.log(`Host summary targeted browser evidence: ${output}`);
    }
  },
);

test(
  "Verification keeps who ran each review closed and says it in plain words",
  {
    timeout: 30_000,
    skip: Boolean(
      process.env.FACTORY_REVIEW_PANES_SCOPE &&
      process.env.FACTORY_REVIEW_PANES_SCOPE !== "findings",
    ),
  },
  async () => {
    const sourcePaths = [
      "src/factory-verification-reading.client.tsx",
      "src/projections/verification-board.shared.ts",
      "src/test-fixtures/factory-review-panes.presentation.tsx",
    ];
    const sourceHashes = Object.fromEntries(
      await Promise.all(
        sourcePaths.map(async (file) => [
          file,
          createHash("sha256")
            .update(await readFile(path.join(pluginRoot, file)))
            .digest("hex"),
        ]),
      ),
    );
    const bundle = await reviewPresentationBundle();
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    const page = await context.newPage();
    const receipt = {
      scope:
        "Actual Verification RN-Web component with controlled mixed review evidence, no backend actions. The closed pane names no provider plumbing; opened details name who built and checked each gate, their independence and finding.",
      sourceHashes,
      passed: false,
      observations: [],
      errors: [],
    };
    page.on("pageerror", (error) => receipt.errors.push(error.message));
    await page.route("**/*", (route) => route.abort());
    await page.setContent(
      '<style>html,body{margin:0;height:100%}#root{height:100%}</style><div id="root"></div>',
    );
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    try {
      for (const mode of ["pull_request", "greenfield_product"]) {
        for (const cell of [
          { width: 1280, compact: false, dark: false, uiFamily: "Arial", baseSize: 14 },
          { width: 390, compact: true, dark: true, uiFamily: "Verdana", baseSize: 21 },
        ]) {
          await page.setViewportSize({ width: cell.width, height: 900 });
          const input = {
            mode,
            ...cell,
            pane: "verification",
            scene: "mixed",
            missing: false,
            busy: false,
            runPending: false,
            target: "wiki",
            hostDuplicate: false,
          };
          await page.evaluate((next) => window.factoryReviewPanesPresentation.render(next), input);
          const details = page.getByRole("button", {
            name: "Maker and Checker details",
            exact: true,
          });
          const pane = page.getByTestId("factory-verification-reading");
          // The same pane stays mounted across widths; start each cell closed.
          if ((await details.getAttribute("aria-expanded")) === "true") await details.click();
          await expect(details).toHaveAttribute("aria-expanded", "false");
          await expect(page.getByTestId("factory-verification-pair-accepted")).toHaveCount(0);
          // Closed, the pane names no providers, arrows or execution plumbing.
          for (const plumbing of [/→ Codex/, /binding/i, /verification pending/, /single_path/]) {
            await expect(pane).not.toContainText(plumbing);
          }
          await details.click();
          await expect(details).toHaveAttribute("aria-expanded", "true");
          for (const finding of [
            {
              id: "accepted",
              people: "Built by Synthetic Maker on Opus. Checked by Synthetic Checker on GPT-5.5.",
              found: "Synthetic historical finding: account filter was omitted before repair.",
            },
            {
              id: "single",
              people: "Built by Synthetic Maker on Opus. Checked by Synthetic Checker on Sonnet.",
              found: "Recorded same-family review is not independent acceptance.",
            },
            {
              id: "unbound",
              people: "The run has not recorded who built or checked this yet.",
              found: "Synthetic acceptance without execution binding evidence.",
            },
          ]) {
            const pair = page.getByTestId(`factory-verification-pair-${finding.id}`);
            await expect(pair).toContainText(finding.people);
            await expect(
              page.getByTestId(`factory-verification-finding-${finding.id}`),
            ).toContainText(finding.found);
            const fonts = await pair
              .locator('[dir="auto"]')
              .evaluateAll((elements) => [
                ...new Set(elements.map((element) => getComputedStyle(element).fontFamily)),
              ]);
            assert.deepEqual(fonts, [cell.uiFamily]);
            assert.ok(
              await pair.evaluate((element) => {
                const bounds = element.getBoundingClientRect();
                return bounds.left >= 0 && bounds.right <= innerWidth;
              }),
              "Review details fit the narrow or wide reading rail",
            );
          }
          await expect(page.getByTestId("factory-verification-pair-single")).toContainText(
            "Same model family, so the check is not independent.",
          );
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            false,
          );
          await page.getByTestId("factory-verification-pair-accepted").scrollIntoViewIfNeeded();
          const screenshot = path.join(output, `maker-checker-details-${mode}-${cell.width}.png`);
          await page.screenshot({ path: screenshot });
          receipt.observations.push({
            input,
            screenshot,
            detailsExpanded: true,
          });
        }
      }
      assert.deepEqual(
        await page.evaluate(() => window.factoryReviewPanesPresentation.calls()),
        [],
      );
      assert.deepEqual(receipt.errors, []);
      for (const [file, hash] of Object.entries(sourceHashes))
        assert.equal(
          createHash("sha256")
            .update(await readFile(path.join(pluginRoot, file)))
            .digest("hex"),
          hash,
        );
      receipt.passed = true;
    } catch (error) {
      receipt.errors.push(error.stack ?? String(error));
      await page.screenshot({ path: path.join(output, "closed-findings-failure.png") });
      throw error;
    } finally {
      await context.close();
      await browser.close();
      await writeFile(
        path.join(output, "closed-findings-receipt.json"),
        `${JSON.stringify(receipt, null, 2)}\n`,
      );
      console.log(`Closed Maker/Checker targeted browser evidence: ${output}`);
    }
  },
);

test(
  "Verification and Output read as requirements on a run in progress and a verified run",
  {
    timeout: 60_000,
    skip: Boolean(
      process.env.FACTORY_REVIEW_PANES_SCOPE &&
      process.env.FACTORY_REVIEW_PANES_SCOPE !== "requirements",
    ),
  },
  async () => {
    const bundle = await reviewPresentationBundle();
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const receipt = {
      scope:
        "Controlled task-list snapshots read as requirements; actual Verification/Output panes, ReactDOM, RN-Web, Chromium. No backend action.",
      passed: false,
      observations: [],
      errors: [],
    };
    page.on("pageerror", (error) => receipt.errors.push(error.message));
    await page.route("**/*", (route) => route.abort());
    await page.setContent(
      '<style>html,body{margin:0;height:100%}#root{height:100%}</style><div id="root"></div>',
    );
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const scenes = {
      progress: {
        actionState: "repair",
        verdict: "5 of 7 requirements verified · 1 failed · 1 waiting for the Checker",
        state:
          "Needs your attention. 5 of 7 requirements verified · 1 failed · 1 waiting for the Checker.",
      },
      passed: {
        actionState: "delivered",
        verdict: "All 7 requirements verified",
        state: "Ready to use. All 7 requirements verified.",
      },
    };
    try {
      for (const [scene, expected] of Object.entries(scenes)) {
        for (const pane of ["verification", "output"]) {
          for (const cell of [
            { width: 1280, compact: false, dark: false, uiFamily: "Arial", baseSize: 14 },
            { width: 390, compact: true, dark: false, uiFamily: "Arial", baseSize: 14 },
          ]) {
            await page.setViewportSize({ width: cell.width, height: 900 });
            const input = {
              mode: "greenfield_product",
              ...cell,
              pane,
              scene,
              missing: false,
              busy: false,
              runPending: false,
              runnableState: "ready",
              actionState: expected.actionState,
              target: "verification",
            };
            await page.evaluate(
              (next) => window.factoryReviewPanesPresentation.render(next),
              input,
            );
            const reading = page.getByTestId(`factory-${pane}-reading`);
            await expect(reading).toBeVisible();
            // No internal ids, provider arrows or counter strip on either tab.
            for (const hidden of [/tasks\.add\b/, /app\.keyboard_access/, /→ Codex/, /binding/i]) {
              await expect(reading).not.toContainText(hidden);
            }
            await expect(page.getByText(/evidence items|Not run|Unavailable/)).toHaveCount(0);
            if (pane === "verification") {
              await expect(page.getByTestId("factory-verification-verdict")).toHaveText(
                expected.verdict,
              );
              const docs = page.getByTestId("factory-verification-documentation");
              await expect(docs).toContainText("not counted as checks");
              if (scene === "progress") {
                const failed = page.getByTestId("factory-verification-requirement-tasks.delete");
                await expect(failed.getByRole("button").first()).toHaveAttribute(
                  "aria-expanded",
                  "true",
                );
                await expect(failed).toContainText("How it is tested");
                await expect(failed).toContainText("Independent review by Lisa");
                await expect(failed).toContainText(
                  "Not fixed: The deleted task comes back after a reload.",
                );
                await expect(failed).toContainText("Independent review by Ravi");
                await expect(
                  page.getByTestId("factory-verification-requirement-app.keyboard_access"),
                ).toContainText("Waiting for the Checker");
              }
            } else {
              await expect(page.getByTestId("factory-output-state")).toHaveText(expected.state);
              await expect(page.getByTestId("factory-output-summary")).toContainText(
                "A task list that works offline",
              );
              const left = page.getByTestId("factory-output-left");
              if (scene === "progress") {
                await expect(left).toContainText("Delete a task and it stays gone after a reload");
                await expect(left).toContainText("Every action works from the keyboard alone");
                await expect(left).toContainText("Documentation · Wiki");
                const before = (
                  await page.evaluate(() => window.factoryReviewPanesPresentation.calls())
                ).length;
                await page.getByRole("button", { name: "Open Verification", exact: true }).click();
                assert.deepEqual(
                  (await page.evaluate(() => window.factoryReviewPanesPresentation.calls())).slice(
                    before,
                  ),
                  ["verification"],
                );
              } else {
                await expect(left).toContainText("Nothing. Every requirement is verified.");
                await expect(page.getByTestId("factory-output-changes")).toContainText(
                  "factory/factory_reviewfixture",
                );
              }
              const toggle = page.getByRole("button", { name: /run and deploy instructions/i });
              if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
              await expect(page.getByTestId("factory-output-run")).toContainText(
                "PORT=3000 node server.mjs",
              );
            }
            assert.equal(
              await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
              false,
            );
            // Grow the viewport to the content so one picture holds the whole tab.
            const height = await reading.evaluate(
              (element) => element.scrollHeight + element.getBoundingClientRect().top,
            );
            await page.setViewportSize({ width: cell.width, height: Math.min(4000, height + 8) });
            await reading.evaluate((element) => {
              element.scrollTop = 0;
            });
            await page.mouse.move(0, 0);
            const screenshot = path.join(output, `${pane}-${scene}-${cell.width}.png`);
            await page.screenshot({ path: screenshot });
            receipt.observations.push({ input, screenshot });
          }
        }
      }
      assert.deepEqual(receipt.errors, []);
      receipt.passed = true;
    } catch (error) {
      receipt.errors.push(error.stack ?? String(error));
      await page.screenshot({ path: path.join(output, "requirements-failure.png") });
      throw error;
    } finally {
      await context.close();
      await browser.close();
      await writeFile(
        path.join(output, "requirements-receipt.json"),
        `${JSON.stringify(receipt, null, 2)}\n`,
      );
      console.log(`Requirements browser evidence: ${output}`);
    }
  },
);

test(
  "Output lists the files a verified run changed, ten up front, the rest and the contract files on request",
  {
    timeout: 60_000,
    skip: Boolean(
      process.env.FACTORY_REVIEW_PANES_SCOPE && process.env.FACTORY_REVIEW_PANES_SCOPE !== "files",
    ),
  },
  async () => {
    const bundle = await reviewPresentationBundle();
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const receipt = {
      scope:
        "Controlled verified task-list snapshot with recorded changed files; actual Output pane, ReactDOM, RN-Web, Chromium. No backend action.",
      passed: false,
      observations: [],
      errors: [],
    };
    page.on("pageerror", (error) => receipt.errors.push(error.message));
    await page.route("**/*", (route) => route.abort());
    await page.setContent(
      '<style>html,body{margin:0;height:100%}#root{height:100%}</style><div id="root"></div>',
    );
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    try {
      for (const cell of [
        { width: 1280, compact: false, dark: false },
        { width: 1280, compact: false, dark: true },
        { width: 390, compact: true, dark: false },
        { width: 390, compact: true, dark: true },
      ]) {
        await page.setViewportSize({ width: cell.width, height: 900 });
        const input = {
          mode: "greenfield_product",
          ...cell,
          uiFamily: "Arial",
          baseSize: 14,
          pane: "output",
          scene: "passed",
          missing: false,
          busy: false,
          runPending: false,
          runnableState: "ready",
          actionState: "delivered",
          target: "verification",
          changedFiles: true,
        };
        await page.evaluate((next) => window.factoryReviewPanesPresentation.render(next), input);
        const files = page.getByTestId("factory-output-files");
        await expect(files).toBeVisible();
        await expect(page.getByTestId("factory-output-changes")).not.toContainText(
          "does not record which files changed",
        );
        await expect(page.getByTestId("factory-output-files-count")).toHaveText("12 changed");
        const rows = files.getByTestId("factory-output-file");
        await expect(rows).toHaveCount(10);
        await expect(rows.first()).toHaveText(/^index\.html\s*new$/);
        await expect(rows.nth(3)).toHaveText(/^public\/legacy-list\.js\s*removed$/);
        await expect(rows.nth(4)).toHaveText("README.md");
        await expect(files).not.toContainText(".openfactory/");
        const shot = `files-${cell.dark ? "dark" : "light"}-${cell.width}`;
        await files.scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(output, `${shot}.png`) });
        receipt.observations.push({ name: shot, input });

        const more = page.getByTestId("factory-output-files-more");
        await expect(more).toHaveText(/\+2 more/);
        await more.click();
        await expect(rows).toHaveCount(12);
        await expect(more).toHaveText(/Show fewer/);
        await page.getByTestId("factory-output-files-contract").click();
        await expect(files).toContainText(".openfactory/station-goal.station_make.md");
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
          false,
          "The file list never scrolls the page sideways",
        );
        await files.scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(output, `${shot}-expanded.png`) });
        receipt.observations.push({ name: `${shot}-expanded`, input });
        await more.click();
        await page.getByTestId("factory-output-files-contract").click();
      }
      receipt.passed = true;
    } catch (error) {
      receipt.errors.push(error.stack ?? String(error));
      await page.screenshot({ path: path.join(output, "files-failure.png") });
      throw error;
    } finally {
      await context.close();
      await browser.close();
      await writeFile(
        path.join(output, "files-receipt.json"),
        `${JSON.stringify(receipt, null, 2)}\n`,
      );
      console.log(`Changed files browser evidence: ${output}`);
    }
  },
);
