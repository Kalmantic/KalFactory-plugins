import {
  useRpc,
  type PluginDocument,
  type PluginWorkspacePanelProps,
  type PluginPanelContext,
} from "@openkals/plugin";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ComponentProps,
} from "react";
import { Modal, Pressable, ScrollView, Text, View } from "react-native";
import {
  createFloorStyles,
  Field,
  PrimaryButton,
  SecondaryButton,
} from "../factory-floor-kit.client";
import { COWORKER_PANEL_ID, coworkerLibraryGetRpc, coworkerAssetPutRpc } from "./rpc.shared";
import {
  coworkerRunLaunchRpc,
  coworkerRunGetRpc,
  coworkerRunListRpc,
  coworkerRunStopRpc,
  coworkerRunContinueRpc,
  coworkerModelsRpc,
  coworkerDocumentReadRpc,
  coworkerOriginalReadRpc,
} from "./run-rpc.shared";
import type { CoworkerRun } from "./run-contracts.shared";
import { openCoworkerRunModel } from "./run-model.client";

const row = {
  flexDirection: "row" as const,
  flexWrap: "wrap" as const,
  alignItems: "center" as const,
  gap: 8,
};
const mime = (format: string) =>
  format === "markdown"
    ? "text/markdown"
    : format === "pdf"
      ? "application/pdf"
      : format === "word"
        ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        : "application/octet-stream";
function Input({ label, ...props }: ComponentProps<typeof Field> & { label: string }) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: props.styles.field.color }}>{label}</Text>
      <Field {...props} accessibilityLabel={label} />
    </View>
  );
}
function originalMime(name: string) {
  const ext = name.split(".").pop()?.toLowerCase();
  return ext === "md"
    ? mime("markdown")
    : ext === "pdf"
      ? mime("pdf")
      : ext === "docx"
        ? mime("word")
        : ext === "txt"
          ? "text/plain"
          : mime("");
}
export function CoworkerPanel(props: PluginWorkspacePanelProps) {
  const host = props.host;
  const [width, setWidth] = useState<number | null>(null);
  if (
    !host.supportsCoworkerRuns ||
    !host.IconButton ||
    !host.AgentConversation ||
    !host.DocumentPreview ||
    !host.downloadDocument ||
    !host.copyWorkspacePanelLink ||
    !host.setPanelContext ||
    !host.openPairPicker ||
    !host.pickDocuments ||
    !host.InstructionEditor
  )
    return (
      <View style={{ padding: 24 }}>
        <Text style={{ color: props.theme.colors.foreground }}>
          Update the app to run AI CoWorkers.
        </Text>
      </View>
    );
  const context = panelObject(props.panelContext);
  if (context.view === "document") return <CoworkerDocumentPanel {...props} />;
  // A split pane can be narrow even while the app uses desktop chrome. Keep the
  // same run/composer mounted while its checklist moves behind the compact tabs.
  return (
    <View
      style={{ flex: 1, minWidth: 0, minHeight: 0 }}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    >
      <RunPanel
        key={`${host.id}/${props.workspaceId}`}
        {...props}
        layout={{
          ...props.layout,
          compact: props.layout.compact || (width !== null && width < 820),
        }}
      />
    </View>
  );
}
function panelObject(value: PluginPanelContext | undefined) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}
function runContext(run: CoworkerRun): PluginPanelContext {
  return {
    view: "run",
    resourceId: `run:${run.id}`,
    runId: run.id,
    agentId: run.agentId,
    presentation: {
      title: run.snapshot.configuration.name,
      subtitle: run.snapshot.configuration.role,
    },
  };
}
function CoworkerDocumentPanel({
  host,
  workspaceId,
  theme,
  layout,
  panelContext,
}: PluginWorkspacePanelProps) {
  const context = panelObject(panelContext);
  const get = useRpc(coworkerRunGetRpc),
    read = useRpc(coworkerDocumentReadRpc),
    original = useRpc(coworkerOriginalReadRpc);
  const [document, setDocument] = useState<PluginDocument | null>(null),
    [run, setRun] = useState<CoworkerRun | null>(null),
    [error, setError] = useState<string | null>(null),
    [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let closed = false;
    setDocument(null);
    setError(null);
    void (async () => {
      try {
        if (typeof context.runId !== "string" || typeof context.documentId !== "string")
          throw new Error("This document link is invalid.");
        const result = await get({ runId: context.runId });
        if (!result.ok) throw new Error(result.message);
        if (result.run.workspaceId !== workspaceId && result.run.originWorkspaceId !== workspaceId)
          throw new Error("This document belongs to another project.");
        const file =
          context.kind === "reference" || context.kind === "template"
            ? await original({
                runId: context.runId,
                assetId: context.documentId,
                kind: context.kind,
              })
            : await read({ runId: context.runId, documentId: context.documentId });
        if (!file.ok) throw new Error(file.message);
        if (!closed) {
          setRun(result.run);
          setDocument({
            fileName: file.filename,
            base64: file.base64,
            mimeType:
              "format" in file && typeof file.format === "string"
                ? mime(file.format)
                : originalMime(file.filename),
          });
        }
      } catch (error) {
        if (!closed) setError(error instanceof Error ? error.message : String(error));
      }
    })();
    return () => {
      closed = true;
    };
  }, [context.runId, context.documentId, context.kind, workspaceId, get, read, original, attempt]);
  const styles = useMemo(() => createFloorStyles(theme, layout.compact), [theme, layout.compact]);
  const Preview = host.DocumentPreview!;
  return (
    <View
      testID="coworker-document-panel"
      style={{
        flex: 1,
        minHeight: 0,
        padding: 16,
        gap: 12,
        backgroundColor: theme.colors.surface0,
      }}
    >
      <Text style={styles.headline}>{document?.fileName ?? "Coworker document"}</Text>
      <View style={row}>
        <SecondaryButton
          styles={styles}
          label="Open run"
          disabled={!run}
          onPress={() => {
            if (run)
              host.openWorkspace(
                run.workspaceId ?? workspaceId,
                COWORKER_PANEL_ID,
                runContext(run),
              );
          }}
        />
        <SecondaryButton
          styles={styles}
          label="Download"
          disabled={!document}
          onPress={() => {
            if (document)
              void host.downloadDocument!(document).catch((error) => setError(String(error)));
          }}
        />
        <SecondaryButton
          styles={styles}
          label="Recheck"
          onPress={() => setAttempt((value) => value + 1)}
        />
      </View>
      {error ? (
        <Text accessibilityRole="alert" style={styles.danger}>
          {error}
        </Text>
      ) : document ? (
        <Preview document={document} />
      ) : (
        <Text style={styles.muted}>Loading document from this host…</Text>
      )}
    </View>
  );
}
function RunPanel({
  host,
  workspaceId,
  theme,
  layout,
  panelContext,
  active,
}: PluginWorkspacePanelProps) {
  const getLibrary = useRpc(coworkerLibraryGetRpc),
    launch = useRpc(coworkerRunLaunchRpc),
    get = useRpc(coworkerRunGetRpc),
    list = useRpc(coworkerRunListRpc),
    stop = useRpc(coworkerRunStopRpc),
    models = useRpc(coworkerModelsRpc),
    put = useRpc(coworkerAssetPutRpc),
    readDocument = useRpc(coworkerDocumentReadRpc),
    readOriginal = useRpc(coworkerOriginalReadRpc),
    continueRun = useRpc(coworkerRunContinueRpc);
  const ports = useMemo(
    () => ({
      library: () => getLibrary({}),
      launch,
      get: (runId: string) => get({ runId }),
      list: (id: string) => list({ workspaceId: id }),
      stop: (runId: string) => stop({ runId }),
      models: (id: string) => models({ workspaceId: id }),
      navigate: (id: string, run?: CoworkerRun) =>
        host.openWorkspace(id, COWORKER_PANEL_ID, run ? runContext(run) : undefined),
    }),
    [getLibrary, launch, get, list, stop, models, host],
  );
  const context =
    panelContext && typeof panelContext === "object" && !Array.isArray(panelContext)
      ? panelContext
      : {};
  const preset =
    typeof context.coworkerId === "string"
      ? context.coworkerId
      : context.preset === "progress_report"
        ? "coworker_progress"
        : context.preset === "project_plan"
          ? "coworker_approach"
          : undefined;
  const [model] = useState(() =>
    openCoworkerRunModel(workspaceId, ports, preset, undefined, {
      runId: typeof context.runId === "string" ? context.runId : undefined,
      task: typeof context.task === "string" ? context.task : undefined,
      restoreWorkspaceRun: context.view !== "chooser",
    }),
  );
  useEffect(() => model.replacePorts(ports), [model, ports]);
  useEffect(() => {
    model.attach();
    void model.load();
    return () => model.close();
  }, [model]);
  const state = useSyncExternalStore(model.subscribe, model.getState, model.getState),
    run = state.run;
  useEffect(() => {
    if (!run || active === false) return;
    let disposed = false,
      timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      await model.poll();
      if (!disposed) timer = setTimeout(() => void poll(), 2500);
    };
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [model, run?.id, active]);
  const styles = useMemo(() => createFloorStyles(theme, layout.compact), [theme, layout.compact]);
  const [detail, setDetail] = useState<"checklist" | "files" | null>(null),
    [chooser, setChooser] = useState(false),
    [search, setSearch] = useState(""),
    [modelSearch, setModelSearch] = useState(""),
    [instructions, setInstructions] = useState(false),
    [preview, setPreview] = useState<PluginDocument | null>(null),
    [fileBusy, setFileBusy] = useState(false),
    [notice, setNotice] = useState<string | null>(null);
  const button = (label: string, onPress: () => void, disabled = false) => (
    <SecondaryButton styles={styles} label={label} onPress={onPress} disabled={disabled} />
  );
  const coworker = state.library?.coworkers.find((item) => item.id === state.selectedId);
  const locked = state.busy || state.pendingLaunch !== null;
  useEffect(() => {
    const next = run
      ? runContext(run)
      : coworker
        ? {
            ...context,
            coworkerId: coworker.id,
            presentation: { title: coworker.name, subtitle: coworker.role },
          }
        : null;
    if (next && JSON.stringify(next) !== JSON.stringify(panelContext)) host.setPanelContext!(next);
  }, [run?.id, run?.agentId, coworker?.name, coworker?.role, host.setPanelContext, panelContext]);
  function newRun() {
    host.openWorkspace(workspaceId, COWORKER_PANEL_ID, {
      view: "chooser",
      resourceId: `coworker_${Date.now()}_${Math.random().toString(36).slice(2)}`,
    });
  }

  const beforeSubmit = useCallback(
    async (input: {
      text: string;
      documents: readonly { fileName: string; sourcePath: string }[];
    }) => {
      if (!run) throw new Error("This run is unavailable.");
      const result = await continueRun({ runId: run.id, documents: [...input.documents] });
      if (!result.ok) throw new Error(result.message);
    },
    [continueRun, run?.id],
  );
  async function attach() {
    if (!state.library || locked) return;
    model.uploading(true);
    model.error(null);
    try {
      const documents = await host.pickDocuments!();
      let revision = state.library.revision;
      for (const document of documents ?? []) {
        const result = await put({
          expectedRevision: revision,
          saveFolder: state.saveFolder,
          kind: "reference",
          originalName: document.originalName,
          base64: document.base64,
        });
        if (!result.ok) throw new Error(result.message);
        revision = result.library.revision;
        model.uploaded(result.library, result.asset.id);
      }
    } catch (error) {
      model.error(error instanceof Error ? error.message : String(error));
    } finally {
      model.uploading(false);
    }
  }
  async function fileAction(
    action: "open" | "download",
    id: string,
    kind?: "reference" | "template",
  ) {
    if (!run || fileBusy) return;
    setFileBusy(true);
    model.error(null);
    setNotice(null);
    try {
      const result = kind
        ? await readOriginal({ runId: run.id, assetId: id, kind })
        : await readDocument({ runId: run.id, documentId: id });
      if (!result.ok) throw new Error(result.message);
      const document = {
        fileName: result.filename,
        base64: result.base64,
        mimeType:
          "format" in result && typeof result.format === "string"
            ? mime(result.format)
            : originalMime(result.filename),
      };
      if (action === "open") setPreview(document);
      else {
        await host.downloadDocument!(document);
        setNotice("Document sent to this device’s download or share controls.");
      }
    } catch (error) {
      model.error(error instanceof Error ? error.message : String(error));
    } finally {
      setFileBusy(false);
    }
  }
  async function copyLink(id: string, kind?: "reference" | "template") {
    try {
      if (!run) return;
      await host.copyWorkspacePanelLink!(COWORKER_PANEL_ID, {
        view: "document",
        resourceId: `document:${run.id}:${kind ?? "output"}:${id}`,
        runId: run.id,
        documentId: id,
        ...(kind ? { kind } : {}),
        presentation: { title: "Coworker document", subtitle: run.snapshot.configuration.name },
      });
      setNotice("Document link copied. Open it in the app connected to this host.");
    } catch (error) {
      model.error(error instanceof Error ? error.message : String(error));
    }
  }
  const actions = (id: string, disabled: boolean, kind?: "reference" | "template") => (
    <View style={row}>
      {button("Open", () => void fileAction("open", id, kind), disabled || fileBusy)}
      {button("Download", () => void fileAction("download", id, kind), disabled || fileBusy)}
      {button("Copy link", () => void copyLink(id, kind), disabled)}
    </View>
  );
  const checklist = run ? (
    <ScrollView
      testID="coworker-run-checklist"
      style={{ flex: 1, display: detail !== "checklist" ? "none" : "flex" }}
      contentContainerStyle={{ padding: 16, gap: 12 }}
    >
      <Text accessibilityRole="header" style={styles.headline}>
        Checklist
      </Text>
      <Text style={styles.muted}>
        {run.progress.state === "recorded"
          ? run.progress.reported?.summary
          : run.progress.reported
            ? "Last recorded progress; current evidence is unavailable."
            : "Progress not recorded."}
      </Text>
      {run.progress.message ? <Text style={styles.warning}>{run.progress.message}</Text> : null}
      {run.snapshot.configuration.checklist.map((step) => {
        const reported = run.progress.reported?.steps.find((item) => item.id === step.id);
        return (
          <View key={step.id} style={styles.card}>
            <Text style={styles.body}>{step.text}</Text>
            <Text style={styles.muted}>
              {step.required ? "Required" : "Optional"} ·{" "}
              {reported?.status === "done"
                ? "Done"
                : reported?.status === "working"
                  ? "Working"
                  : reported?.status === "pending"
                    ? "Pending"
                    : "Not recorded"}
              {run.progress.state !== "recorded" && reported ? " (last recorded)" : ""}
            </Text>
            {reported?.note ? (
              <Text selectable style={styles.muted}>
                {reported.note}
              </Text>
            ) : null}
          </View>
        );
      })}
    </ScrollView>
  ) : null;
  const deliverables = run ? (
    <ScrollView
      testID="coworker-run-deliverables"
      style={{ flex: 1, display: detail !== "files" ? "none" : "flex" }}
      contentContainerStyle={{ padding: 16, gap: 12 }}
    >
      <Text accessibilityRole="header" style={styles.headline}>
        Deliverables
      </Text>
      <Text selectable numberOfLines={1} ellipsizeMode="middle" style={styles.muted}>
        {run.directory}/Outputs
      </Text>
      {run.snapshot.configuration.deliverables.map((document) => {
        const output = run.outputs.find((item) => item.id === document.id);
        return (
          <View key={document.id} style={styles.card}>
            <Text style={styles.body}>{document.title}</Text>
            <Text selectable style={styles.muted}>
              {document.filename} ·{" "}
              {document.format === "word" ? "Word" : document.format === "pdf" ? "PDF" : "Markdown"}{" "}
              · {document.required ? "Required" : "Optional"}
            </Text>
            <Text style={output?.state === "invalid" ? styles.danger : styles.muted}>
              {output?.state === "verified"
                ? "Verified file"
                : output?.state === "missing"
                  ? "Missing file"
                  : output?.state === "invalid"
                    ? "Invalid document"
                    : "Not checked"}
            </Text>
            {output?.message ? <Text style={styles.muted}>{output.message}</Text> : null}
            {actions(document.id, output?.state !== "verified")}
          </View>
        );
      })}
      <Text accessibilityRole="header" style={styles.headline}>
        Originals
      </Text>
      {run.references.length === 0 ? (
        <Text style={styles.muted}>No reference files or templates recorded.</Text>
      ) : (
        run.references.map((reference) => (
          <View key={`${reference.kind}/${reference.asset.id}`} style={styles.card}>
            <Text selectable style={styles.body}>
              {reference.asset.originalName}
            </Text>
            <Text style={styles.muted}>
              {reference.kind === "template" ? "Template" : "Reference"} · Original retained
            </Text>
            <Text style={styles.muted}>{reference.message ?? "Reading is not recorded."}</Text>
            {actions(reference.asset.id, false, reference.kind)}
          </View>
        ))
      )}
    </ScrollView>
  ) : null;
  const IconButton = host.IconButton!;
  const AgentConversation = host.AgentConversation!,
    DocumentPreview = host.DocumentPreview!,
    InstructionEditor = host.InstructionEditor!;
  return (
    <View
      testID="coworker-panel"
      style={{ flex: 1, minWidth: 0, backgroundColor: theme.colors.surface0 }}
    >
      <View
        style={{
          padding: layout.compact ? 12 : 20,
          gap: 8,
          borderBottomWidth: 1,
          borderColor: theme.colors.border,
        }}
      >
        <View
          style={{
            gap: 12,
            flexDirection: layout.compact ? "column" : "row",
            alignItems: layout.compact ? "stretch" : "center",
          }}
        >
          <View style={{ flex: layout.compact ? undefined : 1, minWidth: 0 }}>
            <Text accessibilityRole="header" style={styles.headline}>
              {run ? run.snapshot.configuration.name : (coworker?.name ?? "Choose an AI CoWorker")}
            </Text>
            <Text style={styles.muted}>
              {run
                ? run.snapshot.configuration.role
                : (coworker?.role ?? `Launch on ${host.label}`)}
            </Text>
          </View>
          {run ? (
            <View style={{ ...row, gap: 4 }}>
              <IconButton
                icon="ListChecks"
                label="Checklist"
                expanded={detail === "checklist"}
                selected={detail === "checklist"}
                onPress={() => setDetail(detail === "checklist" ? null : "checklist")}
              />
              <IconButton
                icon="Files"
                label="Files"
                expanded={detail === "files"}
                selected={detail === "files"}
                onPress={() => setDetail(detail === "files" ? null : "files")}
              />
              <IconButton
                icon="Columns2"
                label="Pair"
                onPress={() => {
                  if (run.agentId) host.openPairPicker!(run.agentId);
                }}
                disabled={!run.agentId || run.workspaceId !== workspaceId}
              />
              <IconButton
                icon="BookOpen"
                label="Instructions"
                onPress={() => setInstructions(true)}
              />
              <IconButton icon="RefreshCw" label="Recheck" onPress={() => void model.poll()} />
              <IconButton
                icon="Square"
                label="Stop"
                onPress={() => void model.stop()}
                disabled={state.busy || run.status === "completed" || run.status === "stopped"}
              />
              <IconButton icon="Plus" label="New run" onPress={newRun} disabled={state.busy} />
            </View>
          ) : null}
        </View>
        {run ? (
          <>
            <Text
              testID="coworker-run-status"
              style={run.status === "failed" ? styles.danger : styles.body}
            >
              {run.status === "needs_input"
                ? "Needs input"
                : run.status[0]!.toUpperCase() + run.status.slice(1)}{" "}
              · {run.executionModel ?? run.model}
            </Text>

            {run.reason ? <Text style={styles.muted}>{run.reason}</Text> : null}
            {run.observationError ? (
              <Text style={styles.warning}>{run.observationError}</Text>
            ) : null}
            {run.failureReason && run.failureReason !== run.reason ? (
              <Text style={styles.muted}>Previous failure: {run.failureReason}</Text>
            ) : null}
          </>
        ) : null}
        {state.error ? (
          <Text accessibilityRole="alert" style={styles.danger}>
            {state.error}
          </Text>
        ) : null}
        {notice ? (
          <Text accessibilityLiveRegion="polite" style={styles.muted}>
            {notice}
          </Text>
        ) : null}
      </View>
      {state.phase === "loading" ? (
        <Text style={[styles.body, { padding: 20 }]}>Loading coworkers…</Text>
      ) : state.phase === "error" ? (
        <View style={{ padding: 20 }}>{button("Retry", () => void model.load())}</View>
      ) : !run ? (
        <ScrollView
          contentContainerStyle={{
            padding: layout.compact ? 12 : 24,
            gap: 18,
            maxWidth: 860,
            width: "100%",
            alignSelf: "center",
          }}
        >
          <Text style={styles.muted}>
            Choose a saved coworker, describe the task and confirm where to save the work.
          </Text>
          {coworker ? (
            <View style={styles.card}>
              <Text style={styles.title}>{coworker.name}</Text>
              <Text style={styles.muted}>{coworker.role}</Text>
              <Text style={styles.body}>{coworker.description}</Text>
              {button(
                chooser ? "Back to task" : "Change coworker",
                () => setChooser(!chooser),
                locked,
              )}
            </View>
          ) : null}
          {chooser || !coworker ? (
            <View style={{ gap: 8 }}>
              <Input
                styles={styles}
                label="Search coworkers"
                value={search}
                onChangeText={setSearch}
                editable={!locked}
              />
              {state.library?.coworkers
                .filter((item) =>
                  `${item.name} ${item.role} ${item.description}`
                    .toLowerCase()
                    .includes(search.toLowerCase()),
                )
                .map((item) => (
                  <Pressable
                    key={item.id}
                    accessibilityRole="button"
                    accessibilityLabel={`${item.name}, ${item.role}`}
                    disabled={locked}
                    onPress={() => {
                      model.select(item.id);
                      setChooser(false);
                    }}
                    style={[styles.card, item.id === state.selectedId ? styles.cardOn : null]}
                  >
                    <Text style={styles.title}>{item.name}</Text>
                    <Text style={styles.muted}>
                      {item.role} · {item.description}
                    </Text>
                  </Pressable>
                ))}
            </View>
          ) : (
            <>
              <Input
                styles={styles}
                label="What would you like done?"
                value={state.task}
                onChangeText={(task) => model.edit({ task })}
                multiline
                editable={!locked}
                placeholder="Describe the result you need…"
              />
              <Input
                styles={styles}
                label={`Save folder on ${host.label}`}
                value={state.saveFolder}
                onChangeText={(saveFolder) => model.edit({ saveFolder })}
                editable={!locked}
              />
              <Text style={styles.muted}>
                A new run folder contains Inputs, Templates and Outputs. Existing runs are
                preserved.
              </Text>
              <View style={{ gap: 8 }}>
                <Text style={styles.headline}>Model</Text>
                <Text selectable style={styles.body}>
                  {state.model || "Choose a model to confirm"}
                </Text>
                {state.model && !state.models.includes(state.model) ? (
                  <Text style={styles.danger}>
                    This saved model is unavailable. Choose another explicitly.
                  </Text>
                ) : null}
                <Input
                  styles={styles}
                  label="Search available models"
                  value={modelSearch}
                  onChangeText={setModelSearch}
                  editable={!locked}
                />
                <ScrollView
                  style={{ maxHeight: 190 }}
                  nestedScrollEnabled
                  contentContainerStyle={{ gap: 6 }}
                >
                  {state.models
                    .filter((item) => item.toLowerCase().includes(modelSearch.toLowerCase()))
                    .map((item) => (
                      <Pressable
                        key={item}
                        accessibilityRole="radio"
                        aria-checked={state.model === item}
                        accessibilityLabel={item}
                        disabled={locked}
                        onPress={() => model.edit({ model: item })}
                        style={[styles.card, item === state.model ? styles.cardOn : null]}
                      >
                        <Text style={styles.body}>{item}</Text>
                      </Pressable>
                    ))}
                </ScrollView>
                {state.catalogMessage ? (
                  <Text style={styles.muted}>{state.catalogMessage}</Text>
                ) : null}
                {state.models.length === 0 ? (
                  <Text style={styles.warning}>
                    No available models. Configure a provider on this host, then refresh.
                  </Text>
                ) : null}
              </View>
              <Text style={styles.headline}>Inherited checklist</Text>
              {coworker?.checklist.map((step) => (
                <Text key={step.id} style={styles.body}>
                  {step.text} · {step.required ? "Required" : "Optional"}
                </Text>
              ))}
              <Text style={styles.headline}>Expected documents</Text>
              {coworker?.deliverables.map((document) => (
                <Text key={document.id} style={styles.body}>
                  {document.title} · {document.filename} ·{" "}
                  {document.required ? "Required" : "Optional"}
                </Text>
              ))}
              <Text style={styles.headline}>References and templates</Text>
              {coworker?.references.map((reference) => (
                <Text key={`${reference.kind}/${reference.assetId}`} style={styles.muted}>
                  {state.library?.assets.find((asset) => asset.id === reference.assetId)
                    ?.originalName ?? "Original unavailable"}{" "}
                  · {reference.kind}
                </Text>
              ))}
              {state.additionalReferences.map((reference) => (
                <View key={reference.assetId} style={{ gap: 4 }}>
                  <Text style={styles.body}>
                    {
                      state.library?.assets.find((asset) => asset.id === reference.assetId)
                        ?.originalName
                    }
                  </Text>
                  {button(
                    "Remove reference",
                    () => model.removeReference(reference.assetId),
                    locked,
                  )}
                </View>
              ))}
              <View style={row}>
                {button("Add references", () => void attach(), locked || !state.saveFolder.trim())}
                {button("Refresh library and models", () => void model.load(), locked)}
              </View>
              <PrimaryButton
                styles={styles}
                label={
                  state.busy
                    ? "Starting…"
                    : state.pendingLaunch
                      ? "Check same launch"
                      : "Start coworker"
                }
                disabled={state.busy || !coworker}
                onPress={() => void model.launch()}
              />
            </>
          )}
          {state.history.length ? (
            <View style={{ gap: 8 }}>
              <Text style={styles.headline}>Run history</Text>
              {state.history.map((item) => (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  disabled={locked}
                  onPress={() =>
                    host.openWorkspace(
                      item.workspaceId ?? workspaceId,
                      COWORKER_PANEL_ID,
                      runContext(item),
                    )
                  }
                  style={styles.card}
                >
                  <Text style={styles.body}>
                    {item.snapshot.configuration.name} · {item.status.replace("_", " ")}
                  </Text>
                  <Text numberOfLines={2} style={styles.muted}>
                    {item.task}
                  </Text>
                  <Text style={styles.muted}>{new Date(item.createdAt).toLocaleString()}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </ScrollView>
      ) : (
        <>
          <View
            style={{
              flex: 1,
              minHeight: 0,
              minWidth: 0,
              flexDirection: layout.compact ? "column" : "row",
            }}
          >
            <View
              style={{
                flex: 1,
                minWidth: 0,
                minHeight: 0,
              }}
            >
              {run.agentId && run.workspaceId === workspaceId ? (
                <AgentConversation
                  key={run.agentId}
                  agentId={run.agentId}
                  beforeSubmit={beforeSubmit}
                />
              ) : (
                <View style={{ padding: 20, gap: 12 }}>
                  <Text style={styles.body}>
                    {run.agentId
                      ? "Opening the run workspace…"
                      : (run.reason ?? "Preparing the run folder and conversation…")}
                  </Text>
                  {button("Check launch", () => void model.poll())}
                </View>
              )}
            </View>
            <View
              style={{
                height: layout.compact ? "35%" : undefined,
                width: layout.compact ? "100%" : "34%",
                maxWidth: layout.compact ? undefined : 460,
                minWidth: 0,
                minHeight: 0,
                borderLeftWidth: layout.compact ? 0 : 1,
                borderColor: theme.colors.border,
                display: detail === null ? "none" : "flex",
                borderTopWidth: layout.compact ? 1 : 0,
              }}
            >
              {checklist}
              {deliverables}
            </View>
          </View>
        </>
      )}
      <Modal
        visible={instructions || preview !== null}
        transparent
        animationType="none"
        onRequestClose={() => {
          setInstructions(false);
          setPreview(null);
        }}
      >
        <View
          style={{ flex: 1, padding: layout.compact ? 8 : 32, backgroundColor: "rgba(0,0,0,0.4)" }}
        >
          <View
            style={{
              flex: 1,
              minHeight: 0,
              backgroundColor: theme.colors.surface0,
              padding: 16,
              gap: 12,
            }}
          >
            <View style={row}>
              <Text style={[styles.headline, { flex: 1 }]}>
                {preview?.fileName ?? "Instructions captured at launch"}
              </Text>
              {button("Close", () => {
                setInstructions(false);
                setPreview(null);
              })}
            </View>
            {preview ? (
              <>
                <DocumentPreview document={preview} />
                {button("Download original", () => {
                  void host.downloadDocument!(preview).catch((error) =>
                    model.error(error instanceof Error ? error.message : String(error)),
                  );
                })}
              </>
            ) : run ? (
              <ScrollView>
                <Text selectable style={styles.muted}>
                  {run.sourceDirectory
                    ? `Project: ${run.sourceDirectory}`
                    : "Project context not recorded for this older run."}
                </Text>
                <Text selectable style={styles.body}>
                  {run.task}
                </Text>
                <Text style={styles.muted}>
                  {run.model} · {run.saveFolder}
                </Text>
                <InstructionEditor
                  value={run.snapshot.configuration.instructions}
                  onChange={() => {}}
                  readOnly
                  theme={theme}
                />
              </ScrollView>
            ) : null}
          </View>
        </View>
      </Modal>
    </View>
  );
}
