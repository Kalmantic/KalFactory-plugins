import type { PrChoice, PrProjectChoice, PrRepository } from "./factory-pr-onboarding.shared";
import type { FactoryModelEffort } from "./contracts.shared";
import { PULL_REQUEST_TEMPLATE, REQUIREMENT_PR_TEMPLATE } from "./templates/catalog.shared";

/** Map the list/display DTO explicitly onto the strict launch wire contract. */
export function prFactoryLaunchInput(input: {
  requestId: string;
  project: PrRepository;
  pullRequest: PrChoice;
  goal: string;
  modelEffort?: FactoryModelEffort;
}) {
  return {
    requestId: input.requestId,
    title: `PR #${input.pullRequest.number} · ${input.project.repo}`,
    goal: `${input.pullRequest.url}\n\n${input.goal}`,
    project: {
      kind: "pull_request" as const,
      projectId: input.project.projectId,
      cwd: input.project.cwd,
      pullRequest: {
        number: input.pullRequest.number,
        title: input.pullRequest.title,
        url: input.pullRequest.url,
      },
    },
    template: PULL_REQUEST_TEMPLATE,
    modelEffort: input.modelEffort ?? "default",
  };
}

export function prRequirementLaunchInput(input: {
  requestId: string;
  folder: PrProjectChoice;
  goal: string;
  issueIdentifier?: string;
  modelEffort?: FactoryModelEffort;
}) {
  return {
    requestId: input.requestId,
    title: `Change · ${input.folder.displayName}`,
    goal: input.goal,
    project: {
      kind: "existing" as const,
      cwd: input.folder.rootPath,
      projectId: input.folder.projectId,
      ...(input.issueIdentifier
        ? { issue: { kind: "user_provided_issue" as const, identifier: input.issueIdentifier } }
        : {}),
    },
    template: REQUIREMENT_PR_TEMPLATE,
    modelEffort: input.modelEffort ?? "default",
  };
}

export interface PrLauncherEmptyStateContent {
  title: string;
  detail: string;
  steps: readonly string[];
  actionLabel: string;
}

export const PR_PROJECT_PICKER_INTRO =
  "This lists local GitHub repository folders already opened as Projects.";

export function projectEmptyStateContent(): PrLauncherEmptyStateContent {
  return {
    title: "Start with a GitHub project",
    detail: "No eligible Projects are open on this host.",
    steps: [
      "Open or add the project folder as a Project.",
      "Work an open GitHub pull request, or describe a requirement to create a change.",
      "If you want GitHub PR listing, the folder needs a GitHub origin and gh auth login.",
    ],
    actionLabel: "Refresh projects",
  };
}

export function pullRequestEmptyStateContent(input: {
  projectLabel: string;
  githubCliUnavailable: boolean;
}): PrLauncherEmptyStateContent {
  if (input.githubCliUnavailable) {
    return {
      title: "Connect GitHub CLI",
      detail: `Pull requests could not be loaded for ${input.projectLabel}.`,
      steps: ["Run gh auth login in a terminal.", "Return here and refresh."],
      actionLabel: "Refresh pull requests",
    };
  }
  return {
    title: "No open pull requests",
    detail: `${input.projectLabel} has no open pull requests.`,
    steps: [
      "Describe a requirement to create a change, or open a pull request on GitHub.",
      "Return here and refresh.",
    ],
    actionLabel: "Refresh pull requests",
  };
}
