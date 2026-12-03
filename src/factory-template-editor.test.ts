import { describe, expect, test } from "vitest";
import {
  addTemplateStation,
  changeTemplateStationRole,
  duplicateTemplateStation,
  editTemplateStation,
  moveTemplateStationWithinStage,
  removeTemplateStationAndReconnect,
  removeTemplateStation,
  templateEarlierStations,
  templateCoreGate,
  templateRanks,
  toggleCheckedStation,
  toggleTemplateDependency,
} from "./factory-template-editor.shared";
import { APP_MAKER_CHECKER_TEMPLATE } from "./templates/catalog.shared";
import { FactoryTemplateV1Schema } from "./templates/template.shared";

function template() {
  return FactoryTemplateV1Schema.parse({
    schemaVersion: 1,
    id: "test-line.v1",
    revision: 1,
    name: "Test line",
    description: "A small maker-checker line",
    origin: { kind: "user" },
    executionProfile: "software-delivery.v1",
    target: "new_workspace",
    defaultModelChoice: { mode: "auto" },
    stations: [
      {
        id: "maker",
        name: "Maker",
        role: "maker",
        instructions: "Build the product.",
        authority: "write",
        binding: { kind: "pack_role", role: "implementation" },
        checks: [],
      },
      {
        id: "checker",
        name: "Checker",
        role: "checker",
        instructions: "Verify the product.",
        authority: "verify",
        binding: { kind: "pack_role", role: "checking" },
        checks: ["maker"],
      },
    ],
    dependencies: [{ from: "maker", to: "checker", condition: "success" }],
    layout: {
      maker: { column: 0, order: 0 },
      checker: { column: 1, order: 0 },
    },
    limits: { maxConcurrentStations: 4, stationTimeoutMinutes: 30 },
  });
}

function templateWithOptionalStations() {
  const input = template();
  const secondMaker = {
    ...input.stations[0],
    id: "maker_two",
    name: "Maker two",
  };
  const secondChecker = {
    ...input.stations[1],
    id: "checker_two",
    name: "Checker two",
    checks: ["maker_two"],
  };
  input.stations.push(secondMaker, secondChecker);
  input.dependencies.push(
    { from: "maker_two", to: "checker", condition: "success" },
    { from: "maker_two", to: "checker_two", condition: "success" },
  );
  input.stations[1].checks.push("maker_two");
  input.layout.maker_two = { column: 0, order: 1 };
  input.layout.checker_two = { column: 1, order: 1 };
  return input;
}

function simpleAppTemplate() {
  const input = template();
  input.executionProfile = "app-maker-checker.v1";
  return input;
}

function simpleAppTemplateWithOptionalStations() {
  const input = simpleAppTemplate();
  const maker = input.stations[0]!;
  const checker = input.stations[1]!;
  input.stations.push(
    { ...maker, id: "maker_two", name: "Maker two" },
    { ...checker, id: "checker_two", name: "Checker two", checks: ["maker_two"] },
  );
  input.dependencies.push(
    { from: "maker_two", to: "checker_two", condition: "success" },
    { from: "maker", to: "checker_two", condition: "success" },
  );
  input.layout.maker_two = { column: 0, order: 1 };
  input.layout.checker_two = { column: 1, order: 1 };
  return input;
}

describe("Factory template editor model", () => {
  test("identifies only the stable Simple app Maker and Checker as the core gate", () => {
    const simpleApp = simpleAppTemplate();

    expect(templateCoreGate(template())).toBeNull();
    expect(templateCoreGate(simpleApp)).toEqual({ makerId: "maker", checkerId: "checker" });

    simpleApp.stations[0]!.role = "checker";
    expect(templateCoreGate(simpleApp)).toBeNull();
  });

  test("ranks templates on runtimes without Array.prototype.toSorted", () => {
    const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, "toSorted");
    Reflect.deleteProperty(Array.prototype, "toSorted");
    try {
      expect(
        templateRanks(simpleAppTemplate()).map((rank) => rank.map((station) => station.id)),
      ).toEqual([["maker"], ["checker"]]);
    } finally {
      if (descriptor) {
        Object.defineProperty(Array.prototype, "toSorted", descriptor);
      }
    }
  });

  test("keeps the canonical Simple app Maker-to-Checker gate intact", () => {
    const input = simpleAppTemplate();

    expect(removeTemplateStation(input, "maker")).toMatchObject({
      template: input,
      error: "The Simple app Maker and Checker are required.",
    });
    expect(removeTemplateStation(input, "checker")).toMatchObject({
      template: input,
      error: "The Simple app Maker and Checker are required.",
    });
    expect(changeTemplateStationRole(input, "maker", "checker")).toMatchObject({
      template: input,
      error: "The Simple app Maker and Checker roles are required.",
    });
    expect(changeTemplateStationRole(input, "checker", "maker")).toMatchObject({
      template: input,
      error: "The Simple app Maker and Checker roles are required.",
    });
    expect(editTemplateStation(input, "checker", { checks: [] })).toMatchObject({
      template: input,
      error: "The Simple app Checker must check its Maker.",
    });
    expect(toggleCheckedStation(input, "checker", "maker")).toMatchObject({
      template: input,
      error: "The Simple app Checker must check its Maker.",
    });
    expect(toggleTemplateDependency(input, "maker", "checker")).toMatchObject({
      template: input,
      error: "The Simple app Checker must wait for its Maker.",
    });
  });

  test("keeps duplicate Simple app stations and optional edges editable", () => {
    const removeMaker = removeTemplateStation(simpleAppTemplateWithOptionalStations(), "maker_two");
    const removeChecker = removeTemplateStation(
      simpleAppTemplateWithOptionalStations(),
      "checker_two",
    );
    const changeMakerRole = changeTemplateStationRole(
      simpleAppTemplateWithOptionalStations(),
      "maker_two",
      "checker",
    );
    const removeCheck = toggleCheckedStation(
      simpleAppTemplateWithOptionalStations(),
      "checker_two",
      "maker_two",
    );
    const removeDependency = toggleTemplateDependency(
      simpleAppTemplateWithOptionalStations(),
      "maker",
      "checker_two",
    );

    expect(removeMaker.error).toBeNull();
    expect(removeMaker.template.stations.map((station) => station.id)).not.toContain("maker_two");
    expect(removeChecker.error).toBeNull();
    expect(removeChecker.template.stations.map((station) => station.id)).not.toContain(
      "checker_two",
    );
    expect(changeMakerRole.error).toBeNull();
    expect(
      changeMakerRole.template.stations.find((station) => station.id === "maker_two")?.role,
    ).toBe("checker");
    expect(removeCheck.error).toBeNull();
    expect(
      removeCheck.template.stations.find((station) => station.id === "checker_two")?.checks,
    ).toEqual([]);
    expect(removeDependency.error).toBeNull();
    expect(removeDependency.template.dependencies).not.toContainEqual({
      from: "maker",
      to: "checker_two",
      condition: "success",
    });
  });

  test("duplicates a supported station without inventing a new execution binding", () => {
    const result = duplicateTemplateStation(template(), "maker");

    expect(result.error).toBeNull();
    const copy = result.template.stations.find((station) => station.id === "maker_copy");
    expect(copy).toMatchObject({
      name: "Maker copy",
      role: "maker",
      binding: { kind: "pack_role", role: "implementation" },
    });
    expect(result.template.dependencies).toContainEqual({
      from: "maker_copy",
      to: "checker",
      condition: "success",
    });
    expect(FactoryTemplateV1Schema.safeParse(result.template).success).toBe(true);
  });

  test("duplicates the persisted Simple app template clone used by the editor", () => {
    const clone = FactoryTemplateV1Schema.parse({
      ...APP_MAKER_CHECKER_TEMPLATE,
      id: "simple-app-copy.v1",
      revision: 0,
      origin: { kind: "user", basedOn: APP_MAKER_CHECKER_TEMPLATE.id },
    });

    const result = duplicateTemplateStation(clone, "maker");

    expect(result.error).toBeNull();
    expect(result.template.stations.map((station) => station.id)).toEqual([
      "maker",
      "maker_copy",
      "checker",
    ]);
    expect(templateRanks(result.template).map((rank) => rank.map((station) => station.id))).toEqual(
      [["maker"], ["maker_copy"], ["checker"]],
    );
  });

  test("chains duplicated Simple app Makers before their source successors", () => {
    const result = duplicateTemplateStation(simpleAppTemplate(), "maker");

    expect(result.error).toBeNull();
    expect(result.template.dependencies).toEqual([
      { from: "maker", to: "checker", condition: "success" },
      { from: "maker_copy", to: "checker", condition: "success" },
      { from: "maker", to: "maker_copy", condition: "success" },
    ]);
  });

  test("inserts a duplicated Simple app Maker immediately after its source", () => {
    const first = duplicateTemplateStation(simpleAppTemplate(), "maker");
    const second = duplicateTemplateStation(first.template, "maker");

    expect(second.error).toBeNull();
    expect(second.template.dependencies).toEqual(
      expect.arrayContaining([
        { from: "maker", to: "maker_copy_2", condition: "success" },
        { from: "maker_copy_2", to: "maker_copy", condition: "success" },
        { from: "maker_copy", to: "checker", condition: "success" },
      ]),
    );
    expect(
      templateRanks(second.template).flatMap((rank) => rank.map((station) => station.id)),
    ).toEqual(["maker", "maker_copy_2", "maker_copy", "checker"]);
  });

  test("inserts duplicated Simple app Checkers into one ordered review chain", () => {
    const first = duplicateTemplateStation(simpleAppTemplate(), "checker");
    const second = duplicateTemplateStation(first.template, "checker");

    expect(second.error).toBeNull();
    expect(second.template.dependencies).toEqual(
      expect.arrayContaining([
        { from: "checker", to: "checker_copy_2", condition: "success" },
        { from: "checker_copy_2", to: "checker_copy", condition: "success" },
      ]),
    );
    expect(
      templateRanks(second.template).flatMap((rank) => rank.map((station) => station.id)),
    ).toEqual(["maker", "checker", "checker_copy_2", "checker_copy"]);
  });

  test("removing a station clears its edges and checker references atomically", () => {
    const input = templateWithOptionalStations();
    const result = removeTemplateStation(input, "maker_two");

    expect(result.error).toBeNull();
    expect(result.template.dependencies).not.toContainEqual(
      expect.objectContaining({ from: "maker_two" }),
    );
    expect(result.template.stations.find((station) => station.id === "checker")?.checks).toEqual([
      "maker",
    ]);
    expect(result.template.layout.maker_two).toBeUndefined();
  });

  test("reconnects an optional station's predecessor to its successor on removal", () => {
    const input = simpleAppTemplate();
    const added = duplicateTemplateStation(input, "maker").template;

    const result = removeTemplateStationAndReconnect(added, "maker_copy");

    expect(result.error).toBeNull();
    expect(result.template.dependencies).toContainEqual({
      from: "maker",
      to: "checker",
      condition: "success",
    });
    expect(
      templateRanks(result.template)
        .flat()
        .map((station) => station.id),
    ).toEqual(["maker", "checker"]);
  });

  test("offers only earlier stages as Runs after choices", () => {
    const added = duplicateTemplateStation(simpleAppTemplate(), "maker").template;

    expect(templateEarlierStations(added, "maker_copy").map((station) => station.id)).toEqual([
      "maker",
    ]);
    expect(templateEarlierStations(added, "maker")).toEqual([]);
    expect(templateEarlierStations(added, "checker").map((station) => station.id)).toEqual([
      "maker",
      "maker_copy",
    ]);
  });

  test("adds a purpose back from the immutable station catalog", () => {
    const source = templateWithOptionalStations();
    const station = source.stations.find((candidate) => candidate.id === "maker_two")!;
    const removed = removeTemplateStation(source, station.id).template;
    const result = addTemplateStation(removed, station);

    expect(result.error).toBeNull();
    expect(result.template.stations.map((candidate) => candidate.id)).toContain("maker_two");
    expect(result.template.layout.maker_two).toBeDefined();
    expect(FactoryTemplateV1Schema.safeParse(result.template).success).toBe(true);
  });

  test("rejects removing the last Maker or Checker without mutating the template", () => {
    const input = template();

    const makerResult = removeTemplateStation(input, "maker");
    const checkerResult = removeTemplateStation(input, "checker");

    expect(makerResult).toMatchObject({ error: "A Factory needs at least one Maker." });
    expect(checkerResult).toMatchObject({ error: "A Factory needs at least one Checker." });
    expect(makerResult.template).toBe(input);
    expect(checkerResult.template).toBe(input);
  });

  test("rejects converting the last Maker or Checker without changing stable ids", () => {
    const input = template();

    const makerResult = changeTemplateStationRole(input, "maker", "checker");
    const checkerResult = changeTemplateStationRole(input, "checker", "maker");

    expect(makerResult.error).toBe("A Factory needs at least one Maker.");
    expect(checkerResult.error).toBe("A Factory needs at least one Checker.");
    expect(makerResult.template).toBe(input);
    expect(checkerResult.template).toBe(input);
    expect(input.stations.map((station) => station.id)).toEqual(["maker", "checker"]);
  });

  test("allows an optional role conversion when another valid review remains", () => {
    const input = templateWithOptionalStations();

    const result = changeTemplateStationRole(input, "maker_two", "checker");

    expect(result.error).toBeNull();
    expect(result.template.stations.find((station) => station.id === "maker_two")).toMatchObject({
      id: "maker_two",
      role: "checker",
      authority: "verify",
    });
    expect(
      result.template.stations.find((station) => station.id === "checker_two")?.checks,
    ).toEqual([]);
  });

  test("records a station charge edit as the winning identity layer", () => {
    const input = template();
    const result = editTemplateStation(input, "maker", {
      instructions: "Build the approved full-stack product and prove its integrated path.",
    });

    expect(result.error).toBeNull();
    const identity = result.template.stations.find((station) => station.id === "maker")?.identity;
    expect(identity?.charge.layers.at(-1)).toEqual({
      origin: "user_edit",
      text: "Build the approved full-stack product and prove its integrated path.",
    });
    expect(identity?.charge.merged).toBe(
      "Build the approved full-stack product and prove its integrated path.",
    );
  });

  test("rejects attempts to change a station id", () => {
    const input = template();

    const result = editTemplateStation(input, "maker", { id: "renamed_maker" });

    expect(result.error).toBe("Station ids are stable and cannot be changed.");
    expect(result.template).toBe(input);
  });

  test("rejects a dependency that would create a cycle", () => {
    const result = toggleTemplateDependency(template(), "checker", "maker");

    expect(result.error).toBe("That wait would create a loop.");
    expect(result.template.dependencies).toEqual(template().dependencies);
  });

  test("checking a Maker also makes the Checker wait for it", () => {
    const withoutCheck = template();
    withoutCheck.stations[1].checks = [];
    withoutCheck.dependencies = [];

    const result = toggleCheckedStation(withoutCheck, "checker", "maker");

    expect(result.error).toBeNull();
    expect(result.template.stations[1]?.checks).toEqual(["maker"]);
    expect(result.template.dependencies).toEqual([
      { from: "maker", to: "checker", condition: "success" },
    ]);
  });

  test("station check edits add their wait and cannot erase the final review", () => {
    const incomplete = template();
    incomplete.stations[1].checks = [];
    incomplete.dependencies = [];

    const added = editTemplateStation(incomplete, "checker", { checks: ["maker"] });
    expect(added.error).toBeNull();
    expect(added.template.dependencies).toContainEqual({
      from: "maker",
      to: "checker",
      condition: "success",
    });

    const valid = template();
    const removed = editTemplateStation(valid, "checker", { checks: [] });
    expect(removed.error).toBe("A Factory needs at least one Maker-to-Checker review.");
    expect(removed.template).toBe(valid);
  });

  test("rejects adding a check when its dependency would create a loop transactionally", () => {
    const input = template();
    input.stations[1].checks = [];
    input.dependencies = [{ from: "checker", to: "maker", condition: "success" }];

    const result = toggleCheckedStation(input, "checker", "maker");

    expect(result.error).toBe("That wait would create a loop.");
    expect(result.template).toBe(input);
    expect(input.stations[1].checks).toEqual([]);
  });

  test("rejects removing the final review relation transactionally", () => {
    const input = template();

    const result = toggleCheckedStation(input, "checker", "maker");

    expect(result.error).toBe("A Factory needs at least one Maker-to-Checker review.");
    expect(result.template).toBe(input);
    expect(input.stations[1].checks).toEqual(["maker"]);
  });

  test("retains an independently authored wait when a non-final check is removed", () => {
    const input = templateWithOptionalStations();

    const result = toggleCheckedStation(input, "checker", "maker_two");

    expect(result.error).toBeNull();
    expect(result.template.stations.find((station) => station.id === "checker")?.checks).toEqual([
      "maker",
    ]);
    expect(result.template.dependencies).toContainEqual({
      from: "maker_two",
      to: "checker",
      condition: "success",
    });
  });

  test("does not allow removing the visible wait required by a check", () => {
    const input = template();

    const result = toggleTemplateDependency(input, "maker", "checker");

    expect(result.error).toBe("Remove the check before removing its required wait.");
    expect(result.template).toBe(input);
  });

  test("same-stage movement changes visual layout only, never execution", () => {
    const input = template();
    input.dependencies = [];
    input.layout.maker = { column: 0, order: 0 };
    input.layout.checker = { column: 1, order: 0 };
    const moved = moveTemplateStationWithinStage(input, "maker", -1);

    expect(moved.layout.maker.order).toBe(0);
    expect(moved.layout.checker.order).toBe(1);
    expect(moved.dependencies).toEqual(input.dependencies);
    expect(templateRanks(moved).map((rank) => rank.map((station) => station.id))).toEqual([
      ["maker", "checker"],
    ]);
  });
});
