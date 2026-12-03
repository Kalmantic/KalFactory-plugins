import type { FactoryTemplateV1 } from "../templates/template.shared";
import type { FactoryReadyTeamRecommendationV1 } from "./team-recommendation.shared";

export interface ProposalStationView {
  id: string;
  role: "maker" | "checker";
  name: string;
  responsibility: string;
  authority: "read" | "network_read" | "write" | "verify";
  authorityLabel: string;
  /** The provider the station is bound to. Null means the host chooses. */
  binding: string | null;
  layers: readonly { origin: string; text: string }[];
  merged: string;
}

export interface ProposalView {
  goal: string;
  teamShape: string;
  independence: string;
  authority: string;
  stations: ProposalStationView[];
}

const AUTHORITY_LABEL: Record<string, string> = {
  read: "reads",
  network_read: "reads the network",
  write: "writes",
  verify: "verifies",
};

/**
 * The proposal reads the reviewed template and the reviewed recommendation. It
 * never re-derives the team.
 */
export function proposalView(input: {
  goal: string | null;
  template: FactoryTemplateV1;
  recommendation: FactoryReadyTeamRecommendationV1;
}): ProposalView {
  const makers = input.recommendation.makers;
  const checkers = input.recommendation.checkers;
  const stations = input.template.stations.map((station) => {
    const role = station.role;
    const members = role === "maker" ? makers : checkers;
    const index = input.template.stations
      .filter((candidate) => candidate.role === station.role)
      .findIndex((candidate) => candidate.id === station.id);
    const member = index >= 0 ? members[index] : undefined;
    return {
      id: station.id,
      role,
      name: station.identity?.name ?? station.name,
      responsibility: member?.responsibility ?? "",
      authority: station.authority,
      authorityLabel: AUTHORITY_LABEL[station.authority] ?? station.authority,
      binding:
        station.modelChoice && "binding" in station.modelChoice
          ? station.modelChoice.binding
          : null,
      layers: station.identity?.charge.layers ?? [
        { origin: "pack_lens", text: station.instructions },
      ],
      merged: station.identity?.charge.merged ?? station.instructions,
    };
  });
  const makerClasses = new Set(
    stations.filter((station) => station.role === "maker").map((station) => station.binding ?? ""),
  );
  const checkerClasses = new Set(
    stations
      .filter((station) => station.role === "checker")
      .map((station) => station.binding ?? ""),
  );
  const separated =
    checkerClasses.size > 0 &&
    [...checkerClasses].every((checkerClass) => !makerClasses.has(checkerClass));
  return {
    goal: input.goal ?? "",
    teamShape: `${makers.length} maker${makers.length === 1 ? "" : "s"} and ${checkers.length} checker${checkers.length === 1 ? "" : "s"}`,
    independence: separated
      ? "Maker and Checker run on different provider classes, so the review is independent."
      : "Check the independence class on each station before you start.",
    authority:
      stations.length > 0
        ? stations.map((station) => `${station.name} ${station.authorityLabel}`).join(" · ")
        : "No station authority yet.",
    stations,
  };
}
