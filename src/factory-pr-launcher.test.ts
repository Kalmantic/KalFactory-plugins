import { describe, expect, test, vi } from "vitest";
import {
  PR_PROJECT_PICKER_INTRO,
  projectEmptyStateContent,
  pullRequestEmptyStateContent,
  prFactoryLaunchInput,
  prRequirementLaunchInput,
} from "./factory-pr-launcher.shared";
import { factoryLaunchRpc } from "./factory-rpc.shared";

// The SDK is supplied by the host; keep the actual RPC Zod schemas under test.
vi.mock("@openkals/plugin/server", () => ({
  defineRpc: <T>(contract: T): T => contract,
}));

test("maps PR list display metadata to the strict launch contract", () => {
  const input = prFactoryLaunchInput({
    requestId: "launch-pr-1",
    goal: "Review locally; do not push or merge.",
    project: {
      projectId: "project-1",
      cwd: "/tmp/repo",
      owner: "team",
      repo: "repo",
      displayName: "Repo",
    },
    pullRequest: {
      number: 1,
      title: "Add GET /version",
      url: "https://github.com/team/repo/pull/1",
      isDraft: false,
    },
    modelEffort: "high",
  });
  expect(factoryLaunchRpc.input.safeParse(input).success).toBe(true);
  expect(input.project.pullRequest).toEqual({
    number: 1,
    title: "Add GET /version",
    url: "https://github.com/team/repo/pull/1",
  });
  expect(input.modelEffort).toBe("high");
});

test("maps a requirement on an opened folder onto the existing-workspace PR pack", () => {
  const input = prRequirementLaunchInput({
    requestId: "launch-req-1",
    goal: "Add GET /health",
    folder: {
      projectId: "project-1",
      rootPath: "/tmp/notes",
      displayName: "notes",
      projectKind: "non_git",
    },
    modelEffort: "medium",
  });
  expect(factoryLaunchRpc.input.safeParse(input).success).toBe(true);
  expect(input.project).toEqual({
    kind: "existing",
    cwd: "/tmp/notes",
    projectId: "project-1",
  });
  expect(input.template.id).toBe("requirement-pr-template.v1");
  expect(input.template.target).toBe("existing_workspace");
  expect(input.modelEffort).toBe("medium");
});

test("keeps model effort optional for older launch clients", () => {
  const input = prRequirementLaunchInput({
    requestId: "launch-legacy-1",
    goal: "Add GET /health",
    folder: {
      projectId: "project-1",
      rootPath: "/tmp/notes",
      displayName: "notes",
      projectKind: "non_git",
    },
    modelEffort: "default",
  });
  const { modelEffort: _modelEffort, ...legacyInput } = input;
  expect(factoryLaunchRpc.input.safeParse(legacyInput).success).toBe(true);
});

describe("New PR onboarding copy", () => {
  test("explains which Projects are eligible and how to make one discoverable", () => {
    const content = projectEmptyStateContent();

    expect(PR_PROJECT_PICKER_INTRO).toContain("local GitHub repository folders");
    expect(PR_PROJECT_PICKER_INTRO).toContain("opened as Projects");
    expect(content.title).toBe("Start with a GitHub project");
    expect(content.steps).toContain("Open or add the project folder as a Project.");
    expect(content.steps).toContain(
      "Work an open GitHub pull request, or describe a requirement to create a change.",
    );
    expect(content.steps.join(" ")).toContain("gh auth login");
    expect(content.actionLabel).toBe("Refresh projects");
  });

  test("gives a useful next step when a project has no open pull requests", () => {
    expect(
      pullRequestEmptyStateContent({
        projectLabel: "acme/app",
        githubCliUnavailable: false,
      }),
    ).toEqual({
      title: "No open pull requests",
      detail: "acme/app has no open pull requests.",
      steps: [
        "Describe a requirement to create a change, or open a pull request on GitHub.",
        "Return here and refresh.",
      ],
      actionLabel: "Refresh pull requests",
    });
  });

  test("turns a GitHub CLI failure into a direct recovery path", () => {
    const content = pullRequestEmptyStateContent({
      projectLabel: "acme/app",
      githubCliUnavailable: true,
    });

    expect(content.title).toBe("Connect GitHub CLI");
    expect(content.steps.join(" ")).toContain("gh auth login");
    expect(content.actionLabel).toBe("Refresh pull requests");
  });
});
