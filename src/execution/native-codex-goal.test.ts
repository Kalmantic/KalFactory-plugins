import { afterEach, expect, test, vi } from "vitest";
import { settleNativeCodexGoal } from "./native-codex-goal.server";
import type { HostedAgent, HostedAgentSnapshot } from "./agent-host.shared";

const input = { goalId: "phase1", objective: "Return the Phase 1 receipt" };
function fixture() {
  const snapshot: HostedAgentSnapshot = {
    id: "checker",
    status: "idle",
    provider: "codex/gpt-6-luna",
    labels: { pin: "preserved" },
    attentionReason: null,
  };
  const agent: HostedAgent = {
    id: snapshot.id,
    nativeCodexGoal: { start: vi.fn(), complete: vi.fn(async () => {}) },
    send: vi.fn(),
    waitForFinish: vi.fn(),
    cancel: vi.fn(),
    archive: vi.fn(),
    current: () => snapshot,
    refresh: vi.fn(async () => snapshot),
  };
  return { agent, snapshot };
}
afterEach(() => vi.useRealTimers());

test("confirms native completion and retains the idle conversation and model pin", async () => {
  const { agent, snapshot } = fixture();
  await settleNativeCodexGoal(agent, input, new AbortController().signal);
  expect(agent.nativeCodexGoal!.complete).toHaveBeenCalledWith(input);
  expect(snapshot).toMatchObject({
    status: "idle",
    provider: "codex/gpt-6-luna",
    labels: { pin: "preserved" },
  });
  expect(agent.archive).not.toHaveBeenCalled();
  expect(agent.cancel).not.toHaveBeenCalled();
});

test.each(["missing", "wrong-id", "fenced", "native-unsettled", "error"])(
  "refuses the next phase when refreshed worker evidence is %s",
  async (kind) => {
    const { agent, snapshot } = fixture();
    if (kind === "missing") agent.refresh = async () => null;
    if (kind === "wrong-id") snapshot.id = "new-checker";
    if (kind === "fenced") snapshot.workerCleanupUnconfirmed = true;
    if (kind === "native-unsettled") snapshot.nativeGoalUnsettled = true;
    if (kind === "error") snapshot.status = "error";
    await expect(
      settleNativeCodexGoal(agent, input, new AbortController().signal),
    ).rejects.toMatchObject({ code: "native_goal_settlement_unconfirmed" });
    expect(agent.archive).not.toHaveBeenCalled();
    expect(agent.cancel).not.toHaveBeenCalled();
  },
);

test("refuses an acknowledged completion whose existing turn keeps running", async () => {
  vi.useFakeTimers();
  const { agent, snapshot } = fixture();
  snapshot.status = "running";
  const result = expect(
    settleNativeCodexGoal(agent, input, new AbortController().signal),
  ).rejects.toMatchObject({ code: "native_goal_settlement_unconfirmed" });
  await vi.advanceTimersByTimeAsync(15_100);
  await result;
});

test("does not touch a native goal when Factory is already stopped", async () => {
  const { agent } = fixture();
  const abort = new AbortController();
  abort.abort();
  await expect(settleNativeCodexGoal(agent, input, abort.signal)).rejects.toMatchObject({
    code: "native_goal_settlement_unconfirmed",
  });
  expect(agent.nativeCodexGoal!.complete).not.toHaveBeenCalled();
});
