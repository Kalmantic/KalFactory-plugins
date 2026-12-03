import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { softwareApplicationPreset } from "../assemblies/presets.shared";
import {
  loadNativeCheckpoint,
  persistNativeCheckpointSync,
  persistNativeCheckpointDurablySync,
  inspectNativeCheckpoint,
  ENGINE_CHECKPOINT_FILE,
} from "./native-checkpoint-io.server";
import type { NativeCheckpoint } from "./native-engine.server";
import { reserveManagedPiAttempt } from "./managed-pi-attempt.shared";
import { createFactoryRunContract } from "../execution/run-contract.shared";

describe("native.v1 disk checkpoints", () => {
  test("round-trips a checkpoint across a new process-looking load", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "factory-checkpoint-"));
    const checkpoint: NativeCheckpoint = {
      factoryId: "factory_check01",
      epoch: 2,
      revision: 4,
      assembly: softwareApplicationPreset({
        packDigest: `sha256:${"ab".repeat(32)}`,
        defaultMakerProvider: "codex/gpt-5.4",
        documentationProvider: "codex/gpt-5.4",
        providerPool: ["codex/gpt-5.4"],
        resolvedProviderClasses: { codex: "openai-codex" },
        governorModeId: "read",
        makerModeId: "write",
        checkerModeId: "verify",
      }),
      plan: {
        revision: 1,
        resolvedAssurance: "single_path",
        stations: [
          {
            stationId: "station_discovery",
            role: "discovery",
            skillId: "product-discovery",
            provider: "codex/gpt-5.4",
            independenceClass: "openai-codex",
            providerPin: "preferred",
            authority: "read",
            parallelizable: false,
            reviewsOutput: null,
          },
        ],
      },
      goal: "Build an app",
      cwd: root,
      tasks: [
        {
          id: "station_discovery",
          role: "discovery",
          skillId: "product-discovery",
          provider: "codex/gpt-5.4",
          authority: "read",
          parallelizable: false,
          dependsOn: [],
          status: "started",
          generation: 1,
          attempts: 1,
        },
      ],
      commandIds: [],
      engineFacts: ["accepted", "queued", "started", "checkpointed"],
    };
    persistNativeCheckpointSync(root, checkpoint);
    const loaded = await loadNativeCheckpoint(root);
    expect(loaded?.factoryId).toBe("factory_check01");
    expect(loaded?.tasks[0]?.status).toBe("started");
    expect(loaded?.cwd).toBe(root);
    expect(loaded?.assembly.limits.maxConcurrentWriters).toBe(
      checkpoint.assembly.limits.maxConcurrentWriters,
    );
    const attempt = reserveManagedPiAttempt({
      version: 1,
      factoryId: checkpoint.factoryId,
      stationId: "station_discovery",
      engineGeneration: 1,
      providerGeneration: 2,
      provider: "pi/model",
      authority: "read",
      attemptId: "attempt-1",
      goalId: "goal-1",
      objectiveDigest: "a".repeat(64),
    });
    persistNativeCheckpointDurablySync(root, { ...checkpoint, managedPiAttempts: [attempt] });
    expect((await loadNativeCheckpoint(root))?.managedPiAttempts).toEqual([attempt]);
    expect((await inspectNativeCheckpoint(root)).kind).toBe("valid");
    await rm(path.join(root, ENGINE_CHECKPOINT_FILE));
    expect((await inspectNativeCheckpoint(root)).kind).toBe("managed_checkpoint_missing");
    persistNativeCheckpointSync(root, checkpoint);
    expect((await inspectNativeCheckpoint(root)).kind).toBe("invalid");
    await mkdir(path.join(root, "keep"), { recursive: true });
    await writeFile(path.join(root, "keep", "ok"), "1\n");
    expect(await readFile(path.join(root, "keep", "ok"), "utf8")).toBe("1\n");
  });

  test("round-trips the sealed run contract through the disk checkpoint", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "factory-checkpoint-contract-"));
    const runContract = createFactoryRunContract({
      factoryId: "factory_check04",
      revision: 1,
      requestId: "run-factory_check04-r1",
      briefDigest: "c".repeat(64),
      goal: "Build an app",
      stations: [
        {
          stationId: "station_discovery",
          role: "discovery",
          sourceRole: "discovery",
          skillId: "product-discovery",
          provider: "codex/gpt-5.4",
          independenceClass: "openai-codex",
          providerPin: "preferred",
          authority: "read",
          parallelizable: false,
          reviewsOutput: null,
        },
      ],
    });
    const checkpoint: NativeCheckpoint = {
      factoryId: "factory_check04",
      epoch: 1,
      revision: 1,
      assembly: softwareApplicationPreset({
        packDigest: `sha256:${"ab".repeat(32)}`,
        defaultMakerProvider: "codex/gpt-5.4",
        documentationProvider: "codex/gpt-5.4",
        providerPool: ["codex/gpt-5.4"],
        resolvedProviderClasses: { codex: "openai-codex" },
        governorModeId: "read",
        makerModeId: "write",
        checkerModeId: "verify",
      }),
      plan: {
        revision: 1,
        resolvedAssurance: "single_path",
        stations: [
          {
            stationId: "station_discovery",
            role: "discovery",
            skillId: "product-discovery",
            provider: "codex/gpt-5.4",
            independenceClass: "openai-codex",
            providerPin: "preferred",
            authority: "read",
            parallelizable: false,
            reviewsOutput: null,
          },
        ],
      },
      goal: "Build an app",
      cwd: root,
      runContract,
      tasks: [
        {
          id: "station_discovery",
          role: "discovery",
          skillId: "product-discovery",
          provider: "codex/gpt-5.4",
          authority: "read",
          parallelizable: false,
          dependsOn: [],
          status: "started",
          generation: 1,
          attempts: 1,
        },
      ],
      commandIds: [],
      engineFacts: ["started"],
    };
    persistNativeCheckpointSync(root, checkpoint);
    const loaded = await loadNativeCheckpoint(root);
    expect(loaded?.runContract?.contractId).toBe(runContract.contractId);
    expect(loaded?.runContract?.stations[0]?.authorHost).toBe("codex");
  });

  test("inspect treats truncated, extra-field, and leftover bytes as invalid without rewriting the file", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "factory-checkpoint-inspect-"));
    const checkpoint: NativeCheckpoint = {
      factoryId: "factory_check02",
      epoch: 1,
      revision: 1,
      assembly: softwareApplicationPreset({
        packDigest: `sha256:${"ab".repeat(32)}`,
        defaultMakerProvider: "codex/gpt-5.4",
        documentationProvider: "codex/gpt-5.4",
        providerPool: ["codex/gpt-5.4"],
        resolvedProviderClasses: { codex: "openai-codex" },
        governorModeId: "read",
        makerModeId: "write",
        checkerModeId: "verify",
      }),
      plan: {
        revision: 1,
        resolvedAssurance: "single_path",
        stations: [
          {
            stationId: "station_discovery",
            role: "discovery",
            skillId: "product-discovery",
            provider: "codex/gpt-5.4",
            independenceClass: "openai-codex",
            providerPin: "preferred",
            authority: "read",
            parallelizable: false,
            reviewsOutput: null,
          },
        ],
      },
      goal: "Build an app",
      cwd: root,
      tasks: [
        {
          id: "station_discovery",
          role: "discovery",
          skillId: "product-discovery",
          provider: "codex/gpt-5.4",
          authority: "read",
          parallelizable: false,
          dependsOn: [],
          status: "started",
          generation: 1,
          attempts: 1,
        },
      ],
      commandIds: [],
      engineFacts: ["started"],
    };
    persistNativeCheckpointSync(root, checkpoint);
    const target = path.join(root, ENGINE_CHECKPOINT_FILE);
    const valid = await readFile(target, "utf8");
    const extras = [
      valid.slice(0, 20),
      "{broken",
      `${valid.trim().slice(0, -1)},"invented":true}\n`,
      `${valid.trim()}\nleftover bytes\n`,
    ];
    for (const bytes of extras) {
      await writeFile(target, bytes);
      await expect(inspectNativeCheckpoint(root)).resolves.toEqual({ kind: "invalid" });
      expect(await readFile(target, "utf8")).toBe(bytes);
    }
  });

  test("keeps a future schema version as incompatible, not absent or invalid", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "factory-checkpoint-incompatible-"));
    const checkpoint: NativeCheckpoint = {
      factoryId: "factory_check03",
      epoch: 1,
      revision: 1,
      assembly: softwareApplicationPreset({
        packDigest: `sha256:${"ab".repeat(32)}`,
        defaultMakerProvider: "codex/gpt-5.4",
        documentationProvider: "codex/gpt-5.4",
        providerPool: ["codex/gpt-5.4"],
        resolvedProviderClasses: { codex: "openai-codex" },
        governorModeId: "read",
        makerModeId: "write",
        checkerModeId: "verify",
      }),
      plan: {
        revision: 1,
        resolvedAssurance: "single_path",
        stations: [
          {
            stationId: "station_discovery",
            role: "discovery",
            skillId: "product-discovery",
            provider: "codex/gpt-5.4",
            independenceClass: "openai-codex",
            providerPin: "preferred",
            authority: "read",
            parallelizable: false,
            reviewsOutput: null,
          },
        ],
      },
      goal: "Build an app",
      cwd: root,
      tasks: [
        {
          id: "station_discovery",
          role: "discovery",
          skillId: "product-discovery",
          provider: "codex/gpt-5.4",
          authority: "read",
          parallelizable: false,
          dependsOn: [],
          status: "started",
          generation: 1,
          attempts: 1,
        },
      ],
      commandIds: [],
      engineFacts: ["started"],
    };
    persistNativeCheckpointSync(root, checkpoint);
    const target = path.join(root, ENGINE_CHECKPOINT_FILE);
    const parsed = JSON.parse(await readFile(target, "utf8")) as Record<string, unknown>;
    const bytes = `${JSON.stringify({ schemaVersion: 2, ...parsed })}\n`;
    await writeFile(target, bytes);
    await expect(inspectNativeCheckpoint(root)).resolves.toEqual({ kind: "incompatible" });
    expect(await readFile(target, "utf8")).toBe(bytes);
    expect(await loadNativeCheckpoint(root)).toBeNull();
  });
});
