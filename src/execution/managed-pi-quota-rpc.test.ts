import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "vitest";
import {
  AgentRecoveryOwnerRequestSchema,
  AgentRecoveryOwnerReplySchema,
  type AgentRecoveryOwnerRequest,
} from "@openkals/plugin/server";
import { softwareApplicationPreset } from "../assemblies/presets.shared";
import {
  createNativeWorkflowEngine,
  createEngineContext,
  detachNativeEngineRun,
  type NativeCheckpoint,
} from "../engine/native-engine.server";
import {
  persistNativeCheckpointDurablySync,
  loadNativeCheckpoint,
} from "../engine/native-checkpoint-io.server";
import type { ManagedPiGoalState } from "../engine/managed-pi-attempt.shared";
import {
  withBindingCapabilities,
  loadProviderCapabilities,
} from "../harness/provider-capabilities.server";
import { createProviderHealthTracker } from "../harness/provider-health.server";
import { createOpenKalsStationExecutor } from "./openkals-station.server";
import { handleAgentRecoveryOwner } from "../coworkers/run-handlers.server";
import type { PluginHandlerContext } from "@openkals/plugin/server";
import type {
  AgentHost,
  HostedAgent,
  HostedAgentSnapshot,
  AgentCreateRequest,
} from "./agent-host.shared";

const sourceBinding = "pi/anthropic/model",
  targetBinding = "codex/gpt-6-luna",
  factoryId = "factory_piquotabridge";

test.each([
  "matched",
  "missing receipt",
  "wrong chat",
  "wrong model",
  "stale generation",
  "later generation",
  "prepare write failure",
  "pause write failure",
  "retirement write failure",
])("Factory Pi successor ownership: %s", async (scenario) => {
  const root = await mkdtemp(path.join(tmpdir(), "factory-pi-owner-rpc-"));
  const effects: string[] = [],
    writes: NativeCheckpoint[] = [];
  let create: AgentCreateRequest | undefined,
    goal: ManagedPiGoalState | undefined,
    sourceMessageId: string | undefined;
  let targetReady = false,
    sourcePrompts = 0,
    targetPrompts = 0;
  let snapshot: HostedAgentSnapshot | undefined;
  const agentId = "retained-conversation";
  const rpc = async (raw: AgentRecoveryOwnerRequest) =>
    AgentRecoveryOwnerReplySchema.parse(
      await handleAgentRecoveryOwner(AgentRecoveryOwnerRequestSchema.parse(raw), {
        caller: null,
      } as PluginHandlerContext),
    );
  const target: HostedAgent = {
    id: agentId,
    send: async () => {
      targetPrompts++;
      throw Error("Recovery already dispatched its target turn");
    },
    waitForFinish: async () => ({
      status: "idle",
      error: null,
      lastMessage: '{"ok":true}',
      usage: null,
    }),
    cancel: async () => {},
    archive: async () => {},
    current: () => snapshot!,
    refresh: async () => snapshot!,
    nativeCodexGoal: {
      start: async () => {
        throw Error("The coordinator already restored its goal");
      },
      complete: async (input) => {
        expect(input.objective).toBe(create?.factorySessionGoal?.objective);
        effects.push("goal-completed");
      },
    },
  };
  const host: AgentHost = {
    recoveryCoordination: "daemon",
    list: async () => (snapshot ? [snapshot] : []),
    ref: () => {
      if (!targetReady) throw Error("Target not acknowledged");
      return target;
    },
    create: async (request) => {
      if (create) throw Error("Only the original source may be created by the executor");
      create = request;
      const native = request.factorySessionGoal;
      if (!native) throw Error("Missing managed goal");
      goal = {
        version: 1,
        goalId: native.goalId,
        generation: native.generation,
        objectiveDigest: native.objectiveDigest,
        sessionId: "native-pi-session",
        status: "active",
        revision: 0,
        visibility: "branch-visible",
      };
      snapshot = {
        id: agentId,
        workspaceId: request.workspaceId,
        cwd: request.cwd,
        status: "idle",
        provider: sourceBinding,
        attentionReason: null,
        labels: request.labels,
      };
      return {
        id: agentId,
        send: async () => {
          throw Error("Pi work requires native admission");
        },
        waitForFinish: async () => {
          throw Error("Pi work requires native receipts");
        },
        cancel: async () => {
          throw Error("Generic Pi cancellation cannot authorize another model");
        },
        archive: async () => {},
        current: () => snapshot!,
        refresh: async () => snapshot!,
        managedPi: {
          getGoal: async () => goal!,
          transitionGoal: async () => {
            throw Error("Only the host recovery primitive may pause this source");
          },
          startTurn: async (input) => {
            sourcePrompts++;
            sourceMessageId = input.messageId;
            return { turnId: "failed-native-turn" };
          },
          stopTurn: async () => ({ status: "not_running" }),
          waitTurn: async (input) => ({
            status: "settled",
            receipt: {
              version: 1,
              dispatchId: input.dispatchId,
              goalId: input.goalId,
              generation: input.generation,
              turnId: "failed-native-turn",
              outcome: "failed",
              resultText: null,
              error: "Provider usage quota exceeded",
            },
          }),
        },
        recoverQuota: async (input) => {
          expect(input.expectedMessageId).toBe(sourceMessageId);
          const base = {
            operation: "inspect" as const,
            scope: "factory" as const,
            ownerId: request.labels["openkals.recovery.owner-id"]!,
            agentId,
            failureId: "trusted-quota",
            sourceModel: sourceBinding,
            sourceRequestId: sourceMessageId!,
            workspaceId: request.workspaceId!,
            cwd: request.cwd,
            systemPromptSha256: createHash("sha256")
              .update(request.systemPrompt ?? "")
              .digest("hex"),
            nativeGoalTransferV1: true as const,
          };
          const ready = await rpc(base);
          expect(ready).toMatchObject({ kind: "ready", sourcePreparationV1: true });
          if (ready.kind !== "ready") throw Error("Owner unavailable");
          const targetFrame = { ...base, revision: ready.revision, targetModel: targetBinding };
          const prepared = await rpc({
            ...targetFrame,
            operation: "prepare_source",
            recoveryRevision: "native-epoch",
          });
          if (prepared.kind !== "ready" || !prepared.sourceControl)
            throw Error("Source not prepared");
          expect((await loadNativeCheckpoint(root))?.managedPiAttempts?.[0]?.handoff?.phase).toBe(
            "prepared",
          );
          effects.push("journal-prepared");
          goal = { ...goal!, status: "paused", revision: 1 };
          expect(
            await rpc({
              ...targetFrame,
              operation: "source_paused",
              control: prepared.sourceControl,
              pausedRevision: 1,
            }),
          ).toEqual({ kind: "recorded" });
          expect((await loadNativeCheckpoint(root))?.managedPiAttempts?.[0]?.handoff?.phase).toBe(
            "paused",
          );
          effects.push("pause-acknowledged");
          snapshot = { ...snapshot!, status: "closed" };
          effects.push("source-stopped");
          expect(
            await rpc({ ...targetFrame, operation: "admit", requestId: "target-continuation" }),
          ).toMatchObject({ kind: "ready" });
          targetReady = true;
          snapshot = {
            ...snapshot!,
            status: "idle",
            provider: targetBinding,
            labels: {
              ...snapshot!.labels,
              "openkals.factory.generation": "2",
              "openkals.factory.class": "openai-codex",
            },
          };
          effects.push("target-started");
          expect(
            await rpc({
              ...base,
              operation: "settle",
              outcome: "healed",
              targetModel: targetBinding,
              message: "Continued",
              sourceRetirement: {
                sourceStopped: true,
                sourceSessionId: "native-pi-session",
                sourceGoalRevision: 1,
                agentId,
                targetBinding,
                providerGeneration: 2,
                requestId: "target-continuation",
              },
            }),
          ).toEqual({ kind: "recorded" });
          expect((await loadNativeCheckpoint(root))?.managedPiAttempts?.[0]?.phase).toBe(
            "handed_off",
          );
          effects.push("retirement-journaled");
          return {
            kind: "healed",
            agentId,
            binding: targetBinding,
            messageId: "target-continuation",
            sourceQuota: { binding: sourceBinding, scope: "model" },
          };
        },
      };
    },
  };
  const capabilities = withBindingCapabilities(loadProviderCapabilities(), {
    [sourceBinding]: "anthropic-claude",
  });
  const executor = createOpenKalsStationExecutor({
    host,
    capabilities,
    pool: [sourceBinding, targetBinding],
    health: createProviderHealthTracker({ cooldownMs: 60000 }),
    factoryId,
    workspaceId: "workspace-one",
    cwd: root,
    maxProviderAttempts: 3,
  });
  const checkpoints = new Map<string, NativeCheckpoint>();
  const engine = createNativeWorkflowEngine({
    checkpoints,
    persistManagedPiCheckpoint: (checkpoint) => {
      const phase = checkpoint.managedPiAttempts?.[0]?.handoff?.phase;
      if (
        (scenario === "prepare write failure" && phase === "prepared") ||
        (scenario === "pause write failure" && phase === "paused") ||
        (scenario === "retirement write failure" && phase === "confirmed")
      )
        throw Error("Scripted durable checkpoint write failure");
      writes.push(structuredClone(checkpoint));
      persistNativeCheckpointDurablySync(root, checkpoint);
    },
  });
  const assembly = softwareApplicationPreset({
    packDigest: `sha256:${"ab".repeat(32)}`,
    defaultMakerProvider: sourceBinding,
    documentationProvider: sourceBinding,
    providerPool: [sourceBinding, targetBinding],
    resolvedProviderClasses: { [sourceBinding]: "anthropic-claude", codex: "openai-codex" },
    governorModeId: "read",
    makerModeId: "write",
    checkerModeId: "verify",
  });
  try {
    const handle = await engine.start(
      {
        factoryId,
        assembly,
        goal: "Review the retained private fixture",
        cwd: root,
        plan: {
          revision: 1,
          resolvedAssurance: "single_path",
          stations: [
            {
              stationId: "station_research",
              role: "research",
              skillId: "research",
              provider: sourceBinding,
              independenceClass: "anthropic-claude",
              providerPin: "preferred",
              authority: "read",
              parallelizable: false,
              reviewsOutput: null,
            },
          ],
        },
      },
      createEngineContext({
        ...executor,
        run: async (...args) => {
          const result = await executor.run(...args);
          if (scenario === "matched" || scenario.includes("write failure")) return result;
          if (scenario === "missing receipt") return { ...result, resolvedBinding: undefined };
          if (!result.resolvedBinding) throw Error("Expected successor receipt");
          return {
            ...result,
            resolvedBinding: {
              ...result.resolvedBinding,
              ...(scenario === "wrong chat" ? { agentId: "another-chat" } : {}),
              ...(scenario === "wrong model" ? { provider: sourceBinding } : {}),
              ...(scenario === "stale generation" ? { generation: 1 } : {}),
              ...(scenario === "later generation" ? { generation: 3 } : {}),
            },
          };
        },
      }),
    );
    const result = await handle.done;
    const accepted = scenario === "matched" || scenario === "later generation";
    if (accepted) {
      expect(result.managedPiFailure).toBeUndefined();
      expect(handle.snapshot().tasks[0]?.status).toBe("completed");
    } else {
      expect(result.managedPiFailure).toBeTruthy();
      expect(handle.snapshot().tasks[0]?.status).not.toBe("completed");
    }
    expect(sourcePrompts).toBe(1);
    expect(targetPrompts).toBe(0);
    const successfulEffects = [
      "journal-prepared",
      "pause-acknowledged",
      "source-stopped",
      "target-started",
      "retirement-journaled",
      "goal-completed",
    ];
    const effectCount =
      scenario === "prepare write failure"
        ? 0
        : scenario === "pause write failure"
          ? 1
          : scenario === "retirement write failure"
            ? 4
            : 6;
    expect(effects).toEqual(successfulEffects.slice(0, effectCount));
    const saved = await loadNativeCheckpoint(root);
    expect(saved?.managedPiAttempts?.[0]?.phase).toBe(
      scenario.includes("write failure") ? "active" : "handed_off",
    );
    if (scenario === "prepare write failure")
      expect(saved?.managedPiAttempts?.[0]?.handoff).toBeUndefined();
    if (scenario === "pause write failure")
      expect(saved?.managedPiAttempts?.[0]?.handoff?.phase).toBe("prepared");
    if (scenario === "retirement write failure")
      expect(saved?.managedPiAttempts?.[0]?.handoff?.phase).toBe("paused");
    expect(saved?.managedPiAttempts?.[0]?.receiptDigest).toBeUndefined();
    if (accepted)
      expect(saved?.tasks[0]?.resolvedBinding).toMatchObject({
        provider: targetBinding,
        agentId,
        generation: scenario === "later generation" ? 3 : 2,
      });
    expect(writes.some((w) => w.managedPiAttempts?.[0]?.handoff?.phase === "prepared")).toBe(
      scenario !== "prepare write failure",
    );
  } finally {
    detachNativeEngineRun(engine, factoryId);
    await rm(root, { recursive: true, force: true });
  }
});
