import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, test, vi } from "vitest";
import { softwarePrPreset } from "./assemblies/presets.shared";
import type { AgentHost } from "./execution/agent-host.shared";
import { createFactoryService } from "./factory-service.server";
import { startDispatch } from "./factory-dispatch.server";
import { bundledPackRoot, loadPackFromDir } from "./packs/pack-io.server";
import { resolveGitCommonDir } from "./recovery/git-common-dir.server";

const exec = promisify(execFile);

test("restoring an unowned review stops before agents or tracked, staged and untracked files change", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-unowned-review-"));
  let service: ReturnType<typeof createFactoryService> | undefined;
  try {
    await exec("git", ["init"], { cwd });
    await writeFile(path.join(cwd, "tracked.txt"), "committed\n");
    await exec("git", ["add", "tracked.txt"], { cwd });
    await exec(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "base"],
      { cwd },
    );
    await writeFile(path.join(cwd, "tracked.txt"), "staged\n");
    await exec("git", ["add", "tracked.txt"], { cwd });
    await writeFile(path.join(cwd, "tracked.txt"), "unstaged\n");
    await writeFile(path.join(cwd, "untracked.txt"), "user data\n");
    const index = (await exec("git", ["write-tree"], { cwd })).stdout.trim();
    const head = (await exec("git", ["rev-parse", "HEAD"], { cwd })).stdout.trim();
    const common = await resolveGitCommonDir(cwd);
    const pack = await loadPackFromDir(bundledPackRoot("pull-request.v1"));
    const assembly = softwarePrPreset({
      packDigest: pack.digest,
      defaultMakerProvider: "codex/gpt-5.4",
      documentationProvider: "codex/gpt-5.4",
      providerPool: ["codex/gpt-5.4", "claude/opus"],
      resolvedProviderClasses: { codex: "openai-codex", claude: "anthropic-claude" },
      governorModeId: "read",
      makerModeId: "write",
      checkerModeId: "verify",
    });
    service = createFactoryService({ cwd, gitCommonDir: common, holderId: "unowned-review-test" });
    const started = await service.start({
      cwd,
      goal: "Review existing work",
      packId: "pull-request.v1",
      assembly,
      bindings: [
        { provider: "codex/gpt-5.4", independenceClass: "openai-codex", healthy: true },
        { provider: "claude/opus", independenceClass: "anthropic-claude", healthy: true },
      ],
    });
    await service.updateStatus(started.factoryId, "running", "fixture_running");
    const create = vi.fn(async () => {
      throw new Error("No agent should start");
    });
    const host = { create, list: vi.fn(), ref: vi.fn() } as unknown as AgentHost;
    const result = await startDispatch({
      service,
      factoryId: started.factoryId,
      cwd,
      host,
      pack,
      restore: true,
      skipLiveModes: true,
    });
    expect(result).toMatchObject({
      overlay: { error: expect.stringContaining("cannot verify an isolated workspace") },
    });
    expect((await service.snapshot(started.factoryId)).status).toBe("needs_attention");
    expect(create).not.toHaveBeenCalled();
    expect(await readFile(path.join(cwd, "tracked.txt"), "utf8")).toBe("unstaged\n");
    expect(await readFile(path.join(cwd, "untracked.txt"), "utf8")).toBe("user data\n");
    expect((await exec("git", ["write-tree"], { cwd })).stdout.trim()).toBe(index);
    expect((await exec("git", ["rev-parse", "HEAD"], { cwd })).stdout.trim()).toBe(head);
    await expect(
      readFile(path.join(common, "openkals", "quarantine", "working-tree")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    if (service) await service.shutdown();
    await rm(cwd, { recursive: true, force: true });
  }
});
