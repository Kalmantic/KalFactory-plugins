import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { ownedReviewFixture } from "./owned-review-runtime";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("fixture isolates application settings and Git hooks, then restores the caller environment", async () => {
  const caller = await mkdtemp(path.join(os.tmpdir(), "factory-owned-caller-"));
  roots.push(caller);
  const hooks = path.join(caller, "hooks");
  const marker = path.join(caller, "hook-ran");
  await mkdir(hooks);
  await writeFile(path.join(hooks, "pre-commit"), `#!/bin/sh\ntouch '${marker}'\n`, {
    mode: 0o755,
  });
  const gitConfig = path.join(caller, "gitconfig");
  await writeFile(gitConfig, `[core]\n\thooksPath = ${hooks}\n`);
  const appHome = path.join(caller, "app-home");
  vi.stubEnv("HOME", caller);
  vi.stubEnv("USERPROFILE", caller);
  vi.stubEnv("OPENKALS_HOME", appHome);
  vi.stubEnv("GIT_CONFIG_GLOBAL", gitConfig);
  vi.stubEnv("GIT_CONFIG", gitConfig);

  const fixture = await ownedReviewFixture();
  try {
    expect(process.env.HOME).not.toBe(caller);
    expect(process.env.USERPROFILE).not.toBe(caller);
    expect(process.env.OPENKALS_HOME).not.toBe(appHome);
    expect(process.env.GIT_CONFIG_GLOBAL).toBe(os.devNull);
    expect(process.env.GIT_CONFIG).toBeUndefined();
    await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await fixture.cleanup();
  }
  expect(process.env.HOME).toBe(caller);
  expect(process.env.USERPROFILE).toBe(caller);
  expect(process.env.OPENKALS_HOME).toBe(appHome);
  expect(process.env.GIT_CONFIG_GLOBAL).toBe(gitConfig);
  expect(process.env.GIT_CONFIG).toBe(gitConfig);
  expect(await readFile(gitConfig, "utf8")).toBe(`[core]\n\thooksPath = ${hooks}\n`);
  await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
});

test("fixture keeps its temporary repository if owned worktree cleanup fails", async () => {
  const caller = await mkdtemp(path.join(os.tmpdir(), "factory-owned-cleanup-"));
  roots.push(caller);
  vi.stubEnv("HOME", caller);
  const fixture = await ownedReviewFixture();
  const fixtureRoot = path.dirname(fixture.ownership.sourceCwd);
  roots.push(fixtureRoot);
  vi.stubEnv("PATH", caller);
  await expect(fixture.cleanup()).rejects.toThrow();
  expect(process.env.HOME).toBe(caller);
  await expect(stat(fixtureRoot)).resolves.toMatchObject({});
});

test("fixture restores environment when Git cannot start during setup", async () => {
  const caller = await mkdtemp(path.join(os.tmpdir(), "factory-owned-failure-"));
  roots.push(caller);
  vi.stubEnv("HOME", caller);
  vi.stubEnv("OPENKALS_HOME", path.join(caller, "app-home"));
  vi.stubEnv("PATH", caller);
  const before = { ...process.env };
  await expect(ownedReviewFixture()).rejects.toThrow();
  for (const key of ["HOME", "OPENKALS_HOME", "OPENFACTORY_PARENT", "GIT_CONFIG_GLOBAL", "PATH"]) {
    expect(process.env[key]).toBe(before[key]);
  }
});
