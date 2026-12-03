import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { inferStartCommand } from "./infer-runnable.server";

const directories: string[] = [];

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function dir(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-infer-"));
  directories.push(cwd);
  return cwd;
}

describe("inferStartCommand", () => {
  test("prefers server.mjs", async () => {
    const cwd = await dir();
    await writeFile(path.join(cwd, "server.mjs"), "export {}\n");
    await writeFile(path.join(cwd, "server.py"), "pass\n");
    const start = await inferStartCommand(cwd);
    expect(start).toEqual({
      command: process.execPath,
      args: ["server.mjs"],
      readyPath: "/health",
    });
  });

  test("uses npm start when package.json has runtime dependencies", async () => {
    const cwd = await dir();
    await writeFile(path.join(cwd, "server.mjs"), "export {}\n");
    await writeFile(
      path.join(cwd, "package.json"),
      JSON.stringify({
        name: "shop",
        scripts: { start: "node server.mjs" },
        dependencies: { "sql.js": "1.14.2" },
      }),
    );
    const start = await inferStartCommand(cwd);
    expect(start).toEqual({ command: "npm", args: ["start"], readyPath: "/health" });
  });

  test("uses python3 for server.py", async () => {
    const cwd = await dir();
    await writeFile(path.join(cwd, "server.py"), "pass\n");
    const start = await inferStartCommand(cwd);
    expect(start).toEqual({ command: "python3", args: ["server.py"], readyPath: "/health" });
  });

  test("uses python3 for app.py", async () => {
    const cwd = await dir();
    await writeFile(path.join(cwd, "app.py"), "pass\n");
    const start = await inferStartCommand(cwd);
    expect(start).toEqual({ command: "python3", args: ["app.py"], readyPath: "/health" });
  });

  test("falls back to npm start", async () => {
    const cwd = await dir();
    await writeFile(path.join(cwd, "package.json"), "{}\n");
    const start = await inferStartCommand(cwd);
    expect(start).toEqual({ command: "npm", args: ["start"], readyPath: "/health" });
  });

  test("returns null when nothing matches", async () => {
    const cwd = await dir();
    expect(await inferStartCommand(cwd)).toBeNull();
  });
});
