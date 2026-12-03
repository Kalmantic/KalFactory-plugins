import { describe, expect, test, vi } from "vitest";
import { FactoryPlanSchema } from "../contracts.shared";
import { factoryIntakeBuildNowRpc, factoryIntakePrepareRpc } from "./contracts.shared";

vi.mock("@openkals/plugin/server", () => ({
  defineRpc: <T>(contract: T): T => contract,
}));

describe("required host browser evidence public contract", () => {
  test("accepts the optional requirement on V2 prepare and initial build-now inputs", () => {
    const project = { kind: "new" as const, name: "cadence", parentDirectory: "/projects" };

    expect(
      factoryIntakePrepareRpc.input.parse({
        requestId: "prepare-required-evidence",
        shortGoal: "Preserve the existing product identity.",
        project,
        hostBrowserEvidence: "required",
      }),
    ).toMatchObject({ hostBrowserEvidence: "required" });
    expect(
      factoryIntakeBuildNowRpc.input.parse({
        requestId: "build-required-evidence",
        shortGoal: "Preserve the existing product identity.",
        project,
        hostBrowserEvidence: "required",
      }),
    ).toMatchObject({ hostBrowserEvidence: "required" });
    expect(
      factoryIntakePrepareRpc.input.parse({ requestId: "prepare-legacy", project }),
    ).not.toHaveProperty("hostBrowserEvidence");
    expect(() =>
      factoryIntakePrepareRpc.input.parse({
        requestId: "prepare-invalid-evidence",
        project,
        hostBrowserEvidence: "optional",
      }),
    ).toThrow();
  });

  test("seals the optional requirement in a Factory plan without breaking legacy plans", () => {
    const plan = {
      revision: 1,
      resolvedAssurance: "single_path" as const,
      stations: [
        {
          stationId: "station_discovery",
          role: "discovery",
          skillId: "product-discovery",
          authority: "read" as const,
          provider: "codex/gpt-5.4",
          independenceClass: "openai-codex",
          providerPin: "required" as const,
          parallelizable: false,
          reviewsOutput: null,
        },
      ],
    };

    expect(FactoryPlanSchema.parse({ ...plan, hostBrowserEvidence: "required" })).toMatchObject({
      hostBrowserEvidence: "required",
    });
    expect(FactoryPlanSchema.parse(plan)).not.toHaveProperty("hostBrowserEvidence");
    expect(() => FactoryPlanSchema.parse({ ...plan, hostBrowserEvidence: "optional" })).toThrow();
  });
});
