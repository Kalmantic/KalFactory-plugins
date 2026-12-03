import { SemanticFamilies } from "./contracts.shared";
const digest = "a".repeat(64);
export function evidence(inputPath: string) {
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
