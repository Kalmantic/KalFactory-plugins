import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { writeFloorOverlay } from "../projections/floor-overlay-io.server";
import { emptyReceipts } from "../projections/floor-overlay.shared";
import { RUN_REPORT_RELATIVE } from "../projections/run-report.shared";
import { resolveStartCommand } from "./start-command.server";

const directories: string[] = [];

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function dir(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-start-"));
  directories.push(cwd);
  return cwd;
}

describe("resolveStartCommand", () => {
  test("keeps a stale recorded readiness path while preferring the live inferred command", async () => {
    const cwd = await dir();
    await writeFile(path.join(cwd, "server.mjs"), "export {}\n");
    await writeFloorOverlay(cwd, {
      receipts: { ...emptyReceipts(), runnable: true },
      runnable: {
        startCommand: ["npm", "start"],
        cwd,
        crashed: false,
        ready: true,
        exitCode: null,
        signal: null,
        httpStatus: 200,
        primaryPath: "/health",
      },
    });
    expect(await resolveStartCommand(cwd)).toEqual({
      command: process.execPath,
      args: ["server.mjs"],
      readyPath: "/health",
    });
  });

  test("allows the bounded root fallback only for a fresh inferred command", async () => {
    const cwd = await dir();
    await writeFile(path.join(cwd, "server.mjs"), "export {}\n");

    expect(await resolveStartCommand(cwd)).toEqual({
      command: process.execPath,
      args: ["server.mjs"],
      readyPath: "/health",
      fallbackReadyPath: "/",
    });
  });

  test("reuses the overlay start command when the tree has no launch files", async () => {
    const cwd = await dir();
    await writeFloorOverlay(cwd, {
      receipts: { ...emptyReceipts(), runnable: true },
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd,
        crashed: false,
        ready: true,
        exitCode: null,
        signal: null,
        httpStatus: 200,
        primaryPath: "/health",
      },
    });
    expect(await resolveStartCommand(cwd)).toEqual({
      command: "node",
      args: ["server.mjs"],
      readyPath: "/health",
    });
  });

  test("preserves a previously proven root path as explicit evidence", async () => {
    const cwd = await dir();
    await writeFloorOverlay(cwd, {
      receipts: { ...emptyReceipts(), runnable: true },
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd,
        crashed: false,
        ready: true,
        exitCode: null,
        signal: null,
        httpStatus: 200,
        primaryPath: "/",
      },
    });

    expect(await resolveStartCommand(cwd)).toEqual({
      command: "node",
      args: ["server.mjs"],
      readyPath: "/",
    });
  });

  test("retains a proven root path when inferred and persisted node command spellings differ", async () => {
    const cwd = await dir();
    await writeFile(path.join(cwd, "server.mjs"), "export {}\n");
    await writeFloorOverlay(cwd, {
      receipts: { ...emptyReceipts(), runnable: true },
      runnable: {
        startCommand: ["node", "server.mjs"],
        cwd,
        crashed: false,
        ready: true,
        exitCode: null,
        signal: null,
        httpStatus: 200,
        primaryPath: "/",
      },
    });

    expect(await resolveStartCommand(cwd)).toEqual({
      command: process.execPath,
      args: ["server.mjs"],
      readyPath: "/",
    });
  });

  test("fails closed on a failed legacy health path even when npm start is inferable", async () => {
    const cwd = await dir();
    await writeFile(
      path.join(cwd, "package.json"),
      JSON.stringify({
        scripts: { start: "node server.mjs" },
        dependencies: { express: "5.1.0" },
      }),
    );
    await writeFloorOverlay(cwd, {
      receipts: { ...emptyReceipts(), runnable: false },
      runnable: {
        startCommand: ["npm", "start"],
        cwd,
        crashed: true,
        ready: false,
        exitCode: 1,
        signal: null,
        httpStatus: 404,
        primaryPath: "/health",
      },
    });

    expect(await resolveStartCommand(cwd)).toEqual({
      command: "npm",
      args: ["start"],
      readyPath: "/health",
    });
  });

  test("reuses host-health startCommand from an older prove", async () => {
    const cwd = await dir();
    const artifactDir = path.join(cwd, ".openfactory", "artifacts", "old");
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      path.join(artifactDir, "host-health.json"),
      `${JSON.stringify({
        path: "/health",
        httpStatus: 200,
        crashed: false,
        ready: true,
        startCommand: ["python3", "server.py"],
      })}\n`,
    );
    expect(await resolveStartCommand(cwd)).toEqual({
      command: "python3",
      args: ["server.py"],
      readyPath: "/health",
    });
  });

  test("defaults to node server.mjs when host-health is ready but has no command", async () => {
    const cwd = await dir();
    const artifactDir = path.join(cwd, ".openfactory", "artifacts", "old");
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      path.join(artifactDir, "host-health.json"),
      `${JSON.stringify({
        path: "/health",
        httpStatus: 200,
        crashed: false,
        ready: true,
      })}\n`,
    );
    expect(await resolveStartCommand(cwd)).toEqual({
      command: "node",
      args: ["server.mjs"],
      readyPath: "/health",
    });
  });

  test("parses run steps from a previous report when overlay runnable is gone", async () => {
    const cwd = await dir();
    await mkdir(path.dirname(path.join(cwd, RUN_REPORT_RELATIVE)), { recursive: true });
    await writeFile(
      path.join(cwd, RUN_REPORT_RELATIVE),
      `${JSON.stringify({
        chains: [],
        catches: [],
        catchCount: 0,
        verified: [],
        pending: [],
        humanCounterfactual: "none",
        visual: [],
        runSteps: ["cd /tmp/app", "PORT=3000 npm start"],
        deploySteps: ["Factory does not publish this app to a host."],
      })}\n`,
    );
    expect(await resolveStartCommand(cwd)).toEqual({
      command: "npm",
      args: ["start"],
      readyPath: "/health",
    });
  });
});
