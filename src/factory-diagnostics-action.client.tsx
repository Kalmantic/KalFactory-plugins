import { useState } from "react";
import { useRpc } from "@openkals/plugin";
import { downloadBase64File } from "./factory-diagnostics-download.shared";
import { factoryDiagnosticsExportRpc } from "./factory-rpc.shared";

const SHARE_HINT = "Attach it when you report the problem.";

/**
 * Run diagnostics: package what we need to patch a problem, save it where the
 * user can find it, and say what to do with it. Without a Factory id it
 * packages planning, so a brief whose planner failed can be reported too.
 */
export function useFactoryDiagnosticsExport(cwd: string) {
  const diagnosticsRpc = useRpc(factoryDiagnosticsExportRpc);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const run = async (factoryId?: string | null) => {
    if (busy) return;
    setBusy(true);
    setNote(null);
    try {
      const result = await diagnosticsRpc(factoryId ? { cwd, factoryId } : { cwd });
      if (!result.ok || !result.fileName) {
        setNote(result.message ?? "Diagnostics export failed");
        return;
      }
      const downloaded =
        typeof result.zipBase64 === "string" &&
        result.zipBase64.length > 0 &&
        downloadBase64File({
          fileName: result.fileName,
          base64: result.zipBase64,
          mimeType: "application/zip",
        });
      if (downloaded) {
        setNote(`Downloaded ${result.fileName}. ${SHARE_HINT}`);
      } else if (result.downloadPath) {
        setNote(`Saved to Downloads → ${result.downloadPath}. ${SHARE_HINT}`);
      } else if (result.zipPath) {
        setNote(`Saved → ${result.zipPath}. ${SHARE_HINT}`);
      } else {
        setNote(result.message ?? "Diagnostics export failed");
      }
    } catch (error) {
      setNote(error instanceof Error ? error.message : "Diagnostics export failed");
    } finally {
      setBusy(false);
    }
  };

  return { busy, note, run };
}
