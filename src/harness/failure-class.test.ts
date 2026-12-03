import { describe, expect, test } from "vitest";
import {
  classifyProviderFailure,
  isStandaloneProviderLimitNotice,
  isWorkerCleanupUnconfirmed,
  providerFailureLooksLikeQuota,
} from "./failure-class.shared";

describe("provider limit notices", () => {
  test("a Claude session limit is a provider stop, not a missing receipt", () => {
    expect(isStandaloneProviderLimitNotice("You've hit your session limit · resets 3pm")).toBe(
      true,
    );
    expect(providerFailureLooksLikeQuota("You've hit your session limit")).toBe(true);
  });

  test("a plan's weekly limit is a provider stop", () => {
    expect(
      providerFailureLooksLikeQuota(
        "Rate limit exceeded: Weekly/Monthly Limit Exhausted. Your limit will reset at 2026-11-14 02:36:35",
      ),
    ).toBe(true);
    expect(providerFailureLooksLikeQuota("You've reached your weekly limit.")).toBe(true);
  });

  test("a station's own words about sessions are not a limit", () => {
    expect(providerFailureLooksLikeQuota("The session list now has a limit of ten rows.")).toBe(
      false,
    );
    expect(
      isStandaloneProviderLimitNotice('## Summary\n\nI built the session page.\n\n{"ok":true}'),
    ).toBe(false);
  });
});

describe("terminal agent process failures", () => {
  test.each([
    "OpenCode helper process-tree",
    "Station tool",
    "Pi tool",
    "[PI_FACTORY_GOAL_CLEANUP_UNCONFIRMED] Pi tool",
  ])("cleanup uncertainty outranks quota for %s diagnostics", (owner) => {
    expect(
      classifyProviderFailure({
        status: "error",
        source: "turn",
        error: `${owner} cleanup is unconfirmed. Usage limit reached.`,
      }),
    ).toBe("unknown");
  });
  test.each([
    "Claude Code process exited with code 1",
    "Claude Code process terminated by signal SIGTERM",
    "Claude stopped unexpectedly (signal SIGTERM). Any background work was terminated.",
    "Claude stopped unexpectedly (exit code 1). Any background work was terminated.",
  ])("recognizes the host runtime diagnostic: %s", (error) => {
    expect(classifyProviderFailure({ status: "error", error, source: "turn" })).toBe(
      "process_crash",
    );
  });
  test("preserves quota classification when stderr explains a process exit", () => {
    expect(
      classifyProviderFailure({
        status: "error",
        error: "Claude Code process exited with code 1: usage limit reached",
        source: "turn",
      }),
    ).toBe("quota");
  });
});

test.each([
  "Claude Code process terminated by signal SIGKILL",
  "Claude Code process exited with code 1: usage limit reached",
])("cleanup uncertainty outranks provider classification (%s)", (diagnostic) => {
  expect(
    classifyProviderFailure({
      status: "error",
      source: "turn",
      error: `Claude tool cleanup is unconfirmed. ${diagnostic}`,
    }),
  ).toBe("unknown");
});

test.each([
  "[PI_FACTORY_GOAL_CLEANUP_UNCONFIRMED] Factory Pi session shutdown could not confirm process-tree cleanup. Usage limit reached.",
  "Request failed: [PI_FACTORY_GOAL_CLEANUP_UNCONFIRMED] Factory Pi goal setup failed. Usage limit reached.",
  "Request failed: Pi tool cleanup is unconfirmed. Usage limit reached.",
])("Pi ownership failures outrank provider quota (%s)", (error) => {
  expect(isWorkerCleanupUnconfirmed(error)).toBe(true);
  expect(classifyProviderFailure({ status: "error", error, source: "turn" })).toBe("unknown");
});
