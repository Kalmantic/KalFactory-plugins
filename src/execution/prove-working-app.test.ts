import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { describe, expect, test } from "vitest";
import { proveWorkingApp } from "./prove-working-app.server";
import { isPngBuffer } from "./capture-page-screenshot.server";

const fixtureApp = path.join(fileURLToPath(new URL("../fixtures/working-app", import.meta.url)));

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("expected a TCP address"));
        return;
      }
      const port = address.port;
      server.close((error) => {
        if (error) reject(error);
        else resolve(port);
      });
    });
  });
}

describe("greenfield working-app proof", () => {
  test("a delivered app that starts without crashing is the Factory test case", async () => {
    const port = await freePort();
    const proof = await proveWorkingApp({
      cwd: fixtureApp,
      command: process.execPath,
      args: ["server.mjs"],
      env: { PORT: String(port) },
      readyUrl: `http://127.0.0.1:${port}/health`,
      pageUrl: `http://127.0.0.1:${port}/`,
      timeoutMs: 8_000,
    });
    expect(proof.crashed).toBe(false);
    expect(proof.ready).toBe(true);
    expect(proof.httpStatus).toBe(200);
    expect(proof.pageStatus).toBe(200);
    expect(proof.pageBody).toContain("ok");
    expect(isPngBuffer(proof.screenshotPng)).toBe(true);
  }, 30_000);

  test("a designed product page longer than 8k still captures the form", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "factory-look-page-"));
    const pad = "x".repeat(12_000);
    await writeFile(
      path.join(dir, "server.mjs"),
      `import { createServer } from "node:http";
const port = Number(process.env.PORT ?? 8000);
createServer((request, response) => {
  if (request.url === "/health") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"ok":true}');
    return;
  }
  const body = \`<!doctype html><html><head><style>.pad{${pad}}</style></head><body><header><h1>Ledger</h1></header><main><label>Title <input></label><button>Save note</button></main></body></html>\`;
  response.writeHead(200, { "content-type": "text/html" });
  response.end(body);
}).listen(port);
`,
    );
    const port = await freePort();
    const proof = await proveWorkingApp({
      cwd: dir,
      command: process.execPath,
      args: ["server.mjs"],
      env: { PORT: String(port) },
      readyUrl: `http://127.0.0.1:${port}/health`,
      pageUrl: `http://127.0.0.1:${port}/`,
      timeoutMs: 8_000,
    });
    expect(proof.crashed).toBe(false);
    expect(proof.pageStatus).toBe(200);
    expect(proof.pageBody).toContain("Save note");
    expect((proof.pageBody ?? "").length).toBeGreaterThan(8_000);
  }, 30_000);

  test("uses the root only after an inferred health endpoint returns 404", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "factory-root-ready-"));
    await writeFile(
      path.join(dir, "server.mjs"),
      `import { createServer } from "node:http";
const port = Number(process.env.PORT ?? 8000);
createServer((request, response) => {
  if (request.url === "/health") {
    response.writeHead(404);
    response.end("missing");
    return;
  }
  response.writeHead(200, { "content-type": "text/html" });
  response.end("<main>ready</main>");
}).listen(port);
`,
    );
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const proof = await proveWorkingApp({
      cwd: dir,
      command: process.execPath,
      args: ["server.mjs"],
      env: { PORT: String(port) },
      readyUrl: `${origin}/health`,
      fallbackReadyUrl: `${origin}/`,
      pageUrl: `${origin}/`,
      timeoutMs: 8_000,
    });

    expect(proof).toMatchObject({
      crashed: false,
      ready: true,
      httpStatus: 200,
      primaryPath: "/",
      pageStatus: 200,
    });
  }, 30_000);

  test("does not treat the root as ready when the inferred health endpoint returns 5xx", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "factory-health-5xx-"));
    await writeFile(
      path.join(dir, "server.mjs"),
      `import { createServer } from "node:http";
const port = Number(process.env.PORT ?? 8000);
createServer((request, response) => {
  if (request.url === "/health") {
    response.writeHead(503);
    response.end("not ready");
    return;
  }
  response.writeHead(200, { "content-type": "text/html" });
  response.end("<main>would be ready</main>");
}).listen(port);
`,
    );
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const proof = await proveWorkingApp({
      cwd: dir,
      command: process.execPath,
      args: ["server.mjs"],
      env: { PORT: String(port) },
      readyUrl: `${origin}/health`,
      fallbackReadyUrl: `${origin}/`,
      timeoutMs: 300,
    });

    expect(proof).toMatchObject({
      crashed: true,
      ready: false,
      httpStatus: 503,
      primaryPath: "/health",
    });
  }, 10_000);

  test("SIGTERM teardown after a ready /health is not a crash", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "factory-sigterm-ready-"));
    await writeFile(
      path.join(dir, "server.mjs"),
      `import { createServer } from "node:http";
const port = Number(process.env.PORT ?? 8000);
createServer((request, response) => {
  if (request.url === "/health") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"ok":true}');
    return;
  }
  response.writeHead(200, { "content-type": "text/html" });
  response.end("<main>ok</main>");
}).listen(port);
process.on("SIGTERM", () => process.exit(143));
`,
    );
    const port = await freePort();
    const proof = await proveWorkingApp({
      cwd: dir,
      command: process.execPath,
      args: ["server.mjs"],
      env: { PORT: String(port) },
      readyUrl: `http://127.0.0.1:${port}/health`,
      timeoutMs: 8_000,
    });
    expect(proof).toMatchObject({
      crashed: false,
      ready: true,
      httpStatus: 200,
      exitCode: 143,
    });
  }, 15_000);

  test("a crashing app cannot satisfy greenfield delivery", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "factory-crash-"));
    await writeFile(path.join(dir, "crash.mjs"), "throw new Error('boom');\n");
    const proof = await proveWorkingApp({
      cwd: dir,
      command: process.execPath,
      args: ["crash.mjs"],
      env: {},
      readyUrl: null,
      timeoutMs: 5_000,
    });
    expect(proof.crashed).toBe(true);
    expect(proof.ready).toBe(false);
  });

  test("a Python server that ignores PORT still proves on the Factory port", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "factory-py-"));
    await writeFile(
      path.join(dir, "server.py"),
      `from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
class H(BaseHTTPRequestHandler):
    def do_GET(self):
        body = b"ok\\n" if self.path == "/health" else b"hi"
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def log_message(self, format, *args):
        return
ThreadingHTTPServer(("127.0.0.1", 8000), H).serve_forever()
`,
    );
    const port = await freePort();
    const proof = await proveWorkingApp({
      cwd: dir,
      command: "python3",
      args: ["server.py"],
      env: { PORT: String(port) },
      readyUrl: `http://127.0.0.1:${port}/health`,
      pageUrl: `http://127.0.0.1:${port}/`,
      timeoutMs: 8_000,
    });
    expect(proof.crashed).toBe(false);
    expect(proof.ready).toBe(true);
    expect(proof.httpStatus).toBe(200);
  }, 30_000);
});
