/**
 * Each station's recorded plan for the Floor, read from the plugin while the Floor is open.
 * A live run refreshes it every few seconds; a settled run reads it once.
 */
import { useEffect, useRef, useState } from "react";
import { useRpc } from "@openkals/plugin";
import { factoryStationPlansRpc } from "./factory-rpc.shared";
import type { StationPlan } from "./projections/station-plan.shared";

const POLL_MS = 10_000;
const EMPTY: ReadonlyMap<string, StationPlan> = new Map();

export interface StationPlansScope {
  cwd: string;
  workspaceId: string;
  factoryId: string;
}

export function useStationPlans(
  scope: StationPlansScope | null,
  live: boolean,
  /** A new revision re-reads at once: a station finished or started. */
  revision: number | undefined,
): ReadonlyMap<string, StationPlan> {
  const rpc = useRpc(factoryStationPlansRpc);
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const [plans, setPlans] = useState<{ key: string; plans: ReadonlyMap<string, StationPlan> }>({
    key: "",
    plans: EMPTY,
  });
  const key = scope ? `${scope.cwd}\u0000${scope.workspaceId}\u0000${scope.factoryId}` : "";

  useEffect(() => {
    if (!scope) return;
    let alive = true;
    const read = async () => {
      try {
        const result = await rpcRef.current(scope);
        if (!alive || !result?.ok || result.factoryId !== scope.factoryId) return;
        setPlans({
          key,
          plans: new Map(result.plans.map((record) => [record.stationId, record.plan])),
        });
      } catch {
        // No plan read: the Floor shows stations without one.
      }
    };
    void read();
    const timer = live ? setInterval(() => void read(), POLL_MS) : null;
    return () => {
      alive = false;
      if (timer) clearInterval(timer);
    };
    // The scope's fields are in its key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, live, revision]);

  return plans.key === key ? plans.plans : EMPTY;
}
