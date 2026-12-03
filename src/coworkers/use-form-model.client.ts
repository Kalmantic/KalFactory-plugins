import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useRpc, type PluginHost } from "@openkals/plugin";
import { coworkerLibraryGetRpc, coworkerSaveRpc, coworkerAssetPutRpc } from "./rpc.shared";
import { openCoworkerForm } from "./form-model.client";

export function useCoworkerForm(host: PluginHost) {
  const get = useRpc(coworkerLibraryGetRpc),
    save = useRpc(coworkerSaveRpc),
    put = useRpc(coworkerAssetPutRpc);
  const ports = useMemo(() => ({ get, save, put }), [get, save, put]);
  const [model] = useState(() => openCoworkerForm(ports));
  useEffect(() => model.replacePorts(ports), [model, ports]);
  useEffect(() => {
    model.attach();
    void model.refresh();
    return () => model.close();
  }, [model]);
  const state = useSyncExternalStore(model.subscribe, model.getState, model.getState);
  useEffect(
    () => host.setBeforeLeave?.(state.dirty || state.busy ? model.requestLeave : null),
    [host, model, state.dirty, state.busy],
  );
  return { model, state };
}
