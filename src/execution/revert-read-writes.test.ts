import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import {
  captureReadSeatWriteBoundary,
  revertUnauthorizedRepoWrites,
} from "./revert-read-writes.server";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function gitRepo(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-revert-"));
  directories.push(cwd);
  await execFileAsync("git", ["init"], { cwd });
  await execFileAsync("git", ["config", "user.email", "factory@test.local"], { cwd });
  await execFileAsync("git", ["config", "user.name", "Factory Test"], { cwd });
  await writeFile(path.join(cwd, "server.py"), "print('ok')\n");
  await execFileAsync("git", ["add", "server.py"], { cwd });
  await execFileAsync("git", ["commit", "-m", "init"], { cwd });
  return cwd;
}

describe("revertUnauthorizedRepoWrites", () => {
  test("rejects a symlinked protected root before capturing a read-seat baseline", async () => {
    const repo = await gitRepo();
    const outside = await mkdtemp(path.join(tmpdir(), "factory-read-seat-outside-"));
    directories.push(outside);
    await symlink(outside, path.join(repo, "docs"));

    await expect(
      captureReadSeatWriteBoundary({ repoRoot: repo, ownedPaths: ["docs/design.md"] }),
    ).rejects.toThrow("safe directory");
  });

  test("rejects a non-directory protected root before capturing a read-seat baseline", async () => {
    const repo = await gitRepo();
    await writeFile(path.join(repo, ".openfactory"), "not a directory\n");

    await expect(
      captureReadSeatWriteBoundary({
        repoRoot: repo,
        ownedPaths: [".openfactory/experience-receipt.v1.json"],
      }),
    ).rejects.toThrow("safe directory");
  });

  test("restores protected inputs but rejects a symlinked owned Design artifact", async () => {
    const repo = await gitRepo();
    const outside = await mkdtemp(path.join(tmpdir(), "factory-read-seat-owned-outside-"));
    directories.push(outside);
    await mkdir(path.join(repo, "docs"), { recursive: true });
    await writeFile(path.join(repo, "docs", "requirements.md"), "# Keep\n");
    const boundary = await captureReadSeatWriteBoundary({
      repoRoot: repo,
      ownedPaths: ["docs/design.md"],
    });
    const outsideDesign = path.join(outside, "design.md");
    await writeFile(outsideDesign, "# Outside\n");
    await symlink(outsideDesign, path.join(repo, "docs", "design.md"));
    await writeFile(path.join(repo, "docs", "requirements.md"), "# Changed\n");

    await expect(boundary.restore()).rejects.toThrow("safe regular file");
    expect(await readFile(path.join(repo, "docs", "requirements.md"), "utf8")).toBe("# Keep\n");
    await expect(readFile(path.join(repo, "docs", "design.md"), "utf8")).rejects.toThrow();
    expect(await readFile(outsideDesign, "utf8")).toBe("# Outside\n");
  });

  test("keeps .openfactory contracts and tracked product, drops leaked app files", async () => {
    const repo = await gitRepo();
    await mkdir(path.join(repo, ".openfactory"), { recursive: true });
    await writeFile(path.join(repo, ".openfactory", "intent-contract.v1.json"), '{"ok":true}\n');
    await writeFile(path.join(repo, "server.py"), "print('leaked')\n");
    await mkdir(path.join(repo, "src"), { recursive: true });
    await writeFile(path.join(repo, "src", "server.js"), "export {}\n");
    await writeFile(path.join(repo, "package.json"), "{}\n");
    await mkdir(path.join(repo, "node_modules", "fastify"), { recursive: true });
    await writeFile(path.join(repo, "node_modules", "fastify", "index.js"), "1\n");

    await revertUnauthorizedRepoWrites(repo);

    expect(await readFile(path.join(repo, ".openfactory", "intent-contract.v1.json"), "utf8")).toBe(
      '{"ok":true}\n',
    );
    expect(await readFile(path.join(repo, "server.py"), "utf8")).toBe("print('ok')\n");
    await expect(readFile(path.join(repo, "src", "server.js"))).rejects.toThrow();
    await expect(readFile(path.join(repo, "package.json"))).rejects.toThrow();
    await expect(
      readFile(path.join(repo, "node_modules", "fastify", "index.js")),
    ).rejects.toThrow();
  });

  test("staged .openfactory contracts survive checkout of HEAD diffs", async () => {
    const repo = await gitRepo();
    await mkdir(path.join(repo, ".openfactory"), { recursive: true });
    await writeFile(
      path.join(repo, ".openfactory", "architecture-contract.v1.json"),
      '{"revision":1}\n',
    );
    await execFileAsync("git", ["add", ".openfactory/architecture-contract.v1.json"], {
      cwd: repo,
    });
    await writeFile(path.join(repo, "server.py"), "print('leaked')\n");

    await revertUnauthorizedRepoWrites(repo);

    expect(
      await readFile(path.join(repo, ".openfactory", "architecture-contract.v1.json"), "utf8"),
    ).toBe('{"revision":1}\n');
    expect(await readFile(path.join(repo, "server.py"), "utf8")).toBe("print('ok')\n");
  });

  test("empty HEAD still keeps .openfactory contracts", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-revert-empty-"));
    directories.push(cwd);
    await execFileAsync("git", ["init"], { cwd });
    await execFileAsync("git", ["config", "user.email", "factory@test.local"], { cwd });
    await execFileAsync("git", ["config", "user.name", "Factory Test"], { cwd });
    await execFileAsync("git", ["commit", "--allow-empty", "-m", "init"], { cwd });
    await mkdir(path.join(cwd, ".openfactory"), { recursive: true });
    await writeFile(path.join(cwd, ".openfactory", "intent-contract.v1.json"), '{"ok":true}\n');
    await writeFile(path.join(cwd, "server.mjs"), "export {}\n");
    await revertUnauthorizedRepoWrites(cwd);
    expect(await readFile(path.join(cwd, ".openfactory", "intent-contract.v1.json"), "utf8")).toBe(
      '{"ok":true}\n',
    );
    await expect(readFile(path.join(cwd, "server.mjs"))).rejects.toThrow();
  });

  test("keeps owned wiki pages, visible docs, and tracked product, drops leaked app files", async () => {
    const repo = await gitRepo();
    await mkdir(path.join(repo, "openwiki"), { recursive: true });
    await writeFile(
      path.join(repo, "openwiki", "requirements.md"),
      "# Requirements\nFans save a clip.\n",
    );
    await writeFile(
      path.join(repo, "openwiki", "test-cases.md"),
      "# Test cases\n## save-clip\n- Given a fan\n- When they save\n- Then it is in their list\n",
    );
    await mkdir(path.join(repo, "docs"), { recursive: true });
    await writeFile(path.join(repo, "docs", "brief.md"), "# Brief\nVisible brief.\n");
    await writeFile(path.join(repo, "server.py"), "print('leaked')\n");
    await writeFile(path.join(repo, "package.json"), "{}\n");

    await revertUnauthorizedRepoWrites(repo);

    expect(await readFile(path.join(repo, "openwiki", "requirements.md"), "utf8")).toContain(
      "Fans save a clip",
    );
    expect(await readFile(path.join(repo, "openwiki", "test-cases.md"), "utf8")).toContain(
      "## save-clip",
    );
    expect(await readFile(path.join(repo, "docs", "brief.md"), "utf8")).toContain("Visible brief");
    expect(await readFile(path.join(repo, "server.py"), "utf8")).toBe("print('ok')\n");
    await expect(readFile(path.join(repo, "package.json"))).rejects.toThrow();
  });
});
