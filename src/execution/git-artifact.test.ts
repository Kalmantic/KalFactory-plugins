import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test, vi } from "vitest";
import { quarantineRoot, resolveGitCommonDir } from "../recovery/git-common-dir.server";
import {
  createGitArtifactStore,
  discardOutOfScopeWrites,
  factoryArtifactWorktreesRoot,
  GitArtifactError,
  writeGitFile,
} from "./git-artifact.server";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-git-"));
  directories.push(cwd);
  await execFileAsync("git", ["init"], { cwd });
  await execFileAsync("git", ["config", "user.email", "factory@test.local"], { cwd });
  await execFileAsync("git", ["config", "user.name", "Factory Test"], { cwd });
  await writeFile(path.join(cwd, "README.md"), "app\n");
  await writeFile(path.join(cwd, ".gitignore"), "build/\n");
  await execFileAsync("git", ["add", "README.md", ".gitignore"], { cwd });
  await execFileAsync("git", ["commit", "-m", "init"], { cwd });
  return cwd;
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd });
  return stdout.trim();
}

describe("git artifact store", () => {
  test("isolates generated worktrees inside each linked checkout without capturing them", async () => {
    const repo = await gitRepo();
    const linkedParent = await mkdtemp(path.join(tmpdir(), "factory-linked-checkouts-"));
    directories.push(linkedParent);
    const first = path.join(linkedParent, "pr-1");
    const second = path.join(linkedParent, "pr-2");
    await git(repo, ["worktree", "add", "--detach", first, "HEAD"]);
    await git(repo, ["worktree", "add", "--detach", second, "HEAD"]);
    expect(await readFile(path.join(first, ".git"), "utf8")).toMatch(/^gitdir: /);

    const firstStore = await createGitArtifactStore({ repoRoot: first });
    const secondStore = await createGitArtifactStore({ repoRoot: second });
    const firstGeneration = await firstStore.openGenerationWorktree({
      factoryId: "factory_pr_one",
      generationId: "station_implementation",
    });
    const secondGeneration = await secondStore.openGenerationWorktree({
      factoryId: "factory_pr_two",
      generationId: "station_implementation",
    });

    expect(factoryArtifactWorktreesRoot(first)).toBe(path.join(first, ".openfactory", "worktrees"));
    expect(
      firstGeneration.cwd.startsWith(`${factoryArtifactWorktreesRoot(first)}${path.sep}`),
    ).toBe(true);
    expect(
      secondGeneration.cwd.startsWith(`${factoryArtifactWorktreesRoot(second)}${path.sep}`),
    ).toBe(true);
    expect(firstGeneration.cwd.startsWith(second)).toBe(false);
    expect(secondGeneration.cwd.startsWith(first)).toBe(false);

    await writeGitFile(firstGeneration.cwd, "src/app.ts", "export const linked = true;\n");
    const artifact = await firstStore.capture({
      cwd: firstGeneration.cwd,
      revision: "r1",
      factoryId: "factory_pr_one",
    });
    const capturedPaths = await git(firstGeneration.cwd, [
      "ls-tree",
      "-r",
      "--name-only",
      artifact.digest,
    ]);
    expect(capturedPaths).toContain("src/app.ts");
    expect(capturedPaths).not.toContain(".openfactory/worktrees");
    expect(await git(first, ["status", "--short"])).toBe("");
    expect(await git(second, ["status", "--short"])).toBe("");

    await firstStore.disposeFactory("factory_pr_one");
    await secondStore.disposeFactory("factory_pr_two");
  });

  test("spins a Maker worktree in an occupied folder that never had Git", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-gitless-continue-"));
    directories.push(cwd);
    await writeFile(path.join(cwd, "README.md"), "old app\n");
    await mkdir(path.join(cwd, "node_modules"));
    await writeFile(path.join(cwd, "node_modules", "skip.js"), "ignore\n");
    const store = await createGitArtifactStore({ repoRoot: cwd });
    const generation = await store.openGenerationWorktree({
      factoryId: "factory_old01",
      generationId: "station_implementation",
    });
    expect(generation.cwd.startsWith(path.join(cwd, ".git", "openkals-worktrees"))).toBe(true);
    const tracked = await git(cwd, ["ls-files"]);
    expect(tracked).toContain("README.md");
    expect(tracked).not.toContain("skip.js");
    await store.disposeFactory("factory_old01");
  });

  test("captures tracked and untracked product files without touching HEAD", async () => {
    const repo = await gitRepo();
    const store = await createGitArtifactStore({ repoRoot: repo });
    const generation = await store.openGenerationWorktree({
      factoryId: "factory_git01",
      generationId: "g1",
    });
    expect(
      generation.cwd.startsWith(path.join(repo, ".git", "openkals-worktrees", "factory-gen-")),
    ).toBe(true);
    expect(await git(repo, ["status", "--short"])).not.toContain("openkals-worktrees");
    const headBefore = await git(repo, ["rev-parse", "HEAD"]);
    await writeGitFile(generation.cwd, "src/app.ts", "export const ok = true;\n");
    await writeGitFile(generation.cwd, "README.md", "app v2\n");
    const artifact = await store.capture({
      cwd: generation.cwd,
      revision: "r1",
      factoryId: "factory_git01",
    });
    expect(await git(repo, ["rev-parse", "HEAD"])).toBe(headBefore);
    expect(artifact.digest).toMatch(/^[a-f0-9]{40}$/);
    expect(await git(repo, ["rev-parse", "refs/openkals/factory/factory_git01/r1"])).toBe(
      artifact.commit,
    );
    const checker = await store.openCheckerWorktree({ commit: artifact.commit });
    expect(
      checker.cwd.startsWith(path.join(repo, ".git", "openkals-worktrees", "factory-check-")),
    ).toBe(true);
    expect(await git(checker.cwd, ["show", "HEAD:src/app.ts"])).toContain("export const ok");
    expect(await store.verifyUnchanged({ cwd: checker.cwd, digest: artifact.digest })).toEqual({
      unchanged: true,
    });
    await store.disposeFactory("factory_git01");
  });

  test("stale generation and post-check mutation fail integrity", async () => {
    const repo = await gitRepo();
    const store = await createGitArtifactStore({ repoRoot: repo });
    const generation = await store.openGenerationWorktree({
      factoryId: "factory_git02",
      generationId: "g1",
    });
    await writeGitFile(generation.cwd, "src/app.ts", "one\n");
    const artifact = await store.capture({
      cwd: generation.cwd,
      revision: "r1",
      factoryId: "factory_git02",
    });
    await writeGitFile(generation.cwd, "src/app.ts", "stale\n");
    expect(await store.verifyUnchanged({ cwd: generation.cwd, digest: artifact.digest })).toEqual({
      unchanged: false,
    });
    const checker = await store.openCheckerWorktree({ commit: artifact.commit });
    await writeGitFile(checker.cwd, "src/app.ts", "mutated\n");
    expect(await store.verifyUnchanged({ cwd: checker.cwd, digest: artifact.digest })).toEqual({
      unchanged: false,
    });
    await writeGitFile(checker.cwd, "build/out.js", "ignored\n");
    await writeGitFile(checker.cwd, "src/app.ts", "one\n");
    expect(await store.verifyUnchanged({ cwd: checker.cwd, digest: artifact.digest })).toEqual({
      unchanged: true,
    });
    await store.disposeFactory("factory_git02");
  });

  test("checker runtime dirt does not fail integrity", async () => {
    const repo = await gitRepo();
    const store = await createGitArtifactStore({ repoRoot: repo });
    const generation = await store.openGenerationWorktree({
      factoryId: "factory_git_runtime",
      generationId: "g1",
    });
    await writeGitFile(generation.cwd, "src/app.ts", "one\n");
    await writeGitFile(generation.cwd, "data.db", "db-v1\n");
    await writeGitFile(
      generation.cwd,
      "tests/read-visible-shloka.json",
      '{"case":"read-visible-shloka","observedAt":"2026-09-01T04:04:12.190Z"}\n',
    );
    await writeGitFile(generation.cwd, "data/saved-shlokas.json", "[]\n");
    const artifact = await store.capture({
      cwd: generation.cwd,
      revision: "r1",
      factoryId: "factory_git_runtime",
    });
    const checker = await store.openCheckerWorktree({ commit: artifact.commit });
    await writeGitFile(checker.cwd, "data.db", "db-v2\n");
    await writeGitFile(checker.cwd, "storefront.png", "png\n");
    await writeGitFile(
      checker.cwd,
      "tests/read-visible-shloka.json",
      '{"case":"read-visible-shloka","observedAt":"2026-09-01T04:15:03.683Z"}\n',
    );
    await writeGitFile(checker.cwd, "data/saved-shlokas.json", '[{"id":"gita-2-47"}]\n');
    await mkdir(path.join(checker.cwd, ".playwright-mcp"), { recursive: true });
    await writeFile(path.join(checker.cwd, ".playwright-mcp", "page.yml"), "title: home\n");
    expect(await store.verifyUnchanged({ cwd: checker.cwd, digest: artifact.digest })).toEqual({
      unchanged: true,
    });
    await writeGitFile(checker.cwd, "src/app.ts", "mutated\n");
    expect(await store.verifyUnchanged({ cwd: checker.cwd, digest: artifact.digest })).toEqual({
      unchanged: false,
    });
    await store.disposeFactory("factory_git_runtime");
  });

  test("sealed Maker equality ignores additions and updates to exact late Factory-owned docs", async () => {
    const repo = await gitRepo();
    const store = await createGitArtifactStore({ repoRoot: repo });
    const generation = await store.openGenerationWorktree({
      factoryId: "factory_git_late_docs",
      generationId: "g1",
    });
    await writeGitFile(generation.cwd, "src/app.ts", "sealed product\n");
    await writeGitFile(generation.cwd, "docs/brief.md", "initial brief\n");
    const artifact = await store.capture({
      cwd: generation.cwd,
      revision: "r1",
      factoryId: "factory_git_late_docs",
    });
    const checker = await store.openCheckerWorktree({ commit: artifact.commit });

    await writeGitFile(checker.cwd, "docs/brief.md", "approved brief\n");
    await writeGitFile(checker.cwd, "docs/verification.md", "verification checklist\n");
    await writeGitFile(checker.cwd, "docs/handoff.md", "delivery handoff\n");
    await expect(
      store.verifyUnchanged({ cwd: checker.cwd, digest: artifact.digest }),
    ).resolves.toEqual({ unchanged: true });
    await store.disposeFactory("factory_git_late_docs");
  });

  test("sealed Maker equality still rejects Maker-owned docs and product source changes", async () => {
    const repo = await gitRepo();
    const store = await createGitArtifactStore({ repoRoot: repo });
    const generation = await store.openGenerationWorktree({
      factoryId: "factory_git_maker_product",
      generationId: "g1",
    });
    await writeGitFile(generation.cwd, "src/app.ts", "sealed product\n");
    const artifact = await store.capture({
      cwd: generation.cwd,
      revision: "r1",
      factoryId: "factory_git_maker_product",
    });
    const checker = await store.openCheckerWorktree({ commit: artifact.commit });

    for (const relativePath of [
      "docs/design.md",
      "docs/requirements.md",
      "docs/plan.md",
      "docs/test-cases.md",
    ]) {
      await writeGitFile(checker.cwd, relativePath, `unauthorized ${relativePath}\n`);
      await expect(
        store.verifyUnchanged({ cwd: checker.cwd, digest: artifact.digest }),
      ).resolves.toEqual({ unchanged: false });
      await rm(path.join(checker.cwd, relativePath));
    }
    await writeGitFile(checker.cwd, "src/app.ts", "changed product\n");
    await expect(
      store.verifyUnchanged({ cwd: checker.cwd, digest: artifact.digest }),
    ).resolves.toEqual({ unchanged: false });
    await store.disposeFactory("factory_git_maker_product");
  });

  test("final Checker integrity allows only verification checklist and canonical runtime evidence", async () => {
    const repo = await gitRepo();
    const store = await createGitArtifactStore({ repoRoot: repo });
    const generation = await store.openGenerationWorktree({
      factoryId: "factory_git_final_checker",
      generationId: "g1",
    });
    await writeGitFile(generation.cwd, "src/app.ts", "export const app = true;\n");
    const artifact = await store.capture({
      cwd: generation.cwd,
      revision: "r1",
      factoryId: "factory_git_final_checker",
    });
    const checker = await store.openCheckerWorktree({ commit: artifact.commit });

    await writeGitFile(
      checker.cwd,
      "docs/verification.md",
      "# Verification\n\n- [x] Host receipt reviewed\n",
    );
    await writeGitFile(checker.cwd, ".playwright-mcp/trace.log", "browser trace\n");
    await writeGitFile(checker.cwd, "phase-2.png", "png\n");
    await writeGitFile(checker.cwd, "tests/phase-2.json", '{"passed":true}\n');
    await expect(
      store.verifyFinalCheckerUnchanged({ cwd: checker.cwd, digest: artifact.digest }),
    ).resolves.toEqual({ unchanged: true });

    await writeGitFile(checker.cwd, "docs/brief.md", "changed by Checker\n");
    await expect(
      store.verifyFinalCheckerUnchanged({ cwd: checker.cwd, digest: artifact.digest }),
    ).resolves.toEqual({ unchanged: false });
    await rm(path.join(checker.cwd, "docs", "brief.md"));

    await writeGitFile(checker.cwd, "docs/handoff.md", "changed by Checker\n");
    await expect(
      store.verifyFinalCheckerUnchanged({ cwd: checker.cwd, digest: artifact.digest }),
    ).resolves.toEqual({ unchanged: false });
    await rm(path.join(checker.cwd, "docs", "handoff.md"));

    await writeGitFile(checker.cwd, "docs/design.md", "changed by Checker\n");
    await expect(
      store.verifyFinalCheckerUnchanged({ cwd: checker.cwd, digest: artifact.digest }),
    ).resolves.toEqual({ unchanged: false });
    await rm(path.join(checker.cwd, "docs", "design.md"));

    await writeGitFile(checker.cwd, "src/app.ts", "export const changed = true;\n");
    await expect(
      store.verifyFinalCheckerUnchanged({ cwd: checker.cwd, digest: artifact.digest }),
    ).resolves.toEqual({ unchanged: false });
    await store.disposeFactory("factory_git_final_checker");
  });

  test("conflicting promotion is rejected", async () => {
    const repo = await gitRepo();
    const store = await createGitArtifactStore({ repoRoot: repo });
    const generation = await store.openGenerationWorktree({
      factoryId: "factory_git03",
      generationId: "g1",
    });
    await writeGitFile(generation.cwd, "src/app.ts", "ok\n");
    const artifact = await store.capture({
      cwd: generation.cwd,
      revision: "r1",
      factoryId: "factory_git03",
    });
    const head = await git(repo, ["rev-parse", "HEAD"]);
    await store.promote({ commit: artifact.commit, branch: "factory/app", expectedOld: null });
    await expect(
      store.promote({ commit: head, branch: "factory/app", expectedOld: head }),
    ).rejects.toMatchObject({ code: "conflicting_promotion" });
    expect(await git(repo, ["rev-parse", "refs/heads/factory/app"])).toBe(artifact.commit);
    await store.disposeFactory("factory_git03");
  });

  test("create-only promotion accepts an exact same-commit replay", async () => {
    const repo = await gitRepo();
    const store = await createGitArtifactStore({ repoRoot: repo });
    const generation = await store.openGenerationWorktree({
      factoryId: "factory_git_promotion_replay",
      generationId: "g1",
    });
    await writeGitFile(generation.cwd, "src/app.ts", "replay-safe\n");
    const artifact = await store.capture({
      cwd: generation.cwd,
      revision: "r1",
      factoryId: "factory_git_promotion_replay",
    });

    await store.promote({ commit: artifact.commit, branch: "factory/replay", expectedOld: null });
    await expect(
      store.promote({ commit: artifact.commit, branch: "factory/replay", expectedOld: null }),
    ).resolves.toBeUndefined();
    expect(await git(repo, ["rev-parse", "refs/heads/factory/replay"])).toBe(artifact.commit);
    await store.disposeFactory("factory_git_promotion_replay");
  });

  test("create-only promotion rejects a different commit replay without moving the ref", async () => {
    const repo = await gitRepo();
    const store = await createGitArtifactStore({ repoRoot: repo });
    const generation = await store.openGenerationWorktree({
      factoryId: "factory_git_promotion_conflict",
      generationId: "g1",
    });
    await writeGitFile(generation.cwd, "src/app.ts", "promoted commit\n");
    const artifact = await store.capture({
      cwd: generation.cwd,
      revision: "r1",
      factoryId: "factory_git_promotion_conflict",
    });
    const head = await git(repo, ["rev-parse", "HEAD"]);
    await store.promote({ commit: artifact.commit, branch: "factory/replay", expectedOld: null });

    await expect(
      store.promote({ commit: head, branch: "factory/replay", expectedOld: null }),
    ).rejects.toMatchObject({ code: "conflicting_promotion" });
    expect(await git(repo, ["rev-parse", "refs/heads/factory/replay"])).toBe(artifact.commit);
    await store.disposeFactory("factory_git_promotion_conflict");
  });

  test("create-only promotion rejects a symbolic ref without changing it or its target", async () => {
    const repo = await gitRepo();
    const store = await createGitArtifactStore({ repoRoot: repo });
    const head = await git(repo, ["rev-parse", "HEAD"]);
    const targetRef = await git(repo, ["symbolic-ref", "HEAD"]);
    await git(repo, ["symbolic-ref", "refs/heads/factory/symbolic", targetRef]);

    await expect(
      store.promote({ commit: head, branch: "factory/symbolic", expectedOld: null }),
    ).rejects.toMatchObject({ code: "conflicting_promotion" });
    expect(await git(repo, ["symbolic-ref", "refs/heads/factory/symbolic"])).toBe(targetRef);
    expect(await git(repo, ["rev-parse", targetRef])).toBe(head);
  });

  test("restore recapture of the same tree is deterministic", async () => {
    const repo = await gitRepo();
    const store = await createGitArtifactStore({ repoRoot: repo });
    const generation = await store.openGenerationWorktree({
      factoryId: "factory_git04",
      generationId: "g1",
    });
    await writeGitFile(generation.cwd, "src/app.ts", "stable\n");
    const first = await store.capture({
      cwd: generation.cwd,
      revision: "r1",
      factoryId: "factory_git04",
    });
    const second = await store.capture({
      cwd: generation.cwd,
      revision: "r1",
      factoryId: "factory_git04",
    });
    expect(second).toEqual(first);
    await store.disposeFactory("factory_git04");
  });

  test("out-of-scope salvage is rejected and cleanup removes worktrees, not capture refs", async () => {
    const repo = await gitRepo();
    const store = await createGitArtifactStore({ repoRoot: repo });
    const generation = await store.openGenerationWorktree({
      factoryId: "factory_git05",
      generationId: "g1",
    });
    await writeGitFile(generation.cwd, "src/web/ui.ts", "ui\n");
    await writeGitFile(generation.cwd, "src/api/server.ts", "api\n");
    await expect(
      store.capture({
        cwd: generation.cwd,
        revision: "salvage",
        factoryId: "factory_git05",
        writeScopes: ["src/web"],
      }),
    ).rejects.toBeInstanceOf(GitArtifactError);
    await writeGitFile(generation.cwd, "src/web/ui.ts", "ui\n");
    await rm(path.join(generation.cwd, "src/api"), { recursive: true, force: true });
    const salvage = await store.capture({
      cwd: generation.cwd,
      revision: "salvage",
      factoryId: "factory_git05",
      writeScopes: ["src/web"],
    });
    expect(salvage.commit).toMatch(/^[a-f0-9]{40}$/);
    await mkdir(
      path.join(generation.cwd, "node_modules", "@fastify", "send", "test", "fixtures", "snow ☃"),
      {
        recursive: true,
      },
    );
    await writeGitFile(
      generation.cwd,
      "node_modules/@fastify/send/test/fixtures/snow ☃/index.html",
      "<p>fixture</p>\n",
    );
    const withInstallDirt = await store.capture({
      cwd: generation.cwd,
      revision: "install-dirt",
      factoryId: "factory_git05",
      writeScopes: ["src/web"],
    });
    const names = await git(generation.cwd, [
      "ls-tree",
      "-r",
      "--name-only",
      withInstallDirt.commit,
    ]);
    expect(names).toContain("src/web/ui.ts");
    expect(names).not.toContain("node_modules/@fastify/send/test/fixtures/snow ☃/index.html");
    await store.disposeFactory("factory_git05");
    expect(await git(repo, ["rev-parse", "refs/openkals/factory/factory_git05/install-dirt"])).toBe(
      withInstallDirt.commit,
    );
    expect(await git(repo, ["worktree", "list"])).not.toContain(generation.cwd);
  });

  test("listCaptures returns module revisions after dispose", async () => {
    const repo = await gitRepo();
    const store = await createGitArtifactStore({ repoRoot: repo });
    const generation = await store.openGenerationWorktree({
      factoryId: "factory_git_list",
      generationId: "station_implementation_frontend",
    });
    await writeGitFile(generation.cwd, "public/index.html", "<h1>lamp</h1>\n");
    const artifact = await store.capture({
      cwd: generation.cwd,
      revision: "station_implementation_frontend-1",
      factoryId: "factory_git_list",
    });
    await store.disposeFactory("factory_git_list");
    expect(await store.listCaptures("factory_git_list")).toEqual([
      { revision: "station_implementation_frontend-1", commit: artifact.commit },
    ]);
  });

  test("empty repo gets a HEAD and capture includes untracked files", async () => {
    const repo = await mkdtemp(path.join(tmpdir(), "factory-git-empty-"));
    directories.push(repo);
    await execFileAsync("git", ["init", "-b", "main"], { cwd: repo });
    await writeFile(path.join(repo, "intent-contract.json"), '{"ok":true}\n');
    const store = await createGitArtifactStore({ repoRoot: repo });
    const artifact = await store.capture({
      cwd: repo,
      revision: "shape",
      factoryId: "factory_git06",
    });
    const generation = await store.openGenerationWorktree({
      factoryId: "factory_git06",
      generationId: "g1",
      base: artifact.commit,
    });
    expect(await git(generation.cwd, ["show", "HEAD:intent-contract.json"])).toContain('"ok":true');
    await store.disposeFactory("factory_git06");
  });

  test("capture force-adds gitignored Shape contracts", async () => {
    const repo = await gitRepo();
    await writeFile(path.join(repo, ".gitignore"), "build/\n.openfactory/\n");
    await mkdir(path.join(repo, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(repo, ".openfactory", "architecture-contract.v1.json"),
      '{"revision":1}\n',
    );
    const store = await createGitArtifactStore({ repoRoot: repo });
    const artifact = await store.capture({
      cwd: repo,
      revision: "shape",
      factoryId: "factory_git09",
    });
    expect(await git(repo, ["ls-tree", "-r", "--name-only", artifact.commit])).toContain(
      ".openfactory/architecture-contract.v1.json",
    );
    await store.disposeFactory("factory_git09");
  });

  test("capture force-adds gitignored owned wiki pages", async () => {
    const repo = await gitRepo();
    await writeFile(path.join(repo, ".gitignore"), "openwiki/\n");
    await mkdir(path.join(repo, "openwiki"), { recursive: true });
    await writeFile(
      path.join(repo, "openwiki", "requirements.md"),
      "# Requirements\nSave a clip.\n",
    );
    const store = await createGitArtifactStore({ repoRoot: repo });
    const artifact = await store.capture({
      cwd: repo,
      revision: "shape",
      factoryId: "factory_git10",
    });
    expect(await git(repo, ["ls-tree", "-r", "--name-only", artifact.commit])).toContain(
      "openwiki/requirements.md",
    );
    await store.disposeFactory("factory_git10");
  });

  test("writer salvage detects canonical OpenWiki changes without broadening product identity", async () => {
    const repo = await gitRepo();
    await writeFile(path.join(repo, ".gitignore"), "openwiki/\n.openfactory/\n");
    const store = await createGitArtifactStore({ repoRoot: repo });
    const generation = await store.openGenerationWorktree({
      factoryId: "factory_git_writer_output",
      generationId: "station_maker",
    });
    const baseline = await store.capture({
      cwd: generation.cwd,
      revision: "shape-station_maker",
      factoryId: "factory_git_writer_output",
    });

    await writeGitFile(generation.cwd, "openwiki/design.md", "# Night Sky Ledger\n");
    await expect(
      store.verifyUnchanged({ cwd: generation.cwd, digest: baseline.digest }),
    ).resolves.toEqual({ unchanged: true });
    await expect(
      store.verifyWriterOutputUnchanged({ cwd: generation.cwd, digest: baseline.digest }),
    ).resolves.toEqual({ unchanged: false });

    const withDesign = await store.capture({
      cwd: generation.cwd,
      revision: "station_maker-salvage",
      factoryId: "factory_git_writer_output",
    });
    await writeGitFile(generation.cwd, ".openfactory/retry.json", "{}\n");
    await writeGitFile(generation.cwd, "openwiki/unowned.md", "not canonical\n");
    await writeGitFile(generation.cwd, "data/runtime.json", "{}\n");
    await writeGitFile(generation.cwd, "proof.png", "png\n");
    await expect(
      store.verifyWriterOutputUnchanged({ cwd: generation.cwd, digest: withDesign.digest }),
    ).resolves.toEqual({ unchanged: true });
    await store.disposeFactory("factory_git_writer_output");
  });

  test("applyCommits cherry-picks module commits then syncWorkingTree copies them into the Factory folder", async () => {
    const repo = await gitRepo();
    const store = await createGitArtifactStore({ repoRoot: repo });
    const frontend = await store.openGenerationWorktree({
      factoryId: "factory_git07",
      generationId: "frontend",
    });
    await writeGitFile(frontend.cwd, "src/web/ui.ts", "ui\n");
    const front = await store.capture({
      cwd: frontend.cwd,
      revision: "frontend",
      factoryId: "factory_git07",
      writeScopes: ["src/web"],
    });
    const backend = await store.openGenerationWorktree({
      factoryId: "factory_git07",
      generationId: "backend",
    });
    await writeGitFile(backend.cwd, "src/api/server.ts", "api\n");
    const back = await store.capture({
      cwd: backend.cwd,
      revision: "backend",
      factoryId: "factory_git07",
      writeScopes: ["src/api"],
    });
    const integration = await store.openGenerationWorktree({
      factoryId: "factory_git07",
      generationId: "integration",
    });
    await store.applyCommits({ cwd: integration.cwd, commits: [front.commit, back.commit] });
    expect(await git(integration.cwd, ["show", "HEAD:src/web/ui.ts"])).toContain("ui");
    expect(await git(integration.cwd, ["show", "HEAD:src/api/server.ts"])).toContain("api");
    const integrated = await store.capture({
      cwd: integration.cwd,
      revision: "integrated",
      factoryId: "factory_git07",
    });
    await store.syncWorkingTree({ cwd: repo, commit: integrated.commit });
    const { readFile } = await import("node:fs/promises");
    expect(await readFile(path.join(repo, "src/web/ui.ts"), "utf8")).toContain("ui");
    expect(await readFile(path.join(repo, "src/api/server.ts"), "utf8")).toContain("api");
    await store.disposeFactory("factory_git07");
  });

  test("syncWorkingTree quarantines product files absent from the sealed commit and preserves runtime evidence", async () => {
    const repo = await gitRepo();
    await writeGitFile(repo, ".openfactory/tracked.json", '{"baseline":true}\n');
    await writeGitFile(repo, "openwiki/requirements.md", "tracked requirements baseline\n");
    await writeGitFile(repo, "tests/tracked.json", '{"baseline":true}\n');
    await writeGitFile(repo, "data/tracked.json", '{"baseline":true}\n');
    await writeGitFile(repo, "tracked.png", "tracked image baseline\n");
    await git(repo, [
      "add",
      "--",
      ".openfactory/tracked.json",
      "openwiki/requirements.md",
      "tests/tracked.json",
      "data/tracked.json",
      "tracked.png",
    ]);
    await git(repo, ["commit", "-m", "tracked runtime evidence"]);
    const store = await createGitArtifactStore({ repoRoot: repo });
    const generation = await store.openGenerationWorktree({
      factoryId: "factory_git_sync",
      generationId: "integration",
    });
    await writeGitFile(generation.cwd, "src/app.ts", "sealed product\n");
    const sealed = await store.capture({
      cwd: generation.cwd,
      revision: "integrated",
      factoryId: "factory_git_sync",
    });

    await writeGitFile(repo, "README.md", "mutated tracked product\n");
    await writeGitFile(repo, "src/staged.ts", "staged product change\n");
    await git(repo, ["add", "--", "src/staged.ts"]);
    await writeGitFile(repo, "docs/brief.md", "approved brief\n");
    await writeGitFile(repo, "docs/verification.md", "checker-only checklist\n");
    await writeGitFile(repo, "docs/handoff.md", "delivery handoff\n");
    await writeGitFile(repo, "src/checker-leak.ts", "not in sealed capture\n");
    await chmod(path.join(repo, "src/checker-leak.ts"), 0o751);
    await writeGitFile(repo, "src/app.ts", "checker collision\n");
    await writeGitFile(repo, ".openfactory/host-browser-receipt.json", "{}\n");
    await writeGitFile(repo, ".playwright-mcp/trace.log", "trace\n");
    await writeGitFile(repo, "tests/host-evidence.json", '{"passed":true}\n');
    await writeGitFile(repo, "data/session.json", '{"id":"runtime"}\n');
    await writeGitFile(repo, "phase-2.png", "png\n");
    await writeGitFile(repo, "build/ignored-evidence.txt", "ignored\n");
    await writeGitFile(repo, ".openfactory/tracked.json", '{"current":true}\n');
    await writeGitFile(repo, "openwiki/requirements.md", "current tracked requirements\n");
    await writeGitFile(repo, "tests/tracked.json", '{"current":true}\n');
    await writeGitFile(repo, "data/tracked.json", '{"current":true}\n');
    await writeGitFile(repo, "tracked.png", "current tracked image\n");
    await git(repo, ["add", "--", ".openfactory/tracked.json"]);

    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await store.syncWorkingTree({ cwd: repo, commit: sealed.commit });

    await expect(readFile(path.join(repo, "README.md"), "utf8")).resolves.toBe("app\n");
    await expect(readFile(path.join(repo, "src/app.ts"), "utf8")).resolves.toBe("sealed product\n");
    await expect(readFile(path.join(repo, "docs/brief.md"), "utf8")).resolves.toBe(
      "approved brief\n",
    );
    await expect(readFile(path.join(repo, "docs/verification.md"), "utf8")).resolves.toBe(
      "checker-only checklist\n",
    );
    await expect(readFile(path.join(repo, "docs/handoff.md"), "utf8")).resolves.toBe(
      "delivery handoff\n",
    );
    await expect(readFile(path.join(repo, "src/checker-leak.ts"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(readFile(path.join(repo, "src/staged.ts"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      readFile(path.join(repo, ".openfactory/host-browser-receipt.json"), "utf8"),
    ).resolves.toBe("{}\n");
    await expect(readFile(path.join(repo, ".playwright-mcp/trace.log"), "utf8")).resolves.toBe(
      "trace\n",
    );
    await expect(readFile(path.join(repo, "tests/host-evidence.json"), "utf8")).resolves.toBe(
      '{"passed":true}\n',
    );
    await expect(readFile(path.join(repo, "data/session.json"), "utf8")).resolves.toBe(
      '{"id":"runtime"}\n',
    );
    await expect(readFile(path.join(repo, "phase-2.png"), "utf8")).resolves.toBe("png\n");
    await expect(readFile(path.join(repo, "build/ignored-evidence.txt"), "utf8")).resolves.toBe(
      "ignored\n",
    );
    await expect(readFile(path.join(repo, ".openfactory/tracked.json"), "utf8")).resolves.toBe(
      '{"current":true}\n',
    );
    await expect(readFile(path.join(repo, "openwiki/requirements.md"), "utf8")).resolves.toBe(
      "current tracked requirements\n",
    );
    await expect(readFile(path.join(repo, "tests/tracked.json"), "utf8")).resolves.toBe(
      '{"current":true}\n',
    );
    await expect(readFile(path.join(repo, "data/tracked.json"), "utf8")).resolves.toBe(
      '{"current":true}\n',
    );
    await expect(readFile(path.join(repo, "tracked.png"), "utf8")).resolves.toBe(
      "current tracked image\n",
    );

    const workingTreeQuarantine = path.join(
      quarantineRoot(await resolveGitCommonDir(repo)),
      "working-tree",
    );
    const quarantineIds = await readdir(workingTreeQuarantine);
    expect(quarantineIds).toHaveLength(1);
    const quarantine = path.join(workingTreeQuarantine, quarantineIds[0]!);
    const manifestPath = path.join(quarantine, "manifest.v1.json");
    expect(warning).toHaveBeenCalledWith(
      `Factory preserved divergent product files at ${manifestPath}`,
    );
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      schemaVersion: number;
      kind: string;
      sealedCommit: string;
      status: string;
      stagedIndex: {
        baseCommit: string;
        format: string;
        paths: string[];
        payloadPath: string;
        size: number;
        sha256: string;
        status: string;
      } | null;
      entries: Array<{
        relativePath: string;
        type: string;
        mode: number;
        size: number;
        sha256: string;
        payloadPath: string;
        status: string;
      }>;
    };
    expect(manifest).toMatchObject({
      schemaVersion: 1,
      kind: "working_tree_product_files",
      sealedCommit: sealed.commit,
      status: "complete",
    });
    expect(manifest.stagedIndex).toMatchObject({
      format: "git_binary_full_index_patch",
      paths: ["src/staged.ts"],
      status: "preserved",
    });
    const stagedPatch = await readFile(
      path.join(quarantine, manifest.stagedIndex!.payloadPath),
      "utf8",
    );
    expect(stagedPatch).toContain("diff --git a/src/staged.ts b/src/staged.ts");
    expect(stagedPatch).toContain("+staged product change");
    expect(stagedPatch).not.toContain(".openfactory/tracked.json");
    expect(manifest.stagedIndex).toMatchObject({
      size: Buffer.byteLength(stagedPatch),
      sha256: createHash("sha256").update(stagedPatch).digest("hex"),
    });
    expect(manifest.entries.map((entry) => entry.relativePath)).toEqual([
      "README.md",
      "src/app.ts",
      "src/checker-leak.ts",
      "src/staged.ts",
    ]);
    expect(manifest.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          relativePath: "README.md",
          type: "regular_file",
          status: "preserved",
        }),
        expect.objectContaining({
          relativePath: "src/checker-leak.ts",
          type: "regular_file",
          mode: 0o751,
          status: "preserved",
        }),
      ]),
    );
    const payloadByPath = new Map(
      await Promise.all(
        manifest.entries.map(
          async (entry) =>
            [
              entry.relativePath,
              await readFile(path.join(quarantine, entry.payloadPath), "utf8"),
            ] as const,
        ),
      ),
    );
    expect(payloadByPath.get("README.md")).toBe("mutated tracked product\n");
    expect(payloadByPath.get("src/app.ts")).toBe("checker collision\n");
    expect(payloadByPath.get("src/checker-leak.ts")).toBe("not in sealed capture\n");
    expect(payloadByPath.get("src/staged.ts")).toBe("staged product change\n");
    const checkerLeakEntry = manifest.entries.find(
      (entry) => entry.relativePath === "src/checker-leak.ts",
    );
    expect(checkerLeakEntry).toMatchObject({
      size: Buffer.byteLength("not in sealed capture\n"),
      sha256: createHash("sha256").update("not in sealed capture\n").digest("hex"),
    });
    expect((await lstat(path.join(quarantine, checkerLeakEntry!.payloadPath))).mode & 0o7777).toBe(
      0o751,
    );
    expect(await git(repo, ["show", ":.openfactory/tracked.json"])).toBe('{"current":true}');

    await store.syncWorkingTree({ cwd: repo, commit: sealed.commit });
    expect(await readdir(workingTreeQuarantine)).toEqual(quarantineIds);
    await store.disposeFactory("factory_git_sync");
  });

  test("syncWorkingTree preserves the staged index version separately from later working bytes", async () => {
    const repo = await gitRepo();
    const store = await createGitArtifactStore({ repoRoot: repo });
    const generation = await store.openGenerationWorktree({
      factoryId: "factory_git_staged_versions",
      generationId: "integration",
    });
    await writeGitFile(generation.cwd, "src/versioned.ts", "sealed version\n");
    const sealed = await store.capture({
      cwd: generation.cwd,
      revision: "integrated",
      factoryId: "factory_git_staged_versions",
    });

    await writeGitFile(repo, "src/versioned.ts", "staged version A\n");
    await git(repo, ["add", "--", "src/versioned.ts"]);
    await writeGitFile(repo, "src/versioned.ts", "working version B\n");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await store.syncWorkingTree({ cwd: repo, commit: sealed.commit });

    await expect(readFile(path.join(repo, "src/versioned.ts"), "utf8")).resolves.toBe(
      "sealed version\n",
    );
    const workingTreeQuarantine = path.join(
      quarantineRoot(await resolveGitCommonDir(repo)),
      "working-tree",
    );
    const [quarantineId] = await readdir(workingTreeQuarantine);
    const quarantine = path.join(workingTreeQuarantine, quarantineId!);
    const manifest = JSON.parse(
      await readFile(path.join(quarantine, "manifest.v1.json"), "utf8"),
    ) as {
      stagedIndex: { paths: string[]; payloadPath: string; status: string };
      entries: Array<{ relativePath: string; payloadPath: string; status: string }>;
    };
    expect(manifest.stagedIndex).toMatchObject({
      paths: ["src/versioned.ts"],
      status: "preserved",
    });
    const stagedPatch = await readFile(
      path.join(quarantine, manifest.stagedIndex.payloadPath),
      "utf8",
    );
    expect(stagedPatch).toContain("+staged version A");
    expect(stagedPatch).not.toContain("working version B");
    const workingEntry = manifest.entries.find(
      (entry) => entry.relativePath === "src/versioned.ts",
    );
    expect(workingEntry).toMatchObject({ status: "preserved" });
    await expect(readFile(path.join(quarantine, workingEntry!.payloadPath), "utf8")).resolves.toBe(
      "working version B\n",
    );
    await store.disposeFactory("factory_git_staged_versions");
  });

  test("syncWorkingTree preserves a staged deletion even without a working-tree payload", async () => {
    const repo = await gitRepo();
    await writeGitFile(repo, "src/removed.ts", "tracked before deletion\n");
    await git(repo, ["add", "--", "src/removed.ts"]);
    await git(repo, ["commit", "-m", "tracked product to delete"]);
    const sealedCommit = await git(repo, ["rev-parse", "HEAD"]);
    const store = await createGitArtifactStore({ repoRoot: repo });
    await git(repo, ["rm", "--", "src/removed.ts"]);
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await store.syncWorkingTree({ cwd: repo, commit: sealedCommit });

    await expect(readFile(path.join(repo, "src/removed.ts"), "utf8")).resolves.toBe(
      "tracked before deletion\n",
    );
    const workingTreeQuarantine = path.join(
      quarantineRoot(await resolveGitCommonDir(repo)),
      "working-tree",
    );
    const [quarantineId] = await readdir(workingTreeQuarantine);
    const quarantine = path.join(workingTreeQuarantine, quarantineId!);
    const manifestPath = path.join(quarantine, "manifest.v1.json");
    expect(warning).toHaveBeenCalledWith(
      `Factory preserved divergent product files at ${manifestPath}`,
    );
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      status: string;
      stagedIndex: { paths: string[]; payloadPath: string; status: string };
      entries: unknown[];
    };
    expect(manifest).toMatchObject({
      status: "complete",
      stagedIndex: { paths: ["src/removed.ts"], status: "preserved" },
      entries: [],
    });
    await expect(
      readFile(path.join(quarantine, manifest.stagedIndex.payloadPath), "utf8"),
    ).resolves.toContain("-tracked before deletion");
  });

  test("syncWorkingTree refuses restore when the staged index changes after preservation", async () => {
    const repo = await gitRepo();
    const store = await createGitArtifactStore({ repoRoot: repo });
    const generation = await store.openGenerationWorktree({
      factoryId: "factory_git_index_race",
      generationId: "integration",
    });
    await writeGitFile(generation.cwd, "src/versioned.ts", "sealed version\n");
    const sealed = await store.capture({
      cwd: generation.cwd,
      revision: "integrated",
      factoryId: "factory_git_index_race",
    });
    await writeGitFile(repo, "src/versioned.ts", "staged version A\n");
    await git(repo, ["add", "--", "src/versioned.ts"]);
    vi.spyOn(console, "warn").mockImplementation(() => {
      writeFileSync(path.join(repo, "src/versioned.ts"), "staged version B\n");
      execFileSync("git", ["add", "--", "src/versioned.ts"], { cwd: repo });
    });

    await expect(store.syncWorkingTree({ cwd: repo, commit: sealed.commit })).rejects.toMatchObject(
      {
        code: "working_tree_changed_during_sync",
      },
    );

    expect(await git(repo, ["show", ":src/versioned.ts"])).toBe("staged version B");
    const workingTreeQuarantine = path.join(
      quarantineRoot(await resolveGitCommonDir(repo)),
      "working-tree",
    );
    const [quarantineId] = await readdir(workingTreeQuarantine);
    const quarantine = path.join(workingTreeQuarantine, quarantineId!);
    const manifest = JSON.parse(
      await readFile(path.join(quarantine, "manifest.v1.json"), "utf8"),
    ) as {
      stagedIndex: { payloadPath: string };
      entries: Array<{ relativePath: string; payloadPath: string }>;
    };
    await expect(
      readFile(path.join(quarantine, manifest.stagedIndex.payloadPath), "utf8"),
    ).resolves.toContain("+staged version A");
    const workingEntry = manifest.entries.find(
      (entry) => entry.relativePath === "src/versioned.ts",
    );
    await expect(readFile(path.join(quarantine, workingEntry!.payloadPath), "utf8")).resolves.toBe(
      "staged version B\n",
    );
    await store.disposeFactory("factory_git_index_race");
  });

  test("syncWorkingTree preserves an untracked symlink target without following it", async () => {
    const repo = await gitRepo();
    const outside = await mkdtemp(path.join(tmpdir(), "factory-git-outside-"));
    directories.push(outside);
    const secret = path.join(outside, "secret.txt");
    await writeFile(secret, "outside bytes must not be copied\n");
    await mkdir(path.join(repo, "src"), { recursive: true });
    await symlink(secret, path.join(repo, "src", "external-link"));
    const store = await createGitArtifactStore({ repoRoot: repo });
    const sealedCommit = await git(repo, ["rev-parse", "HEAD"]);

    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await store.syncWorkingTree({ cwd: repo, commit: sealedCommit });

    await expect(lstat(path.join(repo, "src", "external-link"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(readFile(secret, "utf8")).resolves.toBe("outside bytes must not be copied\n");
    const workingTreeQuarantine = path.join(
      quarantineRoot(await resolveGitCommonDir(repo)),
      "working-tree",
    );
    const [quarantineId] = await readdir(workingTreeQuarantine);
    const quarantine = path.join(workingTreeQuarantine, quarantineId!);
    const manifestPath = path.join(quarantine, "manifest.v1.json");
    expect(warning).toHaveBeenCalledWith(
      `Factory preserved divergent product files at ${manifestPath}`,
    );
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      status: string;
      entries: Array<{
        relativePath: string;
        type: string;
        payloadPath: string;
        status: string;
      }>;
    };
    expect(manifest.status).toBe("complete");
    expect(manifest.entries).toEqual([
      expect.objectContaining({
        relativePath: "src/external-link",
        type: "symlink",
        status: "preserved",
      }),
    ]);
    const payload = path.join(quarantine, manifest.entries[0]!.payloadPath);
    expect((await lstat(payload)).isFile()).toBe(true);
    expect((await lstat(payload)).isSymbolicLink()).toBe(false);
    await expect(readFile(payload, "utf8")).resolves.toBe(secret);
  });

  test("syncWorkingTree leaves the source untouched when quarantine cannot be created", async () => {
    const repo = await gitRepo();
    const store = await createGitArtifactStore({ repoRoot: repo });
    await writeGitFile(repo, "README.md", "tracked mutation remains on failure\n");
    await writeGitFile(repo, "docs/verification.md", "untracked checklist remains on failure\n");
    const gitCommonDir = await resolveGitCommonDir(repo);
    const blockedRoot = quarantineRoot(gitCommonDir);
    await mkdir(path.dirname(blockedRoot), { recursive: true });
    await writeFile(blockedRoot, "not a directory\n");

    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(
      store.syncWorkingTree({ cwd: repo, commit: await git(repo, ["rev-parse", "HEAD"]) }),
    ).rejects.toMatchObject({ code: "unsafe_quarantine_root" });
    expect(warning).not.toHaveBeenCalled();

    await expect(readFile(path.join(repo, "README.md"), "utf8")).resolves.toBe(
      "tracked mutation remains on failure\n",
    );
    await expect(readFile(path.join(repo, "docs/verification.md"), "utf8")).resolves.toBe(
      "untracked checklist remains on failure\n",
    );
  });

  test("discardOutOfScopeWrites drops leaked files then capture keeps in-scope work", async () => {
    const repo = await gitRepo();
    const store = await createGitArtifactStore({ repoRoot: repo });
    const generation = await store.openGenerationWorktree({
      factoryId: "factory_git08",
      generationId: "frontend",
    });
    await writeGitFile(generation.cwd, "public/index.html", "<h1>App</h1>\n");
    await writeGitFile(generation.cwd, "package.json", "{}\n");
    await writeGitFile(generation.cwd, "server.mjs", "export {}\n");
    const discarded = await discardOutOfScopeWrites(generation.cwd, ["public", "index.html"]);
    expect(discarded.sort()).toEqual(["package.json", "server.mjs"]);
    const artifact = await store.capture({
      cwd: generation.cwd,
      revision: "frontend",
      factoryId: "factory_git08",
      writeScopes: ["public", "index.html"],
    });
    const tree = await git(generation.cwd, ["ls-tree", "-r", "--name-only", artifact.commit]);
    expect(tree).toContain("public/index.html");
    expect(tree).not.toContain("package.json");
    await store.disposeFactory("factory_git08");
  });
});
