import { expect, test } from "vitest";
import {
  REA_VERSION,
  ReaAvailabilitySchema,
  ReaPublicJobSchema,
  reaGetRpc,
  reaCancelRpc,
  reaStartRpc,
} from "./contracts.shared";

test("ready availability requires a complete capability tuple", () => {
  const ready = {
    state: "ready",
    reason: "ready",
    bundleConfigured: true,
    bundleExpectedVersion: REA_VERSION,
    runtimeVerified: true,
    version: REA_VERSION,
    capabilities: ["static_directory"],
  };
  expect(ReaAvailabilitySchema.safeParse(ready).success).toBe(true);
  for (const changed of [
    { runtimeVerified: false },
    { version: null },
    { capabilities: [] },
    { bundleConfigured: false },
    { reason: "runtime_unverified" },
  ])
    expect(ReaAvailabilitySchema.safeParse({ ...ready, ...changed }).success).toBe(false);
});
test("terminal cancellation cannot carry a report or claim unresolved cleanup", () => {
  const cancelled = {
    jobId: "job",
    state: "cancelled",
    cleanupComplete: true,
    code: "cancelled",
    report: null,
  };
  expect(ReaPublicJobSchema.safeParse(cancelled).success).toBe(true);
  for (const changed of [
    { cleanupComplete: false },
    { code: null },
    { state: "ready" },
    { state: "cleanup_incomplete" },
  ])
    expect(ReaPublicJobSchema.safeParse({ ...cancelled, ...changed }).success).toBe(false);
  expect(
    ReaPublicJobSchema.safeParse({
      ...cancelled,
      state: "cleanup_incomplete",
      cleanupComplete: false,
      code: "cleanup_incomplete",
    }).success,
  ).toBe(true);
});
test("latest-owned recovery omits only get jobId while cancellation remains explicit", () => {
  const owner = { workspaceId: "workspace", cwd: "/owned/workspace" };
  expect(reaGetRpc.input.safeParse(owner).success).toBe(true);
  expect(reaCancelRpc.input.safeParse(owner).success).toBe(false);
  expect(reaCancelRpc.input.safeParse({ ...owner, jobId: "job" }).success).toBe(true);
  const request = { ...owner, relativeDirectory: "src", consent: true };
  expect(reaStartRpc.input.safeParse(request).success).toBe(true);
  expect(reaStartRpc.input.safeParse({ ...request, requestId: "owned-request_1" }).success).toBe(
    true,
  );
  expect(reaStartRpc.input.safeParse({ ...request, requestId: "../foreign" }).success).toBe(false);
});
