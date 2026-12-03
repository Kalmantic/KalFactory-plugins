import { describe, expect, test } from "vitest";
import { automaticProviderSwitchCommandId } from "../harness/automatic-provider-switch.shared";
import type { FactoryRunReport } from "./run-report.shared";
import {
  FactoryRecoveryEvidenceSchema,
  projectFactoryRecoveryEvidence,
  type RecoveryCheckpoint,
} from "./factory-recovery.shared";

const commandId = automaticProviderSwitchCommandId({
  stationId: "station_implementation",
  generation: 2,
  fromProvider: "claude/opus",
  toProvider: "codex/gpt-5.5",
});

function checkpoint(): RecoveryCheckpoint {
  return {
    factoryId: "factory_recovery",
    revision: 5,
    commandIds: [commandId],
    providerSwitchReceipts: [{ commandId, requestDigest: "a".repeat(64), resultingRevision: 4 }],
    tasks: [
      {
        id: "station_implementation",
        role: "implementation",
        skillId: "software-application.implementation",
        provider: "codex/gpt-5.5",
        generation: 2,
        status: "failed",
      },
    ],
  };
}

const decision = {
  id: "review_exhausted",
  question: "Review the retained rejection?",
  whyNow: "The repair budget is exhausted.",
  options: [{ id: "new_run", label: "Repair", tradeoff: "A linked reviewed run" }],
  recommendation: "new_run",
  allowsFreeText: true as const,
};

function report(catches: FactoryRunReport["catches"]): FactoryRunReport {
  return {
    chains: [],
    catches,
    catchCount: catches.length,
    verified: [],
    pending: [],
    humanCounterfactual: "Not measured",
    visual: [],
    runSteps: [],
    deploySteps: [],
  };
}

describe("recorded harness recovery evidence", () => {
  test("a provider switch is recorded, not automatically resolved", () => {
    const evidence = projectFactoryRecoveryEvidence({
      factoryId: "factory_recovery",
      checkpoint: checkpoint(),
    });
    expect(evidence[0]).toMatchObject({
      stationId: "station_implementation",
      kind: "provider_switch",
      state: "recorded",
    });
    expect(evidence[0]?.detail).toContain("Completion on this provider is not yet confirmed");
    expect(evidence[1]?.title).toContain("configured skill");
    expect(evidence[1]?.detail).toContain("not a newly installed recovery skill");
    expect(FactoryRecoveryEvidenceSchema.safeParse(evidence).success).toBe(true);
  });

  test("completion on the replacement provider is a bounded observed outcome", () => {
    const saved = checkpoint();
    saved.tasks = saved.tasks.map((task) => ({
      ...task,
      generation: 3,
      status: "completed",
      resolvedBinding: {
        provider: "codex/gpt-5.5",
        independenceClass: "openai-codex",
        generation: 1,
        agentId: "replacement-agent",
      },
    }));
    const evidence = projectFactoryRecoveryEvidence({
      factoryId: "factory_recovery",
      checkpoint: saved,
    });
    expect(evidence[0]?.state).toBe("resolved");
    expect(evidence[0]?.detail).toContain("does not verify the whole product");
    saved.tasks = saved.tasks.map((task) => ({ ...task, resolvedBinding: undefined }));
    expect(
      projectFactoryRecoveryEvidence({ factoryId: "factory_recovery", checkpoint: saved })[0]
        ?.state,
    ).toBe("recorded");
  });

  test("unrelated checkpoints, unacknowledged commands and future receipts are not projected", () => {
    for (const patch of [
      { factoryId: "factory_other" },
      { commandIds: [] },
      { revision: 3 },
      { providerSwitchReceipts: [{ commandId, requestDigest: "invalid", resultingRevision: 4 }] },
    ]) {
      const evidence = projectFactoryRecoveryEvidence({
        factoryId: "factory_recovery",
        checkpoint: { ...checkpoint(), ...patch },
      });
      expect(evidence.some((item) => item.kind === "provider_switch")).toBe(false);
    }
  });

  test("replayed receipts are deduplicated and earlier generations cannot claim completion", () => {
    const saved = checkpoint();
    saved.providerSwitchReceipts = [
      ...(saved.providerSwitchReceipts ?? []),
      ...(saved.providerSwitchReceipts ?? []),
    ];
    const evidence = projectFactoryRecoveryEvidence({
      factoryId: saved.factoryId,
      checkpoint: saved,
    });
    expect(evidence.filter((item) => item.kind === "provider_switch")).toHaveLength(1);
    saved.tasks = saved.tasks.map((task) => ({ ...task, generation: 1 }));
    expect(
      projectFactoryRecoveryEvidence({ factoryId: saved.factoryId, checkpoint: saved }).some(
        (item) => item.kind === "provider_switch",
      ),
    ).toBe(false);
  });

  test("user decisions stay waiting; approval and stopped restart are not recovery claims", () => {
    const project = (id: string) =>
      projectFactoryRecoveryEvidence({
        factoryId: "factory_recovery",
        checkpoint: null,
        pendingDecision: { ...decision, id },
      });
    expect(project("review_exhausted")[0]).toMatchObject({ kind: "user_input", state: "waiting" });
    expect(project("accept_plan")).toEqual([]);
    expect(project("archived_restart")).toEqual([]);
  });

  test("review evidence is latest-first and never invents a successful repair", () => {
    const catches: FactoryRunReport["catches"] = Array.from({ length: 12 }, (_, index) => ({
      gate: "Product check",
      checkerName: "Reviewer Noor",
      checkerProvider: "Codex",
      makerName: "Creator Kai",
      makerProvider: "Claude",
      summary: `Finding ${index}: ${"long ".repeat(100)}`,
      outcome: index === 11 ? "exhausted" : "bounce",
    }));
    const evidence = projectFactoryRecoveryEvidence({
      factoryId: "factory_recovery",
      checkpoint: null,
      runReport: report(catches),
      pendingDecision: decision,
    });
    expect(evidence).toHaveLength(8);
    expect(evidence[1]?.title).toBe("Repair limit reached");
    expect(evidence[1]?.detail).toContain("Finding 11");
    expect(evidence.slice(1).every((item) => item.state === "recorded")).toBe(true);
    expect(FactoryRecoveryEvidenceSchema.safeParse(evidence).success).toBe(true);
  });
});
