import { CoworkerLibrarySchema, type CoworkerLibrary } from "./contracts.shared";
import {
  CoworkerLaunchSchema,
  type CoworkerLaunch,
  type CoworkerRun,
} from "./run-contracts.shared";
import { CoworkerRunResultSchema, coworkerRunListRpc, coworkerModelsRpc } from "./run-rpc.shared";

export interface CoworkerRunModelPorts {
  library(): Promise<unknown>;
  models(workspaceId: string): Promise<unknown>;
  list(workspaceId: string): Promise<unknown>;
  launch(input: CoworkerLaunch): Promise<unknown>;
  get(runId: string): Promise<unknown>;
  stop(runId: string): Promise<unknown>;
  navigate(workspaceId: string, run?: CoworkerRun): void;
}
export interface CoworkerRunModelState {
  phase: "loading" | "ready" | "error";
  library: CoworkerLibrary | null;
  models: string[];
  catalogMessage: string | null;
  history: CoworkerRun[];
  selectedId: string | null;
  task: string;
  saveFolder: string;
  model: string;
  additionalReferences: { assetId: string; kind: "reference" | "template" }[];
  run: CoworkerRun | null;
  busy: boolean;
  pendingLaunch: CoworkerLaunch | null;
  error: string | null;
}
export function openCoworkerRunModel(
  workspaceId: string,
  initialPorts: CoworkerRunModelPorts,
  preset?: string,
  makeId = () => `launch_${Date.now()}_${Math.random().toString(36).slice(2)}`,
  initial: { runId?: string; task?: string; restoreWorkspaceRun?: boolean } = {},
) {
  let ports = initialPorts,
    closed = false,
    epoch = 0,
    polling = false,
    restored = false,
    originWorkspaceId = workspaceId;
  let navigationPendingRunId: string | null = null;
  let state: CoworkerRunModelState = {
    phase: "loading",
    library: null,
    models: [],
    catalogMessage: null,
    history: [],
    selectedId: null,
    task: initial.task ?? "",
    saveFolder: "",
    model: "",
    additionalReferences: [],
    run: null,
    busy: false,
    pendingLaunch: null,
    error: null,
  };
  const listeners = new Set<() => void>();
  const publish = (patch: Partial<CoworkerRunModelState>) => {
    if (closed) return;
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  function accept(run: CoworkerRun) {
    if (run.workspaceId !== workspaceId && run.originWorkspaceId !== workspaceId)
      throw new Error("This run does not belong to this project.");
    if (state.run?.id === run.id && state.run.revision > run.revision) return;
    originWorkspaceId = run.originWorkspaceId;
    publish({ run, history: [run, ...state.history.filter((item) => item.id !== run.id)] });
    if (navigationPendingRunId === run.id && run.workspaceId) {
      navigationPendingRunId = null;
      if (run.workspaceId !== workspaceId) ports.navigate(run.workspaceId, run);
    }
  }
  function unwrap(raw: unknown) {
    const result = CoworkerRunResultSchema.parse(raw);
    if (!result.ok) throw new Error(result.message);
    return result.run;
  }
  function select(id: string) {
    if (state.busy || state.pendingLaunch) return;
    const coworker = state.library?.coworkers.find((item) => item.id === id);
    if (!coworker || state.selectedId === id) return;
    publish({
      selectedId: id,
      saveFolder: coworker.saveFolder,
      model: coworker.model ?? "",
      error: null,
    });
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getState: () => state,
    replacePorts(next: CoworkerRunModelPorts) {
      ports = next;
    },
    attach() {
      closed = false;
    },
    close() {
      closed = true;
      epoch++;
    },
    async load() {
      const current = ++epoch;
      publish({ phase: "loading", error: null });
      try {
        const [rawLibrary, rawModels, rawRuns] = await Promise.all([
          ports.library(),
          ports.models(workspaceId),
          ports.list(workspaceId),
        ]);
        if (closed || current !== epoch) return;
        const library = CoworkerLibrarySchema.parse(rawLibrary),
          catalog = coworkerModelsRpc.output.parse(rawModels),
          history = coworkerRunListRpc.output.parse(rawRuns);
        if (!catalog.ok) throw new Error(catalog.message);
        if (!history.ok) throw new Error(history.message);
        publish({
          phase: "ready",
          library,
          models: catalog.models,
          catalogMessage: catalog.message,
          history: history.runs,
        });
        if (!state.selectedId && preset) {
          const preferred = library.coworkers.find((item) => item.id === preset);
          if (preferred) select(preferred.id);
          else publish({ error: "That saved coworker is unavailable. Choose another coworker." });
        }
        const owned = initial.runId
          ? (history.runs.find((item) => item.id === initial.runId) ??
            unwrap(await ports.get(initial.runId)))
          : initial.restoreWorkspaceRun === false
            ? undefined
            : history.runs.find((item) => item.workspaceId === workspaceId);
        if (!restored && owned && !state.run) accept(owned);
        restored = true;
      } catch (error) {
        if (current === epoch)
          publish({
            phase: "error",
            error: String(error instanceof Error ? error.message : error),
          });
      }
    },
    select,
    edit(patch: Partial<Pick<CoworkerRunModelState, "task" | "saveFolder" | "model">>) {
      if (!state.busy && !state.pendingLaunch) publish({ ...patch, error: null });
    },
    uploaded(library: CoworkerLibrary, assetId: string) {
      publish({
        library,
        additionalReferences: [...state.additionalReferences, { assetId, kind: "reference" }],
      });
    },
    removeReference(assetId: string) {
      if (!state.pendingLaunch && !state.busy)
        publish({
          additionalReferences: state.additionalReferences.filter(
            (item) => item.assetId !== assetId,
          ),
        });
    },
    error(message: string | null) {
      publish({ error: message });
    },
    uploading(busy: boolean) {
      publish({ busy });
    },
    async launch() {
      if (state.busy || !state.library) return;
      if (!state.selectedId) {
        publish({ error: "Choose a coworker first." });
        return;
      }
      let input = state.pendingLaunch;
      if (!input) {
        const result = CoworkerLaunchSchema.safeParse({
          requestId: makeId(),
          originWorkspaceId,
          coworkerId: state.selectedId,
          expectedRevision: state.library.revision,
          task: state.task,
          saveFolder: state.saveFolder,
          model: state.model,
          additionalReferences: state.additionalReferences,
        });
        if (!result.success) {
          publish({
            error: !state.task.trim()
              ? "Describe what you want done."
              : !state.saveFolder.trim()
                ? "Choose a save folder on this host."
                : "Choose and confirm an available model.",
          });
          return;
        }
        if (!state.models.includes(result.data.model)) {
          publish({ error: "The selected model is unavailable. Choose another model explicitly." });
          return;
        }
        input = result.data;
      }
      const current = epoch;
      publish({ busy: true, pendingLaunch: input, error: null });
      try {
        const raw = CoworkerRunResultSchema.parse(await ports.launch(input));
        if (closed || current !== epoch) return;
        if (!raw.ok) {
          publish({ pendingLaunch: null, error: raw.message });
          return;
        }
        publish({ pendingLaunch: null });
        navigationPendingRunId = raw.run.id;
        accept(raw.run);
      } catch (error) {
        if (current === epoch)
          publish({
            error: `Launch acknowledgement unavailable. Check this same launch before starting another. ${error instanceof Error ? error.message : String(error)}`,
          });
      } finally {
        if (current === epoch) publish({ busy: false });
      }
    },
    async poll() {
      const id = state.run?.id,
        current = epoch;
      if (!id || polling || closed) return;
      polling = true;
      try {
        const run = unwrap(await ports.get(id));
        if (current === epoch && state.run?.id === id) accept(run);
      } catch (error) {
        if (current === epoch)
          publish({
            error: `Could not refresh this run. ${error instanceof Error ? error.message : String(error)}`,
          });
      } finally {
        polling = false;
      }
    },
    async stop() {
      if (!state.run || state.busy) return;
      const id = state.run.id,
        current = epoch;
      publish({ busy: true, error: null });
      try {
        const run = unwrap(await ports.stop(id));
        if (current === epoch && state.run?.id === id) accept(run);
      } catch (error) {
        if (current === epoch)
          publish({ error: error instanceof Error ? error.message : String(error) });
      } finally {
        if (current === epoch) publish({ busy: false });
      }
    },
    open(run: CoworkerRun) {
      if (!state.busy && !state.pendingLaunch) {
        epoch++;
        navigationPendingRunId = run.id;
        accept(run);
      }
    },
    newRun() {
      if (!state.busy && !state.pendingLaunch) {
        epoch++;
        publish({ run: null, task: "", error: null, additionalReferences: [] });
      }
    },
  };
}
