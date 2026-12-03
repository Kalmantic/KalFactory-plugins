import { expect, test } from "vitest";
import { z } from "zod";
import {
  CHECKER_PHASE_1_OUTPUT_SCHEMA,
  CHECKER_PHASE_2_OUTPUT_SCHEMA,
} from "./host-browser-output-schema.server";
import {
  HOST_BROWSER_PHASE_1_BLOCKER,
  HostBrowserRequestEnvelopeSchema,
} from "./host-browser-verification.shared";

const phaseOne = z.fromJSONSchema(CHECKER_PHASE_1_OUTPUT_SCHEMA);
const phaseTwo = z.fromJSONSchema(CHECKER_PHASE_2_OUTPUT_SCHEMA);
const request = {
  verdict: "needs_host_verification",
  blocking: [HOST_BROWSER_PHASE_1_BLOCKER],
  hostVerificationRequest: {
    schemaVersion: 1,
    kind: "host_browser_request",
    scenarios: ["wide", "compact"].map((viewport) => ({
      id: viewport,
      outcomeId: "counter_ui",
      title: "Check counter status",
      viewport,
      steps: [{ action: "expect_visible", target: { by: "role", role: "status" } }],
    })),
  },
};

test("native Phase 1 format admits the real Host envelope and unnamed status targets", () => {
  expect(phaseOne.parse(request)).toEqual(request);
  expect(HostBrowserRequestEnvelopeSchema.parse(request)).toEqual(request);
});

test("native Phase 1 permits genuine rejection without fabricating browser evidence", () => {
  const rejection = {
    verdict: "reject",
    blocking: ["The Add button never increments the counter."],
    hostVerificationRequest: null,
  };
  expect(phaseOne.parse(rejection)).toEqual(rejection);
  expect(phaseOne.safeParse({ ...rejection, verdict: "accept" }).success).toBe(false);
});

test("native final format permits a fresh verdict and cannot request Host evidence again", () => {
  const verdict = { verdict: "accept", blocking: [] };
  expect(phaseTwo.parse(verdict)).toEqual(verdict);
  expect(phaseTwo.safeParse(request).success).toBe(false);
});

test("native step branches use supported unions and still reject mixed action fields", () => {
  expect(JSON.stringify(CHECKER_PHASE_1_OUTPUT_SCHEMA)).not.toContain('"oneOf"');
  const invalid = structuredClone(request);
  const blended = { action: "click", target: { by: "role", role: "status" }, equals: true };
  Object.assign(invalid.hostVerificationRequest.scenarios[0]!.steps[0]!, blended);
  expect(phaseOne.safeParse(invalid).success).toBe(false);
});
