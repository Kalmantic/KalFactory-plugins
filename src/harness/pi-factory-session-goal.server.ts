import { createHash } from "node:crypto";
import type { FactorySessionGoal } from "../execution/agent-host.shared";

const MAX_OBJECTIVE_LENGTH = 262_144;

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function objectiveOrThrow(value: string): string {
  if (!value.trim() || value.length > MAX_OBJECTIVE_LENGTH) {
    throw new Error("The Factory goal is empty or too long for a Pi session goal.");
  }
  return value;
}

function assertIdentity(value: string, name: string): void {
  if (!value.trim() || value.length > 256) {
    throw new Error(`Invalid Factory ${name} for a Pi session goal.`);
  }
}

function assertGeneration(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error("Invalid Factory generation for a Pi session goal.");
  }
}

/** Stable identity comes from the Factory checkpoint, never from model prose. */
export function piStationSessionGoal(input: {
  factoryId: string;
  stationId: string;
  generation: number;
  goal: string;
  instructions?: string;
}): FactorySessionGoal {
  assertIdentity(input.factoryId, "id");
  assertIdentity(input.stationId, "station id");
  assertGeneration(input.generation);
  if (!input.goal.trim()) throw new Error("A Factory goal is required for a Pi station.");
  const objective = objectiveOrThrow(
    [
      `Factory goal:\n${input.goal}`,
      input.instructions?.trim() && `Station goal:\n${input.instructions}`,
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
  return {
    version: 1,
    scope: "station",
    goalId: `factory-${digest(JSON.stringify(["station", input.factoryId, input.stationId, input.generation]))}`,
    factoryId: input.factoryId,
    stationId: input.stationId,
    generation: input.generation,
    objective,
    objectiveDigest: digest(objective),
  };
}

export function piIntakeSessionGoal(input: {
  intakeId: string;
  generation: number;
  goal?: string;
}): FactorySessionGoal {
  assertIdentity(input.intakeId, "intake id");
  assertGeneration(input.generation);
  const objective = objectiveOrThrow(
    input.goal?.trim()
      ? input.goal
      : "Help the user prepare a reviewed Factory brief for this project.",
  );
  return {
    version: 1,
    scope: "intake",
    goalId: `factory-${digest(JSON.stringify(["intake", input.intakeId, input.generation]))}`,
    intakeId: input.intakeId,
    generation: input.generation,
    objective,
    objectiveDigest: digest(objective),
  };
}
