import { describe, expect, test } from "vitest";
import {
  composeStartGoal,
  parsePrRef,
  recoverCanOpenPrior,
  recoverLead,
  recoverPrimaryLabel,
  shouldAskRecover,
  startFollowUps,
  startHintPackId,
  startLead,
  startPackId,
  startReplyAfterShare,
  startWorkItemActionLabel,
} from "./factory-start.shared";

describe("startFollowUps", () => {
  test("waits for a goal before asking who it is for", () => {
    expect(startFollowUps("")).toEqual([]);
    expect(startFollowUps("   ")).toEqual([]);
  });

  test("asks who it is for when the goal does not say", () => {
    const questions = startFollowUps("a fairytale todo app");
    expect(questions).toHaveLength(1);
    expect(questions[0]?.id).toBe("audience");
    expect(questions[0]?.options).toHaveLength(3);
  });

  test("skips audience when the goal already names who", () => {
    expect(startFollowUps("todo app for senior citizens")).toEqual([]);
  });

  test("skips audience when the goal is a pull request", () => {
    expect(startFollowUps("https://github.com/acme/app/pull/12")).toEqual([]);
    expect(startFollowUps("Fix the health check in PR #12")).toEqual([]);
    expect(startFollowUps("https://github.com/acme/app/issues/44")).toEqual([]);
    expect(startFollowUps("https://linear.app/kalmantic/issue/KAL-123")).toEqual([]);
  });

  test("skips audience on the PR Floor even without a pull URL", () => {
    expect(startFollowUps("fix the empty echo", "pr")).toEqual([]);
  });
});

describe("parsePrRef", () => {
  test("reads a GitHub pull URL, including /files", () => {
    expect(parsePrRef("please take https://github.com/acme/app/pull/12/files")).toEqual({
      number: 12,
      url: "https://github.com/acme/app/pull/12",
      source: "github-pull",
      key: "12",
    });
  });

  test("reads a GitHub issue URL onto the maker-checker pack", () => {
    expect(parsePrRef("https://github.com/acme/app/issues/44")).toEqual({
      number: 44,
      url: "https://github.com/acme/app/issues/44",
      source: "github-issue",
      key: "44",
    });
  });

  test("reads a Linear issue URL onto the maker-checker pack", () => {
    expect(parsePrRef("see https://linear.app/kalmantic/issue/KAL-123/login-sso")).toEqual({
      number: 123,
      url: "https://linear.app/kalmantic/issue/KAL-123",
      source: "linear",
      key: "KAL-123",
    });
  });

  test("reads PR #N and pull request N", () => {
    expect(parsePrRef("see PR #994")).toEqual({
      number: 994,
      url: null,
      source: "github-pull",
      key: "994",
    });
    expect(parsePrRef("open pull request 8")).toEqual({
      number: 8,
      url: null,
      source: "github-pull",
      key: "8",
    });
  });

  test("keeps Work this PR for GitHub pulls and Work this ticket for issues", () => {
    expect(
      startWorkItemActionLabel({
        number: 12,
        url: "https://github.com/acme/app/pull/12",
        source: "github-pull",
        key: "12",
      }),
    ).toBe("Work this PR");
    expect(
      startWorkItemActionLabel({
        number: 123,
        url: "https://linear.app/kalmantic/issue/KAL-123",
        source: "linear",
        key: "KAL-123",
      }),
    ).toBe("Work this ticket");
  });
});

describe("start pack", () => {
  test("routes a PR path to the pull-request pack", () => {
    expect(startPackId("pr")).toBe("pull-request.v1");
    expect(startPackId("prototype")).toBe("software-application.v1");
    expect(startHintPackId("https://github.com/acme/app/pull/12")).toBe("pull-request.v1");
    expect(startHintPackId("fairytale todos")).toBe("software-application.v1");
  });

  test("routes a GitHub issue or Linear issue to the pull-request pack", () => {
    expect(startHintPackId("https://github.com/acme/app/issues/44")).toBe("pull-request.v1");
    expect(startHintPackId("https://linear.app/kalmantic/issue/KAL-123")).toBe("pull-request.v1");
    expect(startHintPackId("fix the empty echo", "pr")).toBe("pull-request.v1");
  });

  test("keeps a prepared template pack visible and sends it back on start", () => {
    expect(startHintPackId("fairytale todos", "app", "app-maker-checker.v1")).toBe(
      "app-maker-checker.v1",
    );
    expect(startPackId("build", "app-maker-checker.v1")).toBe("app-maker-checker.v1");
  });
});

describe("composeStartGoal", () => {
  test("puts Prototype first above the user's words", () => {
    expect(
      composeStartGoal({
        threadGoal: "fairytale todos",
        audience: "customers",
        path: "prototype",
      }),
    ).toBe(
      "Prototype first. After design, show a clickable version, then finish the rest of the squad.\nWho it's for: customers.\n\nfairytale todos",
    );
  });

  test("puts Build then change above the user's words", () => {
    expect(
      composeStartGoal({
        threadGoal: "fairytale todos",
        audience: null,
        path: "build",
      }),
    ).toBe("Build the app, then change it from Agent Squad.\n\nfairytale todos");
  });

  test("puts maker-checker above a pull request", () => {
    expect(
      composeStartGoal({
        threadGoal: "https://github.com/acme/app/pull/12",
        audience: null,
        path: "pr",
      }),
    ).toBe(
      "Work this pull request with independent maker-checker: approach, then the change.\n\nhttps://github.com/acme/app/pull/12",
    );
  });
});

describe("start recover", () => {
  test("asks when a prior Factory exists", () => {
    expect(
      shouldAskRecover({
        health: "valid",
        items: [{ factoryId: "factory_abc", status: "needs_attention", goal: "todos" }],
      }),
    ).toBe(true);
    expect(shouldAskRecover({ health: "absent", items: [] })).toBe(false);
    expect(shouldAskRecover({ health: "corrupt", items: [] })).toBe(true);
    expect(recoverLead("valid")).toContain("already ran");
    expect(recoverLead("valid", "archived")).toContain("checkpoint");
    expect(recoverLead("corrupt")).toContain("confirm recovery");
    expect(recoverLead("unsupported_version")).toContain("unsupported configuration version");
    expect(recoverCanOpenPrior("valid")).toBe(true);
    expect(recoverCanOpenPrior("corrupt")).toBe(false);
    expect(recoverCanOpenPrior("unsupported_version")).toBe(false);
    expect(recoverPrimaryLabel("archived")).toBe("Restart");
    expect(recoverPrimaryLabel("failed")).toBe("Resume");
    expect(recoverPrimaryLabel("running")).toBe("Continue this Factory");
    expect(recoverPrimaryLabel("verified")).toBe("Continue this Factory");
    expect(recoverPrimaryLabel("verified_with_gaps")).toBe("Continue this Factory");
  });
});

describe("startReplyAfterShare", () => {
  test("points at follow-ups then the path", () => {
    expect(startReplyAfterShare({ hasFollowUp: true, goal: "fairytale todos" })).toContain(
      "Prototype first",
    );
    expect(startReplyAfterShare({ hasFollowUp: false, goal: "fairytale todos" })).toContain(
      "Build then change",
    );
  });

  test("names maker-checker when the share is a pull request", () => {
    expect(
      startReplyAfterShare({
        hasFollowUp: true,
        goal: "https://github.com/acme/app/pull/12",
      }),
    ).toBe("This is a pull request. Factory sizes the local diff, then maker-checker solves it.");
  });

  test("names maker-checker when the PR Floor gets a free-text goal", () => {
    expect(
      startReplyAfterShare({
        hasFollowUp: true,
        goal: "fix the empty echo",
        workflow: "pr",
      }),
    ).toBe("Factory sizes the local change, then maker-checker on approach and the change.");
  });
});

describe("startLead", () => {
  test("invites a GitHub pull, GitHub issue, or Linear issue before anything is typed", () => {
    expect(startLead("")).toContain("Linear issue");
  });

  test("names sizing when the draft is a pull request", () => {
    expect(startLead("PR #12")).toContain("sizes the diff");
  });

  test("names maker-checker when the draft is a Linear issue", () => {
    expect(startLead("https://linear.app/kalmantic/issue/KAL-123")).toContain("ticket");
  });

  test("asks for a pull URL on the PR Floor before anything is typed", () => {
    expect(startLead("", "pr")).toContain("maker-checker on approach and the change");
    expect(startLead("", "pr")).not.toContain("pick a path");
  });
});
