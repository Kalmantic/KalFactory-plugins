import { describe, expect, it } from "vitest";
import type { FactoryBuilderNode } from "./graph.shared";
import { builderDependenciesFor, builderRanks, toggleBuilderDependency } from "./ui-model.shared";

const nodes: FactoryBuilderNode[] = [
  { id: "research", role: "research", provider: "claude", authority: "network_read" },
  { id: "build", role: "implementation", provider: "codex", authority: "write" },
  { id: "check", role: "checking", provider: "claude", authority: "verify" },
];

const systemEdges = [
  { from: "research", to: "build" },
  { from: "build", to: "check" },
];

describe("Factory Builder UI model", () => {
  it("ranks stations by their complete dependency graph", () => {
    expect(builderRanks(nodes, systemEdges, [])).toEqual([[nodes[0]], [nodes[1]], [nodes[2]]]);
  });

  it("ranks stations on runtimes without Array.prototype.toSorted", () => {
    const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, "toSorted");
    Reflect.deleteProperty(Array.prototype, "toSorted");
    try {
      expect(builderRanks(nodes, systemEdges, [])).toEqual([[nodes[0]], [nodes[1]], [nodes[2]]]);
    } finally {
      if (descriptor) {
        Object.defineProperty(Array.prototype, "toSorted", descriptor);
      }
    }
  });

  it("reports required and custom predecessors separately", () => {
    expect(
      builderDependenciesFor("check", systemEdges, [{ from: "research", to: "check" }]),
    ).toEqual({
      system: ["build"],
      custom: ["research"],
    });
  });

  it("adds and removes an optional dependency", () => {
    const added = toggleBuilderDependency({
      from: "research",
      to: "check",
      nodes,
      systemEdges,
      customEdges: [],
    });
    expect(added).toEqual({
      customEdges: [{ from: "research", to: "check" }],
      error: null,
    });
    expect(
      toggleBuilderDependency({
        from: "research",
        to: "check",
        nodes,
        systemEdges,
        customEdges: added.customEdges,
      }),
    ).toEqual({ customEdges: [], error: null });
  });

  it("blocks a dependency that would create a cycle", () => {
    expect(
      toggleBuilderDependency({
        from: "check",
        to: "research",
        nodes,
        systemEdges,
        customEdges: [],
      }),
    ).toEqual({ customEdges: [], error: "That dependency would create a loop in the Factory." });
  });

  it("does not present a cyclic graph as a valid rank", () => {
    expect(builderRanks(nodes, [...systemEdges, { from: "check", to: "research" }], [])).toEqual(
      [],
    );
  });

  it("does not let the editor change a required dependency", () => {
    expect(
      toggleBuilderDependency({
        from: "build",
        to: "check",
        nodes,
        systemEdges,
        customEdges: [],
      }).error,
    ).toBe("Required dependencies cannot be changed.");
  });
});
