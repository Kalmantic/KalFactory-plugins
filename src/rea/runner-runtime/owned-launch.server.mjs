import assert from "node:assert/strict";
/** @typedef {'solo'|'group-observer'|'coordinator'|'leader'|'leaf'|'control'|'observer'|'absence-observer'} OwnedKind */
/** @typedef {'admission'|'spawn-call'|'capture-original'|'stream-bind'|'original-error'|'original-close'|'eof'|'join'} FailureStage */
/** @typedef {'EPERM'|'EACCES'|'ENOENT'|'EAGAIN'|'ENOMEM'|'EIO'|'other'} SafeErrno */
/** @typedef {{kind:OwnedKind,stage:FailureStage,errno:SafeErrno}} Failure */
/** @typedef {{once:(event:string,listener:(...args:unknown[])=>void)=>unknown}} Original */
/** @template {Original} T
 * @typedef {{child:T,kind:OwnedKind,done:Promise<void>,closed:boolean,exited:boolean,failed:boolean,captured:boolean,code:number|null,signal:string|null}} OwnedRecord */
/** @typedef {{kind:OwnedKind,stage:'admission'|'spawn-call'|'captured'|'bound'|'failed',originalReturned:boolean}} Attempt */
/** @template {Original} T
 * @typedef {{attempts:Attempt[],records:OwnedRecord<T>[],firstFailure:Failure|null,failures:Failure[],diagnosticFailed:boolean,sink:(failure:Failure)=>void}} Ownership */
const kinds = new Set([
  "solo",
  "group-observer",
  "coordinator",
  "leader",
  "leaf",
  "control",
  "observer",
  "absence-observer",
]);
const errnos = new Set(["EPERM", "EACCES", "ENOENT", "EAGAIN", "ENOMEM", "EIO"]);
/** @param {unknown} error @returns {SafeErrno} */
function safeErrno(error) {
  try {
    if (error && typeof error === "object") {
      const code = Reflect.get(error, "code");
      if (typeof code === "string" && errnos.has(code)) return /** @type {SafeErrno} */ (code);
    }
  } catch {}
  return "other";
}
/** @template {Original} T @param {(failure:Failure)=>void} [sink] @returns {Ownership<T>} */
export function createOwnership(sink = () => undefined) {
  return {
    attempts: [],
    records: [],
    firstFailure: null,
    failures: [],
    diagnosticFailed: false,
    sink,
  };
}
/** @template {Original} T @param {Ownership<T>} ownership @param {OwnedKind} kind @param {FailureStage} stage @param {unknown} error */
function fail(ownership, kind, stage, error) {
  const failure = Object.freeze({ kind, stage, errno: safeErrno(error) });
  if (ownership.firstFailure === null) ownership.firstFailure = failure;
  if (ownership.failures.length >= 64) {
    ownership.diagnosticFailed = true;
    return;
  }
  ownership.failures.push(failure);
  try {
    ownership.sink(failure);
  } catch {
    ownership.diagnosticFailed = true;
  }
}
/** Register original ownership before stream access or command decoration.
 * @template {Original} T
 * @param {{ownership:Ownership<T>,kind:OwnedKind,admit:()=>void,spawn:()=>T,bind:(record:OwnedRecord<T>)=>void}} ports @returns {OwnedRecord<T>} */
export function launchOwned({ ownership, kind, admit, spawn, bind }) {
  assert(kinds.has(kind));
  assert(ownership.attempts.length < 32);
  /** @type {Attempt} */ const attempt = { kind, stage: "admission", originalReturned: false };
  ownership.attempts.push(attempt);
  /** @type {FailureStage} */ let stage = "admission";
  /** @type {OwnedRecord<T>|undefined} */ let record;
  try {
    assert(ownership.records.length < 32);
    admit();
    stage = "spawn-call";
    attempt.stage = "spawn-call";
    const child = spawn();
    attempt.originalReturned = true;
    /** @type {()=>void} */ let settle = () => undefined;
    /** @type {Promise<void>} */ const done = new Promise((resolve) => {
      settle = resolve;
    });
    record = {
      child,
      kind,
      done,
      closed: false,
      exited: false,
      failed: false,
      captured: false,
      code: null,
      signal: null,
    };
    ownership.records.push(record);
    stage = "capture-original";
    const original = record;
    child.once("error", (error) => {
      original.failed = true;
      fail(ownership, kind, "original-error", error);
    });
    child.once("exit", () => {
      original.exited = true;
    });
    child.once("close", (code, signal) => {
      original.closed = true;
      if (
        (code === null || (typeof code === "number" && Number.isInteger(code))) &&
        (signal === null || (typeof signal === "string" && /^SIG[A-Z0-9]+$/u.test(signal)))
      ) {
        original.code = code;
        original.signal = signal;
      } else original.failed = true;
      if (original.failed || original.code !== 0 || original.signal !== null)
        fail(ownership, kind, "original-close", null);
      settle();
    });
    record.captured = true;
    attempt.stage = "captured";
    stage = "stream-bind";
    bind(record);
    attempt.stage = "bound";
    return record;
  } catch (error) {
    attempt.stage = "failed";
    if (record) record.failed = true;
    fail(ownership, kind, stage, error);
    throw error;
  }
}
/** No new deadline: caller waits against its original shared end.
 * @template {Original} T
 * @param {{ownership:Ownership<T>,endInput:(record:OwnedRecord<T>)=>void,wait:(done:Promise<unknown>)=>Promise<unknown>}} ports */
export async function drainOwned({ ownership, endInput, wait }) {
  for (const record of ownership.records) {
    try {
      if (!record.closed) endInput(record);
    } catch (error) {
      record.failed = true;
      fail(ownership, record.kind, "eof", error);
    }
  }
  try {
    await wait(Promise.all(ownership.records.map((record) => record.done)));
  } catch (error) {
    fail(ownership, "coordinator", "join", error);
  }
  const cleanupIncomplete =
    ownership.records.some((record) => !record.closed || !record.captured) ||
    ownership.attempts.filter((attempt) => attempt.originalReturned).length !==
      ownership.records.length;
  return {
    failed:
      cleanupIncomplete ||
      ownership.records.some((record) => record.failed) ||
      ownership.firstFailure !== null ||
      ownership.diagnosticFailed,
    cleanupIncomplete,
  };
}
