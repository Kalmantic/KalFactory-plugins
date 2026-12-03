import { describe, expect, it } from "vitest";
import { decideCostlyAction } from "./costly-action.shared";

const host = "Dev host";

describe("decideCostlyAction", () => {
  it("confirms a large roster and names the host and station count", () => {
    const decision = decideCostlyAction({
      kind: "start_factory",
      hostName: host,
      stationCount: 4,
      costWarning: false,
      externalEffect: null,
      interruptsRunningWork: false,
      alreadyApproved: false,
    });
    expect(decision.required).toBe(true);
    expect(decision.confirmLabel).toBe("Start Factory");
    expect(decision.hostName).toBe(host);
    expect(decision.estimate).toBe("4 stations");
  });

  it("does not confirm a two-station Factory", () => {
    const decision = decideCostlyAction({
      kind: "start_factory",
      hostName: host,
      stationCount: 2,
      costWarning: false,
      externalEffect: null,
      interruptsRunningWork: false,
      alreadyApproved: false,
    });
    expect(decision.required).toBe(false);
  });

  it("confirms an external deploy and says when the estimate is missing", () => {
    const decision = decideCostlyAction({
      kind: "deploy",
      hostName: host,
      stationCount: null,
      costWarning: false,
      externalEffect: "Publishes to example.com",
      interruptsRunningWork: false,
      alreadyApproved: false,
    });
    expect(decision.required).toBe(true);
    expect(decision.confirmLabel).toBe("Deploy");
    expect(decision.externalEffect).toBe("Publishes to example.com");
    expect(decision.estimate).toBe("Estimate unavailable");
    expect(decision.estimate).not.toBe("0");
  });

  it("does not confirm a prompt, a retry, or an already approved step", () => {
    expect(
      decideCostlyAction({
        kind: "prompt",
        hostName: host,
        stationCount: 8,
        costWarning: true,
        externalEffect: null,
        interruptsRunningWork: false,
        alreadyApproved: false,
      }).required,
    ).toBe(false);
    expect(
      decideCostlyAction({
        kind: "start_factory",
        hostName: host,
        stationCount: 8,
        costWarning: false,
        externalEffect: null,
        interruptsRunningWork: false,
        alreadyApproved: true,
      }).required,
    ).toBe(false);
  });
});
