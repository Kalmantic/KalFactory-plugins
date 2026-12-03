import { describe, expect, test } from "vitest";
import {
  GOVERNOR_GOAL,
  GOVERNOR_GOAL_HEADING,
  PM_WORKING_LENS,
  stationGoalHeading,
  stationRoleKeyword,
} from "./station-role.shared";

describe("station role keywords", () => {
  test("maps pack roles and Simple app ids to Station Goal headings", () => {
    expect(stationGoalHeading("discovery", "station_discovery")).toBe("Discovery goal");
    expect(stationGoalHeading("design", "station_design")).toBe("Design goal");
    expect(stationGoalHeading("approach", "station_approach")).toBe("Plan goal");
    expect(stationGoalHeading("architecture", "station_architecture")).toBe("Architecture goal");
    expect(stationGoalHeading("implementation", "station_maker")).toBe("Implementation goal");
    expect(stationGoalHeading("implementation", "station_implementation")).toBe(
      "Implementation goal",
    );
    expect(stationGoalHeading("integration", "station_integration")).toBe("Integration goal");
    expect(stationGoalHeading("checking", "station_checker")).toBe("Check goal");
    expect(stationGoalHeading("architectureReview", "station_architecture_review")).toBe(
      "Check goal",
    );
    expect(stationGoalHeading("documentation", "station_documentation")).toBe("Handoff goal");
    expect(stationGoalHeading("governor")).toBe("Governor goal");
    expect(GOVERNOR_GOAL_HEADING).toBe("Governor goal");
    expect(GOVERNOR_GOAL).toContain("Authorize the Factory plan from the Factory Goal");
    expect(GOVERNOR_GOAL).toContain(PM_WORKING_LENS);
    expect(PM_WORKING_LENS).toContain("Boris Cherny-inspired working principles");
    expect(PM_WORKING_LENS).toContain("inspect context before planning");
    expect(PM_WORKING_LENS).toContain("small verifiable scope");
    expect(PM_WORKING_LENS).toContain("concrete pass/fail checks");
    expect(PM_WORKING_LENS).toContain("Do not claim to be Boris Cherny");
    expect(stationRoleKeyword("implementation", "station_maker")).toBe("Implementation");
    expect(stationRoleKeyword("checking", "station_checker")).toBe("Check");
  });
});
