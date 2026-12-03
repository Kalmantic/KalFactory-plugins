import { reaMessages, type ReaErrorCode } from "./contracts.shared";
export class ReaError extends Error {
  constructor(readonly code: ReaErrorCode) {
    super(reaMessages[code]);
    this.name = "ReaError";
  }
}
