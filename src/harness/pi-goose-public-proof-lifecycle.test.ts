import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  admissionFailureDisposition,
  canonicalPathsOverlap,
  decideOwnership,
  handleLiveObservationWindow,
  isExactOwnerStopCommand,
  matchesExactPermissionShellCommand,
  onceAsync,
  OWNER_STOP_EXIT_CODE,
  permissionAdmissionOpen,
  reconcileManagedAttempts,
  strictPermissionShellCommand,
  shouldSubmitAcceptPlan,
} from "./pi-goose-public-proof-lifecycle.shared";

describe("persistent public Factory proof ownership", () => {
  it("records a live observation window without closing ownership or submitting another start", async () => {
    const effects = { records: 0, closes: 0, submissions: 0 };
    await handleLiveObservationWindow({
      record: async () => {
        effects.records += 1;
      },
      closeOwner: async () => {
        effects.closes += 1;
      },
      submitAcceptOrStart: async () => {
        effects.submissions += 1;
      },
    });
    assert.deepEqual(effects, { records: 1, closes: 0, submissions: 0 });
  });

  it("retains the same owner after an admission RPC may have reached the host", () => {
    assert.deepEqual(admissionFailureDisposition(true), {
      closeOwner: false,
      retryAdmission: false,
      inspectOwnedContext: true,
    });
    assert.deepEqual(admissionFailureDisposition(false), { closeOwner: true });
  });

  it("closes permission admission as soon as exact operator stop is requested", () => {
    assert.equal(permissionAdmissionOpen(false, false), true);
    assert.equal(permissionAdmissionOpen(true, false), false);
    assert.equal(permissionAdmissionOpen(false, true), false);
  });

  it("admits only the exact nonce-bound test-owner shutdown command", () => {
    assert.equal(isExactOwnerStopCommand("stop-owner abc123", "abc123"), true);
    assert.equal(isExactOwnerStopCommand("stop-owner wrong", "abc123"), false);
    assert.equal(isExactOwnerStopCommand("SIGTERM", "abc123"), false);
    assert.equal(OWNER_STOP_EXIT_CODE, 24);
  });

  it("runs the owned cleanup action once across repeated requests", async () => {
    let calls = 0;
    const cleanup = onceAsync(async () => {
      calls += 1;
    });
    await Promise.all([cleanup(), cleanup(), cleanup()]);
    assert.equal(calls, 1);
  });

  it("never submits a second accept after an unknown first outcome or a security stop", () => {
    assert.equal(
      shouldSubmitAcceptPlan({
        pendingDecisionId: "accept_plan",
        submitted: false,
        securityFailure: false,
        ownerStopping: false,
      }),
      true,
    );
    assert.equal(
      shouldSubmitAcceptPlan({
        pendingDecisionId: "accept_plan",
        submitted: true,
        securityFailure: false,
        ownerStopping: false,
      }),
      false,
    );
    assert.equal(
      shouldSubmitAcceptPlan({
        pendingDecisionId: "accept_plan",
        submitted: false,
        securityFailure: true,
        ownerStopping: false,
      }),
      false,
    );
  });

  it("rejects evidence roots nested within or containing protected roots", () => {
    assert.equal(canonicalPathsOverlap("/safe/evidence", "/safe/evidence"), true);
    assert.equal(canonicalPathsOverlap("/source/evidence", "/source"), true);
    assert.equal(canonicalPathsOverlap("/source", "/source/evidence"), true);
    assert.equal(canonicalPathsOverlap("/evidence", "/source"), false);
  });

  it("retains ownership when a needs-attention Factory still has a live actor", () => {
    assert.deepEqual(
      decideOwnership({
        workflowStatus: "needs_attention",
        actors: [{ status: "running", activeTurn: { turnId: "turn" }, pendingPermissions: [] }],
        attempts: [{ status: "running", hasForegroundTurn: true }],
      }),
      { kind: "observe", reason: "workflow_live" },
    );
  });

  it("retains ownership when terminal UI state masks a live checkpoint task", () => {
    assert.deepEqual(
      decideOwnership({
        workflowStatus: "failed",
        actors: [{ status: "idle", activeTurn: null, pendingPermissions: [] }],
        attempts: [{ status: "receipt_accepted", hasForegroundTurn: false }],
      }),
      { kind: "observe", reason: "checkpoint_live" },
    );
  });

  it("preserves a genuinely settled verified terminal", () => {
    assert.deepEqual(
      decideOwnership({
        workflowStatus: "verified",
        actors: [
          { status: "idle", activeTurn: null, pendingPermissions: [] },
          { status: "closed", activeTurn: null, pendingPermissions: [] },
        ],
        attempts: [
          { status: "completed", hasForegroundTurn: false },
          { status: "completed", hasForegroundTurn: false },
        ],
      }),
      { kind: "settled_terminal", productSucceeded: true },
    );
  });

  it("requires completed managed-goal acknowledgement before verified success", () => {
    assert.deepEqual(
      decideOwnership({
        workflowStatus: "verified",
        actors: [{ status: "idle", activeTurn: null, pendingPermissions: [] }],
        attempts: [{ status: "active", hasForegroundTurn: false }],
      }),
      { kind: "observe", reason: "checkpoint_live" },
    );
    assert.deepEqual(
      decideOwnership({
        workflowStatus: "verified",
        actors: [{ status: "idle", activeTurn: null, pendingPermissions: [] }],
        attempts: [],
      }),
      { kind: "observe", reason: "checkpoint_live" },
    );
  });

  it("marks missing, mismatched, and duplicate durable Pi identities uncertain", () => {
    assert.deepEqual(reconcileManagedAttempts([], [{ id: "pi-1", generation: "1" }]), [
      { status: "uncertain", hasForegroundTurn: false },
    ]);
    assert.deepEqual(
      reconcileManagedAttempts(
        [{ phase: "completed", agentId: "pi-1", providerGeneration: 2, turns: [] }],
        [{ id: "pi-1", generation: "1" }],
      ),
      [
        { status: "uncertain", hasForegroundTurn: false },
        { status: "uncertain", hasForegroundTurn: false },
      ],
    );
    assert.deepEqual(
      reconcileManagedAttempts(
        [{ phase: "completed", agentId: "pi-1", providerGeneration: 1, turns: [] }],
        [
          { id: "pi-1", generation: "1" },
          { id: "pi-1", generation: "1" },
        ],
      ),
      [{ status: "uncertain", hasForegroundTurn: false }],
    );
  });

  it("settles a failed product when only dormant scheduling rows remain outside foreground attempts", () => {
    assert.deepEqual(
      decideOwnership({
        workflowStatus: "failed",
        actors: [{ status: "idle", activeTurn: null, pendingPermissions: [] }],
        attempts: [],
      }),
      { kind: "settled_terminal", productSucceeded: false },
    );
  });

  it("accepts the observed Goose unknown-detail shell shape only for the exact command", () => {
    const request = {
      name: "shell · cat probe.txt probe-result.txt",
      detail: {
        type: "unknown" as const,
        input: { command: "cat probe.txt probe-result.txt" },
      },
    };
    assert.equal(strictPermissionShellCommand(request, "/owned"), "cat probe.txt probe-result.txt");
    assert.equal(
      matchesExactPermissionShellCommand(request, "cat probe.txt probe-result.txt", "/owned"),
      true,
    );
  });

  it("rejects unknown details with extra input keys or a mismatched advertised name", () => {
    assert.equal(
      strictPermissionShellCommand(
        {
          name: "shell · cat probe.txt",
          detail: {
            type: "unknown",
            input: { command: "cat probe.txt", cwd: "/tmp" },
          },
        },
        "/owned",
      ),
      null,
    );
    assert.equal(
      strictPermissionShellCommand(
        {
          name: "shell · cat other.txt",
          detail: { type: "unknown", input: { command: "cat probe.txt" } },
        },
        "/owned",
      ),
      null,
    );
  });

  it("requires a normalized shell request to use the phase-owned cwd", () => {
    assert.equal(
      strictPermissionShellCommand(
        { name: "shell", detail: { type: "shell", command: "cat probe.txt", cwd: "/other" } },
        "/owned",
      ),
      null,
    );
  });

  it("does not admit a combined command where one exact reviewed command is required", () => {
    assert.equal(
      matchesExactPermissionShellCommand(
        {
          name: "shell · cat probe.txt && env",
          detail: {
            type: "unknown",
            input: { command: "cat probe.txt && env" },
          },
        },
        "cat probe.txt",
        "/owned",
      ),
      false,
    );
  });
});
