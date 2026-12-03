import type { FactoryPlan } from "../contracts.shared";
import { PM_WORKING_LENS, GOVERNOR_GOAL } from "../harness/station-role.shared";
import { resolvedRoleGuidance, type RolePromptSnapshot } from "../role-prompts/contracts.shared";
import { BUILTIN_STATION_LENSES, type BuiltinStationPackRole } from "./station-lenses.shared";
import type { FactoryTemplateV1 } from "./template.shared";
import { stationIdentityWithLayers } from "../station-identity.shared";

/** Guidance is frozen at commissioning; it never replaces a station's task or authority. */
export function withConfiguredRoleGuidance(
  instructions: string,
  role: string,
  snapshot: RolePromptSnapshot,
  replaceBuiltinLens = false,
): string {
  const guidance = resolvedRoleGuidance(snapshot, role);
  if (!guidance) return instructions;
  if (instructions.includes(`Role guidance:\n${guidance}`)) return instructions;
  const lens = BUILTIN_STATION_LENSES[role as BuiltinStationPackRole];
  const task = lens && replaceBuiltinLens ? instructions.replace(lens, "").trim() : instructions;
  const marker = " Tick the ## Checklist on ";
  const at = task.indexOf(marker);
  return at < 0
    ? `${task}\n\nRole guidance:\n${guidance}`
    : `${task.slice(0, at)}\n\nRole guidance:\n${guidance}${task.slice(at)}`;
}

export function applyRolePromptsToTemplate(
  template: FactoryTemplateV1,
  snapshot: RolePromptSnapshot,
  options: { newIntake?: boolean } = {},
): FactoryTemplateV1 {
  // A reviewed or recovered snapshot is already composed. Never stack guidance.
  if (template.rolePromptSnapshot && !options.newIntake) return template;
  return {
    ...template,
    rolePromptSnapshot: structuredClone(snapshot),
    stations: template.stations.map((station) => {
      const packInstructions = station.instructions;
      let instructions = packInstructions;
      if (station.binding.kind === "pack_role" && template.rolePromptSnapshot) {
        const previous = resolvedRoleGuidance(template.rolePromptSnapshot, station.binding.role);
        if (previous) instructions = instructions.replace(`\n\nRole guidance:\n${previous}`, "");
      }
      const composed =
        station.binding.kind === "pack_role"
          ? withConfiguredRoleGuidance(
              instructions,
              station.binding.role,
              snapshot,
              template.origin.kind === "builtin",
            )
          : instructions;
      return {
        ...station,
        instructions: composed,
        identity:
          station.binding.kind === "pack_role"
            ? stationIdentityWithLayers({
                ...(template.origin.kind === "user" ? { name: station.name } : {}),
                layers: [
                  { origin: "pack_lens", text: packInstructions },
                  ...(composed === packInstructions
                    ? []
                    : [{ origin: "role_library" as const, text: composed }]),
                ],
              })
            : station.identity,
      };
    }),
  };
}

export function applyRolePromptsToPlan(
  plan: FactoryPlan,
  snapshot: RolePromptSnapshot,
): FactoryPlan {
  if (plan.rolePromptSnapshot) return plan;
  return {
    ...plan,
    rolePromptSnapshot: structuredClone(snapshot),
    stations: plan.stations.map((station) => {
      const role = station.sourceRole ?? station.role;
      const guidance = resolvedRoleGuidance(snapshot, role);
      if (!guidance) return station;
      const packInstructions = station.instructions ?? "";
      const instructions = withConfiguredRoleGuidance(packInstructions, role, snapshot);
      const preserved = station.identity?.charge.layers.filter(
        (layer) => layer.origin === "goal_responsibility" || layer.origin === "user_edit",
      );
      return {
        ...station,
        instructions,
        identity: stationIdentityWithLayers({
          ...(station.identity?.name ? { name: station.identity.name } : {}),
          layers: [
            ...(packInstructions ? [{ origin: "pack_lens" as const, text: packInstructions }] : []),
            { origin: "role_library", text: instructions },
            ...(preserved ?? []),
          ],
        }),
      };
    }),
  };
}

export function configuredGovernorGoal(snapshot?: RolePromptSnapshot): string {
  // COMPAT(role-prompts): added in v1.2.74; remove after 2027-04-11 once legacy runs are migrated.
  // Snapshot-absent runs retain their original PM lens.
  if (!snapshot) return GOVERNOR_GOAL;
  const mandatory = GOVERNOR_GOAL.replace(PM_WORKING_LENS, "").trim();
  const guidance = resolvedRoleGuidance(snapshot, "pm");
  return guidance ? `${mandatory}\n\nRole guidance:\n${guidance}` : mandatory;
}
