import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { resolveOpenkalsHostCheckout } from "./openkals-checkout-path";
import { wikiThemeCss } from "./factory-wiki-theme.shared";

interface ChromePage {
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  setContent(html: string): Promise<void>;
  addStyleTag(options: { content: string }): Promise<unknown>;
  addScriptTag(options: { content: string }): Promise<unknown>;
  waitForSelector(
    selector: string,
    options?: { timeout?: number; state?: "attached" | "detached" | "visible" | "hidden" },
  ): Promise<unknown>;
  evaluate<T>(fn: () => T): Promise<T>;
  screenshot(options: { path: string; fullPage?: boolean }): Promise<unknown>;
  close(): Promise<void>;
  locator(selector: string): {
    waitFor(options?: { state?: "visible" | "attached"; timeout?: number }): Promise<void>;
    hover(): Promise<void>;
  };
}

interface ChromeBrowser {
  newPage(options?: { viewport?: { width: number; height: number } }): Promise<ChromePage>;
  close(): Promise<void>;
}

const hostRoot = resolveOpenkalsHostCheckout(process.cwd());
if (!hostRoot) throw new Error("Could not locate the paired openKals checkout for Playwright");
const hostRequire = createRequire(path.join(hostRoot, "package.json"));
const { chromium } = hostRequire("playwright") as {
  chromium: { launch(options: { headless: boolean }): Promise<ChromeBrowser> };
};

const pluginRequire = createRequire(path.join(process.cwd(), "package.json"));
const bytemdDist = path.dirname(pluginRequire.resolve("bytemd"));
const artifactRoot =
  process.env.OPENKALS_WIKI_CHROME_ARTIFACT_DIR?.trim() ||
  "/tmp/software-factory-wiki-bytemd-chrome";

const themes = {
  light: {
    colors: {
      surface0: "#f6f5f2",
      surface1: "#ffffff",
      border: "#d8d5cf",
      foreground: "#25231f",
      foregroundMuted: "#77736b",
      accent: "#b56b35",
      accentForeground: "#ffffff",
      statusDanger: "#b42318",
      statusSuccess: "#26734d",
    },
  },
  dark: {
    colors: {
      surface0: "#171817",
      surface1: "#222421",
      border: "#454840",
      foreground: "#eceee8",
      foregroundMuted: "#a4a99d",
      accent: "#e6a16f",
      accentForeground: "#171817",
      statusDanger: "#ff8177",
      statusSuccess: "#83c99d",
    },
  },
} as const;

const viewports = {
  wide: { width: 1280, height: 900 },
  compact: { width: 390, height: 844 },
} as const;

describe("Wiki ByteMD chrome in real Chromium (component boundary)", () => {
  test("uses theme colors for active chrome and preserves CodeMirror syntax colors", async () => {
    await mkdir(artifactRoot, { recursive: true });
    const umd = await readFile(path.join(bytemdDist, "index.umd.js"), "utf8");
    const { BYTEMD_CSS } = await import("./factory-wiki-bytemd-css");
    expect(umd).toContain("bytemd");

    const browser = await chromium.launch({ headless: true });
    const results: Array<Record<string, string | number>> = [];
    try {
      for (const [themeName, theme] of Object.entries(themes)) {
        for (const [viewportName, viewport] of Object.entries(viewports)) {
          const page = await browser.newPage({ viewport });
          const name = `${themeName}-${viewportName}`;
          try {
            await page.setContent(
              '<!doctype html><html><head></head><body><main id="wiki" class="factory-wiki-bytemd"></main></body></html>',
            );
            await page.addStyleTag({ content: BYTEMD_CSS });
            await page.addStyleTag({ content: wikiThemeCss(theme) });
            await page.evaluate(() => {
              (window as Window & { process?: unknown }).process = {
                env: { NODE_ENV: "production" },
              };
            });
            await page.addScriptTag({ content: umd });
            await page.evaluate(() => {
              const bytemd = (
                window as Window & { bytemd?: { Editor: new (options: unknown) => unknown } }
              ).bytemd;
              if (!bytemd?.Editor) throw new Error("ByteMD UMD did not expose Editor");
              const value = "# Syntax Heading\n\nA wiki page with **bold** text.";
              new bytemd.Editor({
                target: document.querySelector("#wiki"),
                props: { value, plugins: [], mode: "tab", maxLength: 0 },
              });
            });
            await page.waitForSelector(".factory-wiki-bytemd .CodeMirror");
            await page.waitForSelector(".bytemd-toolbar-tab-active");

            // The real ByteMD toolbar click handler opens the TOC and marks its icon active.
            await page.evaluate(() => {
              const tocButton = document.querySelector<HTMLElement>(
                ".bytemd-toolbar-right .bytemd-toolbar-icon",
              );
              if (!tocButton) throw new Error("ByteMD TOC toolbar icon was not rendered");
              tocButton.click();
            });
            await page.waitForSelector(".bytemd-toolbar-icon-active", { state: "attached" });
            await page.waitForSelector(".bytemd-sidebar-close", { state: "attached" });
            await page.waitForSelector(".bytemd-status-error", { state: "attached" });

            // Preview is rendered by ByteMD itself so its TOC and syntax token exist.
            await page.evaluate(() => {
              const preview = [
                ...document.querySelectorAll<HTMLElement>(".bytemd-toolbar-tab"),
              ].find((tab) => tab.textContent?.trim() === "Preview");
              preview?.click();
            });
            await page.waitForSelector(".bytemd-preview h1");
            await page.evaluate(() => {
              const write = [...document.querySelectorAll<HTMLElement>(".bytemd-toolbar-tab")].find(
                (tab) => tab.textContent?.trim() === "Write",
              );
              write?.click();
            });
            await page.waitForSelector(".bytemd-toc-active");

            const computed = await page.evaluate(() => {
              const style = (selector: string) => {
                const element = document.querySelector(selector);
                if (!(element instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
                const value = getComputedStyle(element);
                return { color: value.color, backgroundColor: value.backgroundColor };
              };
              const syntax = document.querySelector<HTMLElement>(".CodeMirror .cm-header");
              if (!syntax) throw new Error("CodeMirror markdown syntax token was not rendered");
              return {
                activeTab: style(".bytemd-toolbar-tab-active"),
                activeIcon: style(".bytemd-toolbar-icon-active"),
                tocActive: style(".bytemd-toc-active"),
                statusError: style(".bytemd-status-error"),
                syntaxColor: getComputedStyle(syntax).color,
              };
            });
            const closeButton = page.locator(".bytemd-sidebar-close");
            await closeButton.hover();
            const sidebarCloseHoverColor = await page.evaluate(() => {
              const element = document.querySelector<HTMLElement>(".bytemd-sidebar-close");
              if (!element || !element.matches(":hover"))
                throw new Error("Sidebar close did not hover");
              return getComputedStyle(element).color;
            });
            await page.locator(".bytemd-status-right span").hover();
            const statusHoverColor = await page.evaluate(() => {
              const element = document.querySelector<HTMLElement>(".bytemd-status-right span");
              if (!element || !element.matches(":hover"))
                throw new Error("Status link did not hover");
              return getComputedStyle(element).color;
            });
            await page.evaluate(() => {
              window.scrollTo(0, 0);
              document.documentElement.scrollTop = 0;
              document.documentElement.scrollLeft = 0;
              document.body.scrollTop = 0;
              document.body.scrollLeft = 0;
            });
            await page.locator(".bytemd-toolbar-tab-active").hover();
            const path = `${artifactRoot}/${name}.png`;
            await page.screenshot({ path, fullPage: true });
            const record = {
              theme: themeName,
              viewport: viewportName,
              width: viewport.width,
              height: viewport.height,
              activeTabColor: computed.activeTab.color,
              activeIconColor: computed.activeIcon.color,
              sidebarCloseHoverColor,
              tocActiveColor: computed.tocActive.color,
              statusHoverColor,
              statusErrorColor: computed.statusError.color,
              syntaxColor: computed.syntaxColor,
              screenshot: path,
            };
            results.push(record);
            await writeFile(`${artifactRoot}/${name}.json`, `${JSON.stringify(record, null, 2)}\n`);

            const expectedForeground = toRgb(theme.colors.foreground);
            const expectedMuted = toRgb(theme.colors.foregroundMuted);
            const expectedDanger = toRgb(theme.colors.statusDanger);
            expect(computed.activeTab.color).toBe(expectedForeground);
            expect(computed.activeIcon.color).toBe(expectedForeground);
            expect(sidebarCloseHoverColor).toBe(expectedForeground);
            expect(computed.tocActive.color).toBe(expectedForeground);
            expect(statusHoverColor).toBe(expectedForeground);
            expect(computed.statusError.color).toBe(expectedDanger);
            expect(computed.syntaxColor).toBe("rgb(0, 0, 255)");
            expect(computed.activeTab.color).not.toBe(expectedMuted);
          } finally {
            await page.close();
          }
        }
      }
    } finally {
      await browser.close();
      await writeFile(`${artifactRoot}/results.json`, `${JSON.stringify(results, null, 2)}\n`);
    }
  }, 120_000);
});

function toRgb(hex: string): string {
  const normalized = hex.replace("#", "");
  const rgb =
    normalized.length === 3
      ? normalized.split("").map((part) => Number.parseInt(part + part, 16))
      : [0, 2, 4].map((index) => Number.parseInt(normalized.slice(index, index + 2), 16));
  return `rgb(${rgb.join(", ")})`;
}
