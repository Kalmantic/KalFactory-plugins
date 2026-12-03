import React, { useMemo } from "react";
import { useWorkspace, type PluginWorkspacePanelProps } from "@openkals/plugin";
import { Pressable, ScrollView, Text, View } from "react-native";
import {
  createFloorStyles,
  Field,
  PrimaryButton,
  SecondaryButton,
} from "../factory-floor-kit.client";
import { REA_LIMITS, REA_VERSION, reaMessages, type ReaPublicJob } from "./contracts.shared";
import { useReaForm } from "./use-form-model.client";
export function FactoryReaPanel(props: PluginWorkspacePanelProps) {
  const workspace = useWorkspace(props.workspaceId, (value) => ({
    directory: value.directory,
    projectId: value.projectId,
    root: value.projectRootPath,
    kind: value.kind,
  }));
  const key = JSON.stringify([props.host.id, props.workspaceId, workspace]);
  return <ReaPanel key={key} {...props} directory={workspace?.directory ?? ""} />;
}
const jobText: Record<ReaPublicJob["state"], string> = {
  verifying: "Verifying bundled runtime…",
  verified: "Bundled runtime verified.",
  validating: "Validating selected workspace…",
  capturing: "Capturing static source…",
  running: "Analyzing static source…",
  cancelling: "Cancelling and closing owned resources…",
  ready: "Static report ready.",
  partial: "Partial static report ready.",
  cancelled: "Analysis cancelled.",
  error: "Analysis failed.",
  cleanup_incomplete: "Cleanup is incomplete. New analysis is blocked.",
};
function ReaPanel({
  theme,
  layout,
  host,
  workspaceId,
  directory,
}: PluginWorkspacePanelProps & { directory: string }) {
  const styles = useMemo(() => createFloorStyles(theme, layout.compact), [theme, layout.compact]);
  const { model, state } = useReaForm({ hostId: host.id, workspaceId, cwd: directory });
  const report = state.job?.report;
  const status = state.readingAvailability
    ? "Reading runtime availability…"
    : state.job
      ? jobText[state.job.state]
      : state.availability?.state === "ready"
        ? "Bundled runtime is ready for a fresh authenticated analysis."
        : state.availability?.reason === "unsupported_platform"
          ? reaMessages.unsupported_platform
          : state.availability?.reason === "quarantined"
            ? reaMessages.quarantined
            : "Verify this host’s bundled runtime before analysis.";
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.pad}>
      <View style={styles.panel}>
        <Text style={styles.kicker}>Experimental · Static directory analysis</Text>
        <Text style={styles.title}>REA</Text>
        <Text style={styles.body}>
          Inspect already-extracted JavaScript without launching it. Static findings are untrusted
          reference context, not security approval or delivery verification.
        </Text>
        <Text style={styles.muted}>Bundled rea-agents {REA_VERSION}</Text>
        <Text style={styles.body} accessibilityLiveRegion="polite">
          {status}
        </Text>
        {state.error ? (
          <Text style={styles.danger} accessibilityRole="alert">
            {reaMessages[state.error]}
          </Text>
        ) : null}
        {state.job?.code && state.job.state === "error" ? (
          <Text style={styles.danger} accessibilityRole="alert">
            The analysis could not produce a validated static report.
          </Text>
        ) : null}
        <View style={styles.row}>
          <SecondaryButton
            styles={styles}
            label="Verify bundled runtime"
            disabled={!state.canVerify}
            onPress={() => {
              void model.verify();
            }}
          />
          <SecondaryButton
            styles={styles}
            label="Refresh availability"
            disabled={state.readingAvailability || state.starting}
            onPress={() => {
              void model.refreshAvailability();
            }}
          />
        </View>
        <Text style={styles.body}>Extracted directory relative to this workspace</Text>
        <Field
          styles={styles}
          accessibilityLabel="Extracted directory"
          value={state.target}
          onChangeText={(value) => model.setTarget(value)}
          editable={!state.starting && !state.activeJobId}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="src"
        />
        <Pressable
          accessibilityRole="checkbox"
          accessibilityLabel="Consent to static analysis"
          aria-checked={state.consent}
          accessibilityState={{
            checked: state.consent,
            disabled:
              state.availability?.state !== "ready" || !!state.activeJobId || state.starting,
          }}
          disabled={state.availability?.state !== "ready" || !!state.activeJobId || state.starting}
          onPress={() => model.setConsent(!state.consent)}
        >
          <Text style={styles.body}>
            {state.consent ? "☑" : "☐"} I consent to copying this bounded directory for static
            analysis.
          </Text>
        </Pressable>
        <View style={styles.row}>
          <PrimaryButton
            styles={styles}
            label="Analyze extracted directory"
            disabled={!state.canSubmit}
            onPress={() => {
              void model.analyze();
            }}
          />
          <SecondaryButton
            styles={styles}
            label="Cancel analysis"
            disabled={!state.canCancel}
            onPress={() => {
              void model.cancel();
            }}
          />
          <SecondaryButton
            styles={styles}
            label="Recover latest analysis"
            disabled={state.readingJob || state.starting}
            onPress={() => {
              void model.recover();
            }}
          />
        </View>
        {state.admissionUncertain ? (
          <Text style={styles.muted}>
            The start response is unresolved. Recover the latest owned analysis before starting
            another.
          </Text>
        ) : null}
        <Text style={styles.muted}>
          Limits: {REA_LIMITS.files} files, {REA_LIMITS.entries} entries, 16 MiB total, 2 MiB per
          file, depth {REA_LIMITS.depth}. Links and reserved or credential-like files are rejected.
        </Text>
        {report ? (
          <View style={styles.panel} testID="rea-static-report">
            <Text style={styles.title}>
              {report.state === "partial" ? "Partial static report" : "Static report"}
            </Text>
            <Text style={styles.body}>Untrusted static observations · {report.source.label}</Text>
            <Text style={styles.body}>
              {report.source.fileCount} files · {report.statistics.parsed_javascript_files}{" "}
              JavaScript files parsed · {report.statistics.parse_failures} parse failures
            </Text>
            <Text style={styles.body}>
              Application coverage: {report.coverage.application.status}. Semantic coverage:{" "}
              {report.coverage.semantic.status}. Unknowns: {report.coverage.semanticUnknownCount}.
            </Text>
            {report.limitations.map((value, index) => (
              <Text key={index} style={styles.muted}>
                {value}
              </Text>
            ))}
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}
