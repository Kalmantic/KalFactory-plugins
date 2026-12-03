import type { HostedAgent } from "./agent-host.shared";
import { StationExecutorError } from "./openkals-station.server";

/** A foreground interrupt is not a receipt that the goal and all tools stopped. */
export async function retireProviderForRecovery(
  agent: Pick<HostedAgent, "retire">,
  input: { expectedMessageId: string; expectedBinding: string; timeoutMs: number },
): Promise<void> {
  if (!agent.retire)
    throw new StationExecutorError(
      "host_update_required",
      "Update the host to confirm worker retirement before automatic recovery.",
    );
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      agent.retire({
        expectedMessageId: input.expectedMessageId,
        expectedBinding: input.expectedBinding,
      }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("Worker retirement acknowledgement timed out")),
          input.timeoutMs,
        );
      }),
    ]);
    if (result.kind === "changed")
      throw new StationExecutorError(
        "station_recovery_changed",
        "Newer agent activity replaced this recovery. Its conversation and work were preserved.",
      );
    if (result.kind !== "retired") throw new Error("Worker retirement was not acknowledged");
  } catch (error) {
    if (error instanceof StationExecutorError) throw error;
    if (error instanceof Error && "code" in error && error.code === "host_update_required")
      throw new StationExecutorError("host_update_required", error.message);
    throw new StationExecutorError(
      "station_worker_cleanup_uncertain",
      "Station tool cleanup is unconfirmed. A shell or external tool may still be running. Inspect and stop that work before retrying.",
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
}
