export class NativeEngineError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "NativeEngineError";
    this.code = code;
  }
}
