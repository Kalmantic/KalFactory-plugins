import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  emptyReceipts,
  FLOOR_OVERLAY_RELATIVE,
  floorOverlayRelative,
  overlayWithSalvagedRunnable,
} from "./floor-overlay.shared";
import {
  loadFloorOverlay,
  reconstructFloorOverlay,
  writeFloorOverlay,
} from "./floor-overlay-io.server";

describe("floor overlay disk", () => {
  test("scoped reads accept only named ownership or an exactly bound legacy fallback", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-overlay-scope-"));
    const requested = "factory_requested01";
    const other = "factory_other01";
    const metadata = path.join(cwd, ".openfactory");
    const namedPath = path.join(cwd, floorOverlayRelative(requested));
    const legacyPath = path.join(cwd, FLOOR_OVERLAY_RELATIVE);
    await mkdir(metadata, { recursive: true });
    try {
      const markerlessNamed = `${JSON.stringify({ error: "named compatibility" }, null, 2)}\n`;
      await writeFile(namedPath, markerlessNamed);
      await expect(loadFloorOverlay(cwd, requested)).resolves.toMatchObject({
        error: "named compatibility",
      });
      expect(await readFile(namedPath, "utf8")).toBe(markerlessNamed);

      const matchingLegacy = `${JSON.stringify({ factoryId: requested, error: "matching legacy" }, null, 2)}\n`;
      await writeFile(legacyPath, matchingLegacy);
      const mismatchedNamed = `${JSON.stringify({ factoryId: other, error: "wrong named owner" }, null, 2)}\n`;
      await writeFile(namedPath, mismatchedNamed);
      await expect(loadFloorOverlay(cwd, requested)).resolves.toBeUndefined();
      expect(await readFile(namedPath, "utf8")).toBe(mismatchedNamed);
      expect(await readFile(legacyPath, "utf8")).toBe(matchingLegacy);

      await rm(namedPath);
      const markerlessLegacy = `${JSON.stringify({ error: "unbound legacy" }, null, 2)}\n`;
      await writeFile(legacyPath, markerlessLegacy);
      await expect(loadFloorOverlay(cwd, requested)).resolves.toBeUndefined();
      await expect(loadFloorOverlay(cwd)).resolves.toMatchObject({ error: "unbound legacy" });
      expect(await readFile(legacyPath, "utf8")).toBe(markerlessLegacy);

      const mismatchedLegacy = `${JSON.stringify({ factoryId: other, error: "other legacy" }, null, 2)}\n`;
      await writeFile(legacyPath, mismatchedLegacy);
      await expect(loadFloorOverlay(cwd, requested)).resolves.toBeUndefined();
      expect(await readFile(legacyPath, "utf8")).toBe(mismatchedLegacy);

      await writeFile(legacyPath, matchingLegacy);
      await expect(loadFloorOverlay(cwd, requested)).resolves.toMatchObject({
        factoryId: requested,
        error: "matching legacy",
      });
      expect(await readFile(legacyPath, "utf8")).toBe(matchingLegacy);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test("concurrent writes do not consume another writer's temporary file", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-overlay-writers-"));
    try {
      const writes = Array.from({ length: 16 }, (_, index) => ({ error: `writer-${index}` }));
      const results = await Promise.allSettled(
        writes.map((overlay) => writeFloorOverlay(cwd, overlay, "factory_writers01")),
      );
      expect(results.map((result) => result.status)).toEqual(writes.map(() => "fulfilled"));
      const stored = await loadFloorOverlay(cwd, "factory_writers01");
      expect(stored?.factoryId).toBe("factory_writers01");
      expect(writes.map((overlay) => overlay.error)).toContain(stored?.error);
      expect(
        (await readdir(path.join(cwd, ".openfactory"))).filter((name) => name.endsWith(".tmp")),
      ).toEqual([]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  test("round-trips named Factory receipts and the runnable receipt", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-overlay-"));
    const overlay = {
      receipts: { ...emptyReceipts(), runnable: true, intent: true },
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
      pendingDecision: null,
    };
    await writeFloorOverlay(cwd, overlay, "factory_namedevidence");
    const loaded = await loadFloorOverlay(cwd, "factory_namedevidence");
    expect(loaded?.receipts?.runnable).toBe(true);
    expect(loaded?.receipts?.intent).toBe(true);
    expect(loaded?.runnable?.ready).toBe(true);
    expect(loaded?.runnable?.startCommand).toEqual(["node", "server.mjs"]);
  });

  test("reconstructs a start command from server.mjs without claiming a prove", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-infer-"));
    await writeFile(path.join(cwd, "server.mjs"), "export {};\n");
    const reconstructed = await reconstructFloorOverlay(cwd);
    expect(reconstructed.runnable?.startCommand).toEqual([process.execPath, "server.mjs"]);
    expect(reconstructed.runnable?.ready).toBe(false);
    expect(reconstructed.runnable?.crashed).toBe(false);
    expect(reconstructed.receipts?.runnable).toBeUndefined();
  });

  test("does not promote another Factory's repository host health into proof", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-health-"));
    await writeFile(
      path.join(cwd, "package.json"),
      JSON.stringify({ name: "app", scripts: { start: "node server.mjs" } }),
    );
    const artifactDir = path.join(cwd, ".openfactory", "artifacts", "factory_other_capture");
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      path.join(artifactDir, "host-health.json"),
      `${JSON.stringify({
        path: "/health",
        httpStatus: 200,
        crashed: false,
        ready: true,
        body: "ok",
        capturedAt: "2026-08-24T05:16:00.000Z",
      })}\n`,
    );
    const reconstructed = await reconstructFloorOverlay(cwd);
    expect(reconstructed.runnable?.crashed).toBe(false);
    expect(reconstructed.runnable?.ready).toBe(false);
    expect(reconstructed.runnable?.httpStatus).toBeNull();
    expect(reconstructed.receipts).toBeUndefined();
    expect(await loadFloorOverlay(cwd)).toBeUndefined();
    expect(FLOOR_OVERLAY_RELATIVE).toBe(".openfactory/floor-overlay.json");
  });

  test("corrupt overlay bytes stay on disk and Watch reconstructs from the repo", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-overlay-corrupt-"));
    await writeFile(path.join(cwd, "server.mjs"), "export {};\n");
    const namedPath = path.join(cwd, floorOverlayRelative("factory_broken01"));
    await mkdir(path.dirname(namedPath), { recursive: true });
    const broken = "{broken";
    await writeFile(namedPath, broken);
    await expect(loadFloorOverlay(cwd, "factory_broken01")).resolves.toBeUndefined();
    expect(await readFile(namedPath, "utf8")).toBe(broken);
    const reconstructed = await reconstructFloorOverlay(cwd);
    expect(reconstructed.runnable?.startCommand).toEqual([process.execPath, "server.mjs"]);
    expect(reconstructed.runnable?.ready).toBe(false);
  });

  test("does not infer Factory receipts from repository health and openwiki", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-health-wiki-"));
    await writeFile(
      path.join(cwd, "package.json"),
      JSON.stringify({ name: "app", scripts: { start: "node server.mjs" } }),
    );
    await mkdir(path.join(cwd, "openwiki"), { recursive: true });
    await writeFile(path.join(cwd, "openwiki", "design.md"), "# Design\n");
    const artifactDir = path.join(cwd, ".openfactory", "artifacts", "abc123");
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
    const reconstructed = await reconstructFloorOverlay(cwd);
    expect(reconstructed.runnable?.startCommand).toEqual(["npm", "start"]);
    expect(reconstructed.runnable?.ready).toBe(false);
    expect(reconstructed.receipts).toBeUndefined();
  });

  test("reconstructs from host-health startCommand when the tree has no launch files", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-health-cmd-"));
    const artifactDir = path.join(cwd, ".openfactory", "artifacts", "abc123");
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      path.join(artifactDir, "host-health.json"),
      `${JSON.stringify({
        path: "/health",
        httpStatus: 200,
        crashed: false,
        ready: true,
        startCommand: ["node", "server.mjs"],
      })}\n`,
    );
    const reconstructed = await reconstructFloorOverlay(cwd);
    expect(reconstructed.runnable?.startCommand).toEqual(["node", "server.mjs"]);
    expect(reconstructed.runnable?.ready).toBe(false);
    expect(reconstructed.receipts).toBeUndefined();
  });

  test("reconstructs node server.mjs from a ready host-health that never stored startCommand", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-health-default-"));
    const artifactDir = path.join(cwd, ".openfactory", "artifacts", "abc123");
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
    const reconstructed = await reconstructFloorOverlay(cwd);
    expect(reconstructed.runnable?.startCommand).toEqual(["node", "server.mjs"]);
    expect(reconstructed.runnable?.ready).toBe(false);
    expect(reconstructed.runnable?.httpStatus).toBeNull();
    expect(reconstructed.receipts).toBeUndefined();
  });

  test("writes a salvaged overlay so disk matches the missing-start clear", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-overlay-salvage-"));
    const disk = {
      error: "No start command was found on the captured artifact",
      receipts: emptyReceipts(),
      runnable: null,
    };
    await writeFloorOverlay(cwd, disk);
    const artifactDir = path.join(cwd, ".openfactory", "artifacts", "abc123");
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      path.join(artifactDir, "host-health.json"),
      `${JSON.stringify({
        path: "/health",
        httpStatus: 200,
        crashed: false,
        ready: true,
        startCommand: ["node", "server.mjs"],
      })}\n`,
    );
    const salvaged = overlayWithSalvagedRunnable(
      (await loadFloorOverlay(cwd)) ?? disk,
      await reconstructFloorOverlay(cwd),
    );
    await writeFloorOverlay(cwd, salvaged);
    const loaded = await loadFloorOverlay(cwd);
    expect(loaded?.error).toBeNull();
    expect(loaded?.runnable?.startCommand).toEqual(["node", "server.mjs"]);
    expect(loaded?.runnable?.ready).toBe(false);
    expect(loaded?.receipts?.runnable).toBe(false);
  });
});
