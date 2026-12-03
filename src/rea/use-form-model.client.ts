import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useRpc } from "@openkals/plugin";
import {
  reaAvailabilityRpc,
  reaVerifyRpc,
  reaStartRpc,
  reaGetRpc,
  reaCancelRpc,
} from "./contracts.shared";
import { openReaForm, type ReaFormOwner } from "./form-model.client";
/** Mechanical RPC/lifetime adapter. A new owner is a keyed mount in the panel. */
export function useReaForm(owner: ReaFormOwner) {
  const availability = useRpc(reaAvailabilityRpc),
    verify = useRpc(reaVerifyRpc),
    start = useRpc(reaStartRpc),
    get = useRpc(reaGetRpc),
    cancel = useRpc(reaCancelRpc);
  const ports = useMemo(
    () => ({ availability, verify, start, get, cancel }),
    [availability, verify, start, get, cancel],
  );
  const [model] = useState(() => openReaForm(owner, ports));
  useEffect(() => {
    model.replacePorts(ports);
  }, [model, ports]);
  useEffect(() => {
    model.attach();
    void model.refreshAvailability();
    return () => model.close();
  }, [model]);
  const state = useSyncExternalStore(model.subscribe, model.getState, model.getState);
  return { model, state };
}
