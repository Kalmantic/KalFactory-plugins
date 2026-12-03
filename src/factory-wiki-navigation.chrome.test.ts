import { createRequire } from "node:module";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { resolveOpenkalsHostCheckout } from "./openkals-checkout-path";

const root = process.cwd();
const host = resolveOpenkalsHostCheckout(root);
const requireHost = createRequire(path.join(host, "package.json"));

interface Locator {
  click(): Promise<void>;
  focus(): Promise<void>;
  hover(): Promise<void>;
  scrollIntoViewIfNeeded(): Promise<void>;
  waitFor(): Promise<void>;
  getAttribute(name: string): Promise<string | null>;
  getByText(text: string, options: { exact: boolean }): Locator;
  evaluate<T>(fn: (element: HTMLElement) => T): Promise<T>;
}
interface Page {
  setContent(html: string): Promise<void>;
  addScriptTag(input: { content: string }): Promise<unknown>;
  evaluate<T, A>(fn: (arg: A) => T, arg: A): Promise<T>;
  getByRole(role: string, options: { name: string; exact?: boolean }): Locator;
  getByTestId(id: string): Locator;
  screenshot(input: { path: string; fullPage: boolean }): Promise<unknown>;
  on(event: "pageerror", callback: (error: Error) => void): void;
  keyboard: { press(key: string): Promise<void> };
  mouse: { move(x: number, y: number): Promise<void> };
  close(): Promise<void>;
}
interface BuildPort {
  onResolve(
    options: { filter: RegExp },
    callback: (args: { path: string }) => { path: string; namespace: string },
  ): void;
  onLoad(
    options: { filter: RegExp; namespace: string },
    callback: () => { loader: string; contents: string },
  ): void;
}
const { build } = requireHost("esbuild") as {
  build(options: Record<string, unknown>): Promise<{ outputFiles: Array<{ text: string }> }>;
};
const { chromium } = requireHost("playwright") as {
  chromium: {
    launch(options: { headless: boolean }): Promise<{
      newPage(options: { viewport: { width: number; height: number } }): Promise<Page>;
      close(): Promise<void>;
    }>;
  };
};

async function bundle() {
  const result = await build({
    stdin: {
      contents: `
import React from "react";
import {createRoot} from "react-dom/client";
import {WikiPane} from ${JSON.stringify(path.join(root, "src/factory-wiki.client.tsx"))};
import {createFloorStyles} from ${JSON.stringify(path.join(root, "src/factory-floor-kit.client.tsx"))};
import {lightTheme,darkTheme} from ${JSON.stringify(path.join(host, "packages/app/src/styles/theme.ts"))};
import {toPluginTheme} from ${JSON.stringify(path.join(host, "packages/app/src/plugins/theme.ts"))};
const cell=window.__navigationCell;
const theme=toPluginTheme(cell.dark?darkTheme:lightTheme);
if(cell.custom)theme.typography={...theme.typography,uiFamily:"Arial, sans-serif",baseSize:18};
if(cell.scaled)theme.typography={...theme.typography,baseSize:21};
window.__navigationTheme=theme;
window.__navigationCalls=[];
const wiki=[
{id:"gamePlan",title:"Game Plan",status:"missing",summary:"Not written yet",blocks:[]},
{id:"design",title:"Recipe",status:"missing",summary:"Not written yet",blocks:[]},
{id:"requirements",title:"Business requirements",status:"missing",summary:"Not written yet",blocks:[]},
{id:"tech",title:"Business requirements and implementation constraints for existing customers",status:"missing",summary:"Not written yet",blocks:[]},
{id:"tests",title:"Test cases",status:"missing",summary:"Not written yet",blocks:[]}
];
document.body.style.background=theme.colors.surface0;
createRoot(document.getElementById("root")).render(React.createElement(WikiPane,{
theme,styles:createFloorStyles(theme,cell.compact),compact:cell.compact,
platform:cell.native?"ios":"web",cwd:"/synthetic-navigation",workspaceName:"Navigation fixture",
snapshot:{mode:cell.pr?"pull_request":"greenfield_product",knowledge:{wiki}}
}));
`,
      sourcefile: "wiki-navigation-fixture.tsx",
      resolveDir: root,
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
        name: "navigation-rpc-port",
        setup(api: BuildPort) {
          api.onResolve({ filter: /^@openkals\/plugin(?:\/server)?$/ }, (args) => ({
            path: args.path,
            namespace: "navigation-rpc-port",
          }));
          api.onLoad({ filter: /.*/, namespace: "navigation-rpc-port" }, () => ({
            loader: "js",
            contents:
              "export const defineRpc=contract=>contract; export const bindFactoryFloorStartComposer=()=>{}; export const useRpc=()=>async input=>{window.__navigationCalls.push(input);throw new Error('Navigation must not launch a write');};",
          }));
        },
      },
    ],
  });
  return result.outputFiles[0]!.text;
}

function contrast(first: string, second: string) {
  const luminance = (color: string) => {
    const parts = color
      .match(/[\d.]+/g)!
      .slice(0, 3)
      .map((value) => Number(value) / 255);
    const linear = parts.map((value) =>
      value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
    );
    return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722;
  };
  const [dark, light] = [luminance(first), luminance(second)].sort((a, b) => a - b);
  return (light! + 0.05) / (dark! + 0.05);
}

test("document navigation keeps pointer selection soft, keyboard focus visible and labels readable", async () => {
  const out =
    process.env.OPENKALS_WIKI_NAVIGATION_ARTIFACT_DIR ||
    (await mkdtemp(path.join(tmpdir(), "wiki-navigation-")));
  await mkdir(out, { recursive: true });
  const script = await bundle();
  const browser = await chromium.launch({ headless: true });
  const records: unknown[] = [];
  try {
    for (const cell of [
      { width: 1080, dark: false, pr: true },
      { width: 1080, dark: true, pr: false },
      { width: 390, dark: false, pr: false },
      { width: 390, dark: true, pr: true },
      { width: 1080, dark: false, pr: false, custom: true },
      { width: 390, dark: true, pr: true, scaled: true },
      { width: 1080, dark: false, pr: false, native: true },
    ]) {
      const page = await browser.newPage({ viewport: { width: cell.width, height: 900 } });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const name = `${cell.pr ? "pr" : "new-build"}-${cell.width}-${cell.dark ? "dark" : "light"}${cell.custom ? "-Arial18" : ""}${cell.scaled ? "-150pct" : ""}${cell.native ? "-native-presentation" : ""}`;
      try {
        await page.setContent(
          '<html><head><style>html,body{margin:0;width:100%;height:100%}body{display:flex;flex-direction:column}#root{display:flex;flex:1;min-height:0}aside{font:10px system-ui;padding:8px;color:#666}</style></head><body><aside>SYNTHETIC DOCUMENT STATES · ACTUAL WIKI COMPONENT · NO PROVIDER</aside><div id="root"></div></body></html>',
        );
        await page.evaluate(
          (value) => Object.assign(window, { global: window, __navigationCell: value }),
          { ...cell, compact: cell.width < 760 },
        );
        await page.addScriptTag({ content: script });
        await page.getByTestId("factory-wiki-library-recipe").click();
        const rail = page.getByTestId("factory-wiki-document-navigation");
        await rail.waitFor();
        const recipe = page.getByRole("tab", {
          name: "Recipe, Empty, No page path yet",
          exact: true,
        });
        const plan = page.getByRole("tab", {
          name: "Game Plan, Empty, No page path yet",
          exact: true,
        });
        const requirements = page.getByRole("tab", {
          name: "Business requirements, Empty, No page path yet",
          exact: true,
        });
        await recipe.click();
        expect(await recipe.getAttribute("aria-selected")).toBe("true");
        const selected = await recipe.evaluate((el) => {
          const style = getComputedStyle(el);
          return {
            // Newer Chromium (158) keeps the computed outline-width when outline-style
            // is none; an outline with style none draws nothing.
            outline: style.outlineStyle === "none" ? "0px" : style.outlineWidth,
            border: style.borderTopWidth,
            radius: style.borderTopLeftRadius,
            fill: style.backgroundColor,
            borderColor: style.borderTopColor,
          };
        });
        expect(selected.radius).toBe("8px");
        expect(selected.border).toBe(cell.native ? "2px" : "1px");
        if (!cell.native) expect(selected.outline).toBe("0px");
        const font = await requirements
          .getByText("Business requirements", { exact: true })
          .evaluate((el) => getComputedStyle(el).fontFamily);
        expect(font).toBe(cell.custom ? "Arial, sans-serif" : "system-ui, sans-serif");
        if (cell.width >= 760 && !cell.custom) {
          const label = await requirements
            .getByText("Business requirements", { exact: true })
            .evaluate((el) => ({
              height: el.getBoundingClientRect().height,
              line: parseFloat(getComputedStyle(el).lineHeight),
            }));
          expect(label.height).toBeLessThanOrEqual(label.line + 1);
          expect(await rail.evaluate((el) => el.getBoundingClientRect().width)).toBe(212);
        }
        if (!cell.native) {
          // Compact tabs deliberately scroll; settle that viewport before testing hover geometry.
          await requirements.scrollIntoViewIfNeeded();
          const before = await requirements.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return [r.width, r.height, r.x, r.y];
          });
          await requirements.hover();
          const hovered = await requirements.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return {
              rect: [r.width, r.height, r.x, r.y],
              fill: getComputedStyle(el).backgroundColor,
            };
          });
          expect(hovered.rect).toEqual(before);
          expect(hovered.fill).toBe(selected.fill);
          await page.getByTestId("factory-wiki-all-documents").focus();
          await page.keyboard.press("Tab");
          const focus = await plan.evaluate((el) => {
            const s = getComputedStyle(el);
            return {
              active: document.activeElement === el,
              visible: el.matches(":focus-visible"),
              width: s.outlineWidth,
              offset: s.outlineOffset,
              color: s.outlineColor,
              backdrop: getComputedStyle(document.body).backgroundColor,
            };
          });
          expect(focus.active).toBe(true);
          expect(focus.visible).toBe(true);
          expect(focus.width).toBe("2px");
          expect(focus.offset).toBe("2px");
          expect(contrast(focus.color, focus.backdrop)).toBeGreaterThanOrEqual(3);
          expect(contrast(focus.color, selected.fill)).toBeGreaterThanOrEqual(3);
          await page.keyboard.press("Enter");
          expect(await plan.getAttribute("aria-selected")).toBe("true");
        }
        await recipe.click();
        await page.mouse.move(cell.width - 8, 8);
        await page.screenshot({ path: path.join(out, `${name}.png`), fullPage: false });
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
            undefined,
          ),
        ).toBe(true);
        expect(
          await page.evaluate(
            () => (window as unknown as { __navigationCalls: unknown[] }).__navigationCalls.length,
            undefined,
          ),
        ).toBe(0);
        expect(errors).toEqual([]);
        records.push({
          name,
          selected,
          font,
          scope: cell.native
            ? "React Native presentation branch rendered with React Native Web, not device execution"
            : "Actual Wiki component and browser pointer/keyboard; RPC is a no-write adapter",
        });
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
    await writeFile(
      path.join(out, "navigation-results.json"),
      JSON.stringify(
        {
          records,
          scope:
            "Focused component navigation proof, synthetic missing documents, no actual host daemon/provider or storage claims",
        },
        null,
        2,
      ),
    );
  }
}, 60000);
