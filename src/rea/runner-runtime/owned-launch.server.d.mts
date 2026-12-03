export type OwnedKind =
  | "solo"
  | "group-observer"
  | "coordinator"
  | "leader"
  | "leaf"
  | "control"
  | "observer"
  | "absence-observer";
export interface Original {
  once(event: string, listener: (...args: unknown[]) => void): unknown;
}
export interface Failure {
  kind: OwnedKind;
  stage:
    | "admission"
    | "spawn-call"
    | "capture-original"
    | "stream-bind"
    | "original-error"
    | "original-close"
    | "eof"
    | "join";
  errno: "EPERM" | "EACCES" | "ENOENT" | "EAGAIN" | "ENOMEM" | "EIO" | "other";
}
export interface OwnedRecord<T extends Original> {
  child: T;
  kind: OwnedKind;
  done: Promise<void>;
  closed: boolean;
  exited: boolean;
  failed: boolean;
  captured: boolean;
  code: number | null;
  signal: string | null;
}
export interface Ownership<T extends Original> {
  attempts: {
    kind: OwnedKind;
    stage: "admission" | "spawn-call" | "captured" | "bound" | "failed";
    originalReturned: boolean;
  }[];
  records: OwnedRecord<T>[];
  firstFailure: Failure | null;
  failures: Failure[];
  diagnosticFailed: boolean;
  sink: (failure: Failure) => void;
}
export function createOwnership<T extends Original>(
  sink?: (failure: Failure) => void,
): Ownership<T>;
export function launchOwned<T extends Original>(ports: {
  ownership: Ownership<T>;
  kind: OwnedKind;
  admit: () => void;
  spawn: () => T;
  bind: (record: OwnedRecord<T>) => void;
}): OwnedRecord<T>;
export function drainOwned<T extends Original>(ports: {
  ownership: Ownership<T>;
  endInput: (record: OwnedRecord<T>) => void;
  wait: (done: Promise<unknown>) => Promise<unknown>;
}): Promise<{ failed: boolean; cleanupIncomplete: boolean }>;
