import { describe, expect, test } from "vitest";
import {
  FACTORY_DIAG_LOG_PREFIX,
  createFactoryDiagLogger,
  factoryCwdName,
  formatFactoryDiagLog,
  summarizeAgentStatuses,
} from "./factory-diag.shared";

describe("factory.diag log", () => {
  test("names the folder, not the project path", () => {
    expect(factoryCwdName("/Users/k/Projects/AstroStar/")).toBe("AstroStar");
    expect(factoryCwdName("C:\\Users\\k\\Projects\\AstroStar")).toBe("AstroStar");
    expect(factoryCwdName("")).toBe("folder");
  });

  test("summarizes host agent statuses without ids", () => {
    expect(summarizeAgentStatuses([])).toBe("none");
    expect(summarizeAgentStatuses(["idle", "closed", "idle"])).toBe("closed:1,idle:2");
  });

  test("writes occupancy and archive records as factory.diag JSON", () => {
    const lines: string[] = [];
    const diag = createFactoryDiagLogger({ write: (line) => lines.push(line) });
    diag.record({
      event: "occupancy_denied",
      op: "assert_capacity",
      cwdName: "AstroStar",
      cap: 1,
      count: 1,
      occupying: "HealthLayoltaySaaSapp:running",
      agents: "idle:3",
    });
    diag.record({
      event: "archive",
      op: "end",
      cwdName: "HealthLayoltaySaaSapp",
      factoryId: "factory_diag01",
      status: "archived",
      preserved: true,
    });
    expect(lines).toHaveLength(2);
    expect(lines[0]?.startsWith(`${FACTORY_DIAG_LOG_PREFIX} `)).toBe(true);
    expect(lines[0]).not.toContain("/Users/");
    const occupancy = JSON.parse(lines[0]!.slice(FACTORY_DIAG_LOG_PREFIX.length + 1)) as {
      event: string;
      occupying: string;
    };
    expect(occupancy.event).toBe("occupancy_denied");
    expect(occupancy.occupying).toBe("HealthLayoltaySaaSapp:running");
    expect(
      formatFactoryDiagLog({ event: "build_now", op: "build_now", cwdName: "AstroStar" }),
    ).toBe('factory.diag {"event":"build_now","op":"build_now","cwdName":"AstroStar"}');
  });
});
