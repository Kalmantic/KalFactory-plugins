import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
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

const sourceRef = process.env.FACTORY_WATCH_HEADER_SOURCE_REF?.trim() || null;
const artifactRoot =
  process.env.OPENKALS_WATCH_HEADER_CHROME_ARTIFACT_DIR?.trim() ||
  "/tmp/software-factory-watch-header-chrome";

async function bundleWatchHeader(): Promise<string> {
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
    import { Pressable, Text, View } from "react-native";
    import { FloorWatchHeader } from ${JSON.stringify(sourceFile)};
    const labels = ["Heal", "Run diagnostics", "Estimate remaining build work", "Resume Factory", "Stop Factory"];
    const intro = React.createElement(View, { testID: "intro" },
      React.createElement(Text, { style: { fontSize: 13, letterSpacing: 1.5 } }, "PULL REQUEST · ARTANGO"),
      React.createElement(Text, { style: { fontSize: 22 } }, "What is being built"));
    // The same row the Floor builds for its actions (factory-panes.client.tsx headerActions).
    const actions = React.createElement(View, {
        testID: "actions",
        style: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 2, flexShrink: 1, maxWidth: "100%" } },
      ...labels.map((label) => React.createElement(Pressable, { key: label, accessibilityRole: "button", style: { paddingHorizontal: 12, paddingVertical: 8 } },
        React.createElement(Text, { style: { fontSize: 16, whiteSpace: "nowrap" } }, label))));
    createRoot(document.getElementById("root")).render(
      React.createElement(FloorWatchHeader, { compact: false, intro, actions }));
  `;
  const result = await build({
    stdin: {
      contents: entry,
      resolveDir: pluginRoot,
      sourcefile: "factory-watch-header-browser-entry.tsx",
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
              "export const useRpc = () => { throw new Error('Not used by the Floor header'); }; export const bindFactoryFloorStartComposer = () => { throw new Error('Not used by the Floor header'); }; export const useopenKals = () => { throw new Error('Not used by the Floor header'); };",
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
  if (!bundle) throw new Error("Floor header browser bundle was not produced");
  return bundle;
}

type Box = { x: number; y: number; width: number; height: number };

async function measure(width: number): Promise<{ intro: Box; actions: Box; scrollWidth: number }> {
  const bundle = await bundleWatchHeader();
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width, height: 600 } });
  try {
    await page.setContent('<!doctype html><html><body><main id="root"></main></body></html>');
    await page.addStyleTag({ content: "html, body, #root { margin: 0; width: 100%; }" });
    await page.addScriptTag({ content: bundle });
    await page.getByRole("button", { name: "Stop Factory" }).waitFor({ state: "visible" });
    await mkdir(artifactRoot, { recursive: true });
    await page.screenshot({
      path: path.join(artifactRoot, `${sourceRef ?? "current"}-${String(width)}.png`),
    });
    return await page.evaluate(() => {
      const box = (id: string) => {
        const rect = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      };
      return {
        intro: box("intro"),
        actions: box("actions"),
        scrollWidth: document.documentElement.scrollWidth,
      };
    });
  } finally {
    await page.close();
    await browser.close();
  }
}

describe("the Floor header in real Chromium (component boundary)", () => {
  test("a half-width pane puts the actions below the goal instead of squeezing it", async () => {
    const { intro, actions, scrollWidth } = await measure(730);
    expect(intro.width).toBeGreaterThanOrEqual(300);
    expect(actions.y).toBeGreaterThanOrEqual(intro.y + intro.height);
    expect(scrollWidth).toBeLessThanOrEqual(730);
  }, 120_000);

  test("a wide pane keeps the actions beside the goal", async () => {
    const { intro, actions } = await measure(1600);
    expect(actions.x).toBeGreaterThanOrEqual(intro.x + intro.width);
    expect(actions.y).toBeLessThan(intro.y + intro.height);
  }, 120_000);
});
