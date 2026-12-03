import { describe, expect, test } from "vitest";
import {
  inspirationFirstNames,
  stationAgentTitle,
  stationPersonNames,
} from "./watch-squads.shared";

describe("every station is a person", () => {
  test("stations take the first names of their role's Inspired by people", () => {
    const maker = "Kent Beck · Martin Fowler · Jez Humble";
    const checker = "Lisa Crispin · Michael Bolton · Jakob Nielsen";
    expect(
      stationPersonNames([
        { role: "implementation", inspiration: maker },
        { role: "implementation", inspiration: maker },
        { role: "checking", inspiration: checker },
      ]),
    ).toEqual(["Kent", "Martin", "Lisa"]);
  });

  test("a role with no one left under Inspired by falls back to its seat, then the pool", () => {
    const names = stationPersonNames([
      { role: "implementation", inspiration: "Kent Beck" },
      { role: "implementation", inspiration: "Kent Beck" },
      { role: "implementation", inspiration: "Kent Beck" },
    ]);
    expect(names[0]).toBe("Kent");
    expect(names[1]).toBe("Kai");
    expect(new Set(names).size).toBe(3);
  });

  test("an Inspired by line yields first names only", () => {
    expect(inspirationFirstNames("Daniele Procida · Sarah Winters")).toEqual(["Daniele", "Sarah"]);
    expect(inspirationFirstNames("")).toEqual([]);
    expect(inspirationFirstNames(null)).toEqual([]);
  });

  test("without Inspired by, the first station of a role is its seat's person", () => {
    const names = stationPersonNames([
      { role: "implementation" },
      { role: "implementation" },
      { role: "implementation" },
      { role: "checking" },
    ]);
    expect(names[0]).toBe("Kai");
    expect(new Set(names).size).toBe(4);
  });

  test("a name the team or the user gave is kept and never handed to another station", () => {
    const names = stationPersonNames([
      { role: "implementation", givenName: "Ana" },
      { role: "implementation" },
      { role: "governor" },
    ]);
    expect(names[0]).toBe("Ana");
    expect(names[1]).not.toBe("Ana");
    expect(names[2]).toBe("Maya");
  });

  test("the same plan names its stations the same way every time", () => {
    const plan = [{ role: "implementation" }, { role: "checking" }, { role: "checking" }];
    expect(stationPersonNames(plan)).toEqual(stationPersonNames(plan));
  });

  test("the agent's tab says who and what", () => {
    expect(stationAgentTitle("Kai", "Maker")).toBe("Kai · Maker");
    expect(stationAgentTitle(undefined, "Maker")).toBe("Maker");
    expect(stationAgentTitle("Maker", "Maker")).toBe("Maker");
  });
});
