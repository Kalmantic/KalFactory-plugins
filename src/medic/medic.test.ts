import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import fixture from "../fixtures/greenfield-run.json";
import { FactorySnapshotSchema } from "../projections/factory-snapshot.shared";
import { FactoryRunHealthSchema } from "./contracts.shared";
import {
  appendMedicRecord,
  currentMedicLine,
  medicRecordRelative,
  readMedicLine,
  readMedicRequest,
  requestMedicHeal,
} from "./record.server";
import { parseStationFailure, projectRunHealth } from "./run-health.shared";

const base = FactorySnapshotSchema.parse(fixture);

describe("run health for Factory Medic", () => {
  test("reads the structured failure the Factory writes, instead of leaving Medic to parse prose", () => {
    expect(
      parseStationFailure(
        "Station failed: checking — host_verification_request_exhausted: The Checker's browser request still names missing targets.",
      ),
    ).toEqual({
      role: "checking",
      code: "host_verification_request_exhausted",
      message: "The Checker's browser request still names missing targets.",
    });
    expect(parseStationFailure("Station failed: station_checker")).toBeNull();
  });

  test("names the failed station, its decision options, generations and provider options", () => {
    const checker = base.watch.tasks.find((task) => task.role === "implementation")!;
    const snapshot = {
      ...base,
      status: "needs_attention" as const,
      error: "Station failed: implementation — provider_quota_exhausted: Out of quota.",
      watch: {
        ...base.watch,
        tasks: base.watch.tasks.map((task) =>
          task.id === checker.id ? { ...task, status: "failed" as const } : task,
        ),
      },
      pendingDecision: {
        id: "station_failed",
        question: "Retry the Checker?",
        whyNow: "It failed.",
        options: [
          { id: "retry", label: "Retry", tradeoff: "Runs it again" },
          { id: "stop", label: "Stop", tradeoff: "Ends the run" },
        ],
        recommendation: "retry",
        allowsFreeText: true as const,
      },
    };
    const health = projectRunHealth({
      snapshot,
      controls: [
        {
          stationId: checker.id,
          generation: 4,
          controlState: null,
          pauseError: null,
          provider: "codex/gpt-6-luna",
          status: "failed",
        },
      ],
      providerOptions: ["codex/gpt-6-luna", "pi/zai/glm-5.3-flash"],
      observedAt: "2026-11-09T12:00:00.000Z",
    });
    expect(FactoryRunHealthSchema.parse(health)).toBeTruthy();
    expect(health.decision).toEqual({ id: "station_failed", optionIds: ["retry", "stop"] });
    expect(health.failure).toMatchObject({
      stationId: checker.id,
      code: "provider_quota_exhausted",
    });
    const station = health.stations.find((entry) => entry.id === checker.id)!;
    expect(station.generation).toBe(4);
    expect(station.provider).toBe("codex/gpt-6-luna");
    expect(health.stations.some((entry) => entry.role === "governor")).toBe(false);
  });
});

describe("run health for a team with several Makers", () => {
  test("names the Maker that failed, not the first station with its role", () => {
    const [first, second] = base.watch.tasks.filter((task) => task.role !== "governor");
    const snapshot = {
      ...base,
      status: "needs_attention" as const,
      error: `Station failed: ${first!.role} — incomplete_handoff: Writer did not return a receipt.`,
      watch: {
        ...base.watch,
        tasks: [
          { ...first!, status: "completed" as const },
          { ...second!, role: first!.role, status: "failed" as const },
        ],
      },
    };
    const health = projectRunHealth({
      snapshot,
      controls: [],
      providerOptions: [],
      observedAt: "2026-11-11T09:00:00.000Z",
    });
    expect(health.failure).toMatchObject({ stationId: second!.id, code: "incomplete_handoff" });
  });

  test("reports the progress revision a Retry must name once the run has stopped", () => {
    const health = projectRunHealth({
      snapshot: { ...base, activityRevision: 12, retryActivityRevision: 9 },
      controls: [],
      providerOptions: [],
      observedAt: "2026-11-11T09:00:00.000Z",
    });
    expect(FactoryRunHealthSchema.parse(health)).toMatchObject({
      activityRevision: 12,
      retryActivityRevision: 9,
    });
  });
});

describe("Medic's line on the Floor", () => {
  const now = Date.parse("2026-11-09T12:00:00Z");
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();

  test("shows a heal in progress, a fresh heal, and an ask only while the decision waits", () => {
    expect(
      currentMedicLine([{ line: "Medic resumed the run", state: "healing", at: at(5) }], {
        now,
        decisionPending: false,
      })?.line,
    ).toBe("Medic resumed the run");
    expect(
      currentMedicLine([{ line: "Healed", state: "healed", at: at(30) }], {
        now,
        decisionPending: false,
      }),
    ).toBeNull();
    const ask = [{ line: "Needs you", state: "needs_you" as const, at: at(60) }];
    expect(currentMedicLine(ask, { now, decisionPending: true })?.line).toBe("Needs you");
    expect(currentMedicLine(ask, { now, decisionPending: false })).toBeNull();
  });

  test("keeps Medic's lines beside the run's files and reads back the latest", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "medic-record-"));
    await appendMedicRecord(cwd, "factory_a", {
      id: "m1",
      line: "Medic resumed the run",
      state: "healing",
      at: at(2),
    });
    await appendMedicRecord(cwd, "factory_a", {
      id: "m2",
      line: "Healed: resumed the run",
      state: "healed",
      at: at(1),
    });
    expect((await readMedicLine(cwd, "factory_a", { now, decisionPending: false }))?.line).toBe(
      "Healed: resumed the run",
    );
    const stored = JSON.parse(
      await readFile(path.join(cwd, medicRecordRelative("factory_a")), "utf8"),
    );
    expect(stored.entries).toHaveLength(2);
  });

  test("the Heal button leaves a request Medic reads from health, and later records keep it", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "medic-request-"));
    await requestMedicHeal(cwd, "factory_a", at(1));
    await appendMedicRecord(cwd, "factory_a", {
      id: "m3",
      line: "Medic resumed the run",
      state: "healing",
      at: at(0),
      detail: {
        rule: "engine_detached",
        kind: "daemon restarted",
        says: "Detached.",
        action: "resume",
      },
    });
    expect(await readMedicRequest(cwd, "factory_a")).toBe(at(1));
    const stored = JSON.parse(
      await readFile(path.join(cwd, medicRecordRelative("factory_a")), "utf8"),
    );
    expect(stored.entries.at(-1).detail.rule).toBe("engine_detached");
  });
});
