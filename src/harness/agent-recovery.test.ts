import { describe, expect, test } from "vitest";
import { resolveRecovery, type RecoveryInput } from "./agent-recovery.shared";

const ZAI = "pi/zai-coding-cn/glm-5.3-flash";
const ZAI_OTHER = "pi/zai-coding-cn/glm-5.2";
const MINIMAX = "pi/minimax/MiniMax-M3.1-Flash";
const GOOSE = "factory-goose/zai_coding_plan/glm-5.3";
const CLAUDE = "claude/claude-opus-5";

function input(overrides: Partial<RecoveryInput> = {}): RecoveryInput {
  return {
    failed: ZAI,
    failure: "authentication",
    attempted: [],
    candidates: [ZAI, ZAI_OTHER, MINIMAX, GOOSE],
    catalogBindings: [ZAI, ZAI_OTHER, MINIMAX, GOOSE],
    providers: [
      { id: "pi", enabled: true, ready: true },
      { id: "factory-goose", enabled: true, ready: true },
    ],
    usage: null,
    sameModelRetries: 0,
    ...overrides,
  };
}

describe("one recovery decision for every Factory agent", () => {
  test("a sign-in failure moves off the whole account to the next signed-in model", () => {
    expect(resolveRecovery(input())).toMatchObject({ kind: "switch", to: MINIMAX });
  });

  test("a transient failure retries the same model once, then moves", () => {
    expect(resolveRecovery(input({ failure: "service" }))).toMatchObject({
      kind: "retry",
      binding: ZAI,
    });
    expect(resolveRecovery(input({ failure: "service", sameModelRetries: 1 }))).toMatchObject({
      kind: "switch",
      to: ZAI_OTHER,
    });
  });

  test("models that already failed in this recovery stay ruled out", () => {
    expect(
      resolveRecovery(input({ failed: MINIMAX, failure: "model_unavailable", attempted: [ZAI] })),
    ).toMatchObject({ kind: "switch", to: GOOSE });
  });

  test("a provider turned off or signed out is not a candidate", () => {
    expect(
      resolveRecovery(
        input({
          candidates: [ZAI, CLAUDE, MINIMAX],
          catalogBindings: [ZAI, CLAUDE, MINIMAX],
          providers: [
            { id: "pi", enabled: true, ready: true },
            { id: "claude", enabled: false, ready: true },
          ],
        }),
      ),
    ).toMatchObject({ kind: "switch", to: MINIMAX });
  });

  test("when every other model is over quota, it waits instead of failing", () => {
    expect(
      resolveRecovery(
        input({
          candidates: [ZAI, MINIMAX],
          catalogBindings: [ZAI, MINIMAX],
          failure: "quota",
          usage: [{ providerId: "pi", status: "available", windows: [{ remainingPct: 0 }] }],
        }),
      ),
    ).toMatchObject({ kind: "wait" });
  });

  test("when nothing is left it asks for the one thing that fixes it", () => {
    const decision = resolveRecovery(
      input({ candidates: [ZAI, ZAI_OTHER], catalogBindings: [ZAI, ZAI_OTHER] }),
    );
    expect(decision).toMatchObject({
      kind: "ask",
      action: "sign_in",
      providers: ["pi/zai-coding-cn"],
    });
    expect(decision.why).toContain("Sign in to pi/zai-coding-cn");
  });

  test("a model pinned by settings is not swapped", () => {
    expect(resolveRecovery(input({ pinned: true }))).toMatchObject({
      kind: "ask",
      action: "sign_in",
    });
    expect(resolveRecovery(input({ pinned: true, failure: "quota" }))).toMatchObject({
      kind: "wait",
    });
  });

  test("a refused permission asks, pointing at the access setting", () => {
    expect(resolveRecovery(input({ failure: "permission" }))).toMatchObject({
      kind: "ask",
      action: "permission",
    });
  });
});
