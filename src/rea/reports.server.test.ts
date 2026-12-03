import { describe, expect, it } from "vitest";
import {
  SemanticFamilies,
  REA_ARCHIVE_SHA256,
  utf8Size,
  ApplicationCoverageSchema,
} from "./contracts.shared";
import { projectEvidence, renderReport } from "./projection.shared";
import { createReaReportStore } from "./reports.server";

const digest = "a".repeat(64);
const inputPath = "/owned/job/input";
const source = {
  workspaceId: "workspace-a",
  label: "extracted",
  snapshotDigest: "b".repeat(64),
  fileCount: 1,
  bytes: 12,
};
const context = {
  jobId: "rea_test",
  source,
  inputPath,
  rawOutputSha256: "c".repeat(64),
  cleanupComplete: true as const,
};
function evidence() {
  const statistics = Object.fromEntries(
    [
      "relevant_files",
      "nested_asar_containers",
      "text_bytes_read",
      "invalid_utf8_files",
      "parsed_javascript_files",
      "visited_ast_nodes",
      "findings",
      "modules",
      "parse_failures",
    ].map((key) => [key, 0]),
  );
  const summary = {
    ...Object.fromEntries(
      [
        "browser_windows",
        "explicit_web_preferences",
        "preload_entrypoints",
        "context_bridge_apis",
        "exposed_api_members",
        "sender_validation_observations",
        "utility_processes",
        "resolved_utility_entrypoints",
        "native_addon_bindings",
        "resolved_native_addon_bindings",
      ].map((key) => [key, 0]),
    ),
    ipc: Object.fromEntries(
      [
        "operations",
        "literal_channels",
        "dynamic_channel_operations",
        "renderer_transmissions",
        "renderer_listeners",
        "main_handlers",
        "paired_renderer_transmissions",
        "ambiguous_renderer_transmissions",
        "unpaired_literal_renderer_transmissions",
      ].map((key) => [key, 0]),
    ),
  };
  return {
    evidence_id: `ev_${digest}`,
    operation: "analyze_javascript_application",
    predicate_type: "rea.javascript-application-analysis",
    provider: {
      id: "rea-javascript-application",
      name: "REA JavaScript application analyzer",
      version: "1",
    },
    confidence: "derived",
    authority: "shipped-artifact",
    analysis_profile: null,
    raw_result: null,
    subject: { format: "directory", digest: { sha256: digest }, local_path: inputPath },
    limitations: [],
    normalized_result: {
      input_path: inputPath,
      format: "directory",
      root_artifact_sha256: digest,
      inventory_manifest_id: `agm_${digest}`,
      inventory_graph_sha256: digest,
      integrity_contradictions: [],
      statistics,
      summary,
      graph: {
        graph_id: `jag_${digest}`,
        coverage: { status: "complete", truncated: false, omitted_count: 0, limits: [] },
        limitations: [],
      },
      semantic_graph: {
        application_graph_id: `jag_${digest}`,
        root_artifact_sha256: digest,
        unknowns: [],
        coverage: {
          status: "complete",
          truncated: false,
          omitted_nodes: 0,
          omitted_relations: 0,
          limits: [],
          families: SemanticFamilies.map((family) => ({
            family,
            status: "complete",
            retained_relations: 0,
            omitted_relations: 0,
            unknown_ids: [],
          })),
        },
        limitations: [],
      },
      limitations: [],
    },
  };
}
describe("REA bounded report projection and retention", () => {
  it("omits embedded private paths and rejects path-bearing limit names or direct retained text", () => {
    const value = evidence();
    const report = projectEvidence(
      { ...value, limitations: ["path=/Users/synthetic/private/file"] },
      context,
    );
    expect(renderReport(report)).not.toContain("/Users/");
    expect(report.omittedLimitations).toBe(1);
    const store = createReaReportStore();
    expect(() =>
      store.add({ ...report, limitations: ["path=/Users/synthetic/private/file"] }),
    ).toThrow();
    for (const privateText of ["/秘密/文件", "/😀", "\\\\synthetic\\private"]) {
      const projected = projectEvidence({ ...value, limitations: [privateText] }, context);
      expect(projected.omittedLimitations).toBe(1);
      expect(renderReport(projected)).not.toContain(privateText);
      expect(() => store.add({ ...projected, limitations: [privateText] })).toThrow();
    }
    expect(() =>
      store.add({
        ...report,
        coverage: {
          ...report.coverage,
          semantic: {
            ...report.coverage.semantic,
            limits: [{ name: "/Users/synthetic/private", value: 1, unit: "items" }],
          },
        },
      }),
    ).toThrow();
    expect(() =>
      projectEvidence(
        {
          ...value,
          normalized_result: {
            ...value.normalized_result,
            graph: {
              ...value.normalized_result.graph,
              coverage: {
                ...value.normalized_result.graph.coverage,
                limits: [{ name: "/Users/synthetic/private", value: 1, unit: "items" }],
              },
            },
          },
        },
        context,
      ),
    ).toThrow();
  });
  it("refuses forged ready projections and duplicate semantic families at retention admission", () => {
    const store = createReaReportStore();
    const report = projectEvidence(evidence(), context);
    const validPartialCoverage = ApplicationCoverageSchema.parse({
      status: "partial",
      truncated: false,
      omitted_count: 1,
      limits: [],
    });
    const duplicateFamilies = Array.from(
      { length: 12 },
      () => report.coverage.semantic.families[0],
    );
    expect(() =>
      store.add({
        ...report,
        coverage: {
          ...report.coverage,
          application: {
            ...validPartialCoverage,
          },
        },
      }),
    ).toThrow();
    expect(() =>
      store.add({
        ...report,
        coverage: {
          ...report.coverage,
          semantic: {
            ...report.coverage.semantic,
            families: duplicateFamilies,
          },
        },
      }),
    ).toThrow();
    expect(store.search("").items).toEqual([]);
  });
  it("projects actual direct Evidence field paths and distinct package/provider identities", () => {
    const value = evidence();
    value.normalized_result.statistics.modules = 3;
    const report = projectEvidence(value, context);
    expect(report.state).toBe("ready");
    expect(report.statistics.modules).toBe(3);
    expect(report.tool).toEqual({
      package: "rea-agents",
      version: "6.5.0",
      archiveSha256: REA_ARCHIVE_SHA256,
    });
    expect(report.evidence.artifactSha256).toBe(digest);
    expect(report.source.snapshotDigest).not.toBe(report.evidence.artifactSha256);
    expect(report.coverage.semanticUnknownCount).toBe(0);
    expect(renderReport(report)).toContain("Untrusted reference context");
    expect(renderReport(report)).not.toContain(inputPath);
  });
  it("refuses wrappers wrong identity paths digests missing counts and incomplete cleanup", () => {
    const value = evidence();
    for (const invalid of [
      { ok: true, data: value },
      { ...value, provider: { ...value.provider, version: "6.5.0" } },
      { ...value, raw_result: "untrusted" },
      { ...value, subject: { ...value.subject, local_path: "/other/input" } },
      { ...value, subject: { ...value.subject, digest: { sha256: "d".repeat(64) } } },
      {
        ...value,
        normalized_result: {
          ...value.normalized_result,
          statistics: { ...value.normalized_result.statistics, modules: undefined },
        },
      },
    ])
      expect(() => projectEvidence(invalid, context)).toThrowError(/cannot be used/u);
    expect(() => projectEvidence(value, { ...context, cleanupComplete: false })).toThrowError(
      /finished closing/u,
    );
  });
  it("preserves partial and unknown counts and discloses omitted private or oversized limitations", () => {
    const value = evidence();
    const changed = {
      ...value,
      limitations: [
        "Static observation only",
        `${inputPath}/private.js was omitted`,
        "/Users/synthetic/private/data",
        "😀".repeat(2000),
      ],
      normalized_result: {
        ...value.normalized_result,
        statistics: { ...value.normalized_result.statistics, parse_failures: 1 },
        graph: {
          ...value.normalized_result.graph,
          coverage: { status: "unknown", truncated: false, omitted_count: null, limits: [] },
        },
        semantic_graph: {
          ...value.normalized_result.semantic_graph,
          coverage: {
            ...value.normalized_result.semantic_graph.coverage,
            status: "partial",
            omitted_nodes: null,
          },
          unknowns: [{ unknown_id: `jsrg_unknown_${digest}` }],
        },
      },
    };
    const report = projectEvidence(changed, context);
    expect(report.state).toBe("partial");
    expect(report.coverage.application.omitted_count).toBeNull();
    expect(report.coverage.semantic.omitted_nodes).toBeNull();
    expect(report.coverage.semanticUnknownCount).toBe(1);
    expect(report.omittedLimitations).toBe(3);
    expect(renderReport(report)).not.toContain(inputPath);
    expect(renderReport(report)).not.toContain("/Users/synthetic");
    expect(utf8Size(renderReport(report))).toBeLessThanOrEqual(65536);
  });
  it("retains at most ten immutable completed snapshots and searches only frozen titles", () => {
    const store = createReaReportStore();
    const report = projectEvidence(evidence(), context);
    for (let index = 0; index < 11; index += 1)
      store.add({
        ...report,
        jobId: `rea_${index}`,
        source: { ...report.source, label: `app-${index}` },
      });
    expect(store.search("").items).toHaveLength(10);
    expect(store.search("app-0").items).toEqual([]);
    const selected = store.search("app-10").items[0];
    expect(selected.id).toBe("rea_10");
    expect(selected.text).toContain('Workspace: "workspace-a"');
    expect(selected.text).toContain("No product or security verification");
    report.limitations.push("Later external mutation");
    expect(selected.text).not.toContain("Later external mutation");
    expect(() => store.add({ ...report, cleanupComplete: false })).toThrow();
    store.clear();
    expect(store.search("").items).toEqual([]);
  });
});
