import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { resolveOpenkalsHostCheckout } from "./openkals-checkout-path";

interface BrowserLocator {
  waitFor(options: { state: "visible" }): Promise<void>;
  scrollIntoViewIfNeeded(): Promise<void>;
}

interface BrowserPage {
  setContent(html: string): Promise<void>;
  addStyleTag(options: { content: string }): Promise<unknown>;
  addScriptTag(options: { content: string }): Promise<unknown>;
  getByTestId(testId: string): BrowserLocator;
  evaluate<T>(fn: () => T): Promise<T>;
  screenshot(options: { path: string; fullPage?: boolean }): Promise<unknown>;
  close(): Promise<void>;
}

interface Browser {
  newPage(options: { viewport: { width: number; height: number } }): Promise<BrowserPage>;
  close(): Promise<void>;
}

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hostRoot = resolveOpenkalsHostCheckout(pluginRoot);
if (!hostRoot) throw new Error("Could not locate the paired openKals checkout");
const hostRequire = createRequire(path.join(hostRoot, "package.json"));
const { chromium } = hostRequire("playwright") as {
  chromium: { launch(options: { headless: boolean }): Promise<Browser> };
};
const { build } = hostRequire("esbuild") as {
  build(options: Record<string, unknown>): Promise<{ outputFiles: Array<{ text: string }> }>;
};

const taskId = "station_checker";
const cells = [
  { id: "working-light-wide-14", status: "working", dark: false, compact: false, baseSize: 14 },
  { id: "working-dark-compact-21", status: "working", dark: true, compact: true, baseSize: 21 },
  { id: "done-dark-wide-14", status: "done", dark: true, compact: false, baseSize: 14 },
  { id: "done-light-compact-21", status: "done", dark: false, compact: true, baseSize: 21 },
] as const;

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function revision(directory: string): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: directory, encoding: "utf8" }).trim();
}

async function bundleActualWatchPane(): Promise<string> {
  const entry = `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { WatchPane } from ${JSON.stringify(path.join(pluginRoot, "src", "factory-panes.client.tsx"))};
    import { createFloorStyles } from ${JSON.stringify(path.join(pluginRoot, "src", "factory-floor-kit.client.tsx"))};
    import { factoryRunControls } from ${JSON.stringify(path.join(pluginRoot, "src", "factory-lifecycle.shared.ts"))};

    const cell = window.__factoryStationHeaderCell;
    const theme = {
      colors: cell.dark ? {
        surface0: "#14120D", surface1: "#2A2519", foreground: "#FAFDF7",
        foregroundMuted: "#A39D8A", border: "#3A3628", accent: "#F5C518",
        accentForeground: "#14120D", statusSuccess: "#77D88A",
        statusWarning: "#FFD166", statusDanger: "#FF8A80"
      } : {
        surface0: "#FAFDF7", surface1: "#F1F4EB", foreground: "#14120D",
        foregroundMuted: "#666A5C", border: "#DEE3D5", accent: "#F5C518",
        accentForeground: "#14120D", statusSuccess: "#3E704A",
        statusWarning: "#7B5D39", statusDanger: "#9D433B"
      },
      typography: {
        uiFamily: "Instrument Sans", dataFamily: "IBM Plex Mono",
        displayFamily: "Young Serif", baseSize: cell.baseSize
      }
    };
    const task = Object.freeze({
      id: "station_checker", role: "checking", label: "Checker",
      status: cell.status === "working" ? "started" : "completed",
      agentActivity: cell.status === "working" ? "running" : "finished",
      provider: "opencode/opencode-go/glm-5.3", agentId: "fixture_agent",
      dependsOn: Object.freeze([])
    });
    const snapshot = Object.freeze({
      activeStationId: task.id, activityRevision: 1, deliveryLabel: null,
      error: null, factoryId: "presentation_fixture", goal: "Check station header",
      mode: "greenfield_product", pendingDecision: null, plane: "watch", revision: 1,
      status: cell.status === "working" ? "running" : "verified",
      watch: Object.freeze({
        tasks: Object.freeze([task]), spans: Object.freeze([]),
        routing: Object.freeze({ decidedTeam: Object.freeze(["Checker"]), ran: Object.freeze([task.id]), why: "Presentation fixture" })
      })
    });
    const styles = createFloorStyles(theme, cell.compact);
    document.body.style.backgroundColor = theme.colors.surface0;
    createRoot(document.getElementById("root")).render(
      React.createElement(WatchPane, {
        theme, styles, compact: cell.compact, snapshot, cwd: "/presentation-fixture",
        selectedId: null, sheetTask: null, busy: false, stopping: false,
        pausing: false, resuming: false, recovering: false,
        runControls: factoryRunControls({
          status: snapshot.status, engineAttached: true, activityRevision: 1, controls: []
        }),
        activityRevision: 1, stationControls: new Map(), stationProviderOptions: [],
        stationControlPending: {}, stationControlErrors: {}, stationControlsReadError: null,
        preview: false, grid: "lanes", onGrid: () => {}, onInspect: () => {},
        onOpen: () => {}, onStationControl: async () => false, onHideSheet: () => {},
        onStop: () => {}, onPause: () => {}, onResume: () => {}, onRecover: () => {},
        completionPulseTokens: {}, claimCompletionPulse: () => false
      })
    );
  `;
  const result = await build({
    stdin: {
      contents: entry,
      resolveDir: pluginRoot,
      sourcefile: "factory-station-header-browser-entry.tsx",
      loader: "tsx",
    },
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    nodePaths: [path.join(hostRoot, "node_modules"), path.join(pluginRoot, "node_modules")],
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
            callback: (args: { path: string }) => { path: string; namespace: string },
          ): void;
          onLoad(
            options: { filter: RegExp; namespace: string },
            callback: (args: { path: string }) => { contents: string; loader: "js" },
          ): void;
        }) {
          esbuild.onResolve({ filter: /^@openkals\/plugin(?:\/server)?$/ }, (args) => ({
            path: args.path,
            namespace: "factory-test",
          }));
          esbuild.onLoad({ filter: /.*/, namespace: "factory-test" }, (args) => ({
            contents:
              args.path === "@openkals/plugin/server"
                ? "export const defineRpc = (contract) => contract; export const defineAttachmentSource = (source) => source;"
                : "export const useRpc = () => async () => { throw new Error('Presentation fixture has no daemon'); }; export const bindFactoryFloorStartComposer = () => { throw new Error('Not used by WatchPane'); };",
            loader: "js",
          }));
        },
      },
    ],
  });
  const bundle = result.outputFiles[0]?.text;
  if (!bundle) throw new Error("WatchPane browser bundle was not produced");
  return bundle;
}

test.skipIf(process.env.FACTORY_STATION_HEADER_CHROME !== "1")(
  "station headers remain readable in four real Chromium presentation fixtures",
  async () => {
    const parent =
      process.env.FACTORY_STATION_HEADER_ARTIFACT_DIR?.trim() ||
      path.join(tmpdir(), "factory-station-header-chrome");
    await mkdir(parent, { recursive: true });
    const artifactRoot = await mkdtemp(path.join(parent, "factory-station-header-chrome-"));
    const audit: {
      scope: string;
      pluginRevision: string;
      hostRevision: string;
      sourceSha256: Record<string, string>;
      cells: Array<Record<string, unknown>>;
      completed: boolean;
      failure?: string;
    } = {
      scope: "Presentation-only WatchPane fixture; no daemon, Factory lifecycle, provider, or port",
      pluginRevision: revision(pluginRoot),
      hostRevision: revision(hostRoot),
      sourceSha256: {
        panes: sha256(await readFile(path.join(pluginRoot, "src/factory-panes.client.tsx"))),
        styles: sha256(await readFile(path.join(pluginRoot, "src/factory-floor-kit.client.tsx"))),
        test: sha256(await readFile(fileURLToPath(import.meta.url))),
      },
      cells: [],
      completed: false,
    };
    let browser: Browser | null = null;
    try {
      const bundle = await bundleActualWatchPane();
      const fontDirectory = path.join(hostRoot, "packages/app/assets/fonts/quiet-factory");
      const instrument = await readFile(path.join(fontDirectory, "InstrumentSans-Variable.ttf"));
      const plex = await readFile(path.join(fontDirectory, "IBMPlexMono-Regular.ttf"));
      browser = await chromium.launch({ headless: true });
      for (const cell of cells) {
        const viewport = { width: cell.compact ? 390 : 1280, height: cell.compact ? 844 : 900 };
        const page = await browser.newPage({ viewport });
        try {
          await page.setContent('<!doctype html><html><body><main id="root"></main></body></html>');
          await page.addStyleTag({
            content: `@font-face { font-family: "Instrument Sans"; src: url(data:font/ttf;base64,${instrument.toString("base64")}) format("truetype"); font-weight: 100 900; } @font-face { font-family: "IBM Plex Mono"; src: url(data:font/ttf;base64,${plex.toString("base64")}) format("truetype"); font-weight: 400; } html, body, #root { margin: 0; width: 100%; height: 100%; } #root { display: flex; }`,
          });
          await page.addScriptTag({
            content: `window.__factoryStationHeaderCell = ${JSON.stringify(cell)};`,
          });
          await page.addScriptTag({ content: bundle });
          const header = page.getByTestId(`factory-term-header-${taskId}`);
          await header.waitFor({ state: "visible" });
          await page.evaluate(async () => {
            await document.fonts.ready;
          });
          await header.scrollIntoViewIfNeeded();
          const observed = await page.evaluate(() => {
            const required = (selector: string): HTMLElement => {
              const element = document.querySelector(selector);
              if (!(element instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
              return element;
            };
            const rect = (element: Element) => {
              const bounds = element.getBoundingClientRect();
              return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
            };
            const glyphRects = (element: Element) => {
              const range = document.createRange();
              range.selectNodeContents(element);
              return Array.from(range.getClientRects(), (bounds) => ({
                x: bounds.x,
                y: bounds.y,
                width: bounds.width,
                height: bounds.height,
              }));
            };
            const header = required('[data-testid="factory-term-header-station_checker"]');
            const top = header.firstElementChild;
            if (!(top instanceof HTMLElement)) throw new Error("Station header row missing");
            const status = required(
              '[data-testid="factory-term-status-working"], [data-testid="factory-term-status-done"]',
            );
            const provider = required('[data-testid="factory-term-provider-station_checker"]');
            const statusText = status.lastElementChild;
            const dot = status.firstElementChild;
            if (!(statusText instanceof HTMLElement) || !(dot instanceof HTMLElement)) {
              throw new Error("Station status label or dot missing");
            }
            const card = header.parentElement;
            if (!(card instanceof HTMLElement)) throw new Error("Station card missing");
            const body = required('[aria-label="Checker"]');
            const footer = card.lastElementChild;
            if (!(footer instanceof HTMLElement)) throw new Error("Station footer missing");
            const footerText = footer.children[1];
            if (!(footerText instanceof HTMLElement))
              throw new Error("Station footer status missing");
            const actions = {
              Pin: rect(required('[aria-label="Pin Checker"]')),
              Layout: rect(required('[aria-label="Layout for Checker"]')),
              Expand: rect(required('[aria-label="Expand Checker"]')),
            };
            const statusStyle = getComputedStyle(status);
            return {
              header: rect(header),
              top: rect(top),
              status: rect(status),
              provider: rect(provider),
              body: rect(body),
              card: rect(card),
              footer: rect(footer),
              footerText: rect(footerText),
              actions,
              providerText: provider.textContent?.trim() ?? "",
              statusText: statusText.textContent?.trim() ?? "",
              statusAccessible: status.getAttribute("aria-label"),
              footerStatusText: footerText.textContent?.trim() ?? "",
              providerGlyphs: glyphRects(provider),
              statusGlyphs: glyphRects(statusText),
              color: {
                headerBackground: getComputedStyle(header).backgroundColor,
                cardBackground: getComputedStyle(card).backgroundColor,
                footerBackground: getComputedStyle(footer).backgroundColor,
                statusBackground: statusStyle.backgroundColor,
                statusBorderWidth: statusStyle.borderTopWidth,
                statusText: getComputedStyle(statusText).color,
                statusDot: getComputedStyle(dot).backgroundColor,
                statusFontSize: getComputedStyle(statusText).fontSize,
              },
              overflow: {
                document: document.documentElement.scrollWidth - window.innerWidth,
                card: card.scrollWidth - card.clientWidth,
                header: header.scrollWidth - header.clientWidth,
                top: top.scrollWidth - top.clientWidth,
                status: status.scrollWidth - status.clientWidth,
                footer: footer.scrollWidth - footer.clientWidth,
              },
              fontReady: {
                instrument: document.fonts.check('14px "Instrument Sans"'),
                plex: document.fonts.check('14px "IBM Plex Mono"'),
              },
            };
          });
          const screenshot = path.join(artifactRoot, `${cell.id}.png`);
          await page.screenshot({ path: screenshot, fullPage: true });
          const capture = {
            ...cell,
            viewport,
            observed,
            screenshot,
            screenshotSha256: sha256(await readFile(screenshot)),
          };
          audit.cells.push(capture);

          const right = (box: { x: number; width: number }) => box.x + box.width;
          const bottom = (box: { y: number; height: number }) => box.y + box.height;
          expect(observed.providerText, cell.id).toBe("OpenCode");
          expect(observed.statusText, cell.id).toBe(cell.status === "working" ? "WORKING" : "DONE");
          expect(observed.fontReady, cell.id).toEqual({ instrument: true, plex: true });
          expect(observed.statusAccessible, cell.id).toBe(`Status ${cell.status}`);
          expect(observed.footerStatusText, cell.id).toBe(
            cell.status === "working" ? "live" : "done",
          );
          expect(observed.color.headerBackground, cell.id).toBe(
            cell.dark ? "rgb(42, 37, 25)" : "rgb(241, 244, 235)",
          );
          expect(observed.color.cardBackground, cell.id).toBe(observed.color.headerBackground);
          expect(observed.color.footerBackground, cell.id).toBe(observed.color.headerBackground);
          expect(observed.color.statusBackground, cell.id).toBe(observed.color.headerBackground);
          expect(observed.color.statusBorderWidth, cell.id).toBe("0px");
          expect(observed.color.statusText, cell.id).toBe(
            cell.dark ? "rgb(119, 216, 138)" : "rgb(62, 112, 74)",
          );
          expect(observed.color.statusDot, cell.id).toBe(observed.color.statusText);
          expect(observed.color.statusFontSize, cell.id).toBe(
            cell.baseSize === 21 ? "16.5px" : "11px",
          );
          expect(observed.top.y, cell.id).toBeGreaterThanOrEqual(observed.header.y);
          expect(observed.status.y, cell.id).toBeGreaterThanOrEqual(observed.top.y - 1);
          expect(bottom(observed.status), cell.id).toBeLessThanOrEqual(bottom(observed.top) + 1);
          expect(bottom(observed.header), cell.id).toBeLessThanOrEqual(observed.body.y + 1);
          expect(right(observed.status), cell.id).toBeLessThanOrEqual(observed.provider.x + 1);
          expect(right(observed.provider), cell.id).toBeLessThanOrEqual(right(observed.header) + 1);
          expect(observed.footer.y, cell.id).toBeGreaterThanOrEqual(bottom(observed.body) - 1);
          expect(observed.footerText.y, cell.id).toBeGreaterThanOrEqual(observed.footer.y - 1);
          expect(observed.providerGlyphs.length, cell.id).toBeGreaterThan(0);
          expect(observed.statusGlyphs.length, cell.id).toBeGreaterThan(0);
          for (const glyph of observed.providerGlyphs) {
            expect(glyph.x, cell.id).toBeGreaterThanOrEqual(observed.provider.x - 1);
            expect(right(glyph), cell.id).toBeLessThanOrEqual(right(observed.provider) + 1);
          }
          for (const glyph of observed.statusGlyphs) {
            expect(glyph.x, cell.id).toBeGreaterThanOrEqual(observed.status.x - 1);
            expect(right(glyph), cell.id).toBeLessThanOrEqual(right(observed.status) + 1);
            expect(glyph.y, cell.id).toBeGreaterThanOrEqual(observed.status.y - 1);
            expect(bottom(glyph), cell.id).toBeLessThanOrEqual(bottom(observed.status) + 1);
          }
          const pin = observed.actions.Pin;
          const layout = observed.actions.Layout;
          const expand = observed.actions.Expand;
          expect(right(observed.footerText), cell.id).toBeLessThanOrEqual(pin.x + 1);
          expect(right(pin), cell.id).toBeLessThanOrEqual(layout.x + 1);
          expect(right(layout), cell.id).toBeLessThanOrEqual(expand.x + 1);
          for (const box of [pin, layout, expand]) {
            expect(box.x, cell.id).toBeGreaterThanOrEqual(observed.footer.x - 1);
            expect(right(box), cell.id).toBeLessThanOrEqual(right(observed.footer) + 1);
          }
          for (const box of [observed.provider, pin, layout, expand, observed.status]) {
            expect(box.x, cell.id).toBeGreaterThanOrEqual(0);
            expect(right(box), cell.id).toBeLessThanOrEqual(viewport.width + 1);
          }
          for (const overhang of Object.values(observed.overflow)) {
            expect(overhang, cell.id).toBeLessThanOrEqual(1);
          }
        } finally {
          await page.close();
        }
      }
      audit.completed = true;
    } catch (error) {
      audit.failure = error instanceof Error ? error.message : "Unknown component test failure";
      throw error;
    } finally {
      await browser?.close();
      await writeFile(path.join(artifactRoot, "audit.json"), `${JSON.stringify(audit, null, 2)}\n`);
      process.stdout.write(`Station-header Chromium artifacts: ${artifactRoot}\n`);
    }
  },
  120_000,
);
