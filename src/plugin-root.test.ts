import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { resolvePluginDirectory } from "./plugin-root.server";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function tempDir(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

async function writePlugin(root: string): Promise<void> {
  await writeFile(path.join(root, "openkals-plugin.json"), '{"id":"software-factory"}\n');
  await mkdir(path.join(root, "src"), { recursive: true });
}

describe("resolvePluginDirectory", () => {
  test("uses OPENKALS_PLUGIN_DIRECTORY when import.meta.url is the eval worker", async () => {
    const pluginRoot = await tempDir("factory-plugin-root-");
    const cwd = await tempDir("factory-cwd-");
    await writePlugin(pluginRoot);

    expect(
      resolvePluginDirectory({
        env: { OPENKALS_PLUGIN_DIRECTORY: pluginRoot },
        cwd,
        here: path.join(cwd, "plugin-process.js"),
        homedir: cwd,
      }),
    ).toBe(path.resolve(pluginRoot));
  });

  test("does not use another checkout when the host-configured directory is invalid", async () => {
    const missingRoot = await tempDir("factory-missing-plugin-root-");
    const otherRoot = await tempDir("factory-other-plugin-root-");
    await writePlugin(otherRoot);

    expect(() =>
      resolvePluginDirectory({
        env: {
          OPENKALS_PLUGIN_DIRECTORY: missingRoot,
          SOFTWARE_FACTORY_PLUGIN_ROOT: otherRoot,
        },
        cwd: otherRoot,
        here: path.join(otherRoot, "src", "plugin-process.js"),
        homedir: otherRoot,
      }),
    ).toThrow("Factory plugin files were not found in the host-configured directory");
  });

  test("reads ~/.openkals config when OPENKALS_HOME is unset", async () => {
    const homedir = await tempDir("factory-home-");
    const pluginRoot = await tempDir("factory-plugin-root-");
    const cwd = await tempDir("factory-cwd-");
    const openkalsHome = path.join(homedir, ".openkals");
    await mkdir(openkalsHome, { recursive: true });
    await writePlugin(pluginRoot);
    await writeFile(
      path.join(openkalsHome, "config.json"),
      `${JSON.stringify({
        plugins: {
          "software-factory": { source: "directory", path: pluginRoot, enabled: true },
        },
      })}\n`,
    );

    expect(
      resolvePluginDirectory({
        env: {},
        cwd,
        here: path.join(cwd, "plugin-process.js"),
        homedir,
      }),
    ).toBe(path.resolve(pluginRoot));
  });

  test("fails with the packaged worker lookup when no host path exists", async () => {
    const cwd = await tempDir("factory-cwd-");
    const homedir = await tempDir("factory-home-");

    expect(() =>
      resolvePluginDirectory({
        env: {},
        cwd,
        here: path.join(cwd, "plugin-process.js"),
        homedir,
      }),
    ).toThrow("Factory plugin files were not found. Set SOFTWARE_FACTORY_PLUGIN_ROOT");
  });
});
