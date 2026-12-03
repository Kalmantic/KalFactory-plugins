import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { resolveOpenkalsHostCheckout } from "./openkals-checkout-path";

interface BrowserPage {
  setContent(html: string): Promise<void>;
  addStyleTag(options: { content: string }): Promise<unknown>;
  addScriptTag(options: { content: string }): Promise<unknown>;
  evaluate<T>(fn: () => T): Promise<T>;
  screenshot(options: { path: string; fullPage?: boolean }): Promise<unknown>;
  getByRole(
    role: string,
    options: { name: string },
  ): {
    waitFor(options: { state: "visible" }): Promise<void>;
    boundingBox(): Promise<{ x: number; y: number; width: number; height: number } | null>;
  };
  close(): Promise<void>;
}

const pluginRoot = process.cwd();
const hostRoot = resolveOpenkalsHostCheckout(pluginRoot);
if (!hostRoot) throw new Error("Could not locate the paired openKals checkout");
const hostRequire = createRequire(path.join(hostRoot, "package.json"));
const { chromium } = hostRequire("playwright") as {
  chromium: {
    launch(options: { headless: boolean }): Promise<{
      newPage(options: { viewport: { width: number; height: number } }): Promise<BrowserPage>;
      close(): Promise<void>;
    }>;
  };
};
const { build } = hostRequire("esbuild") as {
  build(options: Record<string, unknown>): Promise<{ outputFiles: Array<{ text: string }> }>;
};

const viewport = { width: 390, height: 844 };
const sourceRef = process.env.FACTORY_NEXT_RUN_SOURCE_REF?.trim() || null;
const artifactRoot =
  process.env.OPENKALS_NEXT_RUN_CHROME_ARTIFACT_DIR?.trim() ||
  "/tmp/software-factory-next-run-bar-chrome";

async function bundleActualNextRunBar(): Promise<string> {
  const sourceFile = path.join(pluginRoot, "src", "factory-panes.client.tsx");
  const oldSource = sourceRef
    ? execFileSync("git", ["show", `${sourceRef}:src/factory-panes.client.tsx`], {
        cwd: pluginRoot,
        encoding: "utf8",
      })
    : null;
  const entry = `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { NextRunBar } from ${JSON.stringify(sourceFile)};
    import { createFloorStyles } from ${JSON.stringify(path.join(pluginRoot, "src", "factory-floor-kit.client.tsx"))};
    const theme = {
      colors: {
        surface0: "#FAFDF7", surface1: "#F1F4EB", foreground: "#14120D",
        foregroundMuted: "#666A5C", border: "#DEE3D5", accent: "#F5C518",
        accentForeground: "#14120D", statusSuccess: "#3e704a",
        statusWarning: "#7b5d39", statusDanger: "#9d433b"
      },
      typography: {
        uiFamily: "Instrument Sans", dataFamily: "IBM Plex Mono",
        displayFamily: "Young Serif", baseSize: 21
      }
    };
    const styles = createFloorStyles(theme, true);
    createRoot(document.getElementById("root")).render(
      React.createElement(NextRunBar, {
        styles, busy: false, continueImproving: true,
        title: "This Factory is done. Start a new run?",
        body: "This checkpoint stays.",
        onStartNewRun: () => {}, onContinueImproving: () => {}
      })
    );
  `;
  const result = await build({
    stdin: {
      contents: entry,
      resolveDir: pluginRoot,
      sourcefile: "factory-next-run-bar-browser-entry.tsx",
      loader: "tsx",
    },
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    nodePaths: [path.join(hostRoot, "node_modules"), path.join(pluginRoot, "node_modules")],
    // The host supplies react-native-svg at runtime, as its client compiler
    // marks it external; this harness is a host without it (src/floor-svg.client.ts).
    external: ["react-native-svg"],
    alias: {
      react: path.join(hostRoot, "node_modules", "react"),
      "react-dom": path.join(hostRoot, "node_modules", "react-dom"),
      "react-native": path.join(hostRoot, "node_modules", "react-native-web"),
    },
    plugins: [
      {
        name: "factory-plugin-host-stub",
        setup(esbuild: {
          onResolve(
            options: { filter: RegExp },
            callback: () => { path: string; namespace: string },
          ): void;
          onLoad(
            options: { filter: RegExp; namespace: string },
            callback: () => { contents: string; loader: "js" },
          ): void;
        }) {
          esbuild.onResolve({ filter: /^@openkals\/plugin$/ }, () => ({
            path: "factory-plugin-host-stub",
            namespace: "factory-test",
          }));
          esbuild.onLoad({ filter: /.*/, namespace: "factory-test" }, () => ({
            contents:
              "export const useRpc = () => { throw new Error('Not used by NextRunBar'); }; export const bindFactoryFloorStartComposer = () => { throw new Error('Not used by NextRunBar'); }; export const useopenKals = () => { throw new Error('Not used by NextRunBar'); };",
            loader: "js",
          }));
        },
      },
      {
        // The host's client compiler loads every `node:*` import as an empty
        // module (openKals packages/server/src/server/plugins/compiler.ts);
        // shared modules import node builtins only on server paths.
        name: "host-unused-platform-modules",
        setup(esbuild: {
          onResolve(
            options: { filter: RegExp },
            callback: (args: { path: string }) => { path: string; namespace: string },
          ): void;
          onLoad(
            options: { filter: RegExp; namespace: string },
            callback: () => { contents: string; loader: "js" },
          ): void;
        }) {
          esbuild.onResolve({ filter: /^node:/ }, (args) => ({
            path: args.path,
            namespace: "host-unused-platform-module",
          }));
          esbuild.onLoad({ filter: /.*/, namespace: "host-unused-platform-module" }, () => ({
            contents: "module.exports = {};",
            loader: "js",
          }));
        },
      },
      {
        name: "factory-layout-source-ref",
        setup(esbuild: {
          onLoad(
            options: { filter: RegExp },
            callback: () => { contents: string; loader: "tsx" },
          ): void;
        }) {
          if (!oldSource) return;
          esbuild.onLoad({ filter: /factory-panes\.client\.tsx$/ }, () => ({
            contents: oldSource,
            loader: "tsx",
          }));
        },
      },
    ],
  });
  const bundle = result.outputFiles[0]?.text;
  if (!bundle) throw new Error("NextRunBar browser bundle was not produced");
  return bundle;
}

describe("completed Factory actions in real Chromium (component boundary)", () => {
  test("keeps both high-text compact actions inside the viewport", async () => {
    await mkdir(artifactRoot, { recursive: true });
    const bundle = await bundleActualNextRunBar();
    const font = await readFile(
      path.join(hostRoot, "packages/app/assets/fonts/quiet-factory/InstrumentSans-Variable.ttf"),
    );
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport });
    try {
      await page.setContent('<!doctype html><html><body><main id="root"></main></body></html>');
      await page.addStyleTag({
        content: `@font-face { font-family: "Instrument Sans"; src: url(data:font/ttf;base64,${font.toString("base64")}) format("truetype"); font-weight: 100 900; } html, body, #root { margin: 0; width: 100%; min-height: 100%; }`,
      });
      await page.addScriptTag({ content: bundle });
      const names = ["Start a new run", "Continue improving"];
      await page.getByRole("button", { name: names[0] }).waitFor({ state: "visible" });
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      const buttons = [];
      for (const name of names) {
        const button = page.getByRole("button", { name });
        await button.waitFor({ state: "visible" });
        const bounds = await button.boundingBox();
        if (!bounds) throw new Error(`No bounds for ${name}`);
        buttons.push({ name, ...bounds });
      }
      const documentBounds = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        fontReady: document.fonts.check('21px "Instrument Sans"'),
      }));
      const screenshot = path.join(artifactRoot, `${sourceRef ?? "current"}.png`);
      const record = {
        sourceRef: sourceRef ?? "current",
        viewport,
        buttons,
        ...documentBounds,
        screenshot,
      };
      await page.screenshot({ path: screenshot, fullPage: true });
      await writeFile(
        path.join(artifactRoot, `${sourceRef ?? "current"}.json`),
        `${JSON.stringify(record, null, 2)}\n`,
      );

      expect(documentBounds.fontReady).toBe(true);
      for (const button of buttons) {
        expect(button.x, button.name).toBeGreaterThanOrEqual(0);
        expect(button.x + button.width, button.name).toBeLessThanOrEqual(viewport.width);
        expect(button.y, button.name).toBeGreaterThanOrEqual(0);
        expect(button.y + button.height, button.name).toBeLessThanOrEqual(viewport.height);
      }
      expect(documentBounds.scrollWidth).toBeLessThanOrEqual(viewport.width);
    } finally {
      await page.close();
      await browser.close();
    }
  }, 120_000);
});
