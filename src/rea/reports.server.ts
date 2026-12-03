import { REA_LIMITS, REA_VERSION, ReaReportSchema, utf8Size } from "./contracts.shared";
import { renderReport } from "./projection.shared";

/** Completed projections only. No target file, vendor process, live ownership or
 * lookup RPC is involved in searching these already-frozen reference bodies. */
export function createReaReportStore() {
  const reports = new Map<string, { workspaceId: string; title: string; text: string }>();
  return {
    add(value: unknown): void {
      const report = ReaReportSchema.parse(value);
      const text = renderReport(report);
      if (utf8Size(text) > REA_LIMITS.reportBytes)
        throw new Error("REA report exceeds the reference limit");
      if (reports.has(report.jobId))
        throw new Error("REA completed report identity already retained");
      reports.set(
        report.jobId,
        Object.freeze({
          workspaceId: report.source.workspaceId,
          title: `${report.source.label} · ${report.state}`,
          text,
        }),
      );
      if (reports.size > REA_LIMITS.reports) {
        const oldest = reports.keys().next().value;
        if (oldest !== undefined) reports.delete(oldest);
      }
    },
    // Internal text references only. Composer registration waits for a real
    // report-open URI contract; never fabricate an external navigation URL.
    search(query: string) {
      if (query.length > 200) throw new Error("REA report search is limited to 200 characters");
      const needle = query.trim().toLowerCase();
      return {
        items: [...reports]
          .filter(([, report]) => report.title.toLowerCase().includes(needle))
          .map(([id, report]) => ({
            id,
            title: report.title,
            subtitle: `Workspace ${report.workspaceId} · REA ${REA_VERSION} · frozen reference`,
            text: report.text,
            resourceType: "rea-analysis",
          })),
      };
    },
    clear(): void {
      reports.clear();
    },
  };
}
