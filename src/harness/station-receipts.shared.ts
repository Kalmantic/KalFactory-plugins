export const WRITER_OK_RECEIPT = { ok: true } as const;

export const CHECKER_ACCEPT_RECEIPT = { verdict: "accept", blocking: [] } as const;

export const CHECKER_REJECT_RECEIPT = { verdict: "reject", blocking: ["…"] } as const;

export const WRITER_OK_RECEIPT_JSON = JSON.stringify(WRITER_OK_RECEIPT);
export const CHECKER_ACCEPT_RECEIPT_JSON = JSON.stringify(CHECKER_ACCEPT_RECEIPT);
export const CHECKER_REJECT_RECEIPT_JSON = JSON.stringify(CHECKER_REJECT_RECEIPT);

export const WRITER_RECEIPT_CONTINUATION = [
  "Your prior turn did not return the required final JSON receipt.",
  "Finish or reconcile any background work you started, then return only",
  WRITER_OK_RECEIPT_JSON,
  "after the required files, tests, and documentation are complete.",
  "A markdown-fenced copy of that same object is accepted.",
  "Do not launch additional agents or expand your authority.",
].join(" ");
