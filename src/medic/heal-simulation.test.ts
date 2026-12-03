import { describe, expect, test, vi } from "vitest";
import { simulateHeal, type StationFault } from "../test-fixtures/heal-simulation";

vi.mock("@openkals/plugin/server", () => ({
  defineRpc: <T>(contract: T): T => contract,
}));

// Each scenario runs the real Factory Medic against the real Factory runtime (see the fixture):
// a team of several stations, each on its own model, meets a failure, and Medic must bring the
// run to verified without asking you. A scenario takes seconds, where the same heal watched on a
// live run takes half an hour.

const CODEX = "codex/gpt-5.4";
const OPENCODE = "opencode/opencode/big-pickle";
const CURSOR = "cursor/composer-2.5";
const HAIKU = "claude/claude-haiku-4-5";
const SONNET = "claude/claude-sonnet-5";
const BINDINGS = [
  { provider: CODEX, independenceClass: "openai-codex" },
  { provider: OPENCODE, independenceClass: "opencode-agent" },
  { provider: CURSOR, independenceClass: "cursor-agent" },
  { provider: HAIKU, independenceClass: "anthropic-claude" },
  { provider: SONNET, independenceClass: "anthropic-claude" },
];
/** Frontend, Backend and the integrating Maker, then the Checker: four stations, four models. */
const TEAM = { frontend: CODEX, backend: OPENCODE, maker: CURSOR, checker: HAIKU };
const FULL_RUN = [
  `frontend on ${CODEX}`,
  `backend on ${OPENCODE}`,
  `maker on ${CURSOR}`,
  `checker on ${HAIKU}`,
  `checker on ${HAIKU}`,
];
/** The Factory tries a silent station this many times itself before it stops the run. */
const SILENT_UNTIL_STOPPED: StationFault[] = Array.from({ length: 10 }, () => "no_handoff");
const SLOW_MACHINE_MS = 240_000;

describe("Factory Medic heals a multi-station run on the real Factory", () => {
  test(
    "a healthy team runs each station on its own model and Medic does nothing",
    async () => {
      const run = await simulateHeal({ team: TEAM, bindings: BINDINGS });
      expect(run.status).toBe("verified");
      expect(run.turns).toEqual(FULL_RUN);
      expect(run.heals).toEqual([]);
      expect(run.asks).toEqual([]);
    },
    SLOW_MACHINE_MS,
  );

  test(
    "an eight-station team, seven Makers in turn and a Checker, runs to verified",
    async () => {
      // A planner used to refuse more than four Makers; the runtime never had that limit.
      const makers = ["data", "api", "auth", "frontend", "styling", "tests", "maker"];
      const models = [CODEX, OPENCODE, CURSOR];
      const team = Object.fromEntries([
        ...makers.map((id, index) => [id, models[index % models.length]!] as const),
        ["checker", HAIKU] as const,
      ]);
      const run = await simulateHeal({ team, bindings: BINDINGS });
      expect(run.status).toBe("verified");
      expect(run.turns).toEqual([
        ...makers.map((id, index) => `${id} on ${models[index % models.length]!}`),
        `checker on ${HAIKU}`,
        `checker on ${HAIKU}`,
      ]);
      expect(run.heals).toEqual([]);
    },
    SLOW_MACHINE_MS,
  );

  test(
    "without Medic, a Backend that keeps stopping without a handoff leaves the run stopped",
    async () => {
      const run = await simulateHeal({
        team: TEAM,
        bindings: BINDINGS,
        faults: { backend: SILENT_UNTIL_STOPPED },
        medic: false,
      });
      expect(run.status).toBe("needs_attention");
      expect(run.snapshot.pendingDecision?.id).toBe("station_failed");
      expect(run.snapshot.watch.tasks.map((task) => `${task.id}:${task.status}`)).toEqual(
        expect.arrayContaining([
          "station_frontend:completed",
          "station_backend:failed",
          "station_maker:canceled",
          "station_checker:canceled",
        ]),
      );
    },
    SLOW_MACHINE_MS,
  );

  test(
    "Medic retries the failed Backend, the Factory accepts it, and the run verifies",
    async () => {
      const run = await simulateHeal({
        team: TEAM,
        bindings: BINDINGS,
        faults: { backend: SILENT_UNTIL_STOPPED },
      });
      // The Factory refuses a Retry that does not name the saved progress it saw
      // (activity_revision_required): Medic 2.5 sent none, and its heal never ran.
      expect(run.heals).toEqual(["accept_plan"]);
      expect(run.status).toBe("verified");
      expect(run.asks).toEqual([]);
      // The work before the failure is kept: Frontend ran once.
      expect(run.turns.filter((turn) => turn.startsWith("frontend"))).toHaveLength(1);
      expect(run.turns.slice(-3)).toEqual(FULL_RUN.slice(-3));
      const heal = run.ledger.find((entry) => entry.kind === "heal");
      // Three Makers share the "implementation" role; Medic names the one that failed.
      expect(heal?.line).toMatch(/Medic retried /);
      expect(run.ledger.find((entry) => entry.kind === "diagnosis")).toMatchObject({
        rule: "station_failed_retryable",
        stationId: "station_backend",
      });
    },
    SLOW_MACHINE_MS,
  );

  test(
    "a Checker out of quota on a model you required: Medic may not move it, and its Retry heals the run",
    async () => {
      const run = await simulateHeal({
        team: TEAM,
        bindings: BINDINGS,
        faults: { checker: ["quota"] },
      });
      expect(run.heals).toEqual(["switch_provider refused: station_pinned_by_you", "accept_plan"]);
      expect(run.status).toBe("verified");
      expect(run.asks).toEqual([]);
      expect(
        run.turns.filter((turn) => !turn.startsWith("checker") && turn !== `governor on ${CURSOR}`),
      ).toEqual(FULL_RUN.slice(0, 3));
      expect(run.ledger.find((entry) => entry.action === "switch_provider")?.line).toContain(
        "the Factory refused (station_pinned_by_you)",
      );
    },
    SLOW_MACHINE_MS,
  );
});
