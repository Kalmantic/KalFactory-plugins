import { describe, expect, test } from "vitest";
import type { FactoryIntakeStateV1, FactoryIntakeStateV2 } from "./contracts.shared";
import {
  createFactoryIntakeReviewDraftSession,
  factoryIntakeReviewDraftSession,
  isCurrentIntakeReview,
} from "./review-draft.shared";

const DIGEST = "a".repeat(64);

function intake(overrides: Partial<FactoryIntakeStateV1> = {}): FactoryIntakeStateV1 {
  return {
    schemaVersion: 1,
    id: "intake_aaaaaaaaaaaaaaaaaaaaaaaa",
    requestId: "request-review-draft",
    fingerprint: DIGEST,
    status: "reviewed",
    revision: 4,
    workspaceId: "workspace-review-draft",
    cwd: "/tmp/review-draft",
    name: "Review draft",
    plannerAgentId: "agent-planner",
    template: {} as FactoryIntakeStateV1["template"],
    project: {} as FactoryIntakeStateV1["project"],
    title: "Review draft",
    initialGoal: "Build a review draft test",
    briefPath: ".openfactory/intake/brief.md",
    briefText: "# Brief",
    briefDigest: DIGEST,
    stagedDocuments: [],
    approval: null,
    factoryId: null,
    createdAt: "2026-09-06T00:00:00.000Z",
    updatedAt: "2026-09-06T00:00:00.000Z",
    ...overrides,
  };
}

function intakeV2(overrides: Partial<FactoryIntakeStateV2> = {}): FactoryIntakeStateV2 {
  return {
    schemaVersion: 2,
    id: "intake_bbbbbbbbbbbbbbbbbbbbbbbb",
    requestId: "request-review-draft-v2",
    fingerprint: DIGEST,
    status: "reviewed",
    revision: 4,
    workspaceId: "workspace-review-draft",
    cwd: "/tmp/review-draft-v2",
    name: "Review draft v2",
    plannerAgentId: "agent-planner",
    project: { kind: "new", name: "review-draft", parentDirectory: "/tmp" },
    title: "Review draft v2",
    briefPath: ".openfactory/intake/brief.md",
    recommendationPath: ".openfactory/intake/team.json",
    stagedDocuments: [],
    review: {
      sourceRevision: 4,
      briefText: "# Brief",
      briefDigest: DIGEST,
      recommendation: {
        schemaVersion: 1,
        status: "ready",
        openQuestions: [],
        rationale: "One Maker and one Checker fit this brief.",
        makers: [{ id: "maker", name: "Maker", responsibility: "Build it." }],
        checkers: [{ id: "checker", name: "Checker", responsibility: "Verify it." }],
      },
      recommendationDigest: "b".repeat(64),
      template: {} as NonNullable<FactoryIntakeStateV2["review"]>["template"],
      templateDigest: `sha256:${"c".repeat(64)}`,
    },
    approval: null,
    factoryId: null,
    createdAt: "2026-09-06T00:00:00.000Z",
    updatedAt: "2026-09-06T00:00:00.000Z",
    ...overrides,
  };
}

describe("isCurrentIntakeReview", () => {
  test("accepts the exact reviewed intake revision and digest", () => {
    const state = intake();
    expect(isCurrentIntakeReview(state, state)).toBe(true);
  });

  test.each([
    ["different intake", { id: "intake_bbbbbbbbbbbbbbbbbbbbbbbb" }],
    ["different revision", { revision: 5 }],
    ["different digest", { briefDigest: "b".repeat(64) }],
    ["planning intake", { status: "planning" }],
    ["starting intake", { status: "starting" }],
    ["started intake", { status: "started" }],
  ] as const)("rejects %s", (_label, overrides) => {
    const review = intake();
    expect(isCurrentIntakeReview(review, intake(overrides))).toBe(false);
  });

  test("rejects a v2 review when its recommended team changes", () => {
    const review = intakeV2();
    const current = intakeV2({
      review: { ...review.review!, recommendationDigest: "d".repeat(64) },
    });

    expect(isCurrentIntakeReview(review, current)).toBe(false);
  });
});

describe("FactoryIntakeReviewDraftSession", () => {
  test("keeps each session's unsent review edits separate", () => {
    const first = createFactoryIntakeReviewDraftSession();
    const second = createFactoryIntakeReviewDraftSession();
    first.write("same-host", "/same-project", {
      review: null,
      reviewOpen: true,
      approvedGoal: "unsent edit",
    });

    expect(first.read("same-host", "/same-project").approvedGoal).toBe("unsent edit");
    expect(second.read("same-host", "/same-project")).toEqual({
      review: null,
      reviewOpen: false,
      approvedGoal: "",
      modelEffort: "default",
    });
  });

  test("isolates drafts by host and cwd", () => {
    const hostA = "review-host-a";
    const hostB = "review-host-b";
    const cwdA = "/tmp/review-draft-a";
    const cwdB = "/tmp/review-draft-b";
    const reviewA = intake({ cwd: cwdA });
    const reviewB = intake({ cwd: cwdB });

    factoryIntakeReviewDraftSession.write(hostA, cwdA, {
      review: reviewA,
      reviewOpen: true,
      approvedGoal: "host A edit",
      modelEffort: "high",
    });
    factoryIntakeReviewDraftSession.write(hostA, cwdB, {
      review: reviewB,
      reviewOpen: false,
      approvedGoal: "host A other project",
      modelEffort: "low",
    });
    factoryIntakeReviewDraftSession.write(hostB, cwdA, {
      review: null,
      reviewOpen: false,
      approvedGoal: "host B",
      modelEffort: "xhigh",
    });

    expect(factoryIntakeReviewDraftSession.read(hostA, cwdA)).toMatchObject({
      review: reviewA,
      reviewOpen: true,
      approvedGoal: "host A edit",
      modelEffort: "high",
    });
    expect(factoryIntakeReviewDraftSession.read(hostA, cwdB)).toMatchObject({
      review: reviewB,
      reviewOpen: false,
      approvedGoal: "host A other project",
      modelEffort: "low",
    });
    expect(factoryIntakeReviewDraftSession.read(hostB, cwdA)).toMatchObject({
      review: null,
      reviewOpen: false,
      approvedGoal: "host B",
      modelEffort: "xhigh",
    });
  });

  test("does not share the stored draft object with a caller", () => {
    const host = "review-copy-host";
    const cwd = "/tmp/review-copy";
    const draft = { review: intake({ cwd }), reviewOpen: true, approvedGoal: "before" };
    factoryIntakeReviewDraftSession.write(host, cwd, draft);

    draft.reviewOpen = false;
    draft.approvedGoal = "caller changed";
    const read = factoryIntakeReviewDraftSession.read(host, cwd);
    expect(read.reviewOpen).toBe(true);
    expect(read.approvedGoal).toBe("before");

    read.reviewOpen = false;
    read.approvedGoal = "reader changed";
    expect(factoryIntakeReviewDraftSession.read(host, cwd)).toMatchObject({
      reviewOpen: true,
      approvedGoal: "before",
    });
  });

  test("retains visibility and unsent approved edits across reads", () => {
    const host = "review-retain-host";
    const cwd = "/tmp/review-retain";
    const review = intake({ cwd });
    factoryIntakeReviewDraftSession.write(host, cwd, {
      review,
      reviewOpen: true,
      approvedGoal: "edited outcome\n\nAcceptance criteria: visible",
      modelEffort: "medium",
    });

    expect(factoryIntakeReviewDraftSession.read(host, cwd)).toEqual({
      review,
      reviewOpen: true,
      approvedGoal: "edited outcome\n\nAcceptance criteria: visible",
      modelEffort: "medium",
    });
  });

  test("defaults legacy drafts and keeps effort isolated by host and cwd", () => {
    const legacyHost = "review-legacy-host";
    const otherHost = "review-other-host";
    const cwd = "/tmp/review-effort";
    factoryIntakeReviewDraftSession.write(legacyHost, cwd, {
      review: null,
      reviewOpen: false,
      approvedGoal: "legacy",
    });
    factoryIntakeReviewDraftSession.write(otherHost, cwd, {
      review: null,
      reviewOpen: false,
      approvedGoal: "other",
      modelEffort: "high",
    });

    expect(factoryIntakeReviewDraftSession.read(legacyHost, cwd).modelEffort).toBe("default");
    expect(factoryIntakeReviewDraftSession.read(otherHost, cwd).modelEffort).toBe("high");
    expect(
      factoryIntakeReviewDraftSession.read(otherHost, "/tmp/review-effort-other").modelEffort,
    ).toBe("default");
  });
});
