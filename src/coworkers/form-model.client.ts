import type { z } from "zod";
import {
  CoworkerDraftSchema,
  CoworkerLibrarySchema,
  type CoworkerDraft,
  type CoworkerLibrary,
} from "./contracts.shared";
import { coworkerAssetPutRpc, coworkerSaveRpc, type CoworkerSaveResult } from "./rpc.shared";

export interface CoworkerFormPorts {
  get(input: Record<string, never>): Promise<unknown>;
  save(input: z.output<typeof coworkerSaveRpc.input>): Promise<unknown>;
  put(input: z.output<typeof coworkerAssetPutRpc.input>): Promise<unknown>;
}
type Destination =
  | { kind: "select"; id: string }
  | { kind: "new" }
  | { kind: "copy" }
  | { kind: "sample"; id: string }
  | { kind: "leave" };
export interface CoworkerFormState {
  phase: "loading" | "ready" | "error";
  library: CoworkerLibrary | null;
  draft: CoworkerDraft | null;
  dirty: boolean;
  busy: boolean;
  error: { message: string; field: string | null; code: string } | null;
  notice: string | null;
  tagsText: string;
  pending: Destination | null;
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
export function openCoworkerForm(
  initialPorts: CoworkerFormPorts,
  makeId = () => `item_${Date.now()}_${Math.random().toString(36).slice(2)}`,
) {
  let ports = initialPorts,
    closed = false,
    epoch = 0,
    revision = 0;
  let baseline: CoworkerDraft | null = null;
  let leaveReply: ((value: boolean) => void) | null = null;
  let state: CoworkerFormState = {
    phase: "loading",
    library: null,
    draft: null,
    dirty: false,
    busy: false,
    error: null,
    notice: null,
    tagsText: "",
    pending: null,
  };
  const listeners = new Set<() => void>();
  function publish(patch: Partial<CoworkerFormState>) {
    if (closed) return;
    state = { ...state, ...patch };
    state.dirty = state.draft !== null && !same(state.draft, baseline);
    for (const listener of listeners) listener();
  }
  function failure(error: unknown) {
    return {
      message: error instanceof Error ? error.message : String(error),
      field: null,
      code: "request_failed",
    };
  }
  function loadDraft(draft: CoworkerDraft | null) {
    baseline = clone(draft);
    revision = state.library?.revision ?? 0;
    publish({
      draft: clone(draft),
      tagsText: draft?.tags.join(", ") ?? "",
      error: null,
      notice: null,
    });
  }
  function destination(target: Destination) {
    const library = state.library;
    if (!library) return;
    if (target.kind === "leave") {
      leaveReply?.(true);
      leaveReply = null;
      return;
    }
    if (target.kind === "select") {
      loadDraft(library.coworkers.find((c) => c.id === target.id) ?? null);
      return;
    }
    const sample =
      target.kind === "sample" ? library.coworkers.find((c) => c.id === target.id) : state.draft;
    const seed = sample ?? library.coworkers[0];
    if (!seed) return;
    const draft = clone(seed);
    delete (draft as CoworkerDraft).id;
    if (target.kind === "new")
      Object.assign(draft, {
        name: "",
        role: "CoWorker",
        description: "",
        instructions: "",
        checklist: [],
        deliverables: [],
        references: [],
        model: null,
        group: "",
        tags: [],
        icon: "User",
      });
    else if (target.kind === "copy") draft.name = `${draft.name} copy`;
    baseline = null;
    revision = library.revision;
    publish({ draft, tagsText: draft.tags.join(", "), error: null, notice: null });
  }
  function request(target: Destination) {
    if (state.busy || state.pending || !state.library) return;
    if (state.dirty) publish({ pending: target });
    else destination(target);
  }
  function change<K extends keyof CoworkerDraft>(key: K, value: CoworkerDraft[K]) {
    if (!state.draft || state.busy) return;
    publish({
      draft: { ...state.draft, [key]: clone(value) },
      error: state.error?.field === key ? null : state.error,
      notice: null,
    });
  }
  async function refresh() {
    if (state.busy) return false;
    const token = ++epoch;
    publish({ busy: true, error: null });
    try {
      const library = CoworkerLibrarySchema.parse(await ports.get({}));
      if (closed || token !== epoch) return false;
      publish({ phase: "ready", library, busy: false });
      if (!state.draft) loadDraft(library.coworkers[0] ?? null);
      else if (!state.dirty)
        loadDraft(library.coworkers.find((c) => c.id === state.draft?.id) ?? state.draft);
      else
        publish({
          notice:
            library.revision === revision
              ? null
              : "Saved settings changed. Your draft is kept; reload the saved coworker or save your draft as a new coworker.",
        });
      return true;
    } catch (error) {
      if (!closed && token === epoch)
        publish({ phase: state.library ? "ready" : "error", busy: false, error: failure(error) });
      return false;
    }
  }
  async function save(): Promise<boolean> {
    if (!state.draft || !state.library || state.busy) return false;
    const parsed = CoworkerDraftSchema.safeParse(state.draft);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      publish({
        error: {
          code: "invalid_configuration",
          message: issue?.message ?? "Check this configuration.",
          field: issue?.path.join(".") ?? null,
        },
      });
      return false;
    }
    const token = ++epoch;
    publish({ busy: true, error: null, notice: null });
    try {
      const result: CoworkerSaveResult = coworkerSaveRpc.output.parse(
        await ports.save({ expectedRevision: revision, coworker: parsed.data }),
      );
      if (closed || token !== epoch) return false;
      if (!result.ok) {
        publish({ busy: false, error: result });
        return false;
      }
      const id =
        state.draft.id ??
        result.library.coworkers.find(
          (c) => !state.library!.coworkers.some((previous) => previous.id === c.id),
        )?.id;
      publish({ busy: false, library: result.library });
      loadDraft(result.library.coworkers.find((c) => c.id === id) ?? null);
      publish({ notice: "Saved for future launches." });
      return true;
    } catch (error) {
      if (!closed && token === epoch) publish({ busy: false, error: failure(error) });
      return false;
    }
  }
  async function resolvePending(choice: "save" | "discard" | "keep") {
    const pending = state.pending;
    if (!pending || state.busy) return;
    if (choice === "keep") {
      publish({ pending: null });
      leaveReply?.(false);
      leaveReply = null;
      return;
    }
    if (choice === "save" && !(await save())) return;
    if (choice === "discard") {
      publish({ draft: clone(baseline) });
    }
    publish({ pending: null });
    destination(pending);
  }
  const controller = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    replacePorts: (next: CoworkerFormPorts) => {
      ports = next;
    },
    attach: () => {
      closed = false;
      publish({ busy: false, pending: null });
    },
    close: () => {
      closed = true;
      epoch++;
      leaveReply?.(false);
      leaveReply = null;
      listeners.clear();
    },
    refresh,
    save,
    change,
    changeTags(value: string) {
      change(
        "tags",
        value
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
      );
      if (!state.busy) publish({ tagsText: value });
    },
    resolvePending,
    select: (id: string) => request({ kind: "select", id }),
    create: () => request({ kind: "new" }),
    duplicate: () => request({ kind: "copy" }),
    useSample: (id: string) => request({ kind: "sample", id }),
    async reloadSaved() {
      if (!state.draft?.id || state.pending) return;
      const id = state.draft.id;
      if (await refresh()) request({ kind: "select", id });
    },
    requestLeave: (): Promise<boolean> => {
      if (state.busy || state.pending) return Promise.resolve(false);
      if (!state.dirty) return Promise.resolve(true);
      return new Promise((resolve) => {
        leaveReply = resolve;
        publish({ pending: { kind: "leave" } });
      });
    },
    async recoverAsCopy() {
      if (!state.draft || state.busy) return;
      if (!(await refresh())) return;
      if (closed || state.busy || !state.library) return;
      const draft = clone(state.draft);
      delete draft.id;
      draft.name = `${draft.name} copy`;
      baseline = null;
      revision = state.library.revision;
      publish({ draft, error: null, notice: null });
    },
    addStep: () =>
      change("checklist", [
        ...(state.draft?.checklist ?? []),
        { id: makeId(), text: "", required: true },
      ]),
    addDeliverable: () =>
      change("deliverables", [
        ...(state.draft?.deliverables ?? []),
        { id: makeId(), title: "", filename: "", format: "markdown", required: true },
      ]),
    moveStep(id: string, direction: -1 | 1) {
      const steps = [...(state.draft?.checklist ?? [])],
        index = steps.findIndex((step) => step.id === id),
        target = index + direction;
      if (index < 0 || target < 0 || target >= steps.length) return;
      [steps[index], steps[target]] = [steps[target]!, steps[index]!];
      change("checklist", steps);
    },
    async chooseFiles(
      kind: "reference" | "template",
      pick: () => Promise<readonly { originalName: string; base64: string }[] | null>,
    ): Promise<void> {
      if (!state.draft || state.busy || state.pending) return;
      const token = ++epoch;
      publish({ busy: true, error: null });
      try {
        const files = await pick();
        if (closed || token !== epoch) return;
        publish({ busy: false });
        if (files)
          for (const file of files) {
            await controller.upload(file, kind);
            if (closed || state.error) break;
          }
      } catch (error) {
        if (!closed && token === epoch) publish({ busy: false, error: failure(error) });
      }
    },
    async upload(
      file: { originalName: string; base64: string },
      kind: "reference" | "template",
    ): Promise<void> {
      if (!state.draft || state.busy) return;
      if (state.draft.references.length >= 40) {
        publish({
          error: {
            code: "asset_limit",
            message: "A coworker can have at most 40 references and templates.",
            field: "references",
          },
        });
        return;
      }
      const token = ++epoch;
      publish({ busy: true, error: null });
      try {
        const result = coworkerAssetPutRpc.output.parse(
          await ports.put({
            expectedRevision: revision,
            saveFolder: state.draft.saveFolder,
            kind,
            ...file,
          }),
        );
        if (closed || token !== epoch) return;
        if (!result.ok) {
          publish({ busy: false, error: result });
          return;
        }
        revision = result.library.revision;
        publish({
          busy: false,
          library: result.library,
          draft: {
            ...state.draft,
            references: [...state.draft.references, { assetId: result.asset.id, kind }],
          },
        });
      } catch (error) {
        if (!closed && token === epoch) publish({ busy: false, error: failure(error) });
      }
    },
  };
  return controller;
}
export type CoworkerFormModel = ReturnType<typeof openCoworkerForm>;
