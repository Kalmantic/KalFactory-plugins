import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

/** Pure acceptance over retained evidence; never connects to a daemon or starts a model. */
export async function assertNextDayAcceptance(report) {
  assert.equal(report.nextDayCheckpoint, true);
  assert.equal(report.daemonRestarted, true);
  assert.equal(report.expensiveModelsAllowed, false);
  assert.equal(report.production6767Touched, false);
  assert.equal(report.restoredCheckerRuns, 1);
  assert.equal(report.completedMakerPreserved, true);
  assert.equal(report.makerCaptureMetadataUnchanged, true);
  const before = report.beforeCheckpoint,
    after = report.afterCheckpoint;
  const maker = before.tasks.find((t) => t.id === "station_fixture");
  const checker = after.tasks.find((t) => t.id === "station_checker");
  assert.equal(maker.status, "completed");
  assert.deepEqual(
    after.tasks.find((t) => t.id === maker.id),
    maker,
  );
  assert.equal(checker.provider, report.model);
  assert.equal(checker.providerPin, "required");
  assert.equal(checker.status, "completed");
  assert.deepEqual(checker.recoveryDeadline, { kind: "unbounded" });
  assert.equal(before.recoveryDeadline.kind, "recorded");
  assert(checker.timing.completedAt - before.recoveryDeadline.at >= 86400000);
  assert.equal(before.tasks.find((t) => t.id === checker.id).attempts, 11);
  assert.equal(checker.attempts, 12);
  const makerPhases = report.phases.filter((p) => p.agentId === maker.resolvedBinding.agentId);
  assert.equal(makerPhases.length, 1);
  assert.equal(makerPhases[0].exitStatus, "completed");
  const checks = report.phases.filter((p) => p.agentId !== maker.resolvedBinding.agentId);
  assert.deepEqual(
    checks.map((p) => p.scope),
    ["app_checker_phase_1", "app_checker_phase_2"],
  );
  assert(checks.every((p) => p.exitStatus === "completed"));
  assert.notEqual(checks[0].agentId, checks[1].agentId);
  const result = JSON.parse(report.result.rawText);
  assert.equal(result.verdict, "accept");
  assert.deepEqual(result.blocking, []);
  const receipt = result.hostVerificationEvidence.receipt;
  assert.equal(receipt.status, "passed");
  assert.equal(receipt.artifactUnchanged, true);
  assert.deepEqual(receipt.findings, []);
  assert.equal(receipt.scenarios.length, 6);
  for (const scene of receipt.scenarios) {
    assert.equal(scene.status, "passed");
    const bytes = await readFile(scene.screenshot.path);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), scene.screenshot.sha256);
  }
  const allowed = ["codex/gpt-6-luna", "claude/claude-haiku-4-5"];
  assert(report.created.every((p) => allowed.includes(p.provider)));
  assert.equal(
    report.created.filter((p) => p.labels["openkals.factory.role"] === "implementation").length,
    1,
  );
  assert.notEqual(
    maker.resolvedBinding.independenceClass,
    checker.resolvedBinding.independenceClass,
  );
  return {
    completedMakerPreserved: true,
    nextDayCheckerCompleted: true,
    nativePhases: 3,
    browserScenarios: 6,
  };
}
