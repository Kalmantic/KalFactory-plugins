import { MISSING_RUNNABLE_RECEIPT } from "./factory-host-check-eligibility.shared";
import { isDeliveredStatus } from "./factory-output-actions.shared";
import { workerStationsComplete } from "./projections/watch-squads.shared";

export interface FloorNextRunOffer {
  show: boolean;
  continueImproving: boolean;
  title: string;
  body: string;
}

const HIDDEN_OFFER: FloorNextRunOffer = {
  show: false,
  continueImproving: false,
  title: "",
  body: "",
};

export function floorNextRunCopy(input: {
  delivered: boolean;
  error?: string | null;
}): Pick<FloorNextRunOffer, "title" | "body"> {
  if (input.delivered) {
    return {
      title: "This Factory is done. Start a new run?",
      body: "Start a new run with a different goal. This checkpoint stays.",
    };
  }
  if (
    input.error === MISSING_RUNNABLE_RECEIPT ||
    input.error?.includes("runnable receipt") === true
  ) {
    return {
      title: "Stations finished. Delivery is not done.",
      body: "The host did not record a runnable receipt. Recover retries that host check. Open Output for Host check settings. Start a new run leaves this checkpoint.",
    };
  }
  return {
    title: "Stations finished. Delivery is not done.",
    body: "Delivery is still blocked. Recover continues from the last checkpoint. Start a new run leaves this checkpoint.",
  };
}

export function floorNextRunOffer(input: {
  status: string;
  deliveryLabel?: string | null;
  tasks: readonly { role: string; status: string }[];
  pendingDecisionId?: string | null;
  error?: string | null;
}): FloorNextRunOffer {
  if (
    input.pendingDecisionId === "archived_restart" ||
    input.pendingDecisionId === "review_exhausted" ||
    input.pendingDecisionId === "managed_pi_recovery_required"
  ) {
    return HIDDEN_OFFER;
  }
  const delivered = isDeliveredStatus(input.status) || Boolean(input.deliveryLabel);
  if (!workerStationsComplete(input.tasks) && !delivered) {
    return HIDDEN_OFFER;
  }
  return {
    show: true,
    continueImproving: delivered,
    ...floorNextRunCopy({ delivered, error: input.error }),
  };
}

export function floorShowsOtherDecision(input: {
  decisionId: string | null | undefined;
  stage: string;
  replacingCheckpoint: boolean;
  nextRunOfferShow: boolean;
}): boolean {
  if (!input.decisionId || input.decisionId === "accept_plan") {
    return false;
  }
  if (
    input.decisionId === "archived_restart" &&
    (input.stage === "output" || input.replacingCheckpoint)
  ) {
    return false;
  }
  if (input.decisionId === "station_failed" && input.nextRunOfferShow) {
    return false;
  }
  return true;
}

export function floorShowsSavedFactoryPicker(input: {
  started: boolean;
  status: string | null | undefined;
  hasAdoptRevision: boolean;
  hasOtherSavedRuns: boolean;
}): boolean {
  if (!input.started || !input.status || input.status === "running") {
    return false;
  }
  return input.hasAdoptRevision || input.hasOtherSavedRuns;
}
