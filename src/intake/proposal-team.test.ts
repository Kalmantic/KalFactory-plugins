import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { openKalsApi } from "@openkals/client";
import { createFactoryIntakeService } from "./service.server";
import { createFactoryTemplateStore } from "../templates/store.server";
import type { FactoryIntakeState } from "./contracts.shared";

const host = {} as openKalsApi;
const roots: string[] = [];

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  vi.clearAllMocks();
});

const READY_TEAM = {
  schemaVersion: 1 as const,
  status: "ready" as const,
  openQuestions: [] as [],
  rationale: "One maker and one checker cover the approved change.",
  makers: [{ id: "maker", name: "Kai", responsibility: "Build the integrated path." }],
  checkers: [{ id: "checker", name: "Noor", responsibility: "Verify the integrated path." }],
  intent: {
    revision: 1,
    originalGoal: "Ship the integrated change.",
    outcomes: [
      {
        id: "integrated_change",
        statement: "The integrated change ships and runs.",
        observableEvidence: "The integrated change runs.",
      },
    ],
  },
};

const REVIEWABLE_BRIEF = `# Factory brief

## Outcome

The integrated change ships and runs.

## Open questions

None.

## Acceptance criteria

The integrated change ships and runs.`;

async function reviewedIntake() {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "factory-proposal-"));
  const storeRoot = await mkdtemp(path.join(os.tmpdir(), "factory-proposal-store-"));
  roots.push(cwd, storeRoot);
  const records = new Map<string, FactoryIntakeState>();
  const persistence = {
    async load(_cwd: string, intakeId: string) {
      return records.get(intakeId) ?? null;
    },
    async save(state: FactoryIntakeState) {
      records.set(state.id, structuredClone(state));
    },
  };
  const templateStore = createFactoryTemplateStore(storeRoot);
  const service = createFactoryIntakeService({
    launcher: {
      launch: vi.fn(async () => ({
        ok: true,
        code: null,
        message: null,
        workspaceId: "wks_proposal",
        cwd,
        name: "Proposal",
        snapshot: { factoryId: "factory_proposal01", revision: 1 },
      })),
    } as never,
    persistence: persistence as never,
    prepareWorkspace: vi.fn(async () => ({
      workspaceId: "wks_proposal",
      cwd,
      name: "Proposal",
    })),
    prepareProject: vi.fn(async () => ({
      workspaceId: "wks_proposal",
      cwd,
      name: "Proposal",
    })),
    createPlanner: vi.fn(async () => ({ id: "agent_planner" })),
    plannerStatus: async () => "idle",
    templateStore,
    now: () => new Date("2026-11-07T12:00:00.000Z"),
  });
  const prepared = await service.prepare(
    {
      requestId: "intake-proposal-1",
      title: "Proposal",
      project: { kind: "new", name: "proposal", parentDirectory: cwd },
    },
    host,
  );
  if (prepared.intake?.schemaVersion !== 2) throw new Error("Expected a v2 intake");
  await writeFile(path.join(cwd, prepared.intake.briefPath), REVIEWABLE_BRIEF);
  await writeFile(path.join(cwd, prepared.intake.recommendationPath), JSON.stringify(READY_TEAM));
  const reviewed = await service.review(cwd, prepared.intake.id, host);
  if (!reviewed.ok || reviewed.intake?.schemaVersion !== 2 || !reviewed.intake.review) {
    throw new Error(reviewed.message ?? "Expected a reviewed intake");
  }
  return { cwd, service, templateStore, intake: reviewed.intake };
}

describe("proposal team edits and saved teams", () => {
  test("a station edit lands as a user_edit layer and re-derives the template digest", async () => {
    const { cwd, service, intake } = await reviewedIntake();
    const before = intake.review!.templateDigest;
    const station = intake.review!.template.stations[0]!;

    const edited = await service.editStation(
      {
        cwd,
        intakeId: intake.id,
        expectedRevision: intake.revision,
        edit: { stationId: station.id, charge: "Build the whole path, backend included." },
      },
      host,
    );

    expect(edited.ok).toBe(true);
    if (edited.intake?.schemaVersion !== 2 || !edited.intake.review) return;
    const changed = edited.intake.review.template.stations[0]!;
    expect(changed.instructions).toBe("Build the whole path, backend included.");
    expect(changed.identity?.charge.layers.at(-1)).toEqual({
      origin: "user_edit",
      text: "Build the whole path, backend included.",
    });
    expect(edited.intake.review.templateDigest).not.toBe(before);
    expect(edited.intake.stationEdits).toHaveLength(1);
    expect(edited.intake.approval).toBeNull();
  });

  test("the role library below the edit is untouched", async () => {
    const { cwd, service, intake } = await reviewedIntake();
    const station = intake.review!.template.stations[0]!;
    const libraryLayers = (station.identity?.charge.layers ?? []).filter(
      (layer) => layer.origin !== "user_edit",
    );

    const edited = await service.editStation(
      {
        cwd,
        intakeId: intake.id,
        expectedRevision: intake.revision,
        edit: { stationId: station.id, charge: "Build the whole path." },
      },
      host,
    );

    if (edited.intake?.schemaVersion !== 2 || !edited.intake.review) throw new Error("no review");
    const layers = edited.intake.review.template.stations[0]!.identity?.charge.layers ?? [];
    expect(layers.filter((layer) => layer.origin !== "user_edit")).toEqual(libraryLayers);
  });

  test("an edit for a station that is not in the team is refused", async () => {
    const { cwd, service, intake } = await reviewedIntake();
    const result = await service.editStation(
      {
        cwd,
        intakeId: intake.id,
        expectedRevision: intake.revision,
        edit: { stationId: "ghost", name: "Ghost" },
      },
      host,
    );
    expect(result.ok).toBe(false);
    expect(result.code).toBe("intake_station_unknown");
  });

  test("the reviewed team saves as a reusable template in the workflow store", async () => {
    const { cwd, service, templateStore, intake } = await reviewedIntake();
    const saved = await service.saveTeam(
      {
        cwd,
        intakeId: intake.id,
        expectedRevision: intake.revision,
        name: "Checkout team",
      },
      host,
    );

    expect(saved.ok).toBe(true);
    if (!saved.template) return;
    expect(saved.template.name).toBe("Checkout team");
    expect(saved.template.id).not.toBe(intake.review!.template.id);
    expect(saved.template.stations).toHaveLength(intake.review!.template.stations.length);
    const listed = await templateStore.list();
    expect(listed.map((template) => template.id)).toContain(saved.template.id);
  });
});
