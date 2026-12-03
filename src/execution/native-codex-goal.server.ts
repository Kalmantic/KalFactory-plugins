import { setTimeout as delay } from "node:timers/promises";
import type { HostedAgent } from "./agent-host.shared";
import { StationExecutorError } from "./openkals-station.server";

export async function settleNativeCodexGoal(
  agent: HostedAgent,
  input: { goalId: string; objective: string },
  signal: AbortSignal,
): Promise<void> {
  try {
    if (signal.aborted) throw new Error("Factory was stopped before goal settlement");
    if (!agent.nativeCodexGoal) throw new Error("Native goal completion is unavailable");
    await agent.nativeCodexGoal.complete(input);
    const deadline = Date.now() + 15_000;
    do {
      if (signal.aborted) throw new Error("Factory stopped while settling the native goal");
      const current = await agent.refresh();
      if (
        !current ||
        current.id !== agent.id ||
        current.workerCleanupUnconfirmed ||
        current.nativeGoalUnsettled
      )
        throw new Error("The completed native goal's worker state is unconfirmed");
      if (current.status === "idle" || current.status === "closed") return;
      if (current.status !== "running") throw new Error("The native goal's worker did not settle");
      await delay(100, undefined, { signal });
    } while (Date.now() < deadline);
    throw new Error("The completed native goal still has a running turn");
  } catch (error) {
    // Do not cancel/archive here: a newer user goal or prompt may have replaced
    // this phase. Keep its history and block the handoff until ownership is clear.
    throw new StationExecutorError(
      "native_goal_settlement_unconfirmed",
      `Factory could not confirm native goal completion. The next phase was not started. ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
