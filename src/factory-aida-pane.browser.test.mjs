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
let artifactDir;
if (process.env.FACTORY_AIDA_PANE_ARTIFACT_DIR) {
  artifactDir = process.env.FACTORY_AIDA_PANE_ARTIFACT_DIR;
  await mkdir(artifactDir);
} else {
  artifactDir = await mkdtemp(path.join(tmpdir(), "factory-aida-pane-"));
}

test(
  "actual Inspector pane: four question tabs keep actions, evidence and common fonts in real RN-Web Chromium",
  {
    timeout: 60_000,
  },
  async () => {
    const sourcePath = path.join(pluginRoot, "src/factory-aida.client.tsx");
    const sourceSha256 = createHash("sha256")
      .update(await readFile(sourcePath))
      .digest("hex");
    const fixture = path.join(pluginRoot, "src/test-fixtures/factory-aida-pane.presentation.tsx");
    const bundle = await build({
      stdin: {
        contents: `import {createRoot} from "react-dom/client";
import {flushSync} from "react-dom";
import {mountPanePresentation} from ${JSON.stringify(fixture)};
mountPanePresentation({createRoot,flushSync});`,
        resolveDir: hostRoot,
        sourcefile: "real-rn-web-pane-entry.tsx",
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
          name: "real-host-renderer-and-plugin-contracts",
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
            builder.onResolve({ filter: /^@openkals\/plugin\/server$/ }, () => ({
              path: path.join(hostRoot, "packages/plugin/src/server.ts"),
            }));
          },
        },
      ],
    });
    const browser = await chromium.launch({
      headless: true,
      ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const receipt = {
      scope:
        "Controlled synthetic report inputs; actual Inspector pane, ReactDOM, RN-Web and Chromium. Not actual host settings, backend scan or packaged RPC proof.",
      sourcePath,
      sourceSha256,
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
    const input = {
      scene: "waiting",
      compact: false,
      dark: false,
      repository: "New Build",
      uiFamily: "Arial",
      baseSize: 14,
      refreshing: false,
    };
    async function render(changes) {
      Object.assign(input, changes);
      await page.evaluate((props) => window.factoryAidaPanePresentation.render(props), input);
      await expect(page.getByTestId("factory-aida-pane")).toBeVisible();
    }
    async function calls() {
      return page.evaluate(() => window.factoryAidaPanePresentation.calls());
    }
    async function capture(name) {
      const screenshot = path.join(artifactDir, `${name}.png`);
      await page.screenshot({ path: screenshot });
      receipt.observations.push({
        name,
        screenshot,
        input: { ...input },
        callbackCount: await calls(),
      });
    }
    try {
      async function openTab(id) {
        await page.getByTestId(`factory-inspector-tab-${id}`).click();
        await expect(page.getByTestId(`factory-inspector-tab-${id}`)).toHaveAttribute(
          "aria-selected",
          "true",
        );
      }
      async function openCoverage() {
        const toggle = page.getByTestId("factory-aida-show-coverage");
        if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
      }

      await render({ scene: "full-report" });
      // Without a run the Inspector opens on Repo ready?.
      await expect(page.getByTestId("factory-inspector-tab-repo")).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(page.getByRole("tab")).toHaveCount(4);
      await expect(page.getByTestId("factory-inspector-tab-held")).toHaveAttribute(
        "aria-label",
        "What held agents back",
      );
      await expect(page.getByTestId("factory-inspector-tab-held")).toContainText("Held back");
      await expect(page.getByTestId("factory-aida-last-run")).toContainText("Last successful run");
      await expect(page.getByTestId("factory-aida-repository-kind")).toHaveText(
        "Local working folder",
      );
      await render({ repositoryKind: "git" });
      await expect(page.getByTestId("factory-aida-repository-kind")).toHaveText(
        "Local Git working tree",
      );
      await expect(page.getByTestId("factory-aida-scope-caveat")).toContainText(
        "including uncommitted changes",
      );
      await render({ repositoryKind: "directory" });
      await expect(page.getByTestId("factory-aida-repository-kind")).toHaveText(
        "Local working folder",
      );
      await expect(page.getByTestId("factory-inspector-gap-start-0")).toHaveText(
        "Whether a build or dev server starts: not recorded for this run.",
      );
      await expect(page.getByTestId("factory-aida-coverage-caveat")).toHaveCount(0);
      await openCoverage();
      await expect(page.getByTestId("factory-aida-coverage-caveat")).toContainText(
        "Supported session sources: Claude Code, Codex, Cursor.",
      );
      await expect(page.getByTestId("factory-aida-coverage-caveat")).not.toContainText(
        "Source types in coverage",
      );
      await expect(page.getByTestId("factory-aida-source-coverage-unknown")).toHaveText(
        "Coverage of other Factory agents is unconfirmed.",
      );
      await expect(page.getByTestId("factory-aida-check-count")).toHaveText(
        "Showing 6 of 8 returned checks · 10 total",
      );
      await expect(page.getByTestId("factory-aida-report-limit")).toContainText(
        "This response is bounded",
      );
      await expect(page.getByTestId("factory-aida-analysis-warnings")).toContainText(
        "3 coverage warnings",
      );
      await expect(page.getByTestId("factory-aida-analysis-warnings")).toContainText(
        "Claude Code · unavailable: 2",
      );
      await expect(page.getByTestId("factory-aida-analysis-warnings")).toContainText(
        "Source not attributed · analysis: 1",
      );
      await expect(page.getByTestId("factory-aida-source-sessions")).toHaveText(
        "Recorded session sources: Claude Code 2 · Codex 1",
      );
      await render({ sourceSessions: [{ source: "claude", sessions: 0 }] });
      await expect(page.getByTestId("factory-aida-source-sessions")).toHaveText(
        "Recorded session sources are unconfirmed.",
      );
      await render({ sourceSessions: [] });
      await expect(page.getByTestId("factory-aida-source-sessions")).toHaveText(
        "Recorded session sources are unconfirmed.",
      );
      await render({
        sourceSessions: [
          { source: "claude", sessions: 0 },
          { source: "codex", sessions: 3 },
        ],
      });
      await expect(page.getByTestId("factory-aida-source-sessions")).toHaveText(
        "Recorded session sources: Codex 3",
      );
      await expect(page.getByTestId("factory-aida-source-coverage-unknown")).toBeVisible();
      await capture("recorded-sources-qualified");
      await render({ sourceSessions: undefined });
      await page.getByTestId("factory-aida-show-checks").click();
      await expect(page.getByTestId("factory-aida-checks")).toContainText("Safe check note 8");

      await openTab("held");
      await expect(page.getByTestId("factory-aida-score")).toHaveCount(0);
      await expect(page.getByTestId("factory-aida-finding-count")).toHaveText(
        "Showing 5 of 8 returned findings · 9 total",
      );
      await page.getByTestId("factory-aida-show-findings").click();
      await expect(page.getByTestId("factory-aida-show-findings")).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      await expect(page.getByTestId("factory-aida-finding-count")).toHaveText(
        "Showing 8 of 8 returned findings · 9 total",
      );
      await expect(page.getByTestId("factory-aida-findings")).toContainText("Synthetic finding 8");
      const detailToggle = page.getByTestId("factory-aida-finding-details-0");
      await detailToggle.focus();
      await page.keyboard.press("Enter");
      await expect(detailToggle).toHaveAttribute("aria-expanded", "true");
      await expect(detailToggle).toHaveCSS("outline-width", "2px");
      await expect(detailToggle).toHaveCSS("outline-color", "rgb(27, 28, 25)");
      await expect(detailToggle).toHaveCSS("outline-offset", "2px");
      const findingDetail = page.getByTestId("factory-aida-finding-expanded-0");
      await expect(findingDetail).toContainText(
        "Observed repeated synthetic verification failures.",
      );
      await expect(findingDetail).toContainText("Repeated work delays feedback.");
      await expect(findingDetail).toContainText("Add a focused test");
      await expect(findingDetail).toContainText("4 occurrences · 2 affected sessions");
      await expect(findingDetail).toContainText("Estimated lost time: 20 min. Not time saved.");
      await expect(findingDetail).toContainText("Last seen");
      await expect(findingDetail).toContainText(
        "Estimate from recorded events, not measured savings.",
      );
      await expect(page.getByTestId("factory-inspector-section-stations")).toContainText(
        "Stations: not recorded for this run.",
      );
      await detailToggle.evaluate((element) => element.blur());
      await capture("held-back-all-returned");
      await page.getByTestId("factory-aida-show-findings").click();
      await expect(page.getByText("Synthetic finding 8", { exact: true })).toHaveCount(0);

      await page.getByTestId("factory-aida-show-findings").click();
      await render({ repository: "Different PR" });
      // A different repository remounts the report view: its disclosures close, the tab stays.
      await expect(page.getByTestId("factory-inspector-tab-held")).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(page.getByTestId("factory-aida-finding-count")).toHaveText(
        "Showing 5 of 8 returned findings · 9 total",
      );
      await expect(page.getByTestId("factory-aida-finding-expanded-0")).toHaveCount(0);

      for (const id of ["evals", "models"]) {
        await openTab(id);
        await expect(page.getByTestId("factory-inspector-summary")).toHaveText(
          "Not recorded for this run",
        );
        await capture(`${id}-not-recorded`);
      }

      await openTab("repo");
      await render({ scene: "waiting" });
      const run = page.getByTestId("factory-aida-refresh");
      await expect(run).toHaveText("Run inspection");
      await expect(run).toBeEnabled();
      await expect(page.getByTestId("factory-aida-waiting")).toContainText(
        "First source checkpoint pending.",
      );
      await expect(page.getByTestId("factory-inspector-gap-tests-0")).toHaveText(
        "Test command: not recorded for this run. Run the inspection to read it.",
      );
      await run.click();
      assert.equal(await calls(), 1);
      await run.focus();
      await page.keyboard.press("Enter");
      assert.equal(await calls(), 2, "The real RN-Web action remains keyboard accessible.");
      await capture("waiting-run-visible");

      await render({ scene: "pending" });
      await expect(run).toHaveText("Running…");
      await expect(run).toBeDisabled();
      await run.evaluate((element) => element.click());
      assert.equal(await calls(), 2, "A disabled pending action cannot dispatch its callback.");
      await expect(page.getByTestId("factory-aida-analyzing")).toContainText(
        "Analyzing this repository",
      );
      await capture("pending-disabled");

      await render({ scene: "unsupported" });
      await expect(run).toHaveCount(0);
      await expect(page.getByTestId("factory-aida-unsupported")).toContainText(
        "unavailable on this host",
      );
      await capture("unsupported-no-run");

      await render({ scene: "error" });
      await expect(page.getByTestId("factory-aida-error")).toContainText(
        "Synthetic analyzer unavailable",
      );
      await page.getByTestId("factory-aida-retry").click();
      assert.equal(await calls(), 3);
      await render({ refreshing: true });
      await expect(page.getByTestId("factory-aida-retry")).toBeDisabled();
      await expect(run).toBeDisabled();
      await capture("error-visible-retry");

      await render({ scene: "preliminary", refreshing: false });
      await expect(page.getByTestId("factory-aida-readiness")).toContainText("Preliminary view");
      await expect(page.getByTestId("factory-aida-limited")).toContainText(
        "not a clean-repo verdict",
      );
      await expect(page.getByTestId("factory-aida-scope-caveat")).toContainText(
        "not a verification result",
      );
      await openCoverage();
      await expect(page.getByTestId("factory-aida-coverage-caveat")).toContainText(
        "No recorded sessions does not mean a clean repo.",
      );
      await capture("preliminary-not-clean");
      await openTab("held");
      await expect(page.getByTestId("factory-aida-empty")).toContainText("after repository source");

      await openTab("repo");
      await render({ scene: "report", repository: "k/acme-app" });
      await expect(page.getByTestId("factory-aida-repository")).toHaveText("k/acme-app");
      await expect(page.getByTestId("factory-aida-score")).toHaveText("78");
      await expect(page.getByTestId("factory-aida-readiness")).toContainText(
        "3 agent sessions + repository source",
      );
      await expect(page.getByTestId("factory-aida-generated")).toContainText("1/2 checks passed");
      await expect(page.getByTestId("factory-aida-report-limit")).toHaveCount(0);
      await openCoverage();
      await expect(page.getByTestId("factory-aida-source-sessions")).toHaveText(
        "Recorded session sources are unconfirmed.",
      );
      await expect(page.getByTestId("factory-aida-source-coverage-unknown")).toBeVisible();
      await expect(page.getByTestId("factory-aida-warning-unknown")).toHaveText(
        "Coverage warning details are unavailable from this host.",
      );
      await expect(page.getByTestId("factory-aida-coverage-caveat")).toContainText(
        "OpenCode sessions are not included",
      );
      await openTab("held");
      await expect(page.getByTestId("factory-aida-findings")).toContainText("Add a focused test");
      await expect(page.getByTestId("factory-aida-findings")).toContainText("~20 min");
      await expect(page.getByTestId("factory-aida-finding-count")).toContainText(
        "total unavailable",
      );
      await page.getByTestId("factory-aida-finding-details-0").click();
      await expect(page.getByTestId("factory-aida-finding-expanded-0")).toContainText(
        "Occurrence, affected-session and lost-time estimates are unavailable.",
      );
      await expect(page.getByTestId("factory-aida-finding-expanded-0")).not.toContainText(
        "0 occurrences",
      );
      await expect(run).toHaveText("Run again");
      await run.click();
      assert.equal(await calls(), 4);
      await capture("ready-report-action");

      await render({ scene: "harness", repository: "PR" });
      await expect(page.getByTestId("factory-inspector-row-now:blocker")).toContainText(
        "Synthetic provider unavailable",
      );
      await expect(page.getByTestId("factory-inspector-row-harness:switch_1")).toContainText(
        "Station later completed",
      );
      await expect(page.getByTestId("factory-inspector-section-harness")).toContainText(
        "separate from Bottleneck Inspector recommendations",
      );
      await expect(page.getByTestId("factory-aida-findings")).toContainText("Add a focused test");
      await expect(page.getByTestId("factory-aida-scan-reason")).toHaveText(
        "Last inspection: Station failure",
      );
      await capture("harness-separate-from-recommendation");
      await openTab("models");
      await expect(page.getByTestId("factory-inspector-panel-models")).toContainText("Model fit");
      await capture("harness-model-fit");

      // A recorded run fills every tab from its own records.
      await render({ scene: "run", repository: "New Build" });
      await openTab("held");
      await expect(
        page.getByTestId("factory-inspector-row-station:station_implementation"),
      ).toContainText("3 retries (4 rounds) · 3 repairs");
      await expect(page.getByTestId("factory-inspector-section-handoffs")).toContainText(
        "Kent works from an older Ada contract",
      );
      await expect(page.getByTestId("factory-inspector-section-skills")).toContainText(
        "Suggestions only.",
      );
      await capture("run-held-back");
      await openTab("evals");
      await expect(
        page.getByTestId("factory-inspector-row-evals:single:station_checking"),
      ).toContainText("Implementation review ran single-path");
      await capture("run-evals");
      await openTab("models");
      await expect(
        page.getByTestId("factory-inspector-row-models:recommend:station_implementation"),
      ).toContainText(
        "Kent on MiniMax-M2.7 took 3 repairs; a more detailed slice or a stronger model would cut that.",
      );
      await capture("run-model-fit");
      await openTab("repo");
      await expect(page.getByTestId("factory-inspector-row-start:runnable")).toContainText(
        "The app started",
      );
      await capture("run-repo-ready");

      for (const cell of [
        { width: 1280, compact: false, dark: false },
        { width: 390, compact: true, dark: true },
      ]) {
        await page.setViewportSize({ width: cell.width, height: 900 });
        for (const runEvidence of ["passed", "failed", "legacy"]) {
          await render({ ...cell, scene: "run", runEvidence });
          await openTab("repo");
          if (runEvidence === "legacy") {
            await expect(page.getByTestId("factory-inspector-section-tests")).toContainText(
              "Whether the run ran the tests: not recorded for this run.",
            );
            await expect(page.getByTestId("factory-inspector-row-tests:run")).toHaveCount(0);
          } else {
            const expected = runEvidence === "passed" ? "passed" : "failed";
            await expect(page.getByTestId("factory-inspector-row-tests:run")).toContainText(
              `The host ran the tests and they ${expected}`,
            );
            await expect(page.getByTestId("factory-inspector-section-tests")).not.toContainText(
              "Test command: not recorded",
            );
          }
          await expect(
            page.getByTestId("factory-inspector-row-dependencies:reachability"),
          ).toContainText("The run does not check reachability");
          await capture(`evidence-${runEvidence}-repo-${cell.width}`);
          await openTab("held");
          if (runEvidence === "legacy") {
            await expect(page.getByTestId("factory-inspector-section-stations")).toContainText(
              "Stalls: not recorded for this run.",
            );
            await expect(page.getByTestId("factory-inspector-section-skills")).toContainText(
              "Skills and tools the run developed: not recorded for this run.",
            );
          } else {
            await expect(
              page.getByTestId("factory-inspector-row-station:station_implementation"),
            ).toContainText("stalled 2 times");
            await expect(
              page.getByTestId("factory-inspector-row-station:station_implementation"),
            ).toContainText("1 failed attempt");
            await expect(page.getByTestId("factory-inspector-section-skills")).toContainText(
              ".claude/skills/check-ui/SKILL.md",
            );
          }
          await capture(`evidence-${runEvidence}-held-${cell.width}`);
          await page.getByTestId("factory-inspector-section-skills").scrollIntoViewIfNeeded();
          await capture(`evidence-${runEvidence}-skills-${cell.width}`);
          await openTab("evals");
          if (runEvidence !== "legacy") {
            await expect(
              page.getByTestId(
                "factory-inspector-row-evals:protocol-history:station_implementation",
              ),
            ).toContainText("incomplete_handoff");
          }
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth > window.innerWidth,
          );
          assert.equal(overflow, false);
          await capture(`evidence-${runEvidence}-evals-${cell.width}`);
        }
      }

      for (const cell of [
        { width: 1280, compact: false, dark: false, uiFamily: "Arial", baseSize: 14 },
        { width: 1280, compact: false, dark: true, uiFamily: "Verdana", baseSize: 21 },
        { width: 320, compact: true, dark: false, uiFamily: "Arial", baseSize: 14 },
        { width: 390, compact: true, dark: true, uiFamily: "Verdana", baseSize: 21 },
      ]) {
        await page.setViewportSize({ width: cell.width, height: 900 });
        for (const repository of ["PR", "New Build"]) {
          await render({ ...cell, scene: "full-report", repository });
          for (const [id, label] of [
            ["repo", "Repo ready?"],
            ["held", "Held back"],
            ["evals", "Evals"],
            ["models", "Model fit"],
          ]) {
            const button = page.getByTestId(`factory-inspector-tab-${id}`);
            const box = await button.boundingBox();
            if (cell.compact) {
              assert.ok(box.height >= 44 && box.width >= 44, `${id} tab is a 44pt target`);
              await expect(button).not.toContainText(label);
            } else {
              await expect(button).toContainText(label);
            }
          }
          await openTab("repo");
          await expect(page.getByTestId("factory-inspector-title")).toHaveText(
            "Bottleneck Inspector",
          );
          await expect(page.getByTestId("factory-aida-repository")).toHaveText(repository);
          await openCoverage();
          for (const id of [
            "factory-inspector-title",
            "factory-aida-repository",
            "factory-aida-score",
            "factory-aida-scope-caveat",
            "factory-aida-check-count",
            "factory-aida-source-sessions",
            "factory-inspector-summary",
          ]) {
            const font = await page
              .getByTestId(id)
              .evaluate((element) => getComputedStyle(element).fontFamily);
            assert.equal(font, cell.uiFamily);
            assert.doesNotMatch(font, /Georgia/);
          }
          const textFamily = await run
            .locator('[dir="auto"]')
            .evaluate((element) => getComputedStyle(element).fontFamily);
          assert.equal(textFamily, cell.uiFamily);
          const size = await page
            .getByTestId("factory-inspector-title")
            .evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
          assert.equal(size, ((cell.compact ? 23 : 27) * cell.baseSize) / 14);
          const ground = await page
            .getByTestId("factory-aida-pane")
            .evaluate((element) => getComputedStyle(element).backgroundColor);
          assert.equal(ground, cell.dark ? "rgb(24, 26, 24)" : "rgb(247, 247, 242)");
          let overflow = await page.evaluate(
            () => document.documentElement.scrollWidth > window.innerWidth,
          );
          assert.equal(overflow, false);
          await page.getByTestId("factory-inspector-title").scrollIntoViewIfNeeded();
          await capture(
            `${repository.replace(" ", "-").toLowerCase()}-repo-${cell.dark ? "dark" : "light"}-${cell.width}`,
          );

          await openTab("held");
          const firstDetail = page.getByTestId("factory-aida-finding-details-0");
          await firstDetail.click();
          await expect(firstDetail).toHaveAttribute("aria-expanded", "true");
          await expect(firstDetail).toHaveCSS(
            "outline-color",
            cell.dark ? "rgb(242, 244, 239)" : "rgb(27, 28, 25)",
          );
          if (cell.compact) {
            const target = await firstDetail.boundingBox();
            assert.ok(target.height >= 44);
          }
          const font = await page
            .getByTestId("factory-aida-finding-count")
            .evaluate((element) => getComputedStyle(element).fontFamily);
          assert.equal(font, cell.uiFamily);
          const expandedFonts = await page
            .getByTestId("factory-aida-finding-expanded-0")
            .locator('[dir="auto"]')
            .evaluateAll((elements) =>
              elements.map((element) => getComputedStyle(element).fontFamily),
            );
          assert.ok(expandedFonts.length >= 8);
          assert.deepEqual([...new Set(expandedFonts)], [cell.uiFamily]);
          overflow = await page.evaluate(
            () => document.documentElement.scrollWidth > window.innerWidth,
          );
          assert.equal(overflow, false);
          await firstDetail.evaluate((element) => element.blur());
          await page.getByTestId("factory-inspector-title").scrollIntoViewIfNeeded();
          await capture(
            `${repository.replace(" ", "-").toLowerCase()}-held-${cell.dark ? "dark" : "light"}-${cell.width}`,
          );
          await firstDetail.click();
        }
      }
      assert.deepEqual(receipt.errors, []);
      assert.equal(
        createHash("sha256")
          .update(await readFile(sourcePath))
          .digest("hex"),
        sourceSha256,
      );
      receipt.passed = true;
    } catch (error) {
      receipt.errors.push(error.stack ?? String(error));
      await page.screenshot({ path: path.join(artifactDir, "failure.png") });
      throw error;
    } finally {
      await context.close();
      await browser.close();
      await writeFile(
        path.join(artifactDir, "receipt.json"),
        `${JSON.stringify(receipt, null, 2)}\n`,
        { flag: "wx" },
      );
    }
  },
);
