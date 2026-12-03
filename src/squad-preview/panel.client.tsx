import React, { useEffect, useMemo, useRef, useState } from "react";
import { useRpc, type PluginWorkspacePanelProps } from "@openkals/plugin";
import { ScrollView, Text, View } from "react-native";
import { z } from "zod";
import { createFloorStyles, SecondaryButton } from "../factory-floor-kit.client";
import { FACTORY_INTAKE_PANEL_ID } from "../intake/ids.shared";
import { VersionedIdSchema } from "../ids.shared";
import type { FactoryTemplateV1 } from "../templates/template.shared";
import { squadPreviewRpc } from "./contracts.shared";

const Context = z.object({ templateId: VersionedIdSchema }).strict();
export function SquadPreviewPanel({
  workspaceId,
  panelContext,
  host,
  theme,
  layout,
}: PluginWorkspacePanelProps) {
  const styles = useMemo(() => createFloorStyles(theme, layout.compact), [theme, layout.compact]);
  const read = useRpc(squadPreviewRpc);
  const readRef = useRef(read);
  readRef.current = read;
  const parsed = Context.safeParse(panelContext);
  const templateId = parsed.success ? parsed.data.templateId : null;
  const ownerKey = JSON.stringify([host.id, workspaceId, templateId]);
  const [state, setState] = useState<{
    ownerKey?: string;
    template?: FactoryTemplateV1;
    error?: string;
  }>({});
  useEffect(() => {
    let active = true;
    setState({});
    if (!templateId) {
      setState({ ownerKey, error: "This squad link is invalid." });
      return;
    }
    void readRef
      .current({ workspaceId, templateId })
      .then((result) => {
        if (active)
          setState(
            result.ok
              ? { ownerKey, template: result.template }
              : { ownerKey, error: result.message },
          );
      })
      .catch((error: unknown) => {
        if (active)
          setState({
            ownerKey,
            error: error instanceof Error ? error.message : "Unable to load this squad.",
          });
      });
    return () => {
      active = false;
    };
  }, [workspaceId, templateId, ownerKey]);
  const template = state.ownerKey === ownerKey ? state.template : undefined;
  const error = state.ownerKey === ownerKey ? state.error : undefined;
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.pad}>
      <View style={styles.panel}>
        <Text style={styles.kicker}>Factory floor · Saved squad</Text>
        {error ? (
          <Text style={styles.danger} accessibilityRole="alert">
            {error}
          </Text>
        ) : null}
        {!error && !template ? <Text style={styles.body}>Loading squad…</Text> : null}
        {template ? (
          <>
            <Text style={styles.title}>{template.name}</Text>
            <Text style={styles.body}>{template.description}</Text>
            <Text style={styles.muted}>
              This is a read-only preview. Opening it does not start a run.
            </Text>
            {template.stations.map((station) => {
              const model = station.modelChoice ?? template.defaultModelChoice;
              return (
                <View key={station.id} style={styles.card}>
                  <Text style={styles.headline}>
                    {station.name} · {station.role}
                  </Text>
                  <Text style={styles.body}>
                    Model: {model.mode === "auto" ? "Automatic" : model.binding}
                  </Text>
                  <Text style={styles.muted}>Authority: {station.authority}</Text>
                  <Text style={styles.body}>{station.instructions}</Text>
                  {(template.roleCitations?.[station.id] ?? []).map((citation) => (
                    <Text
                      style={styles.muted}
                      key={`${citation.agentId}:${citation.sequenceStart}:${citation.sequenceEnd}`}
                    >
                      Source: {citation.title} · messages {citation.sequenceStart}–
                      {citation.sequenceEnd} · {citation.timestamp}
                    </Text>
                  ))}
                </View>
              );
            })}
            <SecondaryButton
              styles={styles}
              label="Plan a run"
              onPress={() => host.openWorkspace(workspaceId, FACTORY_INTAKE_PANEL_ID)}
            />
            <Text style={styles.muted}>Choose this squad in planning before starting a run.</Text>
          </>
        ) : null}
      </View>
    </ScrollView>
  );
}
