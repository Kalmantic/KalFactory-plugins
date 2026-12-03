import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { createGitArtifactStore } from "./git-artifact.server";
import {
  readSealedProductCapture,
  validateSealedProductCapture,
  validateSealedProductCaptureReference,
} from "./sealed-artifact-verification.server";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("sealed app artifact verification", () => {
  test("retained presentation proof binds the Factory, station and unchanged tree without an engine attempt counter", async () => {
    const cwd = await gitRepo();
    const store = await createGitArtifactStore({ repoRoot: cwd });
    await writeFile(path.join(cwd, "app.js"), "export const version = 1;\n");
    const capture = await store.capture({
      cwd,
      factoryId: "factory_retained01",
      revision: "station_implementation-4",
    });
    await store.syncWorkingTree({ cwd, commit: capture.commit });
    await writeCaptureFile(cwd, capture);
    const stored = (await readSealedProductCapture(cwd))!;
    const input = { cwd, factoryId: "factory_retained01" as const, capture: stored };

    await expect(validateSealedProductCapture(input)).resolves.toMatchObject({ ok: true });
    await expect(
      validateSealedProductCapture({ ...input, factoryId: "factory_unrelated01" }),
    ).resolves.toMatchObject({ ok: false, finding: expect.stringContaining("not bound") });
    await expect(
      validateSealedProductCapture({
        ...input,
        capture: { ...stored, stationId: "station_unrelated" },
      }),
    ).resolves.toMatchObject({ ok: false, finding: expect.stringContaining("not bound") });

    await writeFile(path.join(cwd, "app.js"), "export const version = 2;\n");
    await expect(validateSealedProductCaptureReference(input)).resolves.toMatchObject({ ok: true });
    await expect(validateSealedProductCapture(input)).resolves.toMatchObject({
      ok: false,
      finding: expect.stringContaining("current product differs"),
    });
    await expect(
      validateSealedProductCaptureReference({
        ...input,
        capture: { ...stored, digest: "f".repeat(40) },
      }),
    ).resolves.toMatchObject({
      ok: false,
      finding: expect.stringContaining("metadata does not match"),
    });
  });

  test("rejects stale project capture metadata after the product tree changes", async () => {
    const cwd = await gitRepo();
    const store = await createGitArtifactStore({ repoRoot: cwd });
    await writeFile(path.join(cwd, "app.js"), "export const version = 1;\n");
    const capture = await store.capture({
      cwd,
      factoryId: "factory_sealed01",
      revision: "station_implementation-1",
    });
    await store.syncWorkingTree({ cwd, commit: capture.commit });
    await writeCaptureFile(cwd, capture);

    const stored = await readSealedProductCapture(cwd);
    expect(stored).not.toBeNull();
    await expect(
      validateSealedProductCapture({
        cwd,
        factoryId: "factory_sealed01",
        capture: stored!,
        expectedRevision: "station_implementation-1",
      }),
    ).resolves.toMatchObject({ ok: true });

    await writeFile(path.join(cwd, "app.js"), "export const version = 2;\n");
    await expect(
      validateSealedProductCapture({
        cwd,
        factoryId: "factory_sealed01",
        capture: stored!,
        expectedRevision: "station_implementation-1",
      }),
    ).resolves.toMatchObject({
      ok: false,
      finding: expect.stringContaining("current product differs"),
    });
  });

  test("rejects project metadata that names the wrong Factory generation", async () => {
    const cwd = await gitRepo();
    await writeFile(path.join(cwd, "app.js"), "export const app = true;\n");
    const store = await createGitArtifactStore({ repoRoot: cwd });
    const capture = await store.capture({
      cwd,
      factoryId: "factory_sealed02",
      revision: "station_implementation-2",
    });
    await store.syncWorkingTree({ cwd, commit: capture.commit });
    await writeCaptureFile(cwd, capture);
    const stored = await readSealedProductCapture(cwd);

    await expect(
      validateSealedProductCapture({
        cwd,
        factoryId: "factory_sealed02",
        capture: stored!,
        expectedRevision: "station_implementation-1",
      }),
    ).resolves.toMatchObject({
      ok: false,
      finding: expect.stringContaining("not bound to this Factory"),
    });
  });
});

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-sealed-artifact-"));
  directories.push(cwd);
  await execFileAsync("git", ["init", "-q"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "fixture\n");
  await execFileAsync("git", ["add", "README.md"], { cwd });
  await execFileAsync(
    "git",
    ["-c", "user.name=Factory Test", "-c", "user.email=factory@test", "commit", "-qm", "init"],
    { cwd },
  );
  return cwd;
}

async function writeCaptureFile(
  cwd: string,
  capture: { commit: string; digest: string },
): Promise<void> {
  await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
  await writeFile(
    path.join(cwd, ".openfactory", "module-captures.json"),
    `${JSON.stringify({
      $productCapture: {
        stationId: "station_implementation",
        commit: capture.commit,
        digest: capture.digest,
      },
    })}\n`,
  );
}
