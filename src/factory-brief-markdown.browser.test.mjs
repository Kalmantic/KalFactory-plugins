import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const pluginRoot = fileURLToPath(new URL("../", import.meta.url));
const suffix = path.basename(pluginRoot).replace(/^Software-Factory-Plugins/, "");
const hostRoot =
  process.env.OPENKALS_ROOT ?? path.join(path.dirname(pluginRoot), `openKals${suffix}`);
const require = createRequire(path.join(hostRoot, "package.json"));
const { build } = require("esbuild");
const { chromium, expect } = require("@playwright/test");
const evidenceRoot =
  process.env.FACTORY_BRIEF_MARKDOWN_ARTIFACT_DIR ??
  "/Users/k/OpenkTest/factory-brief-formatting-185";
await mkdir(evidenceRoot, { recursive: true });
const output = await mkdtemp(path.join(evidenceRoot, "chromium-"));
const hash = (value) => createHash("sha256").update(value).digest("hex");

const inputs = [
  "src/factory-brief-reading.client.tsx",
  "src/factory-brief-visuals.client.tsx",
  "src/projections/factory-brief-reading.shared.ts",
  "src/projections/factory-brief-links.shared.ts",
  "src/projections/factory-knowledge.shared.ts",
  "src/test-fixtures/factory-brief-markdown.presentation.tsx",
  "src/factory-document-preview.client.tsx",
  "src/factory-wiki-bytemd.client.tsx",
];
const fixture = "src/test-fixtures/factory-brief-markdown.presentation.tsx";

/** The real pane in real Chromium, with every network request refused. */
async function openFixture(scope) {
  const receipt = {
    scope,
    passed: false,
    output,
    sourceHashes: {},
    observations: [],
    errors: [],
    requests: [],
  };
  for (const file of inputs)
    receipt.sourceHashes[file] = hash(await readFile(path.join(pluginRoot, file)));
  const bundle = await build({
    stdin: {
      contents: `import {createRoot} from 'react-dom/client'; import {flushSync} from 'react-dom'; import {mountBriefMarkdown} from ${JSON.stringify(path.join(pluginRoot, fixture))}; mountBriefMarkdown({createRoot,flushSync});`,
      resolveDir: hostRoot,
      sourcefile: "brief-markdown-fixture.tsx",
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
        name: "real-host-rn-web",
        setup(b) {
          // Shared modules import node:* for server paths the pane never runs.
          b.onResolve({ filter: /^node:/ }, (args) => ({
            path: args.path,
            namespace: "unused-node",
          }));
          b.onLoad({ filter: /.*/, namespace: "unused-node" }, () => ({
            contents: "module.exports = {};",
            loader: "js",
          }));
          b.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/ }, ({ path: name }) => ({
            path: require.resolve(name),
          }));
          b.onResolve({ filter: /^react-native$/ }, () => ({
            path: require.resolve("react-native-web"),
          }));
          b.onResolve({ filter: /^@openkals\/plugin$/ }, () => ({
            path: path.join(pluginRoot, "src/test-fixtures/openkals-plugin.client.ts"),
          }));
          b.onResolve({ filter: /^@openkals\/plugin\/server$/ }, () => ({
            path: path.join(hostRoot, "packages/plugin/src/server.ts"),
          }));
        },
      },
    ],
  });
  const browser = await chromium.launch({ headless: true });
  receipt.browserVersion = browser.version();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on("pageerror", (error) => receipt.errors.push(error.message));
  page.on("request", (request) => receipt.requests.push(request.url()));
  await page.route("**/*", (route) => route.abort());
  await page.setContent(
    '<style>html,body{margin:0;height:100%}#root{height:100%}</style><div id="root"></div>',
  );
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  return { browser, page, receipt };
}

/** Opens one of the Brief's tabs: overview, plan, done or full. */
async function openTab(page, id) {
  const tab = page.getByTestId(`factory-brief-tab-${id}`);
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

async function setDetail(page, open) {
  await openTab(page, open ? "full" : "overview");
}

test(
  "recorded Brief Markdown renders full semantic content through real RN-Web and ByteMD",
  { timeout: 90_000 },
  async () => {
    const { browser, page, receipt } = await openFixture(
      "Controlled synthetic recorded documents through actual domain projection, Brief pane, RN-Web and ByteMD in real Chromium. No daemon, provider, installed app or packaged proof.",
    );
    try {
      for (const mode of ["pull_request", "greenfield_product"]) {
        for (const cell of [
          {
            width: 1280,
            compact: false,
            dark: false,
            uiFamily: "Arial",
            codeFamily: "Courier New",
            baseSize: 14,
          },
          {
            width: 1280,
            compact: false,
            dark: true,
            uiFamily: "Verdana",
            codeFamily: "monospace",
            baseSize: 18,
          },
          {
            width: 320,
            compact: true,
            dark: false,
            uiFamily: "Arial",
            codeFamily: "Courier New",
            baseSize: 14,
          },
          {
            width: 390,
            compact: true,
            dark: true,
            uiFamily: "Verdana",
            codeFamily: "monospace",
            baseSize: 18,
          },
        ]) {
          const input = { ...cell, mode };
          await page.setViewportSize({ width: cell.width, height: 900 });
          await page.evaluate((value) => window.briefMarkdownPresentation.render(value), input);
          const pane = page.getByTestId("factory-brief-reading");
          await expect(pane).toBeVisible();
          await setDetail(page, false);
          await pane.evaluate((el) => {
            el.scrollTop = 0;
          });
          const filename = path.join(
            output,
            `${mode}-${cell.width}-${cell.dark ? "dark" : "light"}.png`,
          );
          await page.screenshot({ path: filename });
          receipt.observations.push({
            input,
            screenshot: filename,
            sha256: hash(await readFile(filename)),
          });
          // On its Overview the report is the summary: recorded documents wait on the Full brief tab.
          await expect(pane.locator(".markdown-body")).toHaveCount(0);
          await openTab(page, "done");
          await expect(page.getByTestId("factory-brief-done")).toContainText("0 of 1 verified");
          await expect(pane.locator(".markdown-body")).toHaveCount(0);
          await openTab(page, "overview");
          const action = page.getByTestId("factory-brief-next-action");
          const position = await action.boundingBox();
          assert.ok(position && position.y < 150 && position.x + position.width <= cell.width);
          await setDetail(page, true);
          // Assert semantic rendering first so unchanged code reproduces the raw-text bug.
          await expect(pane.locator('input[type="checkbox"]')).toHaveCount(2, { timeout: 1500 });
          const markdown = pane.locator(".markdown-body");
          for (const mount of await pane.locator(".factory-wiki-bytemd-preview").all())
            await expect(mount).toHaveCSS("min-height", "0px");
          await expect(markdown.locator("strong").filter({ hasText: "Given" })).toHaveCount(1);
          await expect(markdown.locator("p").filter({ hasText: /^When the user/ })).toHaveCount(1);
          await expect(markdown.locator("p").filter({ hasText: /^Then every/ })).toHaveCount(1);
          await expect(markdown.locator("ol > li")).toHaveCount(2);
          await expect(markdown.locator("code").filter({ hasText: /^ledger.csv$/ })).toHaveCount(1);
          await expect(markdown).toContainText([
            "TAIL_AFTER_500_CHARACTERS: preserve this final acceptance requirement.",
          ]);
          await expect(markdown.locator("pre code")).toHaveText(
            "## This is code, not a new acceptance section\n- [ ] Literal checkbox inside a fenced example",
          );
          await expect(
            markdown.locator("h3").filter({ hasText: "Detailed boundaries" }),
          ).toHaveCount(1);
          const visibleText = await markdown.allTextContents();
          assert.ok(!visibleText.join(" ").includes("**Given**"));
          assert.ok(!visibleText.join(" ").includes("- [x] Authored checked"));
          for (const checkbox of await pane.locator('input[type="checkbox"]').all())
            await expect(checkbox).toBeDisabled();
          const unchanged = await page.evaluate(() => window.briefMarkdownPresentation.projected());
          await pane
            .locator('input[type="checkbox"]')
            .first()
            .evaluate((el) => el.click());
          assert.deepEqual(
            await page.evaluate(() => window.briefMarkdownPresentation.projected()),
            unchanged,
          );
          assert.ok((await pane.innerText()).includes("Source · docs/requirements.md"));
          await expect(
            markdown.locator("script,[onclick],[onerror],a[href^='javascript:']"),
          ).toHaveCount(0);
          assert.equal(await page.evaluate(() => window.briefUnsafeExecuted === true), false);
          for (const el of await markdown.locator("h1,h2,h3,p,li,strong").all())
            await expect(el).toHaveCSS("font-family", cell.uiFamily);
          for (const el of await markdown.locator("code").all())
            assert.equal(
              await el.evaluate((element) =>
                getComputedStyle(element).fontFamily.replaceAll('"', ""),
              ),
              cell.codeFamily,
            );
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            false,
          );
          assert.deepEqual(await page.evaluate(() => window.briefMarkdownPresentation.calls()), []);
          await pane.locator("strong").first().scrollIntoViewIfNeeded();
          const detail = filename.replace(/\.png$/, "-detail.png");
          await page.screenshot({ path: detail });
          receipt.observations.push({
            input,
            screenshot: detail,
            sha256: hash(await readFile(detail)),
          });
        }
      }
      await page.setViewportSize({ width: 390, height: 900 });
      await page.evaluate(() =>
        window.briefMarkdownPresentation.render({
          mode: "greenfield_product",
          compact: true,
          dark: true,
          uiFamily: "Verdana",
          codeFamily: "monospace",
          baseSize: 18,
          view: "wiki",
        }),
      );
      const wiki = page.getByTestId("readonly-wiki");
      await expect(wiki.locator(".markdown-body")).toBeVisible();
      await expect(wiki.locator(".factory-wiki-bytemd-preview")).toHaveCSS("min-height", "120px");
      await expect(wiki.locator('input[type="checkbox"]')).toHaveCount(2);
      await expect(wiki.locator("strong").filter({ hasText: "Given" })).toHaveCount(1);
      await expect(wiki).toContainText("TAIL_AFTER_500_CHARACTERS");
      await expect(wiki.locator("pre code")).toHaveText(
        "## This is code, not a new acceptance section\n- [ ] Literal checkbox inside a fenced example",
      );
      await expect(wiki.locator("script,[onclick],[onerror],a[href^='javascript:']")).toHaveCount(
        0,
      );
      for (const checkbox of await wiki.locator('input[type="checkbox"]').all())
        await expect(checkbox).toBeDisabled();
      for (const heading of await wiki.locator("h1,h2,h3").all())
        await expect(heading).toHaveCSS("font-family", "Verdana");
      const wikiScreenshot = path.join(output, "readonly-wiki-compact-dark.png");
      await page.screenshot({ path: wikiScreenshot });
      receipt.observations.push({
        view: "readonly-wiki",
        screenshot: wikiScreenshot,
        sha256: hash(await readFile(wikiScreenshot)),
      });
      assert.deepEqual(
        receipt.requests,
        [],
        "No remote resource requests are needed for recorded formatting",
      );
      assert.deepEqual(receipt.errors, []);
      receipt.passed = true;
    } catch (error) {
      receipt.failure = String(error.stack ?? error);
      throw error;
    } finally {
      await writeFile(path.join(output, "receipt.json"), `${JSON.stringify(receipt, null, 2)}\n`);
      console.log(`Brief Markdown evidence: ${output}`);
      await browser.close();
    }
  },
);

test(
  "the Brief reads as a short report at wide and compact widths, for a product and a pull request",
  { timeout: 90_000 },
  async () => {
    const { browser, page, receipt } = await openFixture(
      "Controlled synthetic run through the actual knowledge projection, Brief pane and RN-Web in real Chromium. No daemon, provider, installed app or packaged proof.",
    );
    const overview = {
      greenfield_product: [
        "What is being built",
        "Who it is for",
        "How it helps each actor",
        "Links",
      ],
      pull_request: ["What changes", "Links"],
    };
    /** Each tab's facts, each said once on that tab. */
    const facts = {
      greenfield_product: {
        overview: [
          "It replaces the shared spreadsheet the team uses today.",
          "Sees every open job and driver on one board and reassigns with a drag",
        ],
        plan: [
          "2 of 4 deliverables verified",
          "About 18 min left",
          "A customer can open a tracking link without an account.",
          "Owned by Kent, Martin and Jez · Checked by Lisa",
        ],
        done: ["A customer can open a tracking link without an account.", "2 of 4 verified"],
      },
      pull_request: {
        overview: [
          "The export must contain every row that matches the active filters, not only the visible page.",
        ],
        plan: ["0 of 2 deliverables verified", "Owned by Ada · Checked by Grace"],
        done: ["Cells that start with =, +, - or @ are escaped.", "0 of 2 verified"],
      },
    };
    async function saidOnce(pane, list) {
      const text = await pane.innerText();
      assert.ok(!/##|\*\*|^\s*- /m.test(text), "No raw Markdown reaches the reader");
      assert.ok(!/stations done/.test(text), "The plan is deliverables, not stations");
      for (const once of list) assert.equal(text.split(once).length - 1, 1, `Said once: ${once}`);
    }
    async function shoot(page, pane, cell, name, input) {
      // One image of the whole tab: the pane scrolls, so the viewport grows to fit it.
      const height = await pane.evaluate((el) => el.scrollHeight);
      await page.setViewportSize({ width: cell.width, height: Math.max(900, height + 40) });
      const filename = path.join(
        output,
        `${name}-${cell.width}-${cell.dark ? "dark" : "light"}.png`,
      );
      await page.screenshot({ path: filename });
      receipt.observations.push({
        input,
        screenshot: filename,
        sha256: hash(await readFile(filename)),
      });
      await page.setViewportSize({ width: cell.width, height: 900 });
    }
    try {
      for (const mode of ["greenfield_product", "pull_request"]) {
        for (const cell of [
          { width: 1280, compact: false, dark: false },
          { width: 390, compact: true, dark: false },
          { width: 1280, compact: false, dark: true },
          { width: 390, compact: true, dark: true },
        ]) {
          const product = mode === "greenfield_product";
          const input = {
            ...cell,
            mode,
            scene: "report",
            uiFamily: "Arial",
            codeFamily: "Courier New",
            baseSize: 14,
          };
          await page.setViewportSize({ width: cell.width, height: 900 });
          await page.evaluate((value) => window.briefMarkdownPresentation.render(value), input);
          const pane = page.getByTestId("factory-brief-reading");
          await expect(pane).toBeVisible();
          await expect(pane.getByRole("tab")).toHaveText(
            cell.compact
              ? ["Overview", "Plan", "Done", "Brief"]
              : ["Overview", "Project plan", "What defines done", "Full brief"],
          );
          // The same run keeps the tab it was left on; each cell starts again from Overview.
          await openTab(page, "overview");
          const headings = await pane.getByRole("heading").allInnerTexts();
          // The second heading is the product title; the rest are the sections, in order.
          assert.deepEqual([headings[0], ...headings.slice(2)], overview[mode]);
          await saidOnce(pane, facts[mode].overview);
          await expect(pane.locator(".markdown-body")).toHaveCount(0);
          if (product) {
            const actors = page.getByTestId("factory-brief-actors");
            await expect(actors.getByText("Actor", { exact: true })).toHaveCount(
              cell.compact ? 0 : 1,
            );
            await expect(actors.getByText("Their job", { exact: true })).toHaveCount(
              cell.compact ? 3 : 1,
            );
          } else {
            await expect(page.getByTestId("factory-brief-actors")).toHaveCount(0);
            await expect(page.getByTestId("factory-brief-personas")).toHaveCount(0);
          }
          assert.deepEqual(
            await page.getByTestId("factory-brief-links").getByRole("link").allInnerTexts(),
            product
              ? [
                  "Project repository\ngithub.com/northwind/dispatch-board\n↗",
                  "Linear OPS-142\nlinear.app/northwind/issue/OPS-142\n↗",
                  "GitHub issue #17\ngithub.com/northwind/dispatch-board/issues/17\n↗",
                ]
              : [
                  "Project repository\ngithub.com/northwind/ledger\n↗",
                  "Pull request #39\ngithub.com/northwind/ledger/pull/39\n↗",
                  "Ticket LED-212\nnorthwind.atlassian.net/browse/LED-212\n↗",
                ],
          );
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            false,
            "The report never scrolls sideways",
          );
          await shoot(page, pane, cell, `report-${mode}-overview`, input);
          const opened = await page.evaluate(() => window.briefMarkdownPresentation.opened());
          await page.getByTestId("factory-brief-links").getByRole("link").first().click();
          assert.deepEqual(
            (await page.evaluate(() => window.briefMarkdownPresentation.opened())).slice(
              opened.length,
            ),
            [
              product
                ? "https://github.com/northwind/dispatch-board"
                : "https://github.com/northwind/ledger",
            ],
          );

          await openTab(page, "plan");
          const plan = page.getByTestId("factory-brief-plan");
          await saidOnce(pane, facts[mode].plan);
          // The stations are the last, quiet part of the plan, never a bar of their own.
          await expect(plan.getByRole("progressbar")).toHaveCount(0);
          await expect(page.getByTestId("factory-brief-team")).toContainText(
            product ? "Lisa · checks · Claude Haiku 4.5" : "Grace · checks · Claude Haiku 4.5",
          );
          await expect(page.getByTestId("factory-brief-how-it-runs")).toContainText(
            "You review the result in Verification.",
          );
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            false,
          );
          await shoot(page, pane, cell, `report-${mode}-plan`, input);

          await openTab(page, "done");
          await saidOnce(pane, facts[mode].done);
          if (product) {
            const done = page.getByTestId("factory-brief-done");
            await expect(done.getByText("Verified", { exact: true })).toHaveCount(2);
            await expect(done.getByText("For a human", { exact: true })).toHaveCount(1);
            await expect(done.getByText("Open", { exact: true })).toHaveCount(1);
          }
          await shoot(page, pane, cell, `report-${mode}-done`, input);
          const before = await page.evaluate(() => window.briefMarkdownPresentation.calls());
          await page.getByTestId("factory-brief-open-done").click();
          await openTab(page, "plan");
          await page.getByTestId("factory-brief-open-plan").click();
          assert.deepEqual(
            (await page.evaluate(() => window.briefMarkdownPresentation.calls())).slice(
              before.length,
            ),
            ["wiki:tests", "wiki:plan"],
          );

          await setDetail(page, true);
          const original = page.getByTestId("factory-brief-original-content");
          await expect(original.locator("h2").filter({ hasText: "Scope" })).toHaveCount(1);
          // The approved brief is published as the Game Plan; the Full brief prints it once.
          await expect(pane.locator("h2").filter({ hasText: "Acceptance criteria" })).toHaveCount(
            1,
          );
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            false,
          );
        }
      }
      // A product brief with a written Delivery plan: its phases, owners and how the run works.
      for (const cell of [
        { width: 1280, compact: false, dark: false },
        { width: 390, compact: true, dark: false },
      ]) {
        const input = {
          ...cell,
          mode: "greenfield_product",
          scene: "report",
          deliveryPlan: true,
          uiFamily: "Arial",
          codeFamily: "Courier New",
          baseSize: 14,
        };
        await page.setViewportSize({ width: cell.width, height: 900 });
        await page.evaluate((value) => window.briefMarkdownPresentation.render(value), input);
        const pane = page.getByTestId("factory-brief-reading");
        await openTab(page, "plan");
        await saidOnce(pane, [
          "2 of 6 deliverables verified",
          "Release 2 — Proof of delivery",
          "Owned by Jez",
          "Kent and Martin build the board and the route.",
        ]);
        await expect(page.getByTestId("factory-brief-plan").getByRole("heading")).toHaveText([
          "Minimum lovable product",
          "Release 2 — Proof of delivery",
          "How the run works",
          "Who works on it",
        ]);
        const mlp = page.getByTestId("factory-brief-phase-mlp");
        await expect(mlp.getByText("Verified", { exact: !cell.compact })).toHaveCount(2);
        await expect(
          page.getByTestId("factory-brief-phase-release:0").getByText("Not started", {
            exact: !cell.compact,
          }),
        ).toHaveCount(2);
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
          false,
        );
        await shoot(page, pane, cell, "report-delivery-plan", input);
      }
      assert.deepEqual(receipt.requests, [], "The report needs no remote resource");
      assert.deepEqual(receipt.errors, []);
      receipt.passed = true;
    } catch (error) {
      receipt.failure = String(error.stack ?? error);
      throw error;
    } finally {
      await writeFile(
        path.join(output, "report-receipt.json"),
        `${JSON.stringify(receipt, null, 2)}\n`,
      );
      console.log(`Brief report evidence: ${output}`);
      await browser.close();
    }
  },
);
