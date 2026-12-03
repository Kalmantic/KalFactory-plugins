import { Worker } from "node:worker_threads";
import { COWORKER_DOCUMENT_PARSER } from "./document-parser-bundle.server";

export interface CoworkerFormatResult {
  state: "verified" | "invalid" | "not_checked";
  message: string | null;
}
/** Vendor parsers run in a bounded worker, including during plugin reloads and UI polling. */
export async function verifyCoworkerFormat(
  format: "markdown" | "word" | "pdf",
  bytes: Uint8Array,
): Promise<CoworkerFormatResult> {
  if (bytes.byteLength === 0) return { state: "invalid", message: "The output file is empty." };
  if (format === "markdown") {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (
        !text.trim() ||
        Array.from(text).some((character) => {
          const code = character.charCodeAt(0);
          return code < 32 && code !== 9 && code !== 10 && code !== 13;
        })
      )
        return { state: "invalid", message: "This file does not contain readable Markdown text." };
      return { state: "verified", message: null };
    } catch {
      return { state: "invalid", message: "This file is not UTF-8 Markdown text." };
    }
  }
  const worker = new Worker(COWORKER_DOCUMENT_PARSER, {
    eval: true,
    resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16 },
  });
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: CoworkerFormatResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate().then(
        () => resolve(result),
        () => resolve(result),
      );
    };
    const timer = setTimeout(
      () =>
        finish({
          state: "not_checked",
          message: "The document format check timed out. Try checking it again.",
        }),
      3000,
    );
    worker.once("message", (message: unknown) => {
      if (
        !message ||
        typeof message !== "object" ||
        !("ok" in message) ||
        typeof message.ok !== "boolean"
      ) {
        finish({
          state: "not_checked",
          message: "The document parser returned no usable evidence.",
        });
        return;
      }
      finish(
        message.ok
          ? { state: "verified", message: null }
          : {
              state: "invalid",
              message: `This file could not be verified as a ${format === "pdf" ? "PDF" : "Word"} document.`,
            },
      );
    });
    worker.once("error", () =>
      finish({
        state: "not_checked",
        message: "The document parser could not finish. Try checking it again.",
      }),
    );
    worker.once("exit", () =>
      finish({
        state: "not_checked",
        message: "The document parser stopped before recording evidence.",
      }),
    );
    worker.postMessage({ format, bytes });
  });
}
