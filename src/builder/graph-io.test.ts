import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, test } from "vitest";
import {
  activeBuilderCommandId,
  builderGraphPath,
  loadActiveBuilderGraph,
  writeBuilderGraph,
} from "./graph-io.server";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("Factory Builder graph sidecars", () => {
  test("stores and finds the latest builder command graph", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "factory-builder-"));
    roots.push(root);
    await writeBuilderGraph(root, {
      schemaVersion: 1,
      factoryId: "factory_abcdef",
      commandId: "builder_first",
      planFingerprint: "fingerprint",
      customEdges: [{ from: "station_a", to: "station_b" }],
    });
    expect(builderGraphPath(root, "builder_first")).toContain("builder-graphs/builder_first.json");
    expect(activeBuilderCommandId(["cmd_accept", "builder_first"])).toBe("builder_first");
    expect(await loadActiveBuilderGraph(root, ["cmd_accept", "builder_first"])).toMatchObject({
      commandId: "builder_first",
    });
  });
});
