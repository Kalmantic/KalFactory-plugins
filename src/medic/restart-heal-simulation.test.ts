import { expect, test, vi } from "vitest";
import { simulateHeal, type HealSimulationResult } from "../test-fixtures/heal-simulation";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
vi.mock("@openkals/plugin/server", () => ({ defineRpc: <T>(contract: T): T => contract }));
const MUSE = "opencode/opencode/muse";
const HAIKU = "claude/claude-haiku-4-5";
const TEAM = { frontend: MUSE, backend: MUSE, maker: MUSE, checker: HAIKU };
const BINDINGS = [
  { provider: MUSE, independenceClass: "opencode-agent" },
  { provider: HAIKU, independenceClass: "anthropic-claude" },
];

test("Medic restores an active checkpoint, preserves completed work and required models, and finishes the run", async () => {
  const run = await simulateHeal({
    team: TEAM,
    bindings: BINDINGS,
    restart: { atStation: "backend" },
  });
  expect(
    run.restart?.beforeCheckpoint?.tasks.map((task) => ({ id: task.id, status: task.status })),
  ).toEqual([
    { id: "station_frontend", status: "completed" },
    { id: "station_backend", status: "started" },
    { id: "station_maker", status: "queued" },
    { id: "station_checker", status: "queued" },
  ]);
  expect(run.restart?.after.engineAttached).toBe(false);
  expect(run.heals).toEqual(["resume"]);
  expect(run.asks).toEqual([]);
  expect(run.status).toBe("verified");
  expect(run.turns).toEqual([
    `frontend on ${MUSE}`,
    `backend on ${MUSE}`,
    `backend on ${MUSE}`,
    `maker on ${MUSE}`,
    `checker on ${HAIKU}`,
    `checker on ${HAIKU}`,
  ]);
  expect(
    run.checkpoint?.tasks.map((task) => ({
      id: task.id,
      provider: task.provider,
      providerPin: task.providerPin,
      status: task.status,
    })),
  ).toEqual([
    { id: "station_frontend", provider: MUSE, providerPin: "required", status: "completed" },
    { id: "station_backend", provider: MUSE, providerPin: "required", status: "completed" },
    { id: "station_maker", provider: MUSE, providerPin: "required", status: "completed" },
    { id: "station_checker", provider: HAIKU, providerPin: "required", status: "completed" },
  ]);
  await record("resumed", run);
}, 120_000);

test("Medic leaves a user-paused station paused across checkpoint restoration", async () => {
  const run = await simulateHeal({
    team: TEAM,
    bindings: BINDINGS,
    restart: { atStation: "backend", pauseByUser: true },
    budgetMinutes: 8,
  });
  expect(run.status).toBe("running");
  expect(run.restart?.after.engineAttached).toBe(false);
  expect(
    run.restart?.afterCheckpoint?.tasks.find((task) => task.id === "station_backend"),
  ).toMatchObject({
    controlState: "paused",
    pausedBy: "you",
    provider: MUSE,
    providerPin: "required",
    status: "waiting",
  });
  expect(run.snapshot.engineAttached).toBe(true);
  expect(run.controls.find((control) => control.stationId === "station_backend")).toMatchObject({
    controlState: "paused",
    pausedBy: "you",
    provider: MUSE,
  });
  expect(run.heals).toEqual(["resume"]);
  expect(run.asks).toEqual([]);
  expect(run.turns).toEqual([`frontend on ${MUSE}`, `backend on ${MUSE}`]);
  await record("user-paused", run);
}, 120_000);

async function record(name: string, run: HealSimulationResult): Promise<void> {
  const destination = process.env.FACTORY_RESTART_PROOF_DIR;
  if (!destination) return;
  await mkdir(destination, { recursive: true });
  await writeFile(path.join(destination, `${name}.json`), JSON.stringify(run, null, 2) + "\n");
}
