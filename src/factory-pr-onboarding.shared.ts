import { normalizeUserIssueIdentifier } from "./recovery/review-branch.shared";
import type { FactoryModelEffort } from "./contracts.shared";

/** Owns the PR draft and async generations independently of the rendering surface. */
export interface PrProjectChoice {
  projectId: string;
  rootPath: string;
  displayName: string;
  projectKind: "git" | "non_git" | "directory";
  hasPinnedWorkspace?: boolean;
}
export interface PrRepository {
  projectId: string;
  cwd: string;
  owner: string;
  repo: string;
  displayName: string;
}
export interface PrChoice {
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
}
export interface PrLaunchOutcome {
  number: number;
  workspaceId: string | null;
  message: string;
  code?: string | null;
  destination?: "planning" | "factory";
  /** Legacy drafts may not record success; a partial intake must never auto-open. */
  ok?: boolean;
}
export type PrListFailureCode =
  | "github_cli_missing"
  | "github_auth"
  | "github_permission"
  | "github_list_failed";
export type PrLaunchOrigin = "pulls" | "requirement";
export const DEFAULT_PR_INSTRUCTIONS = "";
export const LOCAL_PR_FOLDER_CODES = new Set(["project_not_git", "project_not_github"]);
export const REQUIREMENT_LAUNCH_NUMBER = 0;
export interface PrOnboardingState {
  step: "project" | "pulls" | "review" | "results";
  pending: "projects" | "acquire" | "pulls" | "start" | null;
  projects: readonly PrProjectChoice[];
  folder: PrProjectChoice | null;
  project: PrRepository | null;
  origin: PrLaunchOrigin;
  pulls: readonly PrChoice[];
  selected: readonly number[];
  query: string;
  instructions: string;
  issueIdentifier: string;
  modelEffort: FactoryModelEffort;
  error: string | null;
  listFailureCode: PrListFailureCode | null;
  outcomes: readonly PrLaunchOutcome[];
  requestIds: Readonly<Record<number, string>>;
}
export interface PrOnboardingDraft {
  step: PrOnboardingState["step"];
  folder: PrProjectChoice | null;
  project: PrRepository | null;
  origin: PrLaunchOrigin;
  pulls: readonly PrChoice[];
  selected: readonly number[];
  query: string;
  instructions: string;
  issueIdentifier?: string;
  modelEffort: FactoryModelEffort;
  outcomes: readonly PrLaunchOutcome[];
  requestIds?: Readonly<Record<number, string>>;
}
interface Result {
  ok: boolean;
  code?: string | null;
  message: string | null;
}
export interface PrOnboardingDependencies {
  listProjects(): Promise<readonly PrProjectChoice[]>;
  pickProject(method: "folder" | "github"): Promise<PrProjectChoice | null>;
  resolve(project: {
    projectId: string;
    cwd: string;
  }): Promise<Result & { project: PrRepository | null }>;
  list(project: {
    projectId: string;
    cwd: string;
  }): Promise<Result & { pullRequests: readonly PrChoice[] }>;
  launch(input: {
    requestId: string;
    goal: string;
    issueIdentifier?: string;
    folder: PrProjectChoice;
    project?: PrRepository | null;
    pullRequest?: PrChoice;
    selectedCount?: number;
    onRequestIdResolved?: (requestId: string) => void;
    modelEffort?: FactoryModelEffort;
  }): Promise<Result & { workspaceId: string | null; destination?: "planning" | "factory" }>;
  requestId(): string;
  onPrepared?(prepared: {
    outcome: PrLaunchOutcome;
    requestId: string;
    draft: PrOnboardingDraft;
  }): void;
}
export const MAX_PR_RUNS = 3;
const REFRESH_PULL_REQUEST_CODES = new Set([
  "invalid_pr_url",
  "pr_number_mismatch",
  "intake_pr_changed",
  "intake_pr_checkout_stale",
]);

/** A launch refers to a malformed or no-longer-current pull request selection. */
export function needsPullRequestRefresh(outcomes: readonly PrLaunchOutcome[]): boolean {
  return outcomes.some(
    (outcome) => outcome.workspaceId === null && requiresPullRequestRefresh(outcome.code),
  );
}

export function requiresPullRequestRefresh(code: string | null | undefined): boolean {
  return typeof code === "string" && REFRESH_PULL_REQUEST_CODES.has(code);
}

export function selectedPrChoices(state: PrOnboardingState): PrChoice[] {
  return state.pulls.filter((pull) => state.selected.includes(pull.number));
}
/** Prepared workspaces remain usable even if their PR leaves the open-pull list. */
export function needsPrSelectionRefresh(
  state: Pick<PrOnboardingState, "pulls" | "selected" | "outcomes">,
): boolean {
  return (
    needsPullRequestRefresh(state.outcomes) ||
    state.selected.some(
      (number) =>
        !state.pulls.some((pull) => pull.number === number) &&
        !state.outcomes.some((outcome) => outcome.number === number && outcome.workspaceId),
    )
  );
}
export function prOnboardingDraft(state: PrOnboardingState): PrOnboardingDraft {
  return {
    step: state.step,
    folder: state.folder,
    project: state.project,
    origin: state.origin,
    pulls: state.pulls,
    selected: state.selected,
    query: state.query,
    instructions: state.instructions,
    issueIdentifier: state.issueIdentifier,
    modelEffort: state.modelEffort,
    outcomes: state.outcomes,
    requestIds: state.requestIds,
  };
}

export function isLocalPrFolderCode(code: string | null | undefined): boolean {
  return typeof code === "string" && LOCAL_PR_FOLDER_CODES.has(code);
}

function folderFromRepository(project: PrRepository): PrProjectChoice {
  return {
    projectId: project.projectId,
    rootPath: project.cwd,
    displayName: project.displayName,
    projectKind: "git",
  };
}
export function openPrOnboarding(
  deps: PrOnboardingDependencies,
  draft: Partial<PrOnboardingDraft> = {},
) {
  let state: PrOnboardingState = {
    step: draft.step ?? "project",
    pending: "projects",
    projects: [],
    folder: draft.folder ?? (draft.project ? folderFromRepository(draft.project) : null),
    project: draft.project ?? null,
    origin: draft.origin ?? "pulls",
    pulls: draft.pulls ?? [],
    selected: draft.selected ?? [],
    query: draft.query ?? "",
    instructions: draft.instructions ?? DEFAULT_PR_INSTRUCTIONS,
    issueIdentifier: draft.issueIdentifier ?? "",
    modelEffort: draft.modelEffort ?? "default",
    error: null,
    listFailureCode: null,
    outcomes: draft.outcomes ?? [],
    requestIds: Object.freeze({ ...draft.requestIds }),
  };
  let alive = true;
  let generation = 0;
  const listeners = new Set<() => void>();
  const publish = (patch: Partial<PrOnboardingState>) => {
    if (!alive) return;
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const message = (error: unknown) =>
    error instanceof Error ? error.message : "This action could not complete. Please retry.";
  const current = (token: number) => alive && token === generation;
  const refreshProjects = async () => {
    if (state.pending && state.pending !== "projects") return;
    const token = ++generation;
    publish({ pending: "projects", error: null });
    try {
      const projects = await deps.listProjects();
      if (current(token)) publish({ projects, pending: null });
    } catch (error) {
      if (current(token)) publish({ pending: null, error: message(error) });
    }
  };
  const loadPulls = async (project: PrRepository, token: number) => {
    const result = await deps.list({ projectId: project.projectId, cwd: project.cwd });
    if (!current(token)) return;
    if (!result.ok) {
      publish({
        pending: null,
        error: result.message ?? "Could not load pull requests. Check GitHub CLI access and retry.",
        listFailureCode: prListFailureCode(result.code),
      });
      return;
    }
    const selected = state.selected.filter((number) =>
      result.pullRequests.some((pull) => pull.number === number),
    );
    publish({
      pending: null,
      pulls: result.pullRequests,
      selected,
      error: null,
      listFailureCode: null,
    });
  };
  const resolveProject = async (choice: PrProjectChoice, token: number) => {
    const result = await deps.resolve({ projectId: choice.projectId, cwd: choice.rootPath });
    if (!current(token)) return;
    if (isLocalPrFolderCode(result.code)) {
      publish({
        step: "review",
        origin: "requirement",
        folder: choice,
        project: null,
        pulls: [],
        selected: [],
        outcomes: [],
        requestIds: Object.freeze({}),
        query: "",
        instructions: "",
        issueIdentifier: "",
        pending: null,
        error: null,
        listFailureCode: null,
      });
      return;
    }
    if (!result.ok || !result.project) {
      publish({
        pending: null,
        folder: choice,
        error: result.message ?? "Choose a folder with a GitHub origin remote.",
      });
      return;
    }
    const project = result.project;
    publish({
      step: "pulls",
      origin: "pulls",
      folder: choice,
      project,
      pulls: [],
      selected: [],
      outcomes: [],
      requestIds: Object.freeze({}),
      query: "",
      issueIdentifier: "",
      pending: "pulls",
      error: null,
      listFailureCode: null,
    });
    await loadPulls(project, token);
  };
  const chooseProject = async (choice: PrProjectChoice) => {
    if (state.pending) return;
    const token = ++generation;
    publish({ pending: "pulls", error: null });
    try {
      await resolveProject(choice, token);
    } catch (error) {
      if (current(token)) publish({ pending: null, error: message(error), listFailureCode: null });
    }
  };
  const acquire = async (method: "folder" | "github") => {
    if (state.pending) return;
    const token = ++generation;
    publish({ pending: "acquire", error: null });
    try {
      const project = await deps.pickProject(method);
      if (!current(token)) return;
      if (!project) {
        publish({ pending: null });
        return;
      }
      await resolveProject(project, token);
    } catch (error) {
      if (current(token)) publish({ pending: null, error: message(error) });
    }
  };
  const refreshPulls = async () => {
    if (state.pending || !state.project) return;
    const token = ++generation;
    // Explicit source refresh resets preparation identities, while preserving
    // existing workspace outcomes. Background project-list refresh does neither.
    publish({ pending: "pulls", error: null, requestIds: Object.freeze({}) });
    try {
      await loadPulls(state.project, token);
    } catch (error) {
      if (current(token)) publish({ pending: null, error: message(error) });
    }
  };
  const recoverStalePulls = async () => {
    if (
      state.pending ||
      state.step !== "results" ||
      !state.project ||
      !needsPrSelectionRefresh(state)
    )
      return;
    const token = ++generation;
    const project = state.project;
    // A request ID binds to its original PR selection. Do not retry an ID for a
    // pull that GitHub says has changed; make the user select from fresh data.
    publish({
      step: "pulls",
      origin: "pulls",
      pending: "pulls",
      pulls: [],
      selected: [],
      outcomes: state.outcomes.filter((outcome) => outcome.workspaceId !== null),
      requestIds: Object.freeze({}),
      query: "",
      error: null,
      listFailureCode: null,
    });
    try {
      await loadPulls(project, token);
    } catch (error) {
      if (current(token)) publish({ pending: null, error: message(error), listFailureCode: null });
    }
  };
  const start = async (number?: number) => {
    if (state.pending || !["review", "results"].includes(state.step)) return;
    const goal = state.instructions.trim();
    if (!goal && state.origin === "requirement") {
      publish({
        error: "Describe the change to make.",
      });
      return;
    }
    if (state.origin === "requirement") {
      const issueIdentifier = state.issueIdentifier.trim()
        ? normalizeUserIssueIdentifier(state.issueIdentifier)
        : undefined;
      if (state.issueIdentifier.trim() && !issueIdentifier) {
        publish({ error: "Enter an issue number such as #123 or a key such as ENG-123." });
        return;
      }
      if (number !== undefined && number !== REQUIREMENT_LAUNCH_NUMBER) return;
      const folder = state.folder;
      if (!folder) return;
      if (
        state.outcomes.some(
          (result) => result.number === REQUIREMENT_LAUNCH_NUMBER && result.workspaceId,
        )
      )
        return;
      const token = ++generation;
      const requestId = state.requestIds[REQUIREMENT_LAUNCH_NUMBER] ?? deps.requestId();
      publish({
        step: "results",
        pending: "start",
        error: null,
        requestIds: Object.freeze({ ...state.requestIds, [REQUIREMENT_LAUNCH_NUMBER]: requestId }),
      });
      if (!current(token)) return;
      let outcome: PrLaunchOutcome;
      try {
        const result = await deps.launch({
          requestId,
          folder,
          project: state.project,
          goal,
          ...(issueIdentifier ? { issueIdentifier } : {}),
          modelEffort: state.modelEffort,
        });
        outcome = {
          number: REQUIREMENT_LAUNCH_NUMBER,
          ok: result.ok,
          workspaceId: result.workspaceId,
          code: result.code ?? null,
          message:
            result.message ?? (result.ok ? "Factory started" : "Could not start. Retry this run."),
        };
      } catch (error) {
        outcome = {
          number: REQUIREMENT_LAUNCH_NUMBER,
          ok: false,
          workspaceId: null,
          code: null,
          message: message(error),
        };
      }
      if (current(token))
        publish({
          outcomes: [
            ...state.outcomes.filter((item) => item.number !== REQUIREMENT_LAUNCH_NUMBER),
            outcome,
          ],
          pending: null,
        });
      return;
    }
    if (!state.project || !state.selected.length || !state.folder) return;
    if (number !== undefined && !state.selected.includes(number)) return;
    const project = state.project;
    const folder = state.folder;
    const selectedPulls = selectedPrChoices(state);
    const selectedCount = state.selected.length;
    if (needsPrSelectionRefresh(state)) {
      publish({ error: "Refresh pull requests before retrying this selection." });
      return;
    }
    const pulls = selectedPulls.filter((pull) => number === undefined || pull.number === number);
    if (!pulls.length) return;
    const targets = pulls.filter(
      (pull) =>
        !state.outcomes.some((outcome) => outcome.number === pull.number && outcome.workspaceId),
    );
    if (!targets.length) return;
    const requestIds = { ...state.requestIds };
    for (const pull of targets) requestIds[pull.number] ??= deps.requestId();
    const token = ++generation;
    // Publish every request identity before starting the bounded batch so a
    // remount can safely resume any of its independent preparations.
    publish({
      step: "results",
      pending: "start",
      error: null,
      requestIds: Object.freeze({ ...requestIds }),
    });
    const prepared: { outcome: PrLaunchOutcome; requestId: string }[] = [];
    await Promise.all(
      targets.map(async (pullRequest) => {
        if (!current(token)) return;
        const requestId = requestIds[pullRequest.number]!;
        let outcome: PrLaunchOutcome;
        try {
          const result = await deps.launch({
            requestId,
            folder,
            project,
            pullRequest,
            selectedCount,
            goal,
            onRequestIdResolved: (resolved) => {
              if (!current(token) || requestIds[pullRequest.number] === resolved) return;
              requestIds[pullRequest.number] = resolved;
              publish({ requestIds: Object.freeze({ ...requestIds }) });
            },
          });
          outcome = {
            number: pullRequest.number,
            ok: result.ok,
            workspaceId: result.workspaceId,
            code: result.code ?? null,
            ...(result.destination ? { destination: result.destination } : {}),
            message:
              result.message ??
              (result.ok
                ? result.destination === "planning"
                  ? "PM review is ready"
                  : "Factory started"
                : "Could not prepare this PR. Retry."),
          };
        } catch (error) {
          outcome = {
            number: pullRequest.number,
            ok: false,
            workspaceId: null,
            code: null,
            message: message(error),
          };
        }
        if (current(token)) {
          publish({
            outcomes: [
              ...state.outcomes.filter((item) => item.number !== pullRequest.number),
              outcome,
            ],
          });
          if (outcome.ok === true && outcome.workspaceId)
            prepared.push({ outcome, requestId: requestIds[pullRequest.number]! });
        }
      }),
    );
    if (!current(token)) return;
    publish({ pending: null });
    // Navigation is a transient completion notification, never replayed from a
    // saved outcome and never emitted for the first row of a batch.
    if (current(token) && (number !== undefined || selectedCount === 1) && prepared.length === 1) {
      deps.onPrepared?.({ ...prepared[0]!, draft: prOnboardingDraft(state) });
    }
  };
  void refreshProjects();
  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close: () => {
      alive = false;
      generation++;
      listeners.clear();
    },
    acquire,
    chooseProject,
    refreshProjects,
    refreshPulls,
    recoverStalePulls,
    start,
    setQuery: (query: string) => publish({ query }),
    setInstructions: (instructions: string) => {
      if (!state.pending && state.step !== "results")
        publish({
          instructions,
          error: null,
          ...(instructions !== state.instructions ? { requestIds: Object.freeze({}) } : {}),
        });
    },
    setIssueIdentifier: (issueIdentifier: string) => {
      if (!state.pending && state.step !== "results")
        publish({
          issueIdentifier,
          error: null,
          ...(issueIdentifier !== state.issueIdentifier ? { requestIds: Object.freeze({}) } : {}),
        });
    },
    setModelEffort: (modelEffort: FactoryModelEffort) => {
      if (state.pending || state.origin !== "requirement" || state.modelEffort === modelEffort)
        return;
      publish({
        modelEffort,
        outcomes: [],
        requestIds: Object.freeze({}),
        error: null,
      });
    },
    toggle: (number: number) => {
      if (
        state.pending ||
        state.step !== "pulls" ||
        !state.pulls.some((pull) => pull.number === number)
      )
        return;
      const selected = state.selected.includes(number)
        ? state.selected.filter((item) => item !== number)
        : [...state.selected, number];
      if (selected.length > MAX_PR_RUNS) {
        publish({ error: "Choose up to 3 pull requests at a time." });
        return;
      }
      publish({
        selected,
        error: null,
        outcomes: state.outcomes.filter((outcome) => outcome.workspaceId !== null),
        requestIds: Object.freeze({}),
      });
    },
    review: () => {
      if (!state.pending && state.selected.length && !state.error)
        publish({ step: "review", origin: "pulls" });
    },
    reviewRequirement: () => {
      if (state.pending || !state.folder) return;
      publish({
        step: "review",
        origin: "requirement",
        selected: [],
        requestIds: Object.freeze({}),
        instructions: state.instructions === DEFAULT_PR_INSTRUCTIONS ? "" : state.instructions,
        error: null,
      });
    },
    back: () => {
      if (state.pending || state.step === "results") return;
      if (state.step === "review" && state.origin === "requirement" && !state.project) {
        publish({ step: "project", error: null });
        return;
      }
      publish({ step: state.step === "review" ? "pulls" : "project", error: null });
    },
  };
}

function prListFailureCode(value: string | null | undefined): PrListFailureCode | null {
  switch (value) {
    case "github_cli_missing":
    case "github_auth":
    case "github_permission":
    case "github_list_failed":
      return value;
    default:
      return null;
  }
}
