import { useRpc } from "@openkals/plugin";
import { useState } from "react";
import { factoryRunMedicRequestRpc } from "./contracts.shared";

/** The Floor's Heal button: asks Factory Medic to look at this run now. */
export function useMedicHeal(cwd: string, workspaceId?: string | null) {
  const requestRpc = useRpc(factoryRunMedicRequestRpc);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const heal = async (factoryId: string) => {
    if (busy) return;
    setBusy(true);
    setNote(null);
    try {
      const result = await requestRpc({
        cwd,
        ...(workspaceId ? { workspaceId } : {}),
        factoryId,
      });
      setNote(
        result.ok
          ? "Medic will look at this run within half a minute."
          : (result.message ?? "Could not reach Medic. Try again."),
      );
    } catch (error) {
      setNote(error instanceof Error ? error.message : "Could not reach Medic. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return { heal, busy, note };
}
