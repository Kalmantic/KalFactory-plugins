export const GOVERNOR_GOAL_HEADING = "Governor goal";

export const PM_WORKING_LENS =
  "Use Boris Cherny-inspired working principles: inspect context before planning, choose a small verifiable scope, define concrete pass/fail checks, and hand off concise evidence. Do not claim to be Boris Cherny or speak for him.";

export const GOVERNOR_GOAL = `Authorize the Factory plan from the Factory Goal. Keep pack roles and independent review gates. Do not write product files. ${PM_WORKING_LENS}`;

export function stationGoalHeading(role?: string, stationId?: string): string | null {
  if (role === "governor") {
    return GOVERNOR_GOAL_HEADING;
  }
  const keyword = stationRoleKeyword(role, stationId);
  return keyword ? `${keyword} goal` : null;
}

export function stationRoleKeyword(role: string | undefined, stationId?: string): string | null {
  const r = role ?? "";
  const id = (stationId ?? "").replace(/^station_/, "");
  if (r === "discovery" || id === "discovery" || id === "inspect" || id === "scope") {
    return "Discovery";
  }
  if (r === "research" || id === "research") return "Discovery";
  if (r === "design" || id === "design") return "Design";
  if (r === "approach" || id === "approach" || id === "plan") return "Plan";
  if (r === "architecture" || id === "architecture") return "Architecture";
  if (r === "implementation" || id === "implementation" || id === "maker" || id === "fix") {
    return "Implementation";
  }
  if (r === "integration" || id === "integration") return "Integration";
  if (
    r === "checking" ||
    r.endsWith("Review") ||
    id === "checking" ||
    id === "checker" ||
    id.includes("review") ||
    id.endsWith("_check") ||
    id === "product_check"
  ) {
    return "Check";
  }
  if (r === "documentation" || r === "handoff" || id === "documentation" || id === "handoff") {
    return "Handoff";
  }
  return null;
}
