import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { isArtifactImagePath } from "./artifact-image.shared";
import { readArtifactImage } from "./read-artifact-image.server";

const directories: string[] = [];

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("readArtifactImage", () => {
  test("returns a data URL for a host prove PNG", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-shot-"));
    directories.push(cwd);
    const relative = ".openfactory/artifacts/abc123/primary.png";
    await mkdir(path.join(cwd, ".openfactory", "artifacts", "abc123"), { recursive: true });
    await writeFile(path.join(cwd, relative), PNG_1X1);
    const shot = await readArtifactImage({ cwd, path: relative });
    expect(isArtifactImagePath(relative)).toBe(true);
    expect(shot.uri).toBe(`data:image/png;base64,${PNG_1X1.toString("base64")}`);
  });

  test("rejects a path outside .openfactory/artifacts", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-shot-"));
    directories.push(cwd);
    await writeFile(path.join(cwd, "secret.png"), PNG_1X1);
    await expect(readArtifactImage({ cwd, path: "secret.png" })).rejects.toMatchObject({
      name: "FactoryServiceError",
      code: "artifact_path_rejected",
    });
    await expect(
      readArtifactImage({ cwd, path: ".openfactory/artifacts/abc123/../secret.png" }),
    ).rejects.toMatchObject({
      code: "artifact_path_rejected",
    });
  });

  test("rejects a missing PNG", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-shot-"));
    directories.push(cwd);
    await expect(
      readArtifactImage({ cwd, path: ".openfactory/artifacts/abc123/primary.png" }),
    ).rejects.toMatchObject({
      code: "artifact_missing",
      message: "shot skipped",
    });
  });
});
