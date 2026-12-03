import {
  RelativeDirectorySchema,
  reaAvailabilityRpc,
  reaVerifyRpc,
  reaStartRpc,
  reaGetRpc,
  reaCancelRpc,
  type ReaAvailability,
  type ReaPublicJob,
  type ReaErrorCode,
} from "./contracts.shared";
import type { z } from "zod";
type StartInput = z.output<typeof reaStartRpc.input>;
type GetInput = z.output<typeof reaGetRpc.input>;
type CancelInput = z.output<typeof reaCancelRpc.input>;
export interface ReaFormOwner {
  readonly hostId: string;
  readonly workspaceId: string;
  readonly cwd: string;
}
export interface ReaFormPorts {
  availability(input: Record<string, never>): Promise<unknown>;
  verify(input: z.output<typeof reaVerifyRpc.input>): Promise<unknown>;
  start(input: StartInput): Promise<unknown>;
  get(input: GetInput): Promise<unknown>;
  cancel(input: CancelInput): Promise<unknown>;
}
export interface ReaFormState {
  readonly target: string;
  readonly consent: boolean;
  readonly availability: ReaAvailability | null;
  readonly readingAvailability: boolean;
  readonly readingJob: boolean;
  readonly starting: boolean;
  readonly cancelling: boolean;
  readonly admissionUncertain: boolean;
  readonly activeJobId: string | null;
  readonly job: ReaPublicJob | null;
  readonly error: ReaErrorCode | null;
  readonly canVerify: boolean;
  readonly canSubmit: boolean;
  readonly canCancel: boolean;
}
let requestSequence = 0;
function nextRequestId() {
  return `rea-${Date.now().toString(36)}-${++requestSequence}-${Math.random().toString(36).slice(2)}`;
}
function active(job: ReaPublicJob) {
  return ["verifying", "validating", "capturing", "running", "cancelling"].includes(job.state);
}
/** Plain form owner. RPCs never grant local authority; every server operation revalidates owner.
 * Selection reset stops observation only. It never implicitly cancels a server job. */
export function openReaForm(
  owner: ReaFormOwner,
  initialPorts: ReaFormPorts,
  createRequestId = nextRequestId,
) {
  const captured = Object.freeze({ ...owner });
  let ports = initialPorts,
    closed = false,
    epoch = 0;
  let target = "",
    consent = false,
    availability: ReaAvailability | null = null,
    readingAvailability = false;
  let readingJob = false,
    starting = false,
    cancelling = false,
    activeJobId: string | null = null,
    job: ReaPublicJob | null = null,
    error: ReaErrorCode | null = null;
  let lastStart: Readonly<StartInput> | null = null;
  let admissionUncertain = false,
    quarantined = false;
  let getOriginal: Promise<void> | null = null;
  let queuedGet: { epoch: number; jobId?: string } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  let state: ReaFormState;
  const owns = (generation: number) => !closed && generation === epoch;
  function publish() {
    state = Object.freeze({
      target,
      consent,
      availability,
      readingAvailability,
      readingJob,
      starting,
      cancelling,
      admissionUncertain,
      activeJobId,
      job,
      error,
      canVerify:
        !closed &&
        !!captured.cwd &&
        !!availability?.bundleConfigured &&
        availability.reason !== "closed" &&
        availability.reason !== "quarantined" &&
        availability.state !== "unsupported" &&
        !starting &&
        !readingJob &&
        !activeJobId &&
        !admissionUncertain &&
        !quarantined,
      canSubmit:
        !closed &&
        availability?.state === "ready" &&
        !!captured.cwd &&
        RelativeDirectorySchema.safeParse(target).success &&
        consent &&
        !starting &&
        !readingJob &&
        !activeJobId &&
        !admissionUncertain &&
        !quarantined,
      canCancel: !closed && !!activeJobId && !cancelling,
    });
    for (const listener of listeners) listener();
  }
  function stopPoll() {
    clearTimeout(timer);
    timer = undefined;
    queuedGet = null;
  }
  function resetSelection() {
    epoch++;
    stopPoll();
    consent = false;
    job = null;
    error = null;
    lastStart = null;
    readingJob = false;
    readingAvailability = false;
    starting = false;
    cancelling = false;
  }
  function schedule(generation: number) {
    if (!owns(generation) || !activeJobId) return;
    timer = setTimeout(() => {
      timer = undefined;
      void readJob(activeJobId ?? undefined, generation);
    }, 750);
  }
  function accept(value: ReaPublicJob, generation: number) {
    if (!owns(generation)) return;
    if (value.report && value.report.source.workspaceId !== captured.workspaceId) {
      error = "invalid_evidence";
      admissionUncertain = true;
      job = null;
      publish();
      return;
    }
    admissionUncertain = false;
    if (value.state === "cleanup_incomplete") quarantined = true;
    job = Object.freeze(value);
    activeJobId = active(value) ? value.jobId : null;
    cancelling = value.state === "cancelling";
    error = null;
    publish();
    if (activeJobId) schedule(generation);
    else if (value.state === "verified") void readAvailabilityOnly(generation);
  }
  function readJob(jobId: string | undefined, generation = epoch): Promise<void> {
    if (!owns(generation)) return Promise.resolve();
    if (getOriginal) {
      queuedGet = { epoch: generation, ...(jobId ? { jobId } : {}) };
      return getOriginal;
    }
    stopPoll();
    readingJob = true;
    publish();
    const current = ports;
    const original = (async () => {
      try {
        const value = reaGetRpc.output.parse(
          await current.get({
            workspaceId: captured.workspaceId,
            cwd: captured.cwd,
            ...(jobId ? { jobId } : {}),
          }),
        );
        if (!owns(generation)) return;
        if (value.ok) accept(value.job, generation);
        else if (value.code === "not_found") {
          admissionUncertain = false;
        } else {
          error = value.code;
          if (value.code === "quarantined") quarantined = true;
        }
      } catch {
        if (owns(generation)) error = "closed";
      } finally {
        if (owns(generation)) {
          readingJob = false;
          publish();
        }
      }
    })();
    getOriginal = original;
    void original.then(
      () => {
        getOriginal = null;
        const queued = queuedGet;
        queuedGet = null;
        if (queued && owns(queued.epoch)) void readJob(queued.jobId, queued.epoch);
      },
      () => {
        getOriginal = null;
      },
    );
    return original;
  }
  async function readAvailabilityOnly(generation: number) {
    const current = ports;
    if (!owns(generation)) return;
    readingAvailability = true;
    publish();
    try {
      const result = reaAvailabilityRpc.output.parse(await current.availability({}));
      if (owns(generation)) availability = result;
    } catch {
      if (owns(generation)) error = "closed";
    } finally {
      if (owns(generation)) {
        readingAvailability = false;
        publish();
      }
    }
  }
  async function refreshAvailability() {
    if (closed) return;
    resetSelection();
    const generation = epoch;
    availability = null;
    publish();
    await readAvailabilityOnly(generation);
    if (owns(generation)) void readJob(undefined, generation);
  }
  async function verify() {
    if (!state.canVerify) return;
    resetSelection();
    const generation = epoch,
      current = ports;
    starting = true;
    admissionUncertain = true;
    publish();
    try {
      const input = Object.freeze(
        reaVerifyRpc.input.parse({ workspaceId: captured.workspaceId, cwd: captured.cwd }),
      );
      const value = reaVerifyRpc.output.parse(await current.verify(input));
      if (!owns(generation)) return;
      if (!value.ok) {
        admissionUncertain = false;
        error = value.code;
        if (value.code === "quarantined") quarantined = true;
        return;
      }
      admissionUncertain = false;
      activeJobId = value.jobId;
      job = {
        jobId: value.jobId,
        state: "verifying",
        cleanupComplete: false,
        code: null,
        report: null,
      };
      void readJob(value.jobId, generation);
    } catch {
      if (owns(generation)) error = "closed";
    } finally {
      if (owns(generation)) {
        starting = false;
        publish();
      }
    }
  }
  async function analyze() {
    if (!state.canSubmit) return;
    const generation = epoch,
      current = ports;
    let input: Readonly<StartInput>;
    try {
      input =
        lastStart ??
        Object.freeze(
          reaStartRpc.input.parse({
            workspaceId: captured.workspaceId,
            cwd: captured.cwd,
            relativeDirectory: target,
            consent: true,
            requestId: createRequestId(),
          }),
        );
    } catch {
      error = "invalid_request";
      publish();
      return;
    }
    lastStart = input;
    starting = true;
    admissionUncertain = true;
    error = null;
    publish();
    try {
      const value = reaStartRpc.output.parse(await current.start(input));
      if (!owns(generation)) return;
      if (!value.ok) {
        admissionUncertain = false;
        error = value.code;
        if (value.code === "quarantined") quarantined = true;
        return;
      }
      admissionUncertain = false;
      activeJobId = value.jobId;
      consent = false;
      job = {
        jobId: value.jobId,
        state: "validating",
        cleanupComplete: false,
        code: null,
        report: null,
      };
      void readJob(value.jobId, generation);
    } catch {
      if (owns(generation)) error = "closed";
    } finally {
      if (owns(generation)) {
        starting = false;
        publish();
      }
    }
  }
  async function cancel() {
    if (!state.canCancel || !activeJobId) return;
    // Earlier poll snapshots cannot supersede this later control response.
    epoch++;
    stopPoll();
    readingJob = false;
    readingAvailability = false;
    starting = false;
    const generation = epoch,
      current = ports,
      id = activeJobId;
    cancelling = true;
    error = null;
    publish();
    try {
      const value = reaCancelRpc.output.parse(
        await current.cancel({ workspaceId: captured.workspaceId, cwd: captured.cwd, jobId: id }),
      );
      if (!owns(generation)) return;
      if (value.ok) accept(value.job, generation);
      else error = value.code;
    } catch {
      if (owns(generation)) error = "closed";
    } finally {
      if (owns(generation)) {
        cancelling = job?.state === "cancelling";
        publish();
      }
    }
  }
  publish();
  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setTarget(value: string) {
      if (closed || value === target) return;
      resetSelection();
      target = value;
      publish();
    },
    setConsent(value: boolean) {
      if (closed) return;
      consent = value && RelativeDirectorySchema.safeParse(target).success;
      publish();
    },
    replacePorts(value: ReaFormPorts) {
      if (closed || value === ports) return;
      ports = value;
      activeJobId = null;
      admissionUncertain = false;
      quarantined = false;
      void refreshAvailability();
    },
    refreshAvailability,
    verify,
    analyze,
    cancel,
    recover: () => readJob(undefined),
    attach() {
      if (closed) {
        closed = false;
        resetSelection();
        availability = null;
        publish();
      }
    },
    close() {
      closed = true;
      epoch++;
      stopPoll();
      listeners.clear();
    },
  };
}
