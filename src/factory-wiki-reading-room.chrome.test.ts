import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { resolveOpenkalsHostCheckout } from "./openkals-checkout-path";

const root = process.cwd();
const host = resolveOpenkalsHostCheckout(root);
const requireHost = createRequire(path.join(host, "package.json"));
interface WikiLocator {
  waitFor(options?: { state?: "attached" | "visible" }): Promise<void>;
  count(): Promise<number>;
  getAttribute(name: string): Promise<string | null>;
  getByText(text: string, options?: { exact: boolean }): WikiLocator;
  filter(options: { hasText: string }): WikiLocator;
  first(): WikiLocator;
  click(): Promise<void>;
  focus(): Promise<void>;
  hover(): Promise<void>;
  isDisabled(): Promise<boolean>;
  evaluate<T>(fn: (element: HTMLElement) => T): Promise<T>;
}
interface WikiPage {
  on(event: "pageerror", listener: (error: Error) => void): void;
  setContent(html: string): Promise<void>;
  addStyleTag(input: { content: string }): Promise<unknown>;
  addScriptTag(input: { content: string }): Promise<unknown>;
  evaluate<T>(fn: () => T): Promise<T>;
  evaluate<T, A>(fn: (arg: A) => T, arg: A): Promise<T>;
  getByRole(role: string, options?: { name: string; exact: boolean }): WikiLocator;
  getByTestId(id: string): WikiLocator;
  locator(selector: string): WikiLocator;
  screenshot(input: { path: string; fullPage: boolean }): Promise<unknown>;
  keyboard: { press(key: string): Promise<void> };
  close(): Promise<void>;
}
interface BuildPort {
  onResolve(
    options: { filter: RegExp },
    callback: (args: { path: string }) => { path: string; namespace: string },
  ): void;
  onLoad(
    options: { filter: RegExp; namespace: string },
    callback: (args: { path: string }) => { loader: string; contents: string },
  ): void;
}
const { chromium } = requireHost("playwright") as {
  chromium: {
    launch(options: { headless: boolean }): Promise<{
      newPage(options: { viewport: { width: number; height: number } }): Promise<WikiPage>;
      close(): Promise<void>;
    }>;
  };
};
const { build } = requireHost("esbuild") as {
  build(options: Record<string, unknown>): Promise<{ outputFiles: Array<{ text: string }> }>;
};

const gamePlan =
  "# Game Plan\n\n## Make ledger exports complete and safe.\n\nPeople need the same filtered records they see in the ledger, in a CSV they can open safely.\n\n### Simple. Lovable. Complete.\n\n| Simple | Lovable | Complete |\n| --- | --- | --- |\n| One export action. Current filters. | Clear feedback. Useful errors. | No silent row limit. Safe CSV values. |\n\n### Proposed acceptance checks\n\n- [ ] Export preserves active filters.\n- [ ] Large results are not silently truncated.\n- [ ] Spreadsheet formula values are escaped.\n\nProposed tests · not yet executed.\n\n> Optional context: tests, logs and analytics have not been supplied. Continue with recorded assumptions; no telemetry results are inferred.\n\n## Scope and assumptions\n\nA CSV export only. Keep current ledger behavior.\n";
const fontEvidence =
  '\n\nRun `npm test` before handoff.\n\n```sh\nnpm test\n```\n\nPress <kbd>Enter</kbd> to continue.\n\n# Additional evidence\n\n#### A smaller evidence heading\n\n##### Further evidence heading\n\n###### Final evidence heading\n\n<h2 data-pdisplay="true">Authored heading marker</h2>\n';
const recipe =
  "# Recipe\n\n## One clear export action.\n\nUse the approved Game Plan and the existing ledger patterns.\n\n### Primary journey\n\n1. Filter the ledger.\n2. Export the matching rows.\n3. Show useful feedback or an actionable error.\n";

async function bundle() {
  const result = await build({
    stdin: {
      contents: `
        import React, {useState} from "react";
        import {createRoot} from "react-dom/client";
        import {WikiPane} from ${JSON.stringify(path.join(root, "src/factory-wiki.client.tsx"))};
        import {createFloorStyles} from ${JSON.stringify(path.join(root, "src/factory-floor-kit.client.tsx"))};
        import {lightTheme, darkTheme} from ${JSON.stringify(path.join(host, "packages/app/src/styles/theme.ts"))};
        import {toPluginTheme} from ${JSON.stringify(path.join(host, "packages/app/src/plugins/theme.ts"))};
        import {startApprovalDecision} from ${JSON.stringify(path.join(root, "src/governor/decisions.shared.ts"))};
        const cell = window.__wikiCell;
        const theme = toPluginTheme(cell.dark ? darkTheme : lightTheme);
        if (cell.scaled) theme.typography = {...theme.typography, baseSize:21};
        if (cell.custom) theme.typography = {...theme.typography, uiFamily:"Arial, sans-serif", displayFamily:'"Courier New", monospace',dataFamily:'"Lucida Console", monospace'};
        window.__wikiTypography=theme.typography;
        window.__wikiCalls = [];
        window.__wikiDiscuss = 0;
        window.__wikiResult = "ok";
        const original = [
          {id:"gamePlan",title:"Game Plan",status:"ready",summary:"Recorded PM plan",blocks:[{heading:"Game Plan",body:${JSON.stringify(gamePlan + fontEvidence)},path:"docs/brief.md"}]},
          {id:"design",title:"Recipe",status:cell.missingRecipe?"missing":"ready",summary:cell.missingRecipe?"Not recorded":"Recorded design",blocks:cell.missingRecipe?[]:[{heading:"Recipe",body:${JSON.stringify(recipe)},path:"docs/design.md"}]},
          {id:"tests",title:"Acceptance checks",status:"missing",summary:"Nothing recorded yet.",blocks:[]},
          {id:"tech",title:"Evidence",status:"gap",summary:"Gap: logs have not been supplied.",blocks:[{heading:"Evidence",body:"Observed repository context only. No telemetry results.",path:"openwiki/tech.md"}]}
        ];
        function Fixture() {
          const [wiki,setWiki] = useState(original);
          window.__wikiRefresh = body => setWiki(previous => previous.map(section => section.title === "Game Plan" ? {...section,blocks:[{...section.blocks[0],body}]} : section));
          return React.createElement(WikiPane,{theme,styles:createFloorStyles(theme,cell.compact),compact:cell.compact,cwd:"/synthetic-wiki",platform:cell.native?"ios":"web",workspaceName:cell.pr?"Ledger CSV · PR #39":"Focus list",onDiscussContext:cell.withPM?()=>window.__wikiDiscuss++:undefined,snapshot:{mode:cell.pr?"pull_request":"greenfield_product",pendingDecision:startApprovalDecision(["discovery","implementation","checking"]),knowledge:{wiki}}});
        }
        createRoot(document.getElementById("root")).render(React.createElement(Fixture));
        document.body.style.backgroundColor=theme.colors.surface0;
      `,
      resolveDir: root,
      sourcefile: "wiki-reading-room-fixture.tsx",
      loader: "tsx",
    },
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    define: { "process.env.NODE_ENV": '"production"' },
    alias: {
      react: path.dirname(requireHost.resolve("react/package.json")),
      "react-dom": path.dirname(requireHost.resolve("react-dom/package.json")),
      "react-native": path.dirname(requireHost.resolve("react-native-web/package.json")),
      "@/styles/quiet-factory-fonts": path.join(
        host,
        "packages/app/src/styles/quiet-factory-fonts.ts",
      ),
      "@openkals/highlight": path.join(host, "packages/highlight/src/colors.ts"),
    },
    plugins: [
      {
        // The host's client compiler loads every `node:*` import as an empty
        // module (openKals packages/server/src/server/plugins/compiler.ts);
        // shared modules import node builtins only on server paths.
        name: "host-unused-platform-modules",
        setup(api: BuildPort) {
          api.onResolve({ filter: /^node:/ }, (args) => ({
            path: args.path,
            namespace: "host-unused-platform-module",
          }));
          api.onLoad({ filter: /.*/, namespace: "host-unused-platform-module" }, () => ({
            loader: "js",
            contents: "module.exports = {};",
          }));
        },
      },
      {
        name: "wiki-host-port",
        setup(api: BuildPort) {
          api.onResolve({ filter: /^@openkals\/plugin(?:\/server)?$/ }, (args) => ({
            path: args.path,
            namespace: "wiki-host-port",
          }));
          api.onLoad({ filter: /.*/, namespace: "wiki-host-port" }, (args) => ({
            loader: "js",
            contents: args.path.endsWith("/server")
              ? "export const defineRpc=contract=>contract;"
              : `
          export const bindFactoryFloorStartComposer = () => {};
          export function useRpc() { return async input => {
            window.__wikiCalls.push(input);
            if (window.__wikiResult === "throw") throw new Error("Host disconnected. Try saving again.");
            return window.__wikiResult === "reject" ? {ok:false,message:"This page could not be saved. Try again."} : {ok:true,message:null};
          }; }
        `,
          }));
        },
      },
    ],
  });
  return result.outputFiles![0]!.text;
}

test("actual Wiki Reading Room renders PR/New Build and retains drafts with visible save outcomes", async () => {
  const out =
    process.env.OPENKALS_WIKI_READING_ARTIFACT_DIR ||
    (await mkdtemp(path.join(tmpdir(), "factory-wiki-reading-")));
  await mkdir(out, { recursive: true });
  const script = await bundle();
  const fonts = await Promise.all(
    [
      ["Instrument Sans", "InstrumentSans-Variable.ttf", "100 900"],
      ["Young Serif", "YoungSerif-Regular.ttf", "400"],
    ].map(async ([family, file, weight]) => {
      const data = await readFile(
        path.join(host, "packages/app/assets/fonts/quiet-factory", file!),
      );
      return `@font-face{font-family:"${family}";src:url(data:font/ttf;base64,${data.toString("base64")});font-weight:${weight}}`;
    }),
  );
  const browser = await chromium.launch({ headless: true });
  const records: unknown[] = [];
  try {
    for (const pr of [true, false])
      for (const dark of [false, true])
        for (const { width, scaled, custom } of [
          { width: 1080, scaled: false, custom: false },
          { width: 736, scaled: false, custom: false },
          { width: 390, scaled: false, custom: false },
          { width: 320, scaled: false, custom: false },
          { width: 390, scaled: true, custom: false },
          { width: 1080, scaled: false, custom: true },
        ]) {
          const page = await browser.newPage({ viewport: { width, height: 1000 } });
          const errors: string[] = [];
          page.on("pageerror", (error) => errors.push(error.message));
          const name = `${pr ? "pr" : "new-build"}-${width}-${dark ? "dark" : "light"}${scaled ? "-150pct-text" : ""}${custom ? "-custom-fonts" : ""}`;
          try {
            await page.setContent(
              '<html><head></head><body><aside id="fixture-label">SYNTHETIC DATA · ACTUAL WIKI COMPONENT · HOST CHROME EXCLUDED</aside><div id="root"></div></body></html>',
            );
            await page.addStyleTag({
              content: `${fonts.join("\n")} html,body{margin:0;width:100%;height:100%}body{display:flex;flex-direction:column}#root{display:flex;flex:1;min-height:0}#fixture-label{font:10px "Instrument Sans";padding:8px 14px;color:${dark ? "#A39D8A" : "#666A5C"}} :focus-visible{outline:2px solid ${dark ? "#FAFDF7" : "#14120D"};outline-offset:2px}`,
            });
            await page.evaluate(
              (cell) => {
                Object.assign(window, { global: window, __wikiCell: cell });
              },
              {
                pr,
                dark,
                scaled,
                custom,
                compact: width < 760,
                withPM: pr && !dark && width === 1080,
                missingRecipe: dark && width === 320,
              },
            );
            await page.addScriptTag({ content: script });
            await page.getByRole("heading", { name: "Wiki", exact: true }).waitFor();
            expect(await page.getByTestId("factory-wiki-library").count()).toBe(1);
            const contextCard = page.getByTestId("factory-wiki-library-context");
            const uiFamily = custom ? "Arial, sans-serif" : "system-ui, sans-serif";
            const headingFamily = uiFamily;
            const scale = scaled ? 1.5 : 1;
            const metrics = async (
              locator: WikiLocator,
              size: number,
              line: number,
              weight: string,
              family: string,
            ) => {
              const observed = await locator.evaluate((el) => {
                const style = getComputedStyle(el);
                return {
                  family: style.fontFamily,
                  size: parseFloat(style.fontSize),
                  line: parseFloat(style.lineHeight),
                  weight: style.fontWeight,
                };
              });
              expect(observed.family).toBe(family);
              expect(observed.size).toBeCloseTo(size * scale, 4);
              expect(observed.line).toBeCloseTo(line * scale, 4);
              expect(observed.weight).toBe(weight);
              return observed;
            };
            const recordedMetrics: Record<string, unknown> = {};
            recordedMetrics.subtitle = await metrics(
              page
                .getByTestId("factory-wiki-library")
                .getByText("The plan, the solution, and the evidence behind them.", {
                  exact: true,
                }),
              12,
              18.6,
              "400",
              uiFamily,
            );
            recordedMetrics.contextTitle = await metrics(
              contextCard.getByText("Add context to the plan", { exact: true }),
              14,
              21,
              "500",
              uiFamily,
            );
            recordedMetrics.contextBody = await metrics(
              contextCard.getByText(
                "Tests, logs, or notes can help clarify the plan. Additional context is optional.",
                { exact: true },
              ),
              12,
              18.6,
              "400",
              uiFamily,
            );
            expect(
              await contextCard.getByText("Approve this Factory run?", { exact: true }).count(),
            ).toBe(0);
            expect(
              await contextCard
                .getByText(
                  "Tests, logs, or notes can help clarify the plan. Additional context is optional.",
                  { exact: true },
                )
                .count(),
            ).toBe(1);
            expect(
              await page.evaluate(
                () => (window as unknown as { __wikiCalls: unknown[] }).__wikiCalls,
              ),
            ).toEqual([]);
            const hierarchy = await page
              .getByRole("heading", { name: "Wiki", exact: true })
              .evaluate((el) => ({
                family: getComputedStyle(el).fontFamily,
                size: getComputedStyle(el).fontSize,
                lineHeight: parseFloat(getComputedStyle(el).lineHeight),
                weight: getComputedStyle(el).fontWeight,
              }));
            expect(hierarchy.family).toBe(uiFamily);
            expect(
              await page
                .getByRole("heading", { name: "Wiki", exact: true })
                .getAttribute("data-pdisplay"),
            ).toBe(null);
            expect(hierarchy.size).toBe(`${28 * (scaled ? 1.5 : 1)}px`);
            expect(hierarchy.lineHeight).toBeCloseTo(35 * (scaled ? 1.5 : 1), 4);
            expect(hierarchy.weight).toBe("500");
            expect(
              await page.getByRole("button", { name: "Discuss with PM", exact: true }).count(),
            ).toBe(pr && !dark && width === 1080 ? 1 : 0);
            const libraryCard = page.getByTestId("factory-wiki-library-game-plan");
            recordedMetrics.cardTitle = await metrics(
              libraryCard.getByText("Game Plan", { exact: true }),
              18,
              27.9,
              "500",
              uiFamily,
            );
            recordedMetrics.cardDescription = await metrics(
              libraryCard.getByText("Problem, scope, evidence, and tests.", { exact: true }),
              12,
              18.6,
              "400",
              uiFamily,
            );
            expect(
              await libraryCard
                .getByText("Game Plan", { exact: true })
                .evaluate((el) => getComputedStyle(el).fontFamily),
            ).toBe(custom ? "Arial, sans-serif" : "system-ui, sans-serif");
            expect(
              await libraryCard
                .getByText("Game Plan", { exact: true })
                .evaluate((el) => getComputedStyle(el).fontSize),
            ).toBe(`${18 * (scaled ? 1.5 : 1)}px`);
            expect(
              await libraryCard
                .getByText("Problem, scope, evidence, and tests.", { exact: true })
                .evaluate((el) => getComputedStyle(el).fontFamily),
            ).toBe(custom ? "Arial, sans-serif" : "system-ui, sans-serif");
            expect(await libraryCard.getAttribute("aria-label")).toBe("Open Game Plan, Recorded");
            expect(await libraryCard.evaluate((el) => getComputedStyle(el).borderRadius)).toBe(
              "12px",
            );
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= window.innerWidth + 1,
              ),
            ).toBe(true);
            await page.screenshot({ path: path.join(out, `${name}-library.png`), fullPage: true });
            if (pr && !dark && width === 1080) {
              await page.getByRole("button", { name: "Discuss with PM", exact: true }).click();
              expect(
                await page.evaluate(
                  () => (window as unknown as { __wikiDiscuss: number }).__wikiDiscuss,
                ),
              ).toBe(1);
              expect(
                await page.evaluate(
                  () => (window as unknown as { __wikiCalls: unknown[] }).__wikiCalls,
                ),
              ).toEqual([]);
            }
            if (pr && !dark && width === 1080) {
              await libraryCard.focus();
              expect(await libraryCard.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe(
                "solid",
              );
              await page.keyboard.press("Enter");
            } else await libraryCard.click();
            await page.getByRole("heading", { name: "Game Plan", exact: true }).waitFor();
            recordedMetrics.readerTitle = await metrics(
              page.getByRole("heading", { name: "Game Plan", exact: true }),
              28,
              35,
              "500",
              headingFamily,
            );
            expect(
              await page
                .getByRole("heading", { name: "Game Plan", exact: true })
                .getAttribute("data-pdisplay"),
            ).toBe(null);
            expect(
              await page
                .getByRole("heading", { name: "Game Plan", exact: true })
                .evaluate((el) => getComputedStyle(el).fontFamily),
            ).toBe(uiFamily);
            await page.locator(".markdown-body h2").first().waitFor();
            recordedMetrics.markdownH1 = await metrics(
              page.locator(".markdown-body h1").first(),
              28,
              35,
              "500",
              headingFamily,
            );
            recordedMetrics.markdownH2 = await metrics(
              page.locator(".markdown-body h2").first(),
              22,
              28.6,
              "500",
              headingFamily,
            );
            recordedMetrics.markdownH3 = await metrics(
              page.locator(".markdown-body h3").first(),
              14,
              21,
              "500",
              uiFamily,
            );
            recordedMetrics.markdownH4 = await metrics(
              page.locator(".markdown-body h4").first(),
              14,
              21,
              "500",
              uiFamily,
            );
            recordedMetrics.markdownH5 = await metrics(
              page.locator(".markdown-body h5").first(),
              14,
              21,
              "500",
              uiFamily,
            );
            recordedMetrics.markdownH6 = await metrics(
              page.locator(".markdown-body h6").first(),
              14,
              21,
              "500",
              uiFamily,
            );
            recordedMetrics.markdownBody = await metrics(
              page.locator(".markdown-body").first(),
              14,
              21.7,
              "400",
              uiFamily,
            );
            const tabs = page.getByRole("tab").filter({ hasText: "Game Plan" });
            expect(await tabs.count()).toBe(1);
            expect(await tabs.getAttribute("aria-selected")).toBe("true");
            const reader = page.getByTestId("factory-wiki-reader");
            expect(await reader.getByText("Recorded", { exact: true }).count()).toBe(1);
            expect(
              await reader.getByText("Proposed tests · not yet executed.", { exact: true }).count(),
            ).toBe(1);
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= window.innerWidth + 1,
              ),
            ).toBe(true);
            expect(
              await page
                .locator(".markdown-body h2")
                .first()
                .evaluate((el) => getComputedStyle(el).fontFamily),
            ).toBe(uiFamily);
            expect(
              await page
                .locator(".markdown-body")
                .first()
                .evaluate((el) => getComputedStyle(el).fontFamily),
            ).toBe(custom ? "Arial, sans-serif" : "system-ui, sans-serif");
            const mono = await page.evaluate(() => {
              const expected = (window as unknown as { __wikiTypography: { dataFamily: string } })
                .__wikiTypography.dataFamily;
              return {
                expected,
                actual: [
                  ...document.querySelectorAll(
                    ".markdown-body code, .markdown-body pre, .markdown-body kbd",
                  ),
                ].map((el) => getComputedStyle(el).fontFamily),
              };
            });
            expect(mono.actual.length).toBeGreaterThanOrEqual(4);
            expect(mono.actual.every((family) => family === mono.expected)).toBe(true);
            let overlayProbe: unknown = null;
            if (pr && width === 1080) {
              await page.getByRole("tab", { name: "Split", exact: true }).click();
              await page.locator(".CodeMirror").waitFor();
              await page.evaluate(() => {
                const cm = document.querySelector(".CodeMirror") as HTMLElement & {
                  CodeMirror: {
                    getValue(): string;
                    setValue(value: string): void;
                    setCursor(line: number, ch: number): void;
                  };
                };
                Object.assign(window, { __wikiOverlayOriginal: cm.CodeMirror.getValue() });
                cm.CodeMirror.setValue("Dropdown selection probe");
                cm.CodeMirror.setCursor(0, 0);
              });
              await page.locator(".bytemd-toolbar-left .bytemd-tippy").first().hover();
              await page.locator(".tippy-box").first().waitFor({ state: "visible" });
              const dropdown = await page
                .locator(".tippy-box")
                .first()
                .evaluate((el) => ({
                  text: el.textContent,
                  background: getComputedStyle(el).backgroundColor,
                  color: getComputedStyle(el).color,
                  radius: getComputedStyle(el).borderRadius,
                  font: getComputedStyle(el).fontFamily,
                  owned: el.parentElement?.getAttribute("data-factory-wiki-overlay"),
                  dropdownSize: getComputedStyle(el.querySelector(".bytemd-dropdown")!).fontSize,
                  itemColor: getComputedStyle(el.querySelector(".bytemd-dropdown-item-title")!)
                    .color,
                  title: el.querySelector(".bytemd-dropdown-title")
                    ? {
                        color: getComputedStyle(el.querySelector(".bytemd-dropdown-title")!).color,
                        border: getComputedStyle(el.querySelector(".bytemd-dropdown-title")!)
                          .borderBottomColor,
                      }
                    : null,
                }));
              expect(dropdown.owned).toBe("true");
              expect(dropdown.radius).toBe("8px");
              expect(dropdown.font).toBe(custom ? "Arial, sans-serif" : "system-ui, sans-serif");
              expect(dropdown.background).toBe(
                await page.evaluate(() => getComputedStyle(document.body).backgroundColor),
              );
              expect(dropdown.itemColor).toBe(dropdown.color);
              expect(dropdown.dropdownSize).toBe("14px");
              await page.locator('.bytemd-dropdown-item[bytemd-tippy-path="0-1"]').click();
              expect(
                await page.evaluate(() => {
                  const cm = document.querySelector(".CodeMirror") as HTMLElement & {
                    CodeMirror: { getValue(): string };
                  };
                  return cm.CodeMirror.getValue();
                }),
              ).toBe("## Dropdown selection probe");
              await page
                .locator('.bytemd-toolbar-left .bytemd-tippy[bytemd-tippy-path="1"]')
                .hover();
              await page
                .locator('.tippy-box[data-state="visible"]')
                .first()
                .waitFor({ state: "visible" });
              const tooltip = await page
                .locator('.tippy-box[data-state="visible"]')
                .first()
                .evaluate((el) => ({
                  text: el.textContent,
                  background: getComputedStyle(el).backgroundColor,
                  color: getComputedStyle(el).color,
                  radius: getComputedStyle(el).borderRadius,
                  font: getComputedStyle(el).fontFamily,
                  owned: el.parentElement?.getAttribute("data-factory-wiki-overlay"),
                }));
              expect(tooltip.owned).toBe("true");
              expect(tooltip.text).toBe("Bold");
              expect(tooltip.radius).toBe("8px");
              expect(tooltip.font).toBe(dropdown.font);
              expect(tooltip.background).toBe(dropdown.background);
              expect(tooltip.color).toBe(dropdown.color);
              overlayProbe = { dropdown, tooltip, selectionVerified: true };
              await page.screenshot({
                path: path.join(out, `${name}-editor-tooltip.png`),
                fullPage: true,
              });
              await page.evaluate(() => {
                const cm = document.querySelector(".CodeMirror") as HTMLElement & {
                  CodeMirror: { setValue(value: string): void };
                };
                cm.CodeMirror.setValue(
                  (window as unknown as { __wikiOverlayOriginal: string }).__wikiOverlayOriginal,
                );
              });
              await page.getByRole("tab", { name: "Preview", exact: true }).click();
              expect(await page.locator('.tippy-box[data-state="visible"]').count()).toBe(0);
            }
            expect(
              await page.locator(".markdown-body h2").first().getAttribute("data-pdisplay"),
            ).toBe(null);
            const authoredHeading = page
              .locator(".markdown-body")
              .getByText("Authored heading marker", { exact: true });
            expect(await authoredHeading.getAttribute("data-pdisplay")).toBe(null);
            expect(await authoredHeading.evaluate((el) => getComputedStyle(el).fontFamily)).toBe(
              uiFamily,
            );
            expect(
              await page
                .locator(".markdown-body th")
                .first()
                .evaluate((el) => ({
                  header: getComputedStyle(el).color,
                  body: getComputedStyle(el.closest(".markdown-body")!).color,
                })),
            ).toEqual(
              expect.objectContaining({
                header: await page
                  .locator(".markdown-body")
                  .first()
                  .evaluate((el) => getComputedStyle(el).color),
              }),
            );
            expect(
              await page
                .getByRole("tab")
                .filter({ hasText: "Game Plan" })
                .evaluate((el) => getComputedStyle(el).borderRadius),
            ).toBe("8px");
            await page.screenshot({ path: path.join(out, `${name}.png`), fullPage: true });
            await page.getByRole("tab").filter({ hasText: "Recipe" }).click();
            await page.getByRole("heading", { name: "Recipe", exact: true }).waitFor();
            if (dark && width === 320) {
              expect(await reader.getByText("Not written yet", { exact: true }).count()).toBe(1);
              expect(
                await reader
                  .getByText(
                    "This document has not been written yet. Recorded content will appear here.",
                    { exact: true },
                  )
                  .count(),
              ).toBe(1);
              expect(await page.getByRole("button", { name: "Save", exact: true }).count()).toBe(0);
            }
            await page.getByRole("tab").filter({ hasText: "Acceptance checks" }).click();
            expect(await reader.getByText("Not written yet", { exact: true }).count()).toBe(1);
            await page.getByRole("tab").filter({ hasText: "Game Plan" }).click();
            if (width === 1080 && !dark && pr) {
              await page.getByRole("tab", { name: "Edit", exact: true }).click();
              await page.locator(".CodeMirror textarea").waitFor({ state: "attached" });
              expect(await page.locator(".CodeMirror").getAttribute("data-pmono")).toBe("true");
              expect(
                await page.locator(".CodeMirror").evaluate((el) => getComputedStyle(el).fontFamily),
              ).toBe(mono.expected);
              await page.evaluate(() => {
                const cm = document.querySelector(".CodeMirror") as HTMLElement & {
                  CodeMirror: { setValue(value: string): void };
                };
                cm.CodeMirror.setValue("# Game Plan\n\nMy retained draft.");
              });
              await page.getByRole("button", { name: "All documents", exact: true }).click();
              await page.getByRole("heading", { name: "Wiki", exact: true }).waitFor();
              await page.getByTestId("factory-wiki-library-recipe").click();
              await page.getByRole("heading", { name: "Recipe", exact: true }).waitFor();
              await page.getByRole("button", { name: "All documents", exact: true }).click();
              await page.getByTestId("factory-wiki-library-game-plan").click();
              expect(await reader.getByText("Unsaved changes", { exact: true }).count()).toBe(1);
              await page.getByRole("tab").filter({ hasText: "Recipe" }).click();
              await page.getByRole("tab").filter({ hasText: "Game Plan" }).click();
              expect(await reader.getByText("Unsaved changes", { exact: true }).count()).toBe(1);
              await page.evaluate(() => Object.assign(window, { __wikiResult: "reject" }));
              await page.getByRole("button", { name: "Save", exact: true }).click();
              await page
                .getByRole("alert")
                .getByText("This page could not be saved. Try again.")
                .waitFor();
              await page.evaluate(() => Object.assign(window, { __wikiResult: "throw" }));
              await page.getByRole("button", { name: "Save", exact: true }).click();
              await page
                .getByRole("alert")
                .getByText("Host disconnected. Try saving again.")
                .waitFor();
              await page.evaluate(() => Object.assign(window, { __wikiResult: "ok" }));
              await page.getByRole("tab", { name: "Preview", exact: true }).click();
              await page.getByRole("button", { name: "Save", exact: true }).click();
              expect(await reader.getByText("Saved", { exact: true }).count()).toBe(1);
              expect(
                await page.getByRole("button", { name: "Save", exact: true }).isDisabled(),
              ).toBe(true);
              expect(
                await page.evaluate(() =>
                  (window as unknown as { __wikiCalls: Array<{ body: string }> }).__wikiCalls.map(
                    (call) => call.body,
                  ),
                ),
              ).toEqual(Array(3).fill("# Game Plan\n\nMy retained draft."));
              expect(await reader.getByText("My retained draft.", { exact: true }).count()).toBe(1);
              await page.evaluate(() =>
                (window as unknown as { __wikiRefresh: (body: string) => void }).__wikiRefresh(
                  "# Game Plan\n\nUpdated source.",
                ),
              );
              await reader.getByText("Updated source.", { exact: true }).waitFor();
              expect(
                await page
                  .getByRole("button", { name: "Source and details", exact: true })
                  .getAttribute("aria-expanded"),
              ).toBe("false");
              await page.getByRole("button", { name: "Source and details", exact: true }).focus();
              expect(
                await page
                  .getByRole("button", { name: "Source and details", exact: true })
                  .evaluate((el) => getComputedStyle(el).outlineStyle),
              ).toBe("solid");
              await page.keyboard.press("Enter");
              expect(
                await page
                  .getByRole("button", { name: "Source and details", exact: true })
                  .getAttribute("aria-expanded"),
              ).toBe("true");
              expect(await reader.getByText("docs/brief.md", { exact: true }).count()).toBe(1);
            }
            expect(errors).toEqual([]);
            records.push({
              name,
              noOverflow: true,
              pageErrors: errors,
              screenshot: path.join(out, `${name}.png`),
              libraryScreenshot: path.join(out, `${name}-library.png`),
              overlayProbe,
              metrics: recordedMetrics,
            });
          } finally {
            await page.close();
          }
        }
  } finally {
    await browser.close();
    await writeFile(
      path.join(out, "receipt.json"),
      JSON.stringify(
        {
          kind: "real-chromium-component-boundary",
          hostRpc: "scripted adapter, not live daemon",
          records,
        },
        null,
        2,
      ) + "\n",
    );
  }
}, 120_000);

test("native Markdown fallback shares heading roles and preserves code size with custom fonts", async () => {
  const out = await mkdtemp(path.join(tmpdir(), "factory-wiki-native-metrics-"));
  const script = await bundle();
  const browser = await chromium.launch({ headless: true });
  const records: unknown[] = [];
  try {
    for (const pr of [true, false]) {
      const page = await browser.newPage({ viewport: { width: pr ? 1080 : 390, height: 1000 } });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        await page.setContent(
          '<html><body><aside>NATIVE PRESENTATION BRANCH · RN WEB RENDERER · SYNTHETIC DATA</aside><div id="root"></div></body></html>',
        );
        await page.addStyleTag({
          content:
            "html,body{margin:0;height:100%;width:100%}body{display:flex;flex-direction:column}#root{display:flex;flex:1;min-height:0}aside{font:10px sans-serif;padding:8px}",
        });
        await page.evaluate((cell) => Object.assign(window, { global: window, __wikiCell: cell }), {
          pr,
          native: true,
          compact: !pr,
          scaled: true,
          custom: true,
          dark: false,
          withPM: false,
          missingRecipe: false,
        });
        await page.addScriptTag({ content: script });
        await page.getByTestId("factory-wiki-library-game-plan").click();
        const reader = page.getByTestId("factory-wiki-reader");
        await reader.waitFor({ state: "visible" });
        const metric = async (
          text: string,
          size: number,
          line: number | "normal",
          weight: string,
          family: string,
        ) => {
          const observed = await reader.getByText(text, { exact: true }).evaluate((el) => {
            const style = getComputedStyle(el);
            return {
              family: style.fontFamily,
              size: parseFloat(style.fontSize),
              line: style.lineHeight,
              weight: style.fontWeight,
            };
          });
          expect(observed.family).toBe(family);
          expect(observed.size).toBe(size);
          expect(observed.weight).toBe(weight);
          if (line === "normal") expect(observed.line).toBe("normal");
          else expect(parseFloat(observed.line)).toBeCloseTo(line, 4);
          return observed;
        };
        const observed = {
          h1: await metric("Additional evidence", 42, 52.5, "500", "Arial, sans-serif"),
          h2: await metric(
            "Make ledger exports complete and safe.",
            33,
            42.9,
            "500",
            "Arial, sans-serif",
          ),
          h3: await metric("Simple. Lovable. Complete.", 21, 31.5, "500", "Arial, sans-serif"),
          // Native parsing intentionally stays h1-h3; unsupported headings retain author text.
          unsupportedHeadingLiteral: await metric(
            "#### A smaller evidence heading",
            21,
            32.55,
            "400",
            "Arial, sans-serif",
          ),
          code: await metric("npm test", 18, "normal", "600", '"Lucida Console", monospace'),
        };
        expect(await page.locator(".CodeMirror").count()).toBe(0);
        await page.getByRole("tab", { name: "Edit", exact: true }).click();
        const sourceEditor = await page.getByRole("textbox").evaluate((el) => ({
          family: getComputedStyle(el).fontFamily,
          size: parseFloat(getComputedStyle(el).fontSize),
          value: el instanceof HTMLTextAreaElement ? el.value : null,
        }));
        expect(sourceEditor.family).toBe('"Lucida Console", monospace');
        expect(sourceEditor.size).toBe(21);
        expect(sourceEditor.value).toBe(gamePlan + fontEvidence);
        await page.getByRole("tab", { name: "Preview", exact: true }).click();
        expect(errors).toEqual([]);
        const screenshot = path.join(out, `${pr ? "pr-wide" : "new-build-compact"}.png`);
        await page.screenshot({ path: screenshot, fullPage: true });
        records.push({ pr, observed, sourceEditor, errors, screenshot });
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
    await writeFile(
      path.join(out, "receipt.json"),
      JSON.stringify(
        {
          boundary:
            "Native presentation branch rendered with actual React Native Web; not iOS/Android runtime evidence",
          records,
        },
        null,
        2,
      ) + "\n",
    );
  }
}, 30_000);
