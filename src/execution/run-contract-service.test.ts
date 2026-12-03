import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { softwareApplicationPreset } from "../assemblies/presets.shared";
import { createFactoryService } from "../factory-service.server";
import {
  loadProviderCapabilities,
  resolveProviderClasses,
} from "../harness/provider-capabilities.server";
import { bundledPackRoot, loadPackFromDir } from "../packs/pack-io.server";
import { factoryRoot } from "../recovery/git-common-dir.server";
import { loadFactory } from "../recovery/local-fs.server";
import { readFactoryRunContract } from "./run-contract.server";
import { factoryRunContractDigest } from "./run-contract.shared";

const execFileAsync = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function gitRepo(): Promise<{ cwd: string; gitCommonDir: string }> {
  const cwd = await mkdtemp(path.join(tmpdir(), "factory-contract-service-"));
  directories.push(cwd);
  await execFileAsync("git", ["init"], { cwd });
  return { cwd, gitCommonDir: path.join(cwd, ".git") };
}

const BINDINGS = [
  { provider: "claude/opus" as const, independenceClass: "anthropic-claude", healthy: true },
  { provider: "codex/gpt-5.4" as const, independenceClass: "openai-codex", healthy: true },
];

async function validAssembly() {
  const pack = await loadPackFromDir(bundledPackRoot("software-application.v1"));
  return softwareApplicationPreset({
    packDigest: pack.digest,
    defaultMakerProvider: "codex/gpt-5.4",
    documentationProvider: "codex/gpt-5.4",
    providerPool: ["codex/gpt-5.4", "claude/opus"],
    resolvedProviderClasses: resolveProviderClasses(loadProviderCapabilities()),
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
}

describe("Factory run contract service", () => {
  test("seals one contract at approval and replays its receipt after a restart", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const service = createFactoryService({ gitCommonDir, holderId: "process-a", cwd });
    const started = await service.start({
      goal: "Build an app that starts without crashing",
      cwd,
      packId: "software-application.v1",
      assembly: await validAssembly(),
      bindings: BINDINGS,
    });

    await service.command(started.factoryId, {
      id: "cmd_accept",
      expectedRevision: started.revision,
      kind: "accept_plan",
    });

    const root = factoryRoot(gitCommonDir, started.factoryId);
    const loaded = await loadFactory(gitCommonDir, started.factoryId);
    const receipt = loaded.snapshot?.runContract;
    expect(receipt).toMatchObject({
      contractId: expect.stringMatching(/^run_[a-f0-9]{64}$/),
      digest: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    const acceptance = loaded.events.find((event) => event.kind === "command_accepted");
    expect(
      (acceptance?.payload as { runContract?: { contractId?: string } })?.runContract,
    ).toMatchObject({ contractId: receipt?.contractId });
    const sealed = await readFactoryRunContract(root);
    if (!sealed) throw new Error("Expected a sealed run contract.");
    expect(sealed.contractId).toBe(receipt?.contractId);
    expect(factoryRunContractDigest(sealed)).toBe(receipt?.digest);
    expect(sealed.stations.length).toBeGreaterThan(0);
    for (const station of sealed.stations) {
      expect(station.authorHost).toBe(station.provider.split("/")[0]);
      expect(station.requestId).toContain(station.stationId);
    }
    expect(
      JSON.parse(await readFile(path.join(root, "run-contract.v1.json"), "utf8")),
    ).toMatchObject({
      factoryId: started.factoryId,
    });

    const reloaded = createFactoryService({ gitCommonDir, holderId: "process-b", cwd });
    const restored = await reloaded.snapshot(started.factoryId);
    expect(restored.factoryId).toBe(started.factoryId);
    const afterRestart = await loadFactory(gitCommonDir, started.factoryId);
    expect(afterRestart.snapshot?.runContract).toEqual(receipt);
  });

  test("a second approval keeps the first sealed contract", async () => {
    const { cwd, gitCommonDir } = await gitRepo();
    const service = createFactoryService({ gitCommonDir, holderId: "process-a", cwd });
    const started = await service.start({
      goal: "Build an app that starts without crashing",
      cwd,
      packId: "software-application.v1",
      assembly: await validAssembly(),
      bindings: BINDINGS,
    });
    const accepted = await service.command(started.factoryId, {
      id: "cmd_accept",
      expectedRevision: started.revision,
      kind: "accept_plan",
    });
    const root = factoryRoot(gitCommonDir, started.factoryId);
    const sealed = await readFactoryRunContract(root);

    await service.command(started.factoryId, {
      id: "cmd_accept_again",
      expectedRevision: accepted.revision,
      kind: "accept_plan",
    });

    expect(await readFactoryRunContract(root)).toEqual(sealed);
  });
});
