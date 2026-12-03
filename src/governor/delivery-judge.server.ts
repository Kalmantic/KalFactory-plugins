import type { ReceiptPresence, RunnableHandoffReceipt } from "../contracts.shared";
import type { FactoryPack } from "../packs/pack.shared";
import { authorizeDelivery, statusAfterEngineCompletion } from "../policy/factory-policy.shared";
import type { FactoryStatus } from "../contracts.shared";
import type { VisualCheck } from "../projections/run-report.shared";

export function judgeDelivery(input: {
  pack: FactoryPack;
  receipts: ReceiptPresence;
  runnable: RunnableHandoffReceipt | null;
  proposedLabel: string;
  engineFacts: string[];
  reviewGatesSatisfied: boolean;
  assuranceSatisfied: boolean;
  productLook?: VisualCheck["status"] | null;
}):
  | { ok: true; status: FactoryStatus }
  | { ok: false; code: string; message: string; status: FactoryStatus } {
  const engineStatus = statusAfterEngineCompletion(input.engineFacts);
  if (!input.reviewGatesSatisfied) {
    return {
      ok: false,
      code: "review_gate_rejected",
      message: "Delivery requires every independent review gate to accept the final Maker output",
      status: engineStatus,
    };
  }
  if (input.assuranceSatisfied === false) {
    return {
      ok: false,
      code: "invalid_independence",
      message: "This Factory requires independently resolved Maker and Checker providers",
      status: engineStatus,
    };
  }
  const authorized = authorizeDelivery({
    pack: input.pack,
    receipts: input.receipts,
    runnable: input.runnable,
    proposedLabel: input.proposedLabel,
    productLook: input.productLook,
  });
  if (!authorized.ok) {
    return { ...authorized, status: engineStatus };
  }
  return { ok: true, status: input.proposedLabel as FactoryStatus };
}
