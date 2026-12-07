export type FindingPath = "repair" | "evidence" | "backlog" | "ask_user" | "stop";

export function findingPath(input: {
  blocking: boolean;
  needsUser: boolean;
  stallCycles: number;
  maxStallCycles: number | null;
  paidOrNonMit: boolean;
}): FindingPath {
  if (input.paidOrNonMit || input.needsUser) {
    return "ask_user";
  }
  if (input.maxStallCycles !== null && input.stallCycles >= input.maxStallCycles) {
    return "stop";
  }
  if (!input.blocking) {
    return "backlog";
  }
  return "repair";
}
