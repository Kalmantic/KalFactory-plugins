import { createHash } from "node:crypto";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import path from "node:path";
import { CoworkerSnapshotSchema } from "./contracts.shared";
import { CoworkerLaunchSchema, type CoworkerRun } from "./run-contracts.shared";
import { CoworkerStore, CoworkerStoreError, MAX_COWORKER_ASSET_BYTES } from "./store.server";
import {
  CoworkerRunStore,
  coworkerLaunchFingerprint,
  coworkerRunIdentity,
  readCoworkerFile,
} from "./run-store.server";
import {
  assertCoworkerRunRoot,
  CoworkerRunEvidence,
  coworkerCompletionGaps,
  readCoworkerRunFile,
} from "./run-evidence.server";
import { newCoworkerRun } from "./run-record.server";

export interface CoworkerAgentObservation {
  id: string;
  workspaceId: string | null;
  model: string | null;
  status: "initializing" | "idle" | "running" | "error" | "closed";
  attentionReason: "finished" | "error" | "permission" | null;
  lastError: string | null;
  workerCleanupUnconfirmed?: boolean;
}
export interface CoworkerRunPorts {
  workspace(id: string): Promise<{ id: string; directory: string } | null>;
  models(cwd: string): Promise<{ models: string[]; message: string | null }>;
  createWorkspace(run: CoworkerRun): Promise<{ id: string; directory: string }>;
  createAgent(run: CoworkerRun): Promise<{ id: string }>;
  findAgents(runId: string): Promise<CoworkerAgentObservation[]>;
  agent(id: string): Promise<CoworkerAgentObservation | null>;
  lastResult(id: string): Promise<{
    status: "idle" | "error" | "permission" | "timeout";
    error: string | null;
    canceledTurnId?: string;
  }>;
  cancel(id: string): Promise<void>;
}
function message(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).slice(0, 2000);
}
async function sameDirectory(left: string, right: string) {
  return (await realpath(left)) === (await realpath(right));
}

export class CoworkerRunService {
  private jobs = new Map<string, Promise<void>>();
  readonly evidence = new CoworkerRunEvidence();
  constructor(
    readonly library: CoworkerStore,
    readonly store: CoworkerRunStore,
    readonly ports: CoworkerRunPorts,
  ) {}
  private async require(id: string) {
    const run = await this.store.get(id);
    if (!run)
      throw new CoworkerStoreError(
        "unknown_run",
        "This coworker run is not recorded on this host.",
      );
    return run;
  }
  async catalog(workspaceId: string) {
    const workspace = await this.ports.workspace(workspaceId);
    if (!workspace)
      throw new CoworkerStoreError("unknown_workspace", "The selected workspace is unavailable.");
    return this.ports.models(workspace.directory);
  }
  async launch(raw: unknown): Promise<CoworkerRun> {
    const parsed = CoworkerLaunchSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new CoworkerStoreError(
        "invalid_launch",
        issue?.message ?? "Check the task and selections.",
        issue?.path.join("."),
      );
    }
    const input = parsed.data;
    if (!path.isAbsolute(input.saveFolder))
      throw new CoworkerStoreError(
        "invalid_launch",
        "Choose an absolute save folder on this host.",
        "saveFolder",
      );
    input.saveFolder = path.resolve(input.saveFolder);
    const id = coworkerRunIdentity(input),
      existing = await this.store.get(id);
    if (existing) {
      if (existing.fingerprint !== coworkerLaunchFingerprint(input))
        throw new CoworkerStoreError(
          "request_conflict",
          "This launch request already belongs to a different task or selection.",
        );
      return this.get(id);
    }
    const selected = await this.ports.workspace(input.originWorkspaceId);
    if (!selected)
      throw new CoworkerStoreError("unknown_workspace", "The selected workspace is unavailable.");
    const catalog = await this.ports.models(selected.directory);
    if (!catalog.models.includes(input.model))
      throw new CoworkerStoreError(
        "unsupported_model",
        catalog.message ??
          "The selected model is unavailable on this host. Choose an available model; no replacement was started.",
        "model",
      );
    const library = await this.library.load();
    if (library.revision !== input.expectedRevision)
      throw new CoworkerStoreError(
        "stale_revision",
        "AI CoWorkers changed. Refresh and review the configuration before launching.",
      );
    const configuration = library.coworkers.find((coworker) => coworker.id === input.coworkerId);
    if (!configuration)
      throw new CoworkerStoreError(
        "unknown_coworker",
        "The selected coworker is not recorded on this host.",
        "coworkerId",
      );
    const assets = configuration.references.map((reference) => {
      const asset = library.assets.find((item) => item.id === reference.assetId);
      if (!asset)
        throw new CoworkerStoreError(
          "unknown_asset",
          "A captured reference is unavailable.",
          "additionalReferences",
        );
      return asset;
    });
    const snapshot = CoworkerSnapshotSchema.parse({
      sourceRevision: library.revision,
      configuration,
      assets,
    });
    const created = await this.store.create(
      newCoworkerRun(input, snapshot, library.assets, new Date(), selected.directory),
    );
    if (created.created) this.start(created.run);
    return created.run;
  }
  private start(run: CoworkerRun) {
    const id = run.id;
    if (this.jobs.has(id)) return;
    const work = Promise.resolve()
      .then(() => this.prepareAndStart(id))
      .catch(async (error) => {
        const current = await this.require(id);
        await this.store.update(id, current.revision, {
          phase: current.createIntent ? "uncertain" : current.phase,
          status: current.createIntent ? "needs_input" : "failed",
          reason: message(error),
          failureReason: message(error),
        });
      })
      .finally(() => {
        if (this.jobs.get(id) === work) this.jobs.delete(id);
      });
    this.jobs.set(id, work);
    // Storage failures remain visible on the persisted intent during the next observation.
    void work.catch(() => {});
  }
  private async patch(id: string, patch: Partial<CoworkerRun>) {
    for (;;) {
      const run = await this.require(id);
      const next = await this.store.update(id, run.revision, patch);
      if (
        Object.entries(patch).every(
          ([key, value]) =>
            JSON.stringify(next[key as keyof CoworkerRun]) === JSON.stringify(value),
        )
      )
        return next;
    }
  }
  private async writeOriginal(run: CoworkerRun, file: string, bytes: Uint8Array) {
    await assertCoworkerRunRoot(run);
    const relative = path.relative(run.directory, file);
    if (
      !relative ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    )
      throw new Error("The input path is outside this run.");
    if (
      (await realpath(path.dirname(file))) !==
      path.dirname(path.join(run.rootIdentity!.realPath, relative))
    )
      throw new Error("The input folder was replaced by a link.");
    try {
      const handle = await open(file, "wx", 0o600);
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
      const existing = await readCoworkerRunFile(
        run,
        file,
        Math.max(MAX_COWORKER_ASSET_BYTES, bytes.byteLength),
      );
      if (!existing.equals(Buffer.from(bytes)))
        throw new Error(
          "An existing run input differs from its captured original. It has not been overwritten.",
        );
    }
  }
  private async folder(run: CoworkerRun, directory: string) {
    await assertCoworkerRunRoot(run);
    const relative = path.relative(run.directory, directory);
    if (
      !relative ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    )
      throw new Error("The input folder is outside this run.");
    const parent = path.dirname(directory);
    if (parent !== run.directory) await this.folder(run, parent);
    try {
      await mkdir(directory);
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
    }
    const info = await lstat(directory);
    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      (await realpath(directory)) !== path.join(run.rootIdentity!.realPath, relative)
    )
      throw new Error("A run subfolder is unavailable or was replaced by a link.");
  }
  private async prepareAndStart(id: string) {
    let run = await this.require(id);
    if (run.stopRequested) return;
    if (run.createIntent || (await this.store.hasIntent(id, "agent"))) return;
    if (run.workspaceIntent && !run.workspaceId)
      throw new Error(
        "Workspace creation was not acknowledged. No conversation start is recorded; inspect the retained run before trying a new launch.",
      );
    if (!run.rootIdentity) {
      await mkdir(run.saveFolder, { recursive: true });
      await mkdir(run.directory);
      const info = await lstat(run.directory);
      run = await this.patch(id, {
        rootIdentity: {
          realPath: await realpath(run.directory),
          device: String(info.dev),
          inode: String(info.ino),
        },
      });
    }
    for (const name of ["Inputs", "Templates", "Outputs"])
      await this.folder(run, path.join(run.directory, name));
    for (const reference of run.references) {
      await this.folder(run, path.dirname(reference.filePath));
      const bytes = await readCoworkerFile(reference.asset.filePath, MAX_COWORKER_ASSET_BYTES);
      if (createHash("sha256").update(bytes).digest("hex") !== reference.asset.sha256)
        throw new Error(
          "A reference changed after this run was captured. Its original has not been replaced.",
        );
      await this.writeOriginal(run, reference.filePath, bytes);
    }
    await this.writeOriginal(
      run,
      path.join(run.directory, "launch.json"),
      Buffer.from(
        JSON.stringify(
          {
            runId: id,
            snapshot: run.snapshot,
            task: run.task,
            model: run.model,
            instructions: run.systemPrompt,
          },
          null,
          2,
        ) + "\n",
      ),
    );
    run = await this.require(id);
    if (run.stopRequested) return;
    if (!run.workspaceId) {
      if (!(await this.store.claimIntent(id, "workspace"))) {
        await this.patch(id, {
          phase: "uncertain",
          workspaceIntent: true,
          status: "needs_input",
          reason:
            "Workspace creation is not yet acknowledged. No additional workspace or conversation was started.",
        });
        return;
      }
      run = await this.patch(id, { workspaceIntent: true });
      const workspace = await this.ports.createWorkspace(run);
      if (!(await sameDirectory(workspace.directory, run.directory)))
        throw new Error(
          "The host returned a different conversation workspace. No agent was started.",
        );
      run = await this.patch(id, { workspaceId: workspace.id });
    }
    if (run.stopRequested) return;
    // Persist before dispatch. An unacknowledged create is reconciled, never replayed.
    if (!(await this.store.claimIntent(id, "agent"))) {
      await this.patch(id, {
        phase: "uncertain",
        createIntent: true,
        status: "needs_input",
        reason: "Conversation creation is not yet acknowledged. No replacement was started.",
      });
      return;
    }
    run = await this.patch(id, { phase: "creating", createIntent: true });
    if (run.stopRequested) return;
    const agent = await this.ports.createAgent(run);
    run = await this.patch(id, { agentId: agent.id, phase: "observing", reason: null });
    if (run.stopRequested) await this.stop(id);
  }
  private async reconcile(run: CoworkerRun) {
    const found = await this.ports.findAgents(run.id);
    if (found.length === 1 && found[0]!.workspaceId === run.workspaceId)
      return this.patch(run.id, { agentId: found[0]!.id, phase: "observing", reason: null });
    return this.patch(run.id, {
      phase: "uncertain",
      status: "needs_input",
      reason: found.length
        ? "Conversation ownership is ambiguous. No replacement was started."
        : "Conversation creation was not acknowledged. No additional conversation was started; inspect this retained launch before starting a new run.",
    });
  }
  async get(id: string): Promise<CoworkerRun> {
    let run = await this.require(id);
    if (!run.agentId) {
      if (this.jobs.has(id) || run.status === "stopped" || run.status === "failed") return run;
      if (!run.createIntent && (await this.store.hasIntent(id, "agent")))
        run = await this.patch(id, { createIntent: true, phase: "uncertain" });
      if (run.createIntent) {
        run = await this.reconcile(run);
        if (!run.agentId) return run;
      } else if (
        !run.workspaceId &&
        (run.workspaceIntent || (await this.store.hasIntent(id, "workspace")))
      )
        return this.patch(id, {
          phase: "uncertain",
          workspaceIntent: true,
          status: "needs_input",
          reason: "Workspace creation is not yet acknowledged. No conversation start is recorded.",
        });
      else if (run.phase === "preparing") {
        this.start(run);
        return run;
      }
    }
    if (!run.agentId) return run;
    const evidence = await this.evidence.inspect(run);
    let observed: CoworkerAgentObservation | null;
    try {
      observed = await this.ports.agent(run.agentId);
    } catch (error) {
      return this.store.update(id, run.revision, {
        ...evidence,
        observationError: `Conversation status could not be checked: ${message(error)}`,
      });
    }
    let status = run.status,
      reason: string | null = null,
      completedAt = run.completedAt;
    const inspected = { ...run, ...evidence };
    if (!observed) {
      status = "needs_input";
      reason = "The recorded conversation is unavailable. No replacement was started.";
    } else if (observed.workspaceId !== run.workspaceId) {
      status = "failed";
      reason = "The conversation no longer belongs to this run workspace.";
    } else if (observed.workerCleanupUnconfirmed) {
      status = "failed";
      reason =
        "Worker cleanup is not confirmed. Inspect the existing conversation before continuing.";
    } else if (
      run.stopRequested &&
      run.status === "stopped" &&
      observed.status !== "running" &&
      observed.status !== "initializing"
    ) {
      status = "stopped";
      reason = run.reason;
    } else if (run.recovery?.phase === "admitted" || run.recovery?.phase === "uncertain") {
      status = run.recovery.phase === "admitted" ? "working" : "needs_input";
      reason = run.stopRequested
        ? run.reason
        : run.recovery.phase === "admitted"
          ? run.recovery.message
          : "Recovery startup is not yet acknowledged. Automatic replay is withheld; the conversation and partial files are retained.";
    } else if (observed.status === "error" || observed.attentionReason === "error") {
      status = "failed";
      reason = observed.lastError ?? "The coworker conversation failed.";
    } else if (observed.attentionReason === "permission") {
      status = "needs_input";
      reason = "The coworker needs a permission decision in the conversation.";
    } else if (observed.status === "running" || observed.status === "initializing") {
      status = "working";
      reason = run.stopRequested
        ? run.reason?.startsWith("Stopping was not acknowledged:")
          ? run.reason
          : "The conversation is active after stopping was requested. Confirm stopping again."
        : evidence.progress.reported?.status === "needs_input"
          ? evidence.progress.reported.summary
          : null;
    } else {
      const gaps = coworkerCompletionGaps(inspected);
      if (run.status === "stopped" && run.stopRequested) {
        status = "stopped";
        reason = run.reason;
      } else if (run.status === "failed" && observed.status === "closed") {
        status = "failed";
        reason = run.failureReason ?? run.reason;
      } else if (observed.status === "idle") {
        const result = await this.ports.lastResult(observed.id).catch(() => null);
        if (result?.canceledTurnId) {
          status = "stopped";
          reason =
            "The conversation was stopped. Recorded progress and partial files are retained.";
        } else if (result?.status === "error") {
          status = "failed";
          reason = result.error ?? "The coworker conversation failed.";
        } else if (result?.status === "permission") {
          status = "needs_input";
          reason = "The coworker needs a permission decision in the conversation.";
        } else if (gaps.length === 0) {
          status = "completed";
          completedAt ??= new Date().toISOString();
        } else {
          status = "needs_input";
          reason = gaps.join(" ");
        }
      } else if (run.completedAt !== null && gaps.length === 0) {
        status = "completed";
      } else {
        status = "needs_input";
        reason =
          "The conversation is closed. Open it to continue; recorded progress and partial files are retained.";
      }
    }
    return this.store.update(id, run.revision, {
      ...evidence,
      status,
      reason,
      completedAt,
      failureReason: status === "failed" ? reason : run.failureReason,
      observationError: null,
    });
  }
  list(workspaceId: string) {
    return this.store.list(workspaceId);
  }
  async stop(id: string): Promise<CoworkerRun> {
    let run = await this.require(id);
    if (run.agentId) {
      const observed = await this.ports.agent(run.agentId);
      if (
        observed &&
        (observed.workspaceId !== run.workspaceId || observed.workerCleanupUnconfirmed)
      )
        throw new CoworkerStoreError(
          "stop_unconfirmed",
          "Conversation ownership or worker cleanup is not confirmed. Inspect the existing conversation before continuing.",
        );
      if (observed && observed.status !== "running" && observed.status !== "initializing") {
        if (run.status === "completed" || run.status === "stopped") return run;
      }
    }
    // A replacement may be pending while the old turn is in error. Cancel the
    // daemon reservation too, and retain its acknowledgement requirement.
    run = await this.patch(id, { stopRequested: true });
    if (!run.agentId) {
      if (!run.createIntent && (await this.store.hasIntent(id, "agent")))
        run = await this.patch(id, { createIntent: true, phase: "uncertain" });
      if (!run.createIntent)
        return this.patch(id, {
          status: "stopped",
          reason: "Stopped before a conversation was started. Prepared files are retained.",
        });
      if (this.jobs.has(id)) return run;
      run = await this.reconcile(run);
      if (!run.agentId) return run;
    }
    try {
      await this.ports.cancel(run.agentId!);
    } catch (error) {
      await this.patch(id, { reason: `Stopping was not acknowledged: ${message(error)}` });
      throw new CoworkerStoreError(
        "stop_unconfirmed",
        "The conversation did not confirm stopping. Its capacity and recorded state have been retained.",
      );
    }
    return this.patch(id, {
      status: "stopped",
      reason: "Stopped. Recorded progress, originals and partial files are retained.",
    });
  }
  /** Called before the host composer sends; this never sends a message or starts an agent. */
  async continue(id: string, documents: readonly { fileName: string; sourcePath: string }[]) {
    let run = await this.require(id);
    if (!run.agentId)
      throw new CoworkerStoreError(
        "conversation_unavailable",
        "The recorded conversation is not ready.",
      );
    const observed = await this.ports.agent(run.agentId);
    if (!observed || observed.workspaceId !== run.workspaceId || observed.workerCleanupUnconfirmed)
      throw new CoworkerStoreError(
        "conversation_unavailable",
        "Conversation ownership or worker cleanup is not confirmed.",
      );
    // Older hosts could silently change the conversation model after capacity failure.
    // Check before clearing a stop or capturing files for a message the composer will send.
    if (!observed.model)
      throw new CoworkerStoreError(
        "model_not_recorded",
        "The conversation model is not recorded. Select the confirmed model before continuing, or start a new coworker run.",
        "model",
      );
    if (run.recovery?.phase === "admitted" || run.recovery?.phase === "uncertain")
      throw new CoworkerStoreError(
        "recovery_pending",
        "Model recovery is not yet acknowledged. Your draft is retained; wait for recovery or stop the run.",
      );
    const executionModel = run.executionModel ?? run.model;
    if (observed.model !== executionModel)
      throw new CoworkerStoreError(
        "model_changed",
        `This conversation now uses ${observed.model}. Select the confirmed model ${executionModel} before continuing, or start a new coworker run.`,
        "model",
      );
    run = await this.patch(id, { stopRequested: false, reason: null });
    for (const document of documents) {
      if (
        path.basename(document.fileName) !== document.fileName ||
        /[\\/]/.test(document.fileName) ||
        Array.from(document.fileName).some((character) => character.charCodeAt(0) < 32)
      )
        throw new CoworkerStoreError(
          "invalid_original",
          "Choose an original with a plain filename.",
        );
      const bytes = await readCoworkerFile(document.sourcePath, MAX_COWORKER_ASSET_BYTES);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const assetId = `message_${createHash("sha256").update(document.fileName).update("\0").update(sha256).digest("hex").slice(0, 32)}`;
      const directory = path.join(run.directory, "Inputs", assetId);
      await this.folder(run, directory);
      const filePath = path.join(directory, document.fileName);
      await this.writeOriginal(run, filePath, bytes);
      // Re-read after I/O so a concurrent observation cannot discard another captured original.
      for (;;) {
        run = await this.require(id);
        if (run.references.some((item) => item.asset.id === assetId)) break;
        if (run.references.length >= 200)
          throw new CoworkerStoreError("too_many_originals", "This run already has 200 originals.");
        const next = await this.store.update(id, run.revision, {
          references: [
            ...run.references,
            {
              asset: {
                id: assetId,
                originalName: document.fileName,
                filePath,
                sizeBytes: bytes.length,
                sha256,
              },
              kind: "reference",
              filePath,
              preview: "unavailable",
              message: "Attached in the conversation. Reading is not recorded.",
            },
          ],
        });
        if (next.references.some((item) => item.asset.id === assetId)) {
          run = next;
          break;
        }
      }
    }
    run = await this.require(id);
    if (run.stopRequested)
      throw new CoworkerStoreError(
        "run_stopped",
        "The run was stopped while attaching originals. Your message has not been sent.",
      );
    return run;
  }
  async document(id: string, documentId: string) {
    const run = await this.require(id),
      result = await this.evidence.document(run, documentId);
    if (result.output.state !== "verified" || !result.bytes)
      throw new CoworkerStoreError(
        "document_unavailable",
        result.output.message ?? "The document is not available.",
      );
    const configured = run.snapshot.configuration.deliverables.find(
      (document) => document.id === documentId,
    )!;
    return {
      filename: configured.filename,
      format: configured.format,
      sha256: result.output.sha256!,
      base64: result.bytes.toString("base64"),
    };
  }
  async original(id: string, assetId: string, kind: "reference" | "template") {
    const run = await this.require(id),
      reference = run.references.find((item) => item.asset.id === assetId && item.kind === kind);
    if (!reference)
      throw new CoworkerStoreError(
        "original_unavailable",
        "That original is not recorded for this run.",
      );
    try {
      const bytes = await readCoworkerRunFile(run, reference.filePath, MAX_COWORKER_ASSET_BYTES),
        sha256 = createHash("sha256").update(bytes).digest("hex");
      if (sha256 !== reference.asset.sha256) throw new Error("The retained original has changed.");
      return { filename: reference.asset.originalName, sha256, base64: bytes.toString("base64") };
    } catch (error) {
      throw new CoworkerStoreError("original_unavailable", message(error));
    }
  }
  /** Wait for an owned launch operation; used by deterministic integrations and clean shutdown. */
  async settle(id: string) {
    await this.jobs.get(id);
  }
}
