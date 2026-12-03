import { describe, expect, test } from "vitest";
import type { StationAssignment } from "../contracts.shared";
import { compileStationGraph } from "./compile-graph.shared";
import { NativeEngineError } from "./errors.shared";

function assignment(
  role: string,
  input: Partial<StationAssignment> & Pick<StationAssignment, "authority">,
): StationAssignment {
  return {
    stationId: `station_${role}`,
    role,
    skillId: `${role}-skill`,
    provider: "codex/gpt-5.4",
    independenceClass: "openai-codex",
    providerPin: "preferred",
    parallelizable: false,
    reviewsOutput: null,
    ...input,
  };
}

describe("compileStationGraph", () => {
  test("an early checker of later work does not cycle through the serial chain", () => {
    const compiled = compileStationGraph([
      assignment("design", { authority: "read" }),
      assignment("checking", {
        authority: "verify",
        reviewsOutput: "integration",
        stationId: "station_prototype_checking",
      }),
      assignment("architecture", { authority: "read" }),
      assignment("implementation", { authority: "write", parallelizable: true }),
      assignment("integration", { authority: "write" }),
      assignment("checking", { authority: "verify", reviewsOutput: "integration" }),
    ]);
    const byId = Object.fromEntries(compiled.map((task) => [task.id, task.dependsOn]));
    expect(byId.station_prototype_checking).toEqual(["station_integration"]);
    expect(byId.station_architecture).toEqual(["station_design"]);
    expect(byId.station_implementation).toEqual(["station_architecture"]);
    expect(byId.station_integration).toEqual(["station_implementation"]);
    expect(byId.station_checking).toEqual(["station_integration"]);
  });

  test("handoff does not wait on documentation, so a wiki gap cannot cancel the working handoff", () => {
    const compiled = compileStationGraph([
      assignment("integration", { authority: "write" }),
      assignment("checking", { authority: "verify", reviewsOutput: "integration" }),
      assignment("documentation", { authority: "write" }),
      assignment("handoff", { authority: "read" }),
    ]);
    const byId = Object.fromEntries(compiled.map((task) => [task.id, task.dependsOn]));
    expect(byId.station_documentation).toEqual(["station_checking"]);
    expect(byId.station_handoff).toEqual(["station_checking"]);
  });

  test("a reviewer listed immediately before its author does not become a serial predecessor", () => {
    const compiled = compileStationGraph([
      assignment("implementation", { authority: "write", parallelizable: true }),
      assignment("checking", { authority: "verify", reviewsOutput: "integration" }),
      assignment("integration", { authority: "write" }),
    ]);
    const byId = Object.fromEntries(compiled.map((task) => [task.id, task.dependsOn]));
    expect(byId.station_checking).toEqual(["station_integration"]);
    expect(byId.station_integration).toEqual(["station_implementation"]);
  });

  test("self-review is a cycle", () => {
    expect(() =>
      compileStationGraph([
        assignment("checking", { authority: "verify", reviewsOutput: "checking" }),
      ]),
    ).toThrow(NativeEngineError);
  });

  test("mutual review is a cycle", () => {
    expect(() =>
      compileStationGraph([
        assignment("a", { authority: "read", reviewsOutput: "b" }),
        assignment("b", { authority: "verify", reviewsOutput: "a" }),
      ]),
    ).toThrow(/cycle/);
  });

  test("unions custom precedence edges with locked inherited edges", () => {
    const compiled = compileStationGraph(
      [
        assignment("design", { authority: "read" }),
        assignment("implementation", { authority: "write" }),
        assignment("checking", { authority: "verify", reviewsOutput: "implementation" }),
      ],
      { customDependenciesByStation: { station_checking: ["station_design"] } },
    );
    const byId = Object.fromEntries(compiled.map((task) => [task.id, task.dependsOn]));
    expect(byId.station_checking).toEqual(["station_implementation", "station_design"]);
  });

  test("rejects a custom edge cycle", () => {
    expect(() =>
      compileStationGraph(
        [
          assignment("design", { authority: "read" }),
          assignment("implementation", { authority: "write" }),
        ],
        { customDependenciesByStation: { station_design: ["station_implementation"] } },
      ),
    ).toThrow(/cycle/);
  });
});
