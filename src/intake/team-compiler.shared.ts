import {
  APP_MAKER_CHECKER_TEMPLATE,
  PULL_REQUEST_SHAPED_TEMPLATE,
} from "../templates/catalog.shared";
import { applyRolePromptsToTemplate } from "../templates/role-prompts.shared";
import type { RolePromptSnapshot } from "../role-prompts/contracts.shared";
import type { FactoryTemplateV1 } from "../templates/template.shared";
import { validateFactoryTemplate } from "../templates/validate.shared";
import {
  FACTORY_WORKER_ID_MAX,
  FACTORY_WORKER_ID_PATTERN,
  type FactoryReadyTeamRecommendationV1,
} from "./team-recommendation.shared";
import { stationIdentityWithLayers } from "../station-identity.shared";

export type RecommendedTeamTemplateResult =
  | { template: FactoryTemplateV1; error: null }
  | { template: null; error: { code: string; message: string } };

export function materializeRecommendedTeamTemplate(input: {
  recommendation: FactoryReadyTeamRecommendationV1;
  target: "new_workspace" | "existing_workspace" | "pull_request";
  rolePromptSnapshot?: RolePromptSnapshot;
}): RecommendedTeamTemplateResult {
  const members = [...input.recommendation.makers, ...input.recommendation.checkers];
  const memberIds = new Set<string>();
  for (const member of members) {
    if (memberIds.has(member.id)) {
      return {
        template: null,
        error: {
          code: "intake_team_duplicate_id",
          message: `The recommended team repeats worker id ${member.id}. Ask the planner to update the team.`,
        },
      };
    }
    memberIds.add(member.id);
  }

  const sourceTemplate =
    input.target === "pull_request" ? PULL_REQUEST_SHAPED_TEMPLATE : APP_MAKER_CHECKER_TEMPLATE;
  const baseline = input.rolePromptSnapshot
    ? applyRolePromptsToTemplate(sourceTemplate, input.rolePromptSnapshot)
    : sourceTemplate;
  const rawBaseline = sourceTemplate;
  const baseMaker = baseline.stations.find((station) => station.role === "maker");
  const baseChecker = baseline.stations.find((station) => station.role === "checker");
  const rawMaker = rawBaseline.stations.find((station) => station.role === "maker");
  const rawChecker = rawBaseline.stations.find((station) => station.role === "checker");
  if (!rawMaker || !rawChecker) {
    return {
      template: null,
      error: {
        code: "intake_team_profile_invalid",
        message: "The built-in Maker and Checker profile is unavailable.",
      },
    };
  }
  if (!baseMaker || !baseChecker) {
    return {
      template: null,
      error: {
        code: "intake_team_profile_invalid",
        message: "The built-in Maker and Checker profile is unavailable.",
      },
    };
  }

  const makerStations = input.recommendation.makers.map((member, index) => {
    const instructions = `${baseMaker.instructions}\n\nGoal responsibility: ${member.responsibility}`;
    return {
      ...baseMaker,
      id: recommendedStationId("maker", member.id, index),
      name: member.name,
      instructions,
      identity: stationIdentityWithLayers({
        name: member.name,
        layers: [
          { origin: "pack_lens", text: rawMaker.instructions },
          ...(input.rolePromptSnapshot
            ? [{ origin: "role_library" as const, text: baseMaker.instructions }]
            : []),
          { origin: "goal_responsibility", text: instructions },
        ],
      }),
    };
  });
  const terminalMakerId = makerStations.at(-1)!.id;
  const checkerStations = input.recommendation.checkers.map((member, index) => {
    const instructions = `${baseChecker.instructions}\n\nGoal responsibility: ${member.responsibility}`;
    return {
      ...baseChecker,
      id: recommendedStationId("checker", member.id, index),
      name: member.name,
      checks: [terminalMakerId],
      instructions,
      identity: stationIdentityWithLayers({
        name: member.name,
        layers: [
          { origin: "pack_lens", text: rawChecker.instructions },
          ...(input.rolePromptSnapshot
            ? [{ origin: "role_library" as const, text: baseChecker.instructions }]
            : []),
          { origin: "goal_responsibility", text: instructions },
        ],
      }),
    };
  });
  const stations = [...makerStations, ...checkerStations];
  const ids = stations.map((station) => station.id);
  const template: FactoryTemplateV1 = {
    ...baseline,
    id: input.target === "pull_request" ? "intake-recommended-pr.v1" : "intake-recommended.v1",
    name: "Recommended Factory team",
    description: "A requirement-driven Maker and Checker team approved from Factory intake.",
    origin: { kind: "user", basedOn: sourceTemplate.id },
    target: input.target,
    stations,
    dependencies: ids.slice(1).map((to, index) => ({
      from: ids[index]!,
      to,
      condition: "success" as const,
    })),
    layout: Object.fromEntries(ids.map((id, column) => [id, { column, order: 0 }])),
    limits: { ...sourceTemplate.limits, maxConcurrentStations: 1 },
  };
  const validation = validateFactoryTemplate(template);
  const firstError = validation.issues.find((issue) => issue.severity === "error");
  if (!validation.runnable) {
    return {
      template: null,
      error: {
        code: firstError?.code ?? "intake_team_invalid",
        message:
          firstError?.message ?? "The recommended team cannot run. Ask the planner to revise it.",
      },
    };
  }
  return { template, error: null };
}

function recommendedStationId(role: "maker" | "checker", memberId: string, index: number): string {
  if (index === 0) return role;
  const slug = `${role}_${memberId}`.slice(0, FACTORY_WORKER_ID_MAX).replace(/_+$/g, "");
  return FACTORY_WORKER_ID_PATTERN.test(slug) ? slug : role;
}
