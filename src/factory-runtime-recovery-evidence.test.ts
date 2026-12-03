import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";
import { createFactoryRuntime, type FactoryRuntime } from "./factory-runtime.server";
import { persistNativeCheckpointSync } from "./engine/native-checkpoint-io.server";
import { automaticProviderSwitchCommandId } from "./harness/automatic-provider-switch.shared";
import { stationFailedDecision } from "./governor/decisions.shared";
import { writeFloorOverlay } from "./projections/floor-overlay-io.server";
import { FactorySnapshotSchema } from "./projections/factory-snapshot.shared";
import { factoryRoot, resolveGitCommonDir } from "./recovery/git-common-dir.server";
import { loadFactory } from "./recovery/local-fs.server";

const execFileAsync = promisify(execFile);
const roots: string[] = [];
const runtimes: FactoryRuntime[] = [];

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("Factory recovery evidence snapshot boundary", () => {
  test.each(["pull-request.v1", "software-application.v1"])(
    "%s projects saved harness evidence without starting agents",
    async (packId) => {
      const cwd = await mkdtemp(path.join(tmpdir(), "factory-recovery-evidence-"));
      roots.push(cwd);
      await execFileAsync("git", ["init"], { cwd });
      await writeFile(path.join(cwd, "README.md"), "Recovery fixture\n");
      await execFileAsync("git", ["add", "README.md"], { cwd });
      await execFileAsync(
        "git",
        ["-c", "user.name=Factory", "-c", "user.email=factory@test", "commit", "-m", "base"],
        { cwd },
      );
      const runtime = createFactoryRuntime({
        skipLiveModes: true,
        bindings: [
          { provider: "claude/opus", independenceClass: "anthropic-claude", healthy: true },
          { provider: "codex/gpt-5.5", independenceClass: "openai-codex", healthy: true },
        ],
      });
      runtimes.push(runtime);
      const started = await runtime.start({ cwd, goal: "Build an accessible tea timer", packId });
      const gitCommonDir = await resolveGitCommonDir(cwd);
      const saved = await loadFactory(gitCommonDir, started.factoryId);
      if (!saved.snapshot?.plan) throw new Error("Fixture did not retain a plan");
      const ledger = saved.snapshot;
      const plan = ledger.plan;
      if (!plan) throw new Error("Fixture did not retain a plan");
      const station = plan.stations[0];
      if (!station) throw new Error("Fixture did not form a station");
      const commandId = automaticProviderSwitchCommandId({
        stationId: station.stationId,
        generation: 2,
        fromProvider: "claude/opus",
        toProvider: "codex/gpt-5.5",
      });
      persistNativeCheckpointSync(factoryRoot(gitCommonDir, started.factoryId), {
        factoryId: started.factoryId,
        epoch: ledger.epoch,
        revision: 5,
        assembly: ledger.assembly,
        plan,
        goal: ledger.goal,
        cwd,
        commandIds: [commandId],
        engineFacts: [],
        providerSwitchReceipts: [
          { commandId, requestDigest: "a".repeat(64), resultingRevision: 4 },
        ],
        tasks: plan.stations.map((item) => ({
          id: item.stationId,
          role: item.role,
          name: item.name,
          skillId: item.skillId,
          provider: item.stationId === station.stationId ? "codex/gpt-5.5" : item.provider,
          authority: item.authority,
          parallelizable: item.parallelizable,
          dependsOn: item.dependsOn ?? [],
          status: item.stationId === station.stationId ? "failed" : "queued",
          generation: 2,
          attempts: 2,
        })),
      });
      await writeFloorOverlay(
        cwd,
        {
          pendingDecision: stationFailedDecision("Provider needs attention"),
          factoryId: started.factoryId,
        },
        started.factoryId,
      );
      const snapshot = await runtime.snapshot({ cwd, factoryId: started.factoryId });
      expect(FactorySnapshotSchema.safeParse(snapshot).success).toBe(true);
      expect(snapshot.engineAttached).toBe(false);
      expect(snapshot.recoveryEvidence).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "provider_switch",
            state: "recorded",
            stationId: station.stationId,
          }),
          expect.objectContaining({
            kind: "skill",
            state: "recorded",
            stationId: station.stationId,
          }),
        ]),
      );
    },
  );
});
