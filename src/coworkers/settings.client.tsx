import type { PluginSurfaceProps } from "@openkals/plugin";
import { useMemo, useState, type ReactNode } from "react";
import { Modal, Pressable, ScrollView, Text, View } from "react-native";
import {
  createFloorStyles,
  Field,
  PrimaryButton,
  SecondaryButton,
  type FloorStyles,
} from "../factory-floor-kit.client";
import { useCoworkerForm } from "./use-form-model.client";
import type { CoworkerDraft } from "./contracts.shared";

const row = {
  flexDirection: "row" as const,
  flexWrap: "wrap" as const,
  alignItems: "center" as const,
  gap: 8,
};
function Section({
  title,
  styles,
  children,
}: {
  title: string;
  styles: FloorStyles;
  children: ReactNode;
}) {
  return (
    <View style={{ gap: 12, minWidth: 0 }}>
      <Text accessibilityRole="header" style={styles.headline}>
        {title}
      </Text>
      {children}
    </View>
  );
}
export function CoworkerSettings(props: PluginSurfaceProps) {
  if (!props.host.InstructionEditor || !props.host.pickDocuments || !props.host.setBeforeLeave)
    return (
      <View style={{ padding: 24, backgroundColor: props.theme.colors.surface0 }}>
        <Text style={{ color: props.theme.colors.foreground }}>
          Update the app to configure AI CoWorkers.
        </Text>
      </View>
    );
  return <SettingsForm key={props.host.id} {...props} />;
}
function SettingsForm({ host, theme, layout }: PluginSurfaceProps) {
  const { model, state } = useCoworkerForm(host),
    draft = state.draft;
  const styles = useMemo(() => createFloorStyles(theme, layout.compact), [theme, layout.compact]);
  const [mode, setMode] = useState<"read" | "edit" | "source">("read");
  const [more, setMore] = useState(false),
    [libraryOpen, setLibraryOpen] = useState(!layout.compact);
  const button = (label: string, onPress: () => void, disabled = false) => (
    <SecondaryButton
      styles={styles}
      label={label}
      disabled={state.busy || disabled}
      onPress={onPress}
    />
  );
  const error = (field: string) =>
    state.error?.field?.startsWith(field) ? (
      <Text accessibilityRole="alert" style={styles.danger}>
        {state.error.message}
      </Text>
    ) : null;
  function field(
    key: "name" | "role" | "description" | "saveFolder" | "group" | "icon",
    label: string,
    multiline = false,
  ) {
    return (
      <View style={{ gap: 6, minWidth: 0 }}>
        <Text style={styles.body}>{label}</Text>
        <Field
          styles={styles}
          accessibilityLabel={label}
          value={draft?.[key] ?? ""}
          onChangeText={(value) => model.change(key, value)}
          editable={!state.busy}
          multiline={multiline}
        />
        {error(key)}
      </View>
    );
  }
  const upload = (kind: "reference" | "template") => model.chooseFiles(kind, host.pickDocuments!);
  const saveButton = (
    <PrimaryButton
      styles={styles}
      label={state.busy ? "Saving…" : "Save coworker"}
      disabled={state.busy || !state.dirty || !!state.pending}
      onPress={() => void model.save()}
    />
  );
  const Editor = host.InstructionEditor!;
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 24 }}
      testID="coworker-settings"
    >
      <View style={row}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text accessibilityRole="header" style={styles.title}>
            AI CoWorkers
          </Text>
          <Text style={styles.muted}>{host.label}</Text>
        </View>
        {button("Refresh", () => void model.refresh())}
      </View>
      {state.phase === "loading" ? (
        <Text style={styles.muted}>Loading saved coworkers…</Text>
      ) : null}
      {state.error ? (
        <View accessibilityRole="alert" style={{ gap: 8 }}>
          <Text style={styles.danger}>{state.error.message}</Text>
          {state.error.code === "stale_revision" ? (
            <View style={row}>
              {button("Reload saved coworker", model.reloadSaved)}
              {button("Keep draft as a new coworker", () => void model.recoverAsCopy())}
            </View>
          ) : null}
        </View>
      ) : null}
      {state.notice ? (
        <Text accessibilityLiveRegion="polite" style={styles.muted}>
          {state.notice}
        </Text>
      ) : null}
      <Modal
        visible={!!state.pending}
        transparent
        onRequestClose={() => void model.resolvePending("keep")}
      >
        <View
          style={{
            flex: 1,
            justifyContent: "center",
            alignItems: "center",
            padding: 16,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <View
            accessibilityViewIsModal
            style={[styles.card, { gap: 12, width: "100%", maxWidth: 460 }]}
            testID="coworker-unsaved"
          >
            <Text style={styles.headline}>Save your changes?</Text>
            {state.error ? (
              <Text accessibilityRole="alert" style={styles.danger}>
                {state.error.message}
              </Text>
            ) : null}
            <View style={row}>
              <PrimaryButton
                styles={styles}
                label="Save"
                disabled={state.busy}
                onPress={() => void model.resolvePending("save")}
              />
              {button("Discard", () => void model.resolvePending("discard"))}
              {button("Keep editing", () => void model.resolvePending("keep"))}
            </View>
          </View>
        </View>
      </Modal>
      {state.phase === "ready" && state.library ? (
        <View
          style={{
            flexDirection: layout.compact ? "column" : "row",
            gap: 24,
            alignItems: "flex-start",
            minWidth: 0,
          }}
        >
          <View style={{ width: layout.compact ? "100%" : 240, gap: 12, minWidth: 0 }}>
            {layout.compact
              ? button(libraryOpen ? "Hide coworkers" : "Choose coworker", () =>
                  setLibraryOpen(!libraryOpen),
                )
              : null}
            {!layout.compact || libraryOpen ? (
              <View style={{ gap: 8 }}>
                {state.library.coworkers.map((coworker) => (
                  <Pressable
                    key={coworker.id}
                    accessibilityRole="button"
                    accessibilityLabel={`${coworker.name}, ${coworker.role}`}
                    accessibilityState={{
                      selected: draft?.id === coworker.id,
                      disabled: state.busy || !!state.pending,
                    }}
                    style={[
                      styles.secondary,
                      {
                        alignSelf: "stretch",
                        backgroundColor:
                          draft?.id === coworker.id ? theme.colors.surface1 : "transparent",
                      },
                    ]}
                    disabled={state.busy || !!state.pending}
                    testID={`coworker-choice-${coworker.id}`}
                    onPress={() => {
                      model.select(coworker.id);
                      setLibraryOpen(false);
                      setMode("read");
                    }}
                  >
                    <Text style={[styles.body, { fontWeight: "600" }]}>{coworker.name}</Text>
                    <Text style={styles.muted}>{coworker.role}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            {button("New coworker", model.create, !!state.pending)}
          </View>
          {draft ? (
            <View
              style={{ flex: 1, width: layout.compact ? "100%" : undefined, minWidth: 0, gap: 28 }}
            >
              <View style={{ gap: 12 }}>
                <Text accessibilityRole="header" style={styles.headline}>
                  {draft.name || "New coworker"}
                </Text>
                <View style={row}>
                  <Text style={styles.muted}>{state.dirty ? "Unsaved changes" : "Saved"}</Text>
                  {button("Duplicate", model.duplicate, !!state.pending)}
                  {saveButton}
                </View>
              </View>
              <Section title="Name and purpose" styles={styles}>
                {field("name", "Name")}
                {field("role", "Role")}
                {field("description", "What they help with", true)}
              </Section>
              <Section title="Instructions" styles={styles}>
                <View style={row}>
                  {(["read", "edit", "source"] as const).map((next) => (
                    <SecondaryButton
                      key={next}
                      styles={styles}
                      label={
                        next === "source" ? "Markdown source" : next === "read" ? "Read" : "Edit"
                      }
                      disabled={state.busy || mode === next}
                      onPress={() => setMode(next)}
                    />
                  ))}
                </View>
                {mode === "source" ? (
                  <Field
                    styles={styles}
                    accessibilityLabel="Instructions Markdown source"
                    value={draft.instructions}
                    multiline
                    editable={!state.busy}
                    onChangeText={(value) => model.change("instructions", value)}
                    style={{ minHeight: 300 }}
                  />
                ) : (
                  <Editor
                    value={draft.instructions}
                    onChange={(value) => model.change("instructions", value)}
                    readOnly={mode === "read" || state.busy}
                    theme={theme}
                  />
                )}
                {error("instructions")}
              </Section>
              <Section title="Checklist" styles={styles}>
                {draft.checklist.map((step, index) => (
                  <View key={step.id} style={[styles.card, { gap: 8 }]}>
                    <Text style={styles.muted}>Step {index + 1}</Text>
                    <Field
                      styles={styles}
                      accessibilityLabel={`Step ${index + 1}`}
                      value={step.text}
                      editable={!state.busy}
                      multiline
                      onChangeText={(text) =>
                        model.change(
                          "checklist",
                          draft.checklist.map((item) =>
                            item.id === step.id ? { ...item, text } : item,
                          ),
                        )
                      }
                    />
                    <View style={row}>
                      {button(step.required ? "Required" : "Optional", () =>
                        model.change(
                          "checklist",
                          draft.checklist.map((item) =>
                            item.id === step.id ? { ...item, required: !item.required } : item,
                          ),
                        ),
                      )}
                      {button("Move up", () => model.moveStep(step.id, -1), index === 0)}
                      {button(
                        "Move down",
                        () => model.moveStep(step.id, 1),
                        index === draft.checklist.length - 1,
                      )}
                      {button("Remove step", () =>
                        model.change(
                          "checklist",
                          draft.checklist.filter((item) => item.id !== step.id),
                        ),
                      )}
                    </View>
                  </View>
                ))}
                {error("checklist")}
                {button("Add step", model.addStep, draft.checklist.length >= 100)}
              </Section>
              <Section title="Deliverables" styles={styles}>
                {draft.deliverables.map((document, index) => {
                  const update = (patch: Partial<CoworkerDraft["deliverables"][number]>) =>
                    model.change(
                      "deliverables",
                      draft.deliverables.map((item) =>
                        item.id === document.id ? { ...item, ...patch } : item,
                      ),
                    );
                  return (
                    <View key={document.id} style={[styles.card, { gap: 8 }]}>
                      <Text style={styles.muted}>Document {index + 1}</Text>
                      <Field
                        styles={styles}
                        accessibilityLabel={`Document ${index + 1} title`}
                        value={document.title}
                        editable={!state.busy}
                        onChangeText={(title) => update({ title })}
                      />
                      <Field
                        styles={styles}
                        accessibilityLabel={`Document ${index + 1} filename`}
                        value={document.filename}
                        editable={!state.busy}
                        onChangeText={(filename) => update({ filename })}
                      />
                      <View style={row}>
                        {(["markdown", "word", "pdf"] as const).map((format) => (
                          <SecondaryButton
                            key={format}
                            styles={styles}
                            label={
                              format === "word" ? "Word" : format === "pdf" ? "PDF" : "Markdown"
                            }
                            disabled={state.busy || document.format === format}
                            onPress={() =>
                              update({
                                format,
                                filename:
                                  document.filename.replace(/\.(md|docx|pdf)$/i, "") +
                                  (format === "word" ? ".docx" : format === "pdf" ? ".pdf" : ".md"),
                              })
                            }
                          />
                        ))}
                        {button(document.required ? "Required" : "Optional", () =>
                          update({ required: !document.required }),
                        )}
                        {button("Remove document", () =>
                          model.change(
                            "deliverables",
                            draft.deliverables.filter((item) => item.id !== document.id),
                          ),
                        )}
                      </View>
                      {error(`deliverables.${document.id}`)}
                    </View>
                  );
                })}
                {error("deliverables")}
                {button("Add document", model.addDeliverable, draft.deliverables.length >= 40)}
              </Section>
              <Section title="Reference files and templates" styles={styles}>
                {draft.references.map((reference) => {
                  const asset = state.library!.assets.find((item) => item.id === reference.assetId);
                  return (
                    <View key={reference.assetId} style={[styles.card, { gap: 8 }]}>
                      <Text style={styles.body}>
                        {asset?.originalName ?? "Original not recorded"}
                      </Text>
                      <Text style={styles.muted}>
                        {reference.kind === "template" ? "Template" : "Reference"} ·{" "}
                        {asset ? `${asset.sizeBytes} bytes` : "Unavailable"}
                      </Text>
                      {button("Remove file", () =>
                        model.change(
                          "references",
                          draft.references.filter((item) => item.assetId !== reference.assetId),
                        ),
                      )}
                    </View>
                  );
                })}
                {error("references")}
                <View style={row}>
                  {button(
                    "Attach reference",
                    () => void upload("reference"),
                    draft.references.length >= 40,
                  )}
                  {button(
                    "Attach template",
                    () => void upload("template"),
                    draft.references.length >= 40,
                  )}
                </View>
              </Section>
              <Section title="Save location" styles={styles}>
                {field("saveFolder", `Folder on ${host.label}`)}
              </Section>
              {button(more ? "Fewer options" : "More options", () => setMore(!more))}
              {more ? (
                <Section title="More options" styles={styles}>
                  <Text style={styles.body}>Default model</Text>
                  <Field
                    styles={styles}
                    accessibilityLabel="Default model"
                    placeholder="Use workspace default"
                    value={draft.model ?? ""}
                    editable={!state.busy}
                    onChangeText={(value) => model.change("model", value || null)}
                  />
                  {field("group", "Group")}
                  <Text style={styles.body}>Tags</Text>
                  <Field
                    styles={styles}
                    accessibilityLabel="Tags"
                    value={state.tagsText}
                    editable={!state.busy}
                    onChangeText={model.changeTags}
                  />
                  {field("icon", "Icon")}
                </Section>
              ) : null}
              <View style={row}>{saveButton}</View>
            </View>
          ) : null}
        </View>
      ) : null}
    </ScrollView>
  );
}
