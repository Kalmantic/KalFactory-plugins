import { describe, expect, test } from "vitest";
import { ExplicitHostReadyPathSchema } from "./readiness-recovery.shared";
import {
  HostReproofDecisionSchema,
  ReadinessRecoveryError,
  startCommandDigest,
} from "./readiness-recovery.server";

describe("host readiness recovery contracts", () => {
  test("accepts only a local absolute readiness path", () => {
    expect(ExplicitHostReadyPathSchema.parse("/")).toBe("/");
    expect(ExplicitHostReadyPathSchema.parse("/health/ready")).toBe("/health/ready");
    for (const invalid of [
      "health",
      "//host/path",
      "https://host/path",
      "/a?b",
      "/a#b",
      "/a/../b",
      "/a/%2e%2e/b",
      "/a b",
    ]) {
      expect(ExplicitHostReadyPathSchema.safeParse(invalid).success).toBe(false);
    }
  });

  test("binds the host decision to the artifact and exact start command", () => {
    const startCommand = ["npm", "start"];
    expect(
      HostReproofDecisionSchema.parse({
        schemaVersion: 1,
        factoryId: "factory_reproof01",
        captureDigest: "a".repeat(40),
        artifactCommit: "b".repeat(40),
        stationId: "station_maker",
        generation: 1,
        startCommand,
        startCommandDigest: startCommandDigest(startCommand),
        readyPath: "/",
        source: "host_explicit",
        requestId: "reproof_1",
      }),
    ).toMatchObject({ readyPath: "/", source: "host_explicit" });
  });

  test("keeps recovery errors typed for host handlers", () => {
    const error = new ReadinessRecoveryError("capture_changed", "capture changed");
    expect(error).toMatchObject({ code: "capture_changed", message: "capture changed" });
  });
});
