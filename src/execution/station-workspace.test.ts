import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "vitest";
import { readStationWorkspace, writeStationWorkspace } from "./station-workspace.server";

test("the original comparison survives later work and invalid evidence stays missing", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "station-workspace-"));
  const record = {
    version: 1 as const,
    factoryId: "factory_1",
    stationId: "station_implementation",
    generation: 1,
    comparison: { commit: "a".repeat(40), digest: "b".repeat(40) },
  };
  try {
    expect(await readStationWorkspace(root)).toBeNull();
    await writeStationWorkspace(root, record);
    await writeFile(path.join(root, "server.mjs"), "Changed after the comparison was recorded\n");
    expect(await readStationWorkspace(root)).toEqual(record);
    const marker = path.join(root, ".openfactory/station-workspace.v1.json");
    await writeFile(marker, '{"version":');
    expect(await readStationWorkspace(root)).toBeNull();
    expect(await readFile(path.join(root, "server.mjs"), "utf8")).toBe(
      "Changed after the comparison was recorded\n",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
