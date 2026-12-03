import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { inspectAppInBrowser } from "./app-browser-inspection.server";
import {
  applyAppMakerCheckerVerification,
  validateStoredAppMakerCheckerVerification,
} from "./app-maker-checker-verification.server";

const directories: string[] = [];
const servers: Server[] = [];
const CAPTURE_DIGEST = "b".repeat(40);

afterEach(async () => {
  await Promise.all([
    ...servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        }),
    ),
    ...directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  ]);
});

describe("app-maker-checker real host verification", () => {
  test("rejects a non-loopback browser target before launching Chrome", async () => {
    await expect(inspectAppInBrowser("https://example.invalid/app")).rejects.toMatchObject({
      code: "visual_inspection_unavailable",
      message: expect.stringContaining("restricted to an explicit 127.0.0.1"),
    });
  });

  test("runs tests and drives wide and compact Chrome against a real local app", async () => {
    const repoRoot = await projectDirectory();
    const applied = await applyAppMakerCheckerVerification({
      repoRoot,
      cwd: repoRoot,
      captureDigest: CAPTURE_DIGEST,
      rawText: JSON.stringify({ verdict: "accept", blocking: [] }),
    });

    expect(JSON.parse(applied.rawText)).toMatchObject({
      verdict: "accept",
      blocking: [],
      hostVerification: { captureDigest: CAPTURE_DIGEST },
    });
    expect(applied.report).toMatchObject({
      status: "verified",
      tests: { status: "verified" },
      browser: {
        status: "verified",
        wide: { width: 1280, height: 800 },
        compact: { width: 390, height: 844 },
        primaryInteraction: { observed: true },
        emptyOrErrorState: { observed: true },
        productLook: "verified",
      },
      docs: { status: "verified" },
    });
    const validated = await validateStoredAppMakerCheckerVerification({
      repoRoot,
      captureDigest: CAPTURE_DIGEST,
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) throw new Error(validated.findings.join("; "));
    expect(
      (await readFile(path.join(repoRoot, validated.report.browser.wide!.path))).length,
    ).toBeGreaterThan(1_024);
    expect(
      (await readFile(path.join(repoRoot, validated.report.browser.compact!.path))).length,
    ).toBeGreaterThan(1_024);
  }, 30_000);

  test("turns an agent accept into a rejection when host browser capture is unavailable", async () => {
    const repoRoot = await projectDirectory();
    const applied = await applyAppMakerCheckerVerification({
      repoRoot,
      cwd: repoRoot,
      captureDigest: CAPTURE_DIGEST,
      rawText: JSON.stringify({ verdict: "accept", blocking: [] }),
      ports: {
        async runTests() {
          return { ok: true, detail: "Host npm test passed." };
        },
        async inspectBrowser() {
          throw new Error("Chrome is unavailable");
        },
      },
    });

    expect(JSON.parse(applied.rawText)).toMatchObject({
      verdict: "reject",
      blocking: expect.arrayContaining([
        expect.stringContaining("Host browser inspection failed: Chrome is unavailable"),
        expect.stringContaining("Host wide screenshot is missing"),
        expect.stringContaining("Host compact screenshot is missing"),
      ]),
    });
    expect(applied.report).toMatchObject({
      status: "failed",
      browser: {
        status: "failed",
        wide: null,
        compact: null,
        primaryInteraction: { observed: false },
        emptyOrErrorState: { observed: false },
      },
    });
  }, 30_000);

  test("prefers an explicit primary action over an earlier generic header button", async () => {
    const inspected = await inspectPage(HEADER_BUTTON_PAGE);

    expect(inspected.primaryInteraction).toMatchObject({ observed: true });
    expect(inspected.primaryInteraction.detail).toContain("Save plan");
    expect(inspected.primaryInteraction.detail).not.toContain("Open menu");
  }, 30_000);

  test("does not accept a dead primary action when unrelated semantic output ticks", async () => {
    const inspected = await inspectPage(TICKING_DEAD_ACTION_PAGE);

    expect(inspected.primaryInteraction).toEqual({
      observed: false,
      detail:
        "The host activated “Save plan” but observed no targeted navigation, persisted, control, action, or result state change.",
    });
  }, 30_000);
});

async function inspectPage(html: string) {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(html);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  servers.push(server);
  const address = server.address() as AddressInfo;
  return inspectAppInBrowser(`http://127.0.0.1:${address.port}/`);
}

async function projectDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "app-verification-real-"));
  directories.push(directory);
  await mkdir(path.join(directory, "public"), { recursive: true });
  await mkdir(path.join(directory, "tests"), { recursive: true });
  for (const relative of [
    "README.md",
    "openwiki/overview.md",
    "openwiki/design.md",
    "openwiki/test-cases.md",
    "openwiki/tech.md",
  ]) {
    await mkdir(path.dirname(path.join(directory, relative)), { recursive: true });
    await writeFile(
      path.join(directory, relative),
      `# ${path.basename(relative)}\n\nThe focus list setup, behavior, design, and checks are documented here.\n`,
    );
  }
  await writeFile(path.join(directory, "public", "index.html"), PRODUCT_PAGE);
  await writeFile(path.join(directory, "server.mjs"), PRODUCT_SERVER);
  await writeFile(
    path.join(directory, "package.json"),
    `${JSON.stringify(
      {
        name: "app-verification-real",
        private: true,
        scripts: { start: "node server.mjs", test: "node --test" },
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    path.join(directory, "tests", "app.test.js"),
    'import test from "node:test";\nimport assert from "node:assert/strict";\ntest("works", () => assert.equal(2 + 2, 4));\n',
  );
  return directory;
}

const PRODUCT_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Focus list</title>
  <style>
    :root { color-scheme: dark; font-family: Georgia, serif; background: #11130f; color: #f6f1df; }
    body { margin: 0; min-height: 100vh; background: linear-gradient(145deg, #11130f, #24352c); }
    header { padding: 48px 32px 20px; max-width: 760px; margin: auto; }
    main { padding: 24px 32px 64px; max-width: 760px; margin: auto; display: grid; gap: 20px; }
    label, input, button { font: inherit; }
    input { padding: 12px; border-radius: 8px; border: 1px solid #86b89d; background: #f6f1df; color: #11130f; }
    button { padding: 12px 18px; border: 0; border-radius: 8px; background: #8fe3bf; color: #11130f; }
  </style>
</head>
<body>
  <header>
    <svg width="640" height="180" viewBox="0 0 640 180" role="img" aria-label="Layered cards becoming a focused plan">
      <rect width="640" height="180" rx="28" fill="#294b3b"/>
      <circle cx="520" cy="90" r="58" fill="#8fe3bf"/>
    </svg>
    <h1>Focus list</h1>
  </header>
  <main>
    <label for="task">Next task</label>
    <input id="task" placeholder="Write the next concrete step">
    <button id="save" data-factory-primary type="button">Add to plan</button>
    <p id="result" aria-live="polite">No task saved yet.</p>
  </main>
  <script>
    document.querySelector('#save').addEventListener('click', () => {
      const value = document.querySelector('#task').value.trim();
      localStorage.setItem('focus-task', value);
      document.querySelector('#result').textContent = value || 'Add a task first.';
    });
  </script>
</body>
</html>`;

const HEADER_BUTTON_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <style>
    body { font: 18px sans-serif; margin: 0; }
    header, main { padding: 24px; }
    button, input { display: block; margin: 12px 0; padding: 12px; }
  </style>
</head>
<body>
  <header><button id="menu" type="button">Open menu</button></header>
  <main data-factory-primary-scope>
    <label for="task">Task</label>
    <input id="task">
    <button id="save" data-factory-primary type="button">Save plan</button>
    <p data-factory-result role="status">No saved task.</p>
  </main>
  <script>
    document.querySelector('#save').addEventListener('click', () => {
      const value = document.querySelector('#task').value;
      localStorage.setItem('saved-task', value);
      document.querySelector('[data-factory-result]').textContent = 'Saved ' + value;
    });
  </script>
</body>
</html>`;

const TICKING_DEAD_ACTION_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <style>
    body { font: 18px sans-serif; margin: 0; }
    header, main { padding: 24px; }
    button, input { display: block; margin: 12px 0; padding: 12px; }
  </style>
</head>
<body>
  <header>Factory monitor</header>
  <main data-factory-primary-scope>
    <p aria-live="polite">Background tick: <span id="tick">0</span></p>
    <label for="task">Task</label>
    <input id="task">
    <button data-factory-primary type="button">Save plan</button>
    <p data-factory-result role="status">Nothing saved.</p>
  </main>
  <script>
    let tick = 0;
    setInterval(() => {
      tick += 1;
      document.querySelector('#tick').textContent = String(tick);
    }, 25);
  </script>
</body>
</html>`;

const PRODUCT_SERVER = `import http from "node:http";
import { readFile } from "node:fs/promises";
const page = await readFile(new URL("./public/index.html", import.meta.url), "utf8");
const port = Number(process.env.PORT ?? "0");
const server = http.createServer((request, response) => {
  if (request.url === "/health") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true }));
    return;
  }
  if (request.url === "/") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(page);
    return;
  }
  response.writeHead(404);
  response.end();
});
server.listen(port, "127.0.0.1");
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`;
