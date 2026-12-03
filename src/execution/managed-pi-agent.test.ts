import { expect, test, vi } from "vitest";
import type { ManagedPiJournal, StationRunRequest } from "../ports.shared";
import type { AgentHost, FactorySessionGoal } from "./agent-host.shared";
import { createManagedPiAgent, ManagedPiUncertainError } from "./managed-pi-agent.server";

test.each([
  [
    "Factory-managed Pi goal context cannot safely load required MCP extensions yet. secret-token",
    "The required Pi MCP tools are not supported in Factory-managed goals. Choose a different provider for a new Factory. Manual recovery is required for this attempt before continuing.",
  ],
  [
    "unexpected secret-token",
    "The Pi host creation outcome could not be confirmed. Manual recovery is required.",
  ],
])(
  "Pi creation failure remains uncertain and safely explains known errors",
  async (detail, expected) => {
    const reserve = vi.fn().mockResolvedValue({});
    const create = vi.fn().mockRejectedValue(new Error(detail));
    const goal: FactorySessionGoal & { scope: "station" } = {
      version: 1,
      scope: "station",
      goalId: "goal-1",
      generation: 1,
      objective: "Review",
      objectiveDigest: "digest",
      factoryId: "factory-1",
      stationId: "station-1",
    };
    const request: StationRunRequest = {
      stationId: "station-1",
      factoryId: "factory-1",
      targetTaskGeneration: 1,
      authority: "read",
      skillId: "review",
      provider: "pi/model",
      prompt: "Review",
      outputSchema: {},
    };
    let failure: unknown;
    try {
      await createManagedPiAgent({
        host: { create } as unknown as AgentHost,
        journal: { reserve } as unknown as ManagedPiJournal,
        create: {
          provider: "pi/model",
          cwd: "/tmp",
          labels: {},
          openkalsTools: "none",
          autoArchive: false,
        },
        goal,
        request,
        signal: new AbortController().signal,
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(ManagedPiUncertainError);
    expect((failure as Error).message).toBe(expected);
    expect((failure as Error).message).not.toContain("secret-token");
    expect(reserve).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledOnce();
  },
);

test.each([
  ["reservation", "The Pi attempt reservation could not be confirmed."],
  ["goal_inspection", "The created Pi goal acknowledgement could not be inspected."],
  ["checkpoint", "The Pi goal acknowledgement could not be saved by the Factory."],
] as const)("Pi %s failure reports only its sanitized uncertain stage", async (stage, expected) => {
  const secret = "private-prompt-and-token";
  const goal: FactorySessionGoal & { scope: "station" } = {
    version: 1,
    scope: "station",
    goalId: "goal-1",
    generation: 1,
    objective: secret,
    objectiveDigest: "digest",
    factoryId: "factory-1",
    stationId: "station-1",
  };
  const request: StationRunRequest = {
    stationId: "station-1",
    factoryId: "factory-1",
    targetTaskGeneration: 1,
    authority: "read",
    skillId: "review",
    provider: "pi/model",
    prompt: secret,
    outputSchema: {},
  };
  const ack = {
    version: 1 as const,
    goalId: "goal-1",
    generation: 1,
    objectiveDigest: "digest",
    sessionId: "session-1",
    status: "active" as const,
    revision: 0,
    visibility: "branch-visible" as const,
  };
  const reserve = vi.fn().mockResolvedValue({});
  const getGoal = vi.fn().mockResolvedValue(ack);
  const create = vi.fn().mockResolvedValue({ id: "agent-1", managedPi: { getGoal } });
  const created = vi.fn().mockResolvedValue({ goalRevision: 0 });
  const failure = new Error(secret);
  if (stage === "reservation") reserve.mockRejectedValue(failure);
  if (stage === "goal_inspection") getGoal.mockRejectedValue(failure);
  if (stage === "checkpoint") created.mockRejectedValue(failure);

  let caught: unknown;
  try {
    await createManagedPiAgent({
      host: { create } as unknown as AgentHost,
      journal: { reserve, created } as unknown as ManagedPiJournal,
      create: {
        provider: "pi/model",
        cwd: "/tmp",
        labels: {},
        openkalsTools: "none",
        autoArchive: false,
      },
      goal,
      request,
      signal: new AbortController().signal,
    });
  } catch (error) {
    caught = error;
  }
  expect(caught).toMatchObject({
    name: "ManagedPiUncertainError",
    message: `${expected} Manual recovery is required.`,
  });
  expect((caught as Error).message).not.toContain(secret);
});
