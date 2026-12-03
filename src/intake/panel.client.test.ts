// @vitest-environment jsdom
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "../../../Software-Factory-Core/node_modules/@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { PluginTheme } from "@openkals/plugin";
import { APP_MAKER_CHECKER_TEMPLATE, PULL_REQUEST_TEMPLATE } from "../templates/catalog.shared";
import { FACTORY_PR_WORKSPACE_PANEL_ID } from "../factory-rpc.shared";
import type { FactoryIntakeStateV1, FactoryIntakeStateV2 } from "./contracts.shared";
import { FactoryIntakePanel } from "./panel.client";
import { factoryIntakeReviewDraftSession } from "./review-draft.shared";
import type { ReviewProviderFinding } from "./review-provider-findings.shared";

const rpc = vi.hoisted(() => ({
  approve: vi.fn(),
  buildNow: vi.fn(),
  capture: vi.fn(),
  executionStrategy: vi.fn(),
  get: vi.fn(),
  review: vi.fn(),
  readiness: vi.fn(async () => ({
    ok: true,
    message: null as string | null,
    startBlocked: false,
    fallbackProviderId: null as string | null,
    findings: [] as ReviewProviderFinding[],
  })),
  templateList: vi.fn(),
  // Run diagnostics is on the planning panel; these tests never press it.
  diagnostics: vi.fn(async () => ({ ok: false, message: "not used", fileName: null })),
  templateSelect: vi.fn(),
  providerPool: vi.fn(async () => ({
    ok: true,
    message: null as string | null,
    bindings: [] as {
      provider: string;
      independenceClass: string | null;
      isDefault: boolean;
      signedOut: boolean;
    }[],
    signedOutProviders: [] as string[],
  })),
  stationEdit: vi.fn(),
  teamSave: vi.fn(async () => ({
    ok: true,
    code: null,
    message: null,
    template: null,
  })),
  standards: vi.fn(async () => ({
    ok: true,
    message: null,
    links: [] as { kind: "designSystem" | "brand" | "guidelines" | "artifacts"; path: string }[],
  })),
  openWorkspace: vi.fn(),
  openProviderSetup: vi.fn(),
}));

vi.mock("@openkals/plugin", () => ({
  useAgent: (_id: string, select: (agent: { status: string }) => unknown) =>
    select({ status: "idle" }),
  useRpc: (contract: { name: string }) => {
    switch (contract.name) {
      case "factory.intake.approve":
        return rpc.approve;
      case "factory.intake.build_now":
        return rpc.buildNow;
      case "factory.intake.capture":
        return rpc.capture;
      case "factory.intake.execution_strategy.select":
        return rpc.executionStrategy;
      case "factory.intake.get":
        return rpc.get;
      case "factory.intake.review":
        return rpc.review;
      case "factory.intake.provider_readiness":
        return rpc.readiness;
      case "factory.intake.provider_pool":
        return rpc.providerPool;
      case "factory.intake.station.edit":
        return rpc.stationEdit;
      case "factory.intake.team.save":
        return rpc.teamSave;
      case "factory.intake.standards":
        return rpc.standards;
      case "factory.intake.template.select":
        return rpc.templateSelect;
      case "factory.template.list":
        return rpc.templateList;
      case "factory.diagnostics.export":
        return rpc.diagnostics;
      default:
        throw new Error(`Unexpected RPC ${contract.name}`);
    }
  },
  useWorkspace: (workspaceId: string, select: (workspace: { directory: string }) => unknown) =>
    select({ directory: `/tmp/${workspaceId}` }),
}));

vi.mock("react-native", () => {
  const flattenStyle = (style: unknown): React.CSSProperties => {
    if (!style) return {};
    if (Array.isArray(style))
      return style.reduce<React.CSSProperties>(
        (flattened, entry) => Object.assign(flattened, flattenStyle(entry)),
        {},
      );
    return typeof style === "object" ? (style as React.CSSProperties) : {};
  };
  class AnimatedValue {
    setValue(_value: number) {}
    interpolate() {
      return "0%";
    }
    stopAnimation() {}
  }
  const animation = () => ({ start: () => {}, stop: () => {} });
  return {
    AccessibilityInfo: {
      isReduceMotionEnabled: () => Promise.resolve(true),
      addEventListener: () => ({ remove: () => {} }),
    },
    ActivityIndicator: (props: { testID?: string }) =>
      React.createElement("div", { "data-testid": props.testID, role: "progressbar" }),
    Animated: {
      Value: AnimatedValue,
      timing: animation,
      sequence: animation,
      loop: animation,
      View: (props: { children?: React.ReactNode; testID?: string }) =>
        React.createElement("div", { "data-testid": props.testID }, props.children),
    },
    Easing: { ease: 0, inOut: () => 0 },
    Image: (props: {
      accessible?: boolean;
      accessibilityElementsHidden?: boolean;
      importantForAccessibility?: string;
      source?: { uri?: string };
      testID?: string;
    }) =>
      React.createElement("img", {
        "aria-hidden": props.accessible === false || props.accessibilityElementsHidden,
        "data-important-for-accessibility": props.importantForAccessibility,
        "data-testid": props.testID,
        src: props.source?.uri,
      }),
    Modal: (props: { children?: React.ReactNode; visible?: boolean }) =>
      props.visible === false
        ? null
        : React.createElement("div", { "data-testid": "modal", role: "dialog" }, props.children),
    Pressable: (props: {
      accessibilityLabel?: string;
      children?: React.ReactNode;
      disabled?: boolean;
      onBlur?: () => void;
      onFocus?: () => void;
      onPress?: () => void;
      style?: unknown;
      testID?: string;
    }) => {
      const [focused, setFocused] = React.useState(false);
      const resolvedStyle =
        typeof props.style === "function"
          ? (props.style as (state: { focused: boolean; pressed: boolean }) => unknown)({
              focused,
              pressed: false,
            })
          : props.style;
      const style = flattenStyle(resolvedStyle);
      return React.createElement(
        "button",
        {
          "aria-label": props.accessibilityLabel,
          "data-background-color": style.backgroundColor,
          "data-testid": props.testID,
          disabled: props.disabled,
          onBlur: () => {
            setFocused(false);
            props.onBlur?.();
          },
          onFocus: () => {
            setFocused(true);
            props.onFocus?.();
          },
          onClick: props.onPress,
          style,
        },
        props.children,
      );
    },
    ScrollView: (props: { children?: React.ReactNode }) =>
      React.createElement("div", null, props.children),
    Text: (props: {
      accessibilityLabel?: string;
      accessibilityRole?: string;
      children?: React.ReactNode;
      style?: unknown;
      testID?: string;
    }) => {
      const style = flattenStyle(props.style);
      return React.createElement(
        "span",
        {
          "aria-label": props.accessibilityLabel,
          "data-color": style.color,
          "data-font-family": style.fontFamily,
          "data-font-size": style.fontSize,
          "data-testid": props.testID,
          role: props.accessibilityRole,
        },
        props.children,
      );
    },
    TextInput: (props: {
      accessibilityLabel?: string;
      editable?: boolean;
      onChangeText?: (value: string) => void;
      style?: unknown;
      value?: string;
    }) => {
      const style = flattenStyle(props.style);
      return React.createElement("input", {
        "aria-label": props.accessibilityLabel,
        "data-background-color": style.backgroundColor,
        "data-border-color": style.borderColor,
        "data-border-width": style.borderWidth,
        disabled: props.editable === false,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
          props.onChangeText?.(event.target.value),
        value: props.value,
      });
    },
    View: (props: {
      accessibilityLabel?: string;
      accessibilityLiveRegion?: string;
      accessibilityRole?: string;
      children?: React.ReactNode;
      style?: unknown;
      testID?: string;
    }) => {
      const style = flattenStyle(props.style);
      return React.createElement(
        "div",
        {
          "aria-label": props.accessibilityLabel,
          "aria-live": props.accessibilityLiveRegion,
          "data-background-color": style.backgroundColor,
          "data-testid": props.testID,
          role: props.accessibilityRole,
          style,
        },
        props.children,
      );
    },
  };
});

const ACCENT = "#f5c518";
const INK = "#14120d";
const PANEL = "#f7f7f7";
const SEND_BACK = "#b42318";
const TANGERINE = "#e9652b";
const digest = "a".repeat(64);
const timestamp = "2026-09-07T00:00:00.000Z";

function visibleAccentButtonLabels(): string[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
    .filter((button) => {
      for (let node: HTMLElement | null = button; node; node = node.parentElement) {
        if (node.style.display === "none") return false;
      }
      return button.dataset.backgroundColor === ACCENT;
    })
    .map((button) => button.getAttribute("aria-label") ?? button.textContent ?? "");
}

function planningIntake(workspaceId: string): FactoryIntakeStateV2 {
  return {
    schemaVersion: 2,
    id: "intake_0123456789abcdef01234567",
    requestId: "request_f07",
    fingerprint: digest,
    status: "planning",
    revision: 1,
    workspaceId,
    cwd: `/tmp/${workspaceId}`,
    name: "Reading Queue",
    plannerAgentId: "agent_f07_planner",
    project: { kind: "new", name: "Reading Queue", parentDirectory: "/tmp" },
    title: "Reading Queue",
    briefPath: ".openfactory/brief.md",
    recommendationPath: ".openfactory/team.json",
    stagedDocuments: [],
    review: null,
    approval: null,
    factoryId: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function reviewedIntake(
  workspaceId: string,
  options: { parallel?: boolean; makerCount?: number } = {},
): FactoryIntakeStateV2 {
  const makerCount = options.makerCount ?? 1;
  return {
    ...planningIntake(workspaceId),
    status: "reviewed",
    revision: 2,
    review: {
      sourceRevision: 2,
      briefText: "Build a reading queue.",
      briefDigest: digest,
      recommendation: {
        schemaVersion: 1,
        status: "ready",
        openQuestions: [],
        rationale: "The selected team covers this brief.",
        makers: Array.from({ length: makerCount }, (_, index) => ({
          id: `maker-${index + 1}`,
          name: `Maker ${index + 1}`,
          responsibility: "Build the queue.",
        })),
        checkers: [{ id: "checker", name: "Checker", responsibility: "Check the queue." }],
        executionStrategy: options.parallel
          ? { kind: "parallel_modules", requestedWriterConcurrency: 3 }
          : { kind: "serial", requestedWriterConcurrency: 1 },
      },
      recommendationDigest: "b".repeat(64),
      template: APP_MAKER_CHECKER_TEMPLATE,
      templateDigest: `sha256:${"c".repeat(64)}`,
      templateSource: { kind: "recommended" },
    },
  };
}

function restoreOpenReview(intake: FactoryIntakeStateV2) {
  factoryIntakeReviewDraftSession.write("intake-panel-qa", intake.cwd, {
    review: intake,
    reviewOpen: true,
    approvedGoal: "",
  });
}

function intakeResult(intake: FactoryIntakeStateV2, capability?: { supported: boolean }) {
  return {
    ok: true,
    code: null,
    message: null,
    workspaceId: intake.workspaceId,
    cwd: intake.cwd,
    name: intake.name,
    intake,
    buildNowActive: undefined as boolean | undefined,
    readiness: { phase: "working" as const, question: null, message: null },
    executionStrategyCapability: capability
      ? {
          supported: capability.supported,
          code: capability.supported ? ("supported" as const) : ("runtime_not_supported" as const),
          message: capability.supported ? null : "Parallel modules need a newer Factory runtime.",
          maxWriterConcurrency: capability.supported ? (3 as const) : (1 as const),
        }
      : undefined,
  };
}

function renderPanel(
  workspaceId: string,
  options: {
    supportsPluginPanelPrimaryAction?: boolean;
    typography?: PluginTheme["typography"];
    sendBackTokens?: boolean;
    statusDanger?: string;
    openProviderSetup?: boolean;
  } = {},
) {
  return render(
    React.createElement(FactoryIntakePanel, {
      context: "workspace",
      workspaceId,
      host: {
        id: "intake-panel-qa",
        label: "QA host",
        supportsPluginPanelPrimaryAction: options.supportsPluginPanelPrimaryAction,
        AgentConversation: (props) =>
          React.createElement("div", { "data-testid": "planner-conversation" }, props.agentId),
        openAgent: vi.fn(),
        openWorkspace: rpc.openWorkspace,
        ...(options.openProviderSetup === false
          ? {}
          : { openProviderSetup: rpc.openProviderSetup }),
        reportUsage: vi.fn(),
      },
      layout: { compact: false, platform: "web" },
      theme: {
        colors: {
          accent: ACCENT,
          accentForeground: INK,
          border: "#d5d5d5",
          foreground: "#111",
          foregroundMuted: "#666",
          statusDanger: options.statusDanger ?? SEND_BACK,
          statusSuccess: "#067647",
          surface0: "#fff",
          surface1: PANEL,
          ...(options.sendBackTokens === false
            ? {}
            : { sendbackFill: TANGERINE, sendbackText: SEND_BACK }),
        } as PluginTheme["colors"],
        typography: options.typography,
      },
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("Factory intake planning load state", () => {
  test("gives the editable legacy review brief a neutral panel fill and border", async () => {
    const base = planningIntake("wks_legacy_input_chrome");
    const legacy: FactoryIntakeStateV1 = {
      schemaVersion: 1,
      id: base.id,
      requestId: base.requestId,
      fingerprint: base.fingerprint,
      status: "reviewed",
      revision: 2,
      workspaceId: base.workspaceId,
      cwd: base.cwd,
      name: base.name,
      plannerAgentId: base.plannerAgentId,
      template: APP_MAKER_CHECKER_TEMPLATE,
      project: base.project,
      title: base.title,
      initialGoal: "Build a reading queue",
      briefPath: base.briefPath,
      briefText: "Build a reading queue",
      briefDigest: digest,
      stagedDocuments: [],
      approval: null,
      factoryId: null,
      createdAt: base.createdAt,
      updatedAt: base.updatedAt,
    };
    factoryIntakeReviewDraftSession.write("intake-panel-qa", legacy.cwd, {
      review: legacy,
      reviewOpen: true,
      approvedGoal: legacy.briefText ?? "",
    });
    rpc.get.mockResolvedValue({ ...intakeResult(base), intake: legacy });

    renderPanel(legacy.workspaceId);

    const input = await screen.findByRole("textbox", { name: "Approved Factory brief" });
    expect(input.getAttribute("data-background-color")).toBe(PANEL);
    expect(input.getAttribute("data-border-color")).toBe("#d5d5d5");
    expect(input.getAttribute("data-border-width")).toBe("1");
  });

  test("uses scaled UI type for Review chrome and planning steps", async () => {
    const workspaceId = "wks_review_typography";
    rpc.get.mockResolvedValue({
      ...intakeResult(planningIntake(workspaceId)),
      readiness: { phase: "ready_for_review", question: null, message: null },
    });
    renderPanel(workspaceId, {
      typography: {
        uiFamily: "Instrument Sans",
        dataFamily: "IBM Plex Mono",
        displayFamily: "Young Serif",
        baseSize: 21,
      },
    });

    const title = await screen.findByText("Plan your Factory");
    expect(screen.getByTestId("factory-planning-phase-ready_for_review")).not.toBeNull();
    const step = screen.getByLabelText("Discuss: current");
    expect(title.getAttribute("data-font-family")).toBe("Instrument Sans");
    expect(title.getAttribute("data-font-size")).toBe("30");
    expect(step.getAttribute("data-font-family")).toBe("Instrument Sans");
    expect(step.getAttribute("data-font-size")).toBe("18");
  });

  test("requires PM review for a PR and does not offer a skip-to-build action", async () => {
    const workspaceId = "wks_pr_review_gate";
    const intake: FactoryIntakeStateV2 = {
      ...planningIntake(workspaceId),
      project: {
        kind: "pull_request",
        cwd: "/tmp/ledger",
        projectId: "project_ledger",
        pullRequest: {
          number: 39,
          url: "https://github.com/example/ledger/pull/39",
          title: "Add a ledger CSV export",
        },
      },
    };
    rpc.get.mockResolvedValue(intakeResult(intake));

    renderPanel(workspaceId);

    expect(await screen.findByText("Review this PR with PM")).not.toBeNull();
    expect(screen.queryByTestId("factory-skip-and-build")).toBeNull();
    expect(screen.getByTestId("planner-conversation")).not.toBeNull();
  });

  test("opens the PR Agent Squad after PM approval and when revisiting a started PR", async () => {
    const workspaceId = "wks_pr_approved_destination";
    const base = reviewedIntake(workspaceId);
    const intake: FactoryIntakeStateV2 = {
      ...base,
      project: {
        kind: "pull_request",
        cwd: "/tmp/ledger",
        projectId: "project_ledger",
        pullRequest: {
          number: 39,
          url: "https://github.com/example/ledger/pull/39",
          title: "Add a ledger CSV export",
        },
      },
      review: {
        ...base.review!,
        template: PULL_REQUEST_TEMPLATE,
        templateSource: {
          kind: "catalog",
          templateId: PULL_REQUEST_TEMPLATE.id,
          revision: PULL_REQUEST_TEMPLATE.revision,
        },
      },
    };
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));
    rpc.approve.mockResolvedValue({ ok: true, workspaceId });

    const panel = renderPanel(workspaceId);
    const start = await screen.findByRole("button", { name: "Start Factory" });
    await act(async () => fireEvent.click(start));
    expect(rpc.approve).toHaveBeenCalledTimes(1);
    expect(rpc.openWorkspace).toHaveBeenCalledWith(workspaceId, FACTORY_PR_WORKSPACE_PANEL_ID);

    panel.unmount();
    rpc.openWorkspace.mockClear();
    rpc.get.mockResolvedValue(
      intakeResult({ ...intake, status: "started", factoryId: "factory_pr" }),
    );
    renderPanel(workspaceId);
    const open = await screen.findByRole("button", { name: "Open Factory" });
    fireEvent.click(open);
    expect(rpc.openWorkspace).toHaveBeenCalledWith(workspaceId, FACTORY_PR_WORKSPACE_PANEL_ID);
  });

  test("assigns Review emphasis only when the host yields plugin-panel primary ownership", async () => {
    const legacyWorkspaceId = "wks_legacy_accent_owner";
    const legacyIntake = planningIntake(legacyWorkspaceId);
    rpc.get.mockResolvedValue({
      ...intakeResult(legacyIntake),
      readiness: { phase: "ready_for_review", question: null, message: null },
    });

    renderPanel(legacyWorkspaceId);
    const legacyReview = await screen.findByRole("button", { name: "Review brief" });
    expect(legacyReview.getAttribute("data-background-color")).toBe(PANEL);

    cleanup();
    const currentWorkspaceId = "wks_plugin_accent_owner";
    const currentIntake = planningIntake(currentWorkspaceId);
    rpc.get.mockResolvedValue({
      ...intakeResult(currentIntake),
      readiness: { phase: "ready_for_review", question: null, message: null },
    });
    renderPanel(currentWorkspaceId, { supportsPluginPanelPrimaryAction: true });

    const currentReview = await screen.findByRole("button", { name: "Review brief" });
    expect(currentReview.getAttribute("data-background-color")).toBe(ACCENT);
  });

  test("shows a neutral keyboard-focus outline without changing Review action tone", async () => {
    for (const supportsPluginPanelPrimaryAction of [false, true]) {
      const workspaceId = `wks_review_focus_${supportsPluginPanelPrimaryAction}`;
      rpc.get.mockResolvedValue({
        ...intakeResult(planningIntake(workspaceId)),
        readiness: { phase: "ready_for_review", question: null, message: null },
      });
      renderPanel(workspaceId, { supportsPluginPanelPrimaryAction });
      const review = (await screen.findByRole("button", {
        name: "Review brief",
      })) as HTMLButtonElement;
      const fill = supportsPluginPanelPrimaryAction ? ACCENT : PANEL;
      expect(review.getAttribute("data-background-color")).toBe(fill);
      expect(review.style.minHeight).toBe("44px");
      expect(review.style.outlineWidth).toBe("");

      fireEvent.focus(review);
      expect(review.style.outlineWidth).toBe("2px");
      expect(review.style.outlineStyle).toBe("solid");
      expect(review.style.outlineColor).toBe("rgb(17, 17, 17)");
      expect(review.style.outlineOffset).toBe("2px");
      expect(review.getAttribute("data-background-color")).toBe(fill);
      expect(review.textContent).toBe("Review brief");

      fireEvent.blur(review);
      expect(review.style.outlineWidth).toBe("");
      expect(review.getAttribute("data-background-color")).toBe(fill);
      cleanup();
    }

    const workspaceId = "wks_review_focus_disabled";
    rpc.get.mockResolvedValue(intakeResult(planningIntake(workspaceId)));
    renderPanel(workspaceId);
    const disabled = (await screen.findByRole("button", {
      name: "Review brief",
    })) as HTMLButtonElement;
    expect(disabled.disabled).toBe(true);
    disabled.focus();
    expect(document.activeElement).not.toBe(disabled);
    expect(disabled.style.outlineWidth).toBe("");
  });

  test("skips once, shows progress, and opens the Floor without a second review/start", async () => {
    const workspaceId = "wks_build_now_one_action";
    const intake = planningIntake(workspaceId);
    rpc.get.mockResolvedValue(intakeResult(intake));
    let resolve!: (value: ReturnType<typeof intakeResult>) => void;
    rpc.buildNow.mockReturnValue(
      new Promise<ReturnType<typeof intakeResult>>((done) => {
        resolve = done;
      }),
    );
    const panel = renderPanel(workspaceId);
    const skip = await screen.findByRole("button", { name: "Skip remaining questions and build" });
    expect((skip as HTMLButtonElement).disabled).toBe(false);
    act(() => {
      fireEvent.click(skip);
      fireEvent.click(skip);
    });
    expect(rpc.buildNow).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("factory-just-build-progress")).not.toBeNull();
    expect(screen.getByTestId("factory-prepare-working").textContent).toContain("Working");
    expect(screen.getByText("Working").getAttribute("data-color")).toBe("#067647");
    expect(screen.getByTestId("factory-prepare-elapsed").textContent).toBe("0:00");
    expect(screen.getByTestId("factory-prepare-activity").textContent).toBe(
      "Filling missing details with labeled assumptions",
    );
    const building: FactoryIntakeStateV2 = {
      ...intake,
      revision: 2,
      buildNow: {
        requestId: `build-${intake.id}-1`,
        requestDigest: digest,
        sourceRevision: 1,
        phase: "finalizing",
        message: null,
        code: null,
        nonce: "test-nonce",
      },
    };
    await act(async () => {
      resolve({ ...intakeResult(building), buildNowActive: true });
    });
    expect(screen.getByText("Creating your Factory")).not.toBeNull();
    expect(screen.getByTestId("factory-prepare-working").textContent).toContain("Working");
    expect(screen.getByTestId("factory-prepare-elapsed").textContent).toBe("0:00");
    expect(screen.getByTestId("factory-prepare-bar")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Review brief" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Start Factory" })).toBeNull();
    expect(rpc.approve).not.toHaveBeenCalled();
    panel.unmount();
    const started: FactoryIntakeStateV2 = {
      ...building,
      status: "started",
      factoryId: "factory_test_started",
      buildNow: { ...building.buildNow!, phase: "started" },
    };
    rpc.get.mockResolvedValue({ ...intakeResult(started), buildNowActive: false });
    renderPanel(workspaceId);
    await screen.findByText("Your Factory is ready");
    expect(rpc.openWorkspace).toHaveBeenCalledTimes(1);
    expect(rpc.openWorkspace).toHaveBeenCalledWith(workspaceId, "factory-floor");
    expect(rpc.buildNow).toHaveBeenCalledTimes(1);
  });

  test("retries an orphaned starting receipt with the persisted request after reopening", async () => {
    const workspaceId = "wks_build_now_retry";
    const intake: FactoryIntakeStateV2 = {
      ...planningIntake(workspaceId),
      status: "starting",
      revision: 8,
      buildNow: {
        requestId: "saved-start-request",
        requestDigest: digest,
        sourceRevision: 4,
        phase: "starting",
        message: null,
        code: null,
        nonce: "saved-nonce",
      },
    };
    rpc.get.mockResolvedValue({ ...intakeResult(intake), buildNowActive: false });
    rpc.buildNow.mockResolvedValue({ ...intakeResult(intake), buildNowActive: true });
    renderPanel(workspaceId);
    const retry = await screen.findByRole("button", { name: "Retry Factory start" });
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(rpc.buildNow).toHaveBeenCalledExactlyOnceWith({
      requestId: "saved-start-request",
      cwd: intake.cwd,
      intakeId: intake.id,
      expectedRevision: 4,
    });
    expect(screen.getByText("Starting your Factory")).not.toBeNull();
    expect(rpc.approve).not.toHaveBeenCalled();
  });

  test("a failed planner creation remains retryable without a planner ID", async () => {
    const workspaceId = "wks_build_now_planner_failed";
    const intake: FactoryIntakeStateV2 = {
      ...planningIntake(workspaceId),
      plannerAgentId: null,
      buildNow: {
        requestId: "saved-planner-request",
        requestDigest: digest,
        sourceRevision: 0,
        phase: "failed",
        message: "Planner unavailable. Configure an available provider and retry.",
        code: "planner_unavailable",
        nonce: "saved-nonce",
      },
    };
    rpc.get.mockResolvedValue({ ...intakeResult(intake), buildNowActive: false });
    renderPanel(workspaceId);
    expect(await screen.findByRole("button", { name: "Retry Factory start" })).not.toBeNull();
    expect(screen.getByText(intake.buildNow!.message!)).not.toBeNull();
    expect(screen.queryByText("No planning session is saved for this project.")).toBeNull();
  });

  test("renders a planning intake with no review after the asynchronous load", async () => {
    let resolve!: (value: ReturnType<typeof intakeResult>) => void;
    rpc.get.mockReturnValue(
      new Promise<ReturnType<typeof intakeResult>>((done) => {
        resolve = done;
      }),
    );

    renderPanel("wks_f07_planning");
    expect(screen.getByText("Opening your planning conversation…")).not.toBeNull();

    await act(async () => {
      resolve(intakeResult(planningIntake("wks_f07_planning")));
    });

    expect(await screen.findByText("Plan your Factory")).not.toBeNull();
    expect(screen.getByTestId("planner-conversation").textContent).toBe("agent_f07_planner");
  });

  test("shows a skippable planning question and Skip remaining questions without Review or Start", async () => {
    const workspaceId = "wks_skip_question";
    const intake = planningIntake(workspaceId);
    rpc.get.mockResolvedValue({
      ...intakeResult(intake),
      readiness: {
        phase: "needs_input" as const,
        question: "Who will use this?",
        message: null,
      },
    });
    renderPanel(workspaceId);
    expect((await screen.findByLabelText("Current planning question")).textContent).toBe(
      "Who will use this?",
    );
    expect(screen.getByTestId("factory-planning-phase-needs_input")).not.toBeNull();
    expect(
      screen.getByText("Reply below, or choose Skip remaining questions and build."),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Skip remaining questions and build" }),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Start Factory" })).toBeNull();
    expect(rpc.approve).not.toHaveBeenCalled();
  });

  test("reviewed brief offers a different template without a second Review submission", async () => {
    const workspaceId = "wks_change_template";
    const review = {
      sourceRevision: 2,
      briefText: `# Factory brief

## Outcome

Build a reading queue.

## Assumptions and delivery

### Assumptions

Assumption: one local reader.

### Delivery authority

Local preview only. Deployment, publishing, credentials, permissions, purchases, and external writes are not requested.
`,
      briefDigest: digest,
      recommendation: {
        schemaVersion: 1 as const,
        status: "ready" as const,
        openQuestions: [],
        rationale: "One Maker and an independent Checker cover this journey.",
        makers: [{ id: "maker", name: "Maker", responsibility: "Build the queue." }],
        checkers: [{ id: "checker", name: "Checker", responsibility: "Check the queue." }],
        executionStrategy: {
          kind: "serial" as const,
          requestedWriterConcurrency: 1 as const,
        },
      },
      recommendationDigest: "b".repeat(64),
      template: APP_MAKER_CHECKER_TEMPLATE,
      templateDigest: `sha256:${"c".repeat(64)}`,
      templateSource: { kind: "recommended" as const },
    };
    const intake: FactoryIntakeStateV2 = {
      ...planningIntake(workspaceId),
      status: "reviewed",
      revision: 2,
      review,
    };
    factoryIntakeReviewDraftSession.write("intake-panel-qa", intake.cwd, {
      review: intake,
      reviewOpen: true,
      approvedGoal: "",
    });
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));
    rpc.templateList.mockResolvedValue({
      ok: true,
      code: null,
      message: null,
      templates: [
        {
          template: APP_MAKER_CHECKER_TEMPLATE,
          readonly: true,
          runnable: true,
          previewReason: null,
        },
      ],
    });

    renderPanel(workspaceId);

    expect(
      await screen.findByRole("button", { name: "Choose a different template" }),
    ).not.toBeNull();
    expect(await screen.findByRole("button", { name: "Start Factory" })).not.toBeNull();
    expect(
      (screen.getByRole("button", { name: "Start Factory" }) as HTMLButtonElement).disabled,
    ).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Choose a different template" }));
    });
    expect(rpc.templateList).toHaveBeenCalled();
    expect(rpc.approve).not.toHaveBeenCalled();
  });

  test("shows the exact approved Factory title, Outcome, and opt-in full brief", async () => {
    const workspaceId = "wks_review_public_semantics";
    const briefText = `# Factory brief

## Project

Cadence lesson workspace

## Outcome

Prepare lessons from local notes,
preserve teacher review context, and keep the result local-only.

## Assumptions and delivery

Deployment is not requested.`;
    const base = reviewedIntake(workspaceId);
    const intake: FactoryIntakeStateV2 = {
      ...base,
      name: "Cadence Lesson Preparation",
      title: "Cadence Lesson Preparation",
      review: { ...base.review!, briefText },
    };
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));

    renderPanel(workspaceId);

    const title = await screen.findByLabelText("Approved Factory title");
    expect(title.textContent).toBe("Cadence Lesson Preparation");
    expect(screen.getAllByLabelText("Approved Factory title")).toHaveLength(1);
    const outcome = screen.getByLabelText("Approved Factory outcome");
    expect(outcome.textContent).toBe(
      "Prepare lessons from local notes, preserve teacher review context, and keep the result local-only.",
    );
    expect(screen.getAllByLabelText("Approved Factory outcome")).toHaveLength(1);
    expect(screen.queryByLabelText("Approved Factory brief")).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Show full brief" }));
    });
    // The brief reads as formatted text: its headings, never the Markdown marks.
    const fullBrief = screen.getByLabelText("Approved Factory brief").textContent ?? "";
    expect(fullBrief).toContain("Factory brief");
    expect(fullBrief).toContain("Cadence");
    expect(fullBrief).not.toMatch(/(^|\n)#{1,3} /);
  });

  test("keeps a long approved Outcome complete and labels a missing Outcome clearly", async () => {
    const longOutcome = `Prepare ${"carefully reviewed local lesson material ".repeat(8).trim()} without deployment.`;
    const longWorkspaceId = "wks_review_long_outcome";
    const longBase = reviewedIntake(longWorkspaceId);
    const longReview: FactoryIntakeStateV2 = {
      ...longBase,
      review: {
        ...longBase.review!,
        briefText: `# Factory brief\n\n## Outcome\n\n${longOutcome}`,
      },
    };
    restoreOpenReview(longReview);
    rpc.get.mockResolvedValue(intakeResult(longReview, { supported: true }));
    renderPanel(longWorkspaceId);
    expect((await screen.findByLabelText("Approved Factory outcome")).textContent).toBe(
      longOutcome,
    );

    cleanup();
    const missingWorkspaceId = "wks_review_missing_outcome";
    const missingBase = reviewedIntake(missingWorkspaceId);
    const missingReview: FactoryIntakeStateV2 = {
      ...missingBase,
      review: {
        ...missingBase.review!,
        briefText: "# Factory brief\n\n## Project\n\nCadence",
      },
    };
    restoreOpenReview(missingReview);
    rpc.get.mockResolvedValue(intakeResult(missingReview, { supported: true }));
    renderPanel(missingWorkspaceId);
    expect((await screen.findByLabelText("Approved Factory outcome")).textContent).toBe(
      "Outcome unavailable",
    );
  });

  test("the proposal opens by itself once the brief is ready", async () => {
    const workspaceId = "wks_auto_open_proposal";
    const intake = planningIntake(workspaceId);
    rpc.get.mockResolvedValue({
      ...intakeResult(intake),
      readiness: { phase: "ready_for_review" as const, question: null, message: null },
    });
    rpc.review.mockResolvedValue(intakeResult(reviewedIntake(workspaceId)));

    renderPanel(workspaceId);

    await waitFor(() => expect(rpc.review).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId("factory-proposal-overlay")).not.toBeNull();
  });

  test("Back returns to planning without losing the reviewed brief or team and can reopen the proposal", async () => {
    const workspaceId = "wks_proposal_back";
    const intake = reviewedIntake(workspaceId);
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue({
      ...intakeResult(intake),
      readiness: { phase: "ready_for_review", question: null, message: null },
    });
    rpc.review.mockResolvedValue(intakeResult(intake));
    renderPanel(workspaceId);
    expect(await screen.findByTestId("factory-proposal-overlay")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to planning" }));
    await waitFor(() => expect(screen.queryByTestId("factory-proposal-overlay")).toBeNull());
    const saved = factoryIntakeReviewDraftSession.read("intake-panel-qa", intake.cwd);
    expect(saved.review?.schemaVersion === 2 ? saved.review.review : null).toEqual(intake.review);
    expect(saved.reviewOpen).toBe(false);
    expect(rpc.approve).not.toHaveBeenCalled();
    expect(rpc.buildNow).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Review brief" }));
    expect(await screen.findByTestId("factory-proposal-overlay")).not.toBeNull();
    expect(factoryIntakeReviewDraftSession.read("intake-panel-qa", intake.cwd).review).toEqual(
      saved.review,
    );
  });

  test("renders a blocked primary Start action with neutral Panel treatment", async () => {
    const workspaceId = "wks_neutral_disabled_start";
    const intake = reviewedIntake(workspaceId, { parallel: true, makerCount: 2 });
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: false }));

    renderPanel(workspaceId);

    const start = await screen.findByRole("button", { name: "Start Factory" });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    expect(start.getAttribute("data-background-color")).toBe(PANEL);
    expect(visibleAccentButtonLabels()).toEqual([]);
  });

  test("keeps five ready provider rows neutral", async () => {
    const workspaceId = "wks_five_ready_providers";
    const intake = reviewedIntake(workspaceId);
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));
    rpc.readiness.mockResolvedValue({
      ok: true,
      message: null,
      startBlocked: false,
      fallbackProviderId: null,
      findings: ["claude", "codex", "copilot", "opencode", "pi"].map((providerId) => ({
        providerId,
        state: "ready" as const,
        action: "none" as const,
        blocking: false,
        detail: null,
      })),
    });

    renderPanel(workspaceId);

    const rows = await Promise.all(
      ["claude", "codex", "copilot", "opencode", "pi"].map((providerId) =>
        screen.findByLabelText(`${providerId} provider readiness`),
      ),
    );
    expect(rows.map((row) => row.getAttribute("data-background-color"))).toEqual([
      "#fff",
      "#fff",
      "#fff",
      "#fff",
      "#fff",
    ]);
    expect(document.querySelectorAll(`[data-background-color="${SEND_BACK}"]`)).toHaveLength(0);
    expect(screen.getAllByTestId("factory-provider-mark-generic")).toHaveLength(5);
    expect(document.querySelectorAll("img")).toHaveLength(0);
  });

  test("gives the first blocking provider the sole Tangerine readiness treatment", async () => {
    const workspaceId = "wks_one_blocking_provider";
    const intake = reviewedIntake(workspaceId);
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));
    rpc.readiness.mockResolvedValue({
      ok: true,
      message: null,
      startBlocked: true,
      fallbackProviderId: "opencode",
      findings: [
        {
          providerId: "claude",
          state: "needs_attention",
          action: "sign_in",
          blocking: true,
          detail: "Sign in",
        },
        {
          providerId: "codex",
          state: "ready",
          action: "none",
          blocking: false,
          detail: null,
        },
        {
          providerId: "pi",
          state: "checking",
          action: "none",
          blocking: false,
          detail: "Checking...",
        },
      ],
    });

    renderPanel(workspaceId);

    const blocking = await screen.findByLabelText("claude provider readiness");
    const ready = screen.getByLabelText("codex provider readiness");
    const checking = screen.getByLabelText("pi provider readiness");
    expect(blocking.getAttribute("data-background-color")).toBe(TANGERINE);
    expect(ready.getAttribute("data-background-color")).toBe("#fff");
    expect(checking.getAttribute("data-background-color")).toBe("#fff");
    const fallback = screen.getByLabelText("opencode fallback provider");
    expect(fallback.getAttribute("data-background-color")).toBe("#fff");
    expect(screen.getByText("claude · Needs attention").getAttribute("data-color")).toBe(INK);
    expect(screen.getByText("Sign in").getAttribute("data-color")).toBe(INK);
    expect(screen.getByText("Fallback: opencode").getAttribute("data-color")).toBe("#111");
    expect(screen.getAllByTestId("factory-provider-mark-generic")).toHaveLength(4);
    expect(
      blocking.querySelector(
        `[data-testid="factory-provider-mark-generic"] [data-background-color="${INK}"]`,
      ),
    ).not.toBeNull();
    expect(
      fallback.querySelector(
        `[data-testid="factory-provider-mark-generic"] [data-background-color="#111"]`,
      ),
    ).not.toBeNull();
    expect(document.querySelectorAll("img")).toHaveLength(0);
    expect(document.querySelectorAll(`[data-background-color="${TANGERINE}"]`)).toHaveLength(1);
    const start = screen.getByRole("button", {
      name: "Start Factory. To start, sign in to claude.",
    }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(start.getAttribute("data-background-color")).toBe(PANEL);
  });

  test("explains a missing required provider beside disabled Start and opens provider settings", async () => {
    const workspaceId = "wks_missing_required_provider";
    const intake = reviewedIntake(workspaceId);
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));
    rpc.readiness.mockResolvedValue({
      ok: true,
      message: null,
      startBlocked: true,
      fallbackProviderId: null,
      findings: [
        {
          providerId: "claude",
          state: "unavailable",
          action: "choose_provider",
          blocking: true,
          detail: "Choose provider",
        },
      ],
    });

    renderPanel(workspaceId);

    const start = await screen.findByRole("button", {
      name: /Start Factory.*required claude provider is unavailable/i,
    });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("factory-start-provider-blocker").textContent).toContain(
      "Required claude provider is unavailable",
    );
    expect(document.querySelectorAll(`[data-background-color="${TANGERINE}"]`)).toHaveLength(1);
    expect(document.querySelectorAll(`[data-background-color="${ACCENT}"]`)).toHaveLength(0);
    fireEvent.click(screen.getByTestId("factory-start-choose-provider"));
    expect(rpc.openProviderSetup).toHaveBeenCalledWith(null);
    fireEvent.click(start);
    expect(rpc.approve).not.toHaveBeenCalled();
  });

  test("keeps Start disabled while a changed workflow's provider readiness is pending", async () => {
    const workspaceId = "wks_provider_workflow_change";
    const intake = reviewedIntake(workspaceId);
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));
    rpc.readiness.mockResolvedValueOnce({
      ok: true,
      message: null,
      startBlocked: true,
      fallbackProviderId: null,
      findings: [
        {
          providerId: "claude",
          state: "unavailable",
          action: "choose_provider",
          blocking: true,
          detail: "Choose provider",
        },
      ],
    });
    let resolveReadiness!: (
      value: ReturnType<typeof rpc.readiness> extends Promise<infer T> ? T : never,
    ) => void;
    rpc.readiness.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveReadiness = resolve;
      }),
    );
    rpc.templateList.mockResolvedValue({
      ok: true,
      code: null,
      message: null,
      templates: [
        {
          template: APP_MAKER_CHECKER_TEMPLATE,
          readonly: true,
          runnable: true,
          previewReason: null,
        },
      ],
    });
    const next: FactoryIntakeStateV2 = {
      ...intake,
      revision: intake.revision + 1,
      review: {
        ...intake.review!,
        templateSource: {
          kind: "catalog",
          templateId: APP_MAKER_CHECKER_TEMPLATE.id,
          revision: APP_MAKER_CHECKER_TEMPLATE.revision,
        },
      },
    };
    rpc.templateSelect.mockResolvedValue(intakeResult(next, { supported: true }));

    renderPanel(workspaceId);
    await screen.findByRole("button", {
      name: /Start Factory.*required claude provider is unavailable/i,
    });
    fireEvent.click(screen.getByTestId("factory-template-change"));
    fireEvent.click(await screen.findByTestId(`factory-template-${APP_MAKER_CHECKER_TEMPLATE.id}`));
    const checking = await screen.findByRole("button", {
      name: "Start Factory. Checking provider readiness before starting.",
    });
    expect((checking as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("factory-start-provider-blocker").textContent).toContain(
      "Checking provider readiness",
    );
    expect(screen.queryByTestId("factory-start-choose-provider")).toBeNull();
    await act(async () => {
      resolveReadiness({
        ok: true,
        message: null,
        startBlocked: false,
        fallbackProviderId: null,
        findings: [
          { providerId: "codex", state: "ready", action: "none", blocking: false, detail: null },
        ],
      });
    });
    const start = await screen.findByRole("button", { name: "Start Factory" });
    expect((start as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId("factory-start-provider-blocker")).toBeNull();
  });

  test("ignores a previous workflow's late readiness result", async () => {
    const workspaceId = "wks_provider_late_result";
    const intake = reviewedIntake(workspaceId);
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));
    let resolveOld!: (value: {
      ok: boolean;
      message: null;
      startBlocked: boolean;
      fallbackProviderId: null;
      findings: ReviewProviderFinding[];
    }) => void;
    rpc.readiness.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveOld = resolve;
      }),
    );
    rpc.readiness.mockResolvedValueOnce({
      ok: true,
      message: null,
      startBlocked: true,
      fallbackProviderId: null,
      findings: [
        {
          providerId: "claude",
          state: "unavailable",
          action: "choose_provider",
          blocking: true,
          detail: "Choose provider",
        },
      ],
    });
    rpc.templateList.mockResolvedValue({
      ok: true,
      code: null,
      message: null,
      templates: [
        {
          template: APP_MAKER_CHECKER_TEMPLATE,
          readonly: true,
          runnable: true,
          previewReason: null,
        },
      ],
    });
    const next: FactoryIntakeStateV2 = {
      ...intake,
      revision: intake.revision + 1,
      review: {
        ...intake.review!,
        templateSource: {
          kind: "catalog",
          templateId: APP_MAKER_CHECKER_TEMPLATE.id,
          revision: APP_MAKER_CHECKER_TEMPLATE.revision,
        },
      },
    };
    rpc.templateSelect.mockResolvedValue(intakeResult(next, { supported: true }));

    renderPanel(workspaceId);
    await screen.findByRole("button", {
      name: "Start Factory. Checking provider readiness before starting.",
    });
    fireEvent.click(screen.getByTestId("factory-template-change"));
    fireEvent.click(await screen.findByTestId(`factory-template-${APP_MAKER_CHECKER_TEMPLATE.id}`));
    const start = await screen.findByRole("button", {
      name: /Start Factory.*required claude provider is unavailable/i,
    });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      resolveOld({
        ok: true,
        message: null,
        startBlocked: false,
        fallbackProviderId: null,
        findings: [],
      });
    });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("factory-start-provider-blocker").textContent).toContain(
      "Required claude provider is unavailable",
    );
  });

  test("shows recovery instructions without an inert button on an older host", async () => {
    const workspaceId = "wks_provider_old_host";
    const intake = reviewedIntake(workspaceId);
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));
    rpc.readiness.mockResolvedValue({
      ok: true,
      message: null,
      startBlocked: true,
      fallbackProviderId: null,
      findings: [
        {
          providerId: "claude",
          state: "unavailable",
          action: "choose_provider",
          blocking: true,
          detail: "Choose provider",
        },
      ],
    });
    renderPanel(workspaceId, { openProviderSetup: false });
    const start = await screen.findByRole("button", {
      name: /Start Factory.*required claude provider is unavailable/i,
    });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Open Settings → Providers on this host.")).not.toBeNull();
    expect(screen.queryByTestId("factory-start-choose-provider")).toBeNull();
    expect(screen.getByLabelText("claude provider readiness").querySelector("button")).toBeNull();
  });

  test("labels a still-checking required provider as checking, not unavailable", async () => {
    const workspaceId = "wks_provider_checking";
    const intake = reviewedIntake(workspaceId);
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));
    rpc.readiness.mockResolvedValue({
      ok: true,
      message: null,
      startBlocked: true,
      fallbackProviderId: null,
      findings: [
        {
          providerId: "claude",
          state: "checking",
          action: "none",
          blocking: false,
          detail: "Checking...",
        },
        { providerId: "codex", state: "ready", action: "none", blocking: false, detail: null },
      ],
    });
    renderPanel(workspaceId);
    await screen.findByText("claude · Checking...");
    const start = await screen.findByRole("button", {
      name: "Start Factory. Checking provider readiness before starting.",
    });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText("No provider is ready to start this Factory.")).toBeNull();
    expect(screen.queryByTestId("factory-start-choose-provider")).toBeNull();
    expect(screen.getByRole("button", { name: "Check providers again" })).not.toBeNull();
  });

  test("rechecks a blocked provider and enables Start when it becomes ready", async () => {
    const workspaceId = "wks_provider_recheck_ready";
    const intake = reviewedIntake(workspaceId);
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));
    rpc.readiness.mockResolvedValueOnce({
      ok: true,
      message: null,
      startBlocked: true,
      fallbackProviderId: null,
      findings: [
        {
          providerId: "claude",
          state: "needs_attention",
          action: "sign_in",
          blocking: true,
          detail: "Sign in",
        },
      ],
    });
    let resolveRecheck!: (value: {
      ok: boolean;
      message: null;
      startBlocked: boolean;
      fallbackProviderId: null;
      findings: ReviewProviderFinding[];
    }) => void;
    rpc.readiness.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRecheck = resolve;
      }),
    );

    renderPanel(workspaceId);
    const recheck = await screen.findByRole("button", { name: "Check providers again" });
    expect((recheck as HTMLButtonElement).style.minHeight).toBe("44px");
    expect(recheck.getAttribute("data-background-color")).toBe(PANEL);
    fireEvent.focus(recheck);
    expect((recheck as HTMLButtonElement).style.borderColor).toBe("#111");
    fireEvent.blur(recheck);
    expect(screen.getByLabelText("claude provider readiness")).not.toBeNull();
    expect(
      (
        screen.getByRole("button", {
          name: /Start Factory.*sign in to claude/i,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    fireEvent.click(recheck);
    expect(screen.queryByLabelText("claude provider readiness")).toBeNull();
    expect(screen.queryByRole("button", { name: "Check providers again" })).toBeNull();
    expect(
      (
        screen.getByRole("button", {
          name: "Start Factory. Checking provider readiness before starting.",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    await act(async () => {
      resolveRecheck({
        ok: true,
        message: null,
        startBlocked: false,
        fallbackProviderId: null,
        findings: [
          { providerId: "claude", state: "ready", action: "none", blocking: false, detail: null },
        ],
      });
    });
    expect(screen.getByText("claude · Ready")).not.toBeNull();
    expect(
      (screen.getByRole("button", { name: "Start Factory" }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(screen.queryByRole("button", { name: "Check providers again" })).toBeNull();
  });

  test("offers failure-only Retry after a blocked provider recheck fails", async () => {
    const workspaceId = "wks_provider_recheck_failure";
    const intake = reviewedIntake(workspaceId);
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));
    rpc.readiness
      .mockResolvedValueOnce({
        ok: true,
        message: null,
        startBlocked: true,
        fallbackProviderId: null,
        findings: [
          {
            providerId: "claude",
            state: "unavailable",
            action: "choose_provider",
            blocking: true,
            detail: "Choose provider",
          },
        ],
      })
      .mockResolvedValueOnce({
        ok: false,
        message: "Host provider catalog unavailable",
        startBlocked: false,
        fallbackProviderId: null,
        findings: [],
      })
      .mockResolvedValueOnce({
        ok: true,
        message: null,
        startBlocked: false,
        fallbackProviderId: null,
        findings: [
          { providerId: "claude", state: "ready", action: "none", blocking: false, detail: null },
        ],
      });

    renderPanel(workspaceId);
    fireEvent.click(await screen.findByRole("button", { name: "Check providers again" }));
    const retry = await screen.findByRole("button", { name: "Retry provider check" });
    expect(screen.getByRole("alert").textContent).toContain("Host provider catalog unavailable");
    expect(screen.queryByRole("button", { name: "Check providers again" })).toBeNull();
    expect(screen.queryByLabelText("claude provider readiness")).toBeNull();
    expect(
      (
        screen.getByRole("button", {
          name: /Start Factory.*could not check provider readiness/i,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    fireEvent.click(retry);
    expect(
      ((await screen.findByRole("button", { name: "Start Factory" })) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(screen.getByText("claude · Ready")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Retry provider check" })).toBeNull();
  });

  test("offers recheck when a blocked response has no provider findings", async () => {
    const workspaceId = "wks_provider_recheck_empty";
    const intake = reviewedIntake(workspaceId);
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));
    rpc.readiness
      .mockResolvedValueOnce({
        ok: true,
        message: null,
        startBlocked: true,
        fallbackProviderId: null,
        findings: [],
      })
      .mockResolvedValueOnce({
        ok: true,
        message: null,
        startBlocked: false,
        fallbackProviderId: null,
        findings: [
          { providerId: "codex", state: "ready", action: "none", blocking: false, detail: null },
        ],
      });

    renderPanel(workspaceId);
    const recheck = await screen.findByRole("button", { name: "Check providers again" });
    expect(screen.getByTestId("factory-start-provider-blocker").textContent).toContain(
      "No provider is ready to start this Factory",
    );
    expect(
      (
        screen.getByRole("button", {
          name: /Start Factory.*No provider is ready/i,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(screen.queryByLabelText(/provider readiness$/)).toBeNull();

    fireEvent.click(recheck);
    expect(
      ((await screen.findByRole("button", { name: "Start Factory" })) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(screen.getByText("codex · Ready")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Check providers again" })).toBeNull();
  });

  test("offers recheck for a successful response with a provider still checking", async () => {
    const workspaceId = "wks_provider_recheck_checking";
    const intake = reviewedIntake(workspaceId);
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));
    rpc.readiness.mockResolvedValue({
      ok: true,
      message: null,
      startBlocked: false,
      fallbackProviderId: null,
      findings: [
        {
          providerId: "catalog",
          state: "checking",
          action: "none",
          blocking: false,
          detail: "Checking...",
        },
      ],
    });

    renderPanel(workspaceId);
    await screen.findByText("catalog · Checking...");
    const recheck = screen.getByRole("button", { name: "Check providers again" });
    expect(recheck.getAttribute("data-background-color")).toBe(PANEL);
    expect(screen.queryByRole("button", { name: "Retry provider check" })).toBeNull();
  });

  test("ignores a late recheck result after the reviewed workflow changes", async () => {
    const workspaceId = "wks_provider_recheck_late";
    const intake = reviewedIntake(workspaceId);
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));
    let resolveOldRecheck!: (value: {
      ok: boolean;
      message: null;
      startBlocked: boolean;
      fallbackProviderId: null;
      findings: ReviewProviderFinding[];
    }) => void;
    rpc.readiness
      .mockResolvedValueOnce({
        ok: true,
        message: null,
        startBlocked: true,
        fallbackProviderId: null,
        findings: [
          {
            providerId: "claude",
            state: "unavailable",
            action: "choose_provider",
            blocking: true,
            detail: "Choose provider",
          },
        ],
      })
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveOldRecheck = resolve;
        }),
      )
      .mockResolvedValueOnce({
        ok: true,
        message: null,
        startBlocked: true,
        fallbackProviderId: null,
        findings: [
          {
            providerId: "codex",
            state: "unavailable",
            action: "choose_provider",
            blocking: true,
            detail: "Choose provider",
          },
        ],
      });
    rpc.templateList.mockResolvedValue({
      ok: true,
      code: null,
      message: null,
      templates: [
        {
          template: APP_MAKER_CHECKER_TEMPLATE,
          readonly: true,
          runnable: true,
          previewReason: null,
        },
      ],
    });
    const next: FactoryIntakeStateV2 = {
      ...intake,
      revision: intake.revision + 1,
      review: {
        ...intake.review!,
        templateSource: {
          kind: "catalog",
          templateId: APP_MAKER_CHECKER_TEMPLATE.id,
          revision: APP_MAKER_CHECKER_TEMPLATE.revision,
        },
      },
    };
    rpc.templateSelect.mockResolvedValue(intakeResult(next, { supported: true }));

    renderPanel(workspaceId);
    fireEvent.click(await screen.findByRole("button", { name: "Check providers again" }));
    expect(
      (
        screen.getByRole("button", {
          name: "Start Factory. Checking provider readiness before starting.",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByTestId("factory-template-change"));
    fireEvent.click(await screen.findByTestId(`factory-template-${APP_MAKER_CHECKER_TEMPLATE.id}`));
    await screen.findByLabelText("codex provider readiness");
    expect(screen.queryByLabelText("claude provider readiness")).toBeNull();

    await act(async () => {
      resolveOldRecheck({
        ok: true,
        message: null,
        startBlocked: false,
        fallbackProviderId: null,
        findings: [
          { providerId: "claude", state: "ready", action: "none", blocking: false, detail: null },
        ],
      });
    });
    expect(screen.getByLabelText("codex provider readiness")).not.toBeNull();
    expect(screen.queryByLabelText("claude provider readiness")).toBeNull();
    expect(
      (
        screen.getByRole("button", {
          name: /Start Factory.*required codex provider is unavailable/i,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(screen.getByRole("button", { name: "Check providers again" })).not.toBeNull();
  });

  test("keeps Start blocked when readiness returns an error and recovers on retry", async () => {
    const workspaceId = "wks_provider_check_error";
    const intake = reviewedIntake(workspaceId);
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));
    rpc.readiness
      .mockResolvedValueOnce({
        ok: false,
        message: "Host provider catalog unavailable",
        startBlocked: false,
        fallbackProviderId: null,
        findings: [],
      })
      .mockResolvedValueOnce({
        ok: true,
        message: null,
        startBlocked: false,
        fallbackProviderId: null,
        findings: [],
      });
    renderPanel(workspaceId);
    const retry = await screen.findByRole("button", { name: "Retry provider check" });
    expect(screen.getByRole("alert").textContent).toContain("Host provider catalog unavailable");
    expect((retry as HTMLButtonElement).style.minHeight).toBe("44px");
    fireEvent.focus(retry);
    expect((retry as HTMLButtonElement).style.borderColor).toBe("#111");
    fireEvent.blur(retry);
    expect(
      (
        screen.getByRole("button", {
          name: /Start Factory.*could not check provider readiness/i,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(retry);
    const start = await screen.findByRole("button", { name: "Start Factory" });
    expect((start as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole("button", { name: "Retry provider check" })).toBeNull();
  });

  test("keeps Start blocked with retry after a rejected readiness request", async () => {
    const workspaceId = "wks_provider_check_rejected";
    const intake = reviewedIntake(workspaceId);
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));
    rpc.readiness.mockRejectedValue(new Error("connection lost"));
    renderPanel(workspaceId);
    await screen.findByRole("button", { name: "Retry provider check" });
    const start = screen.getByRole("button", {
      name: /Start Factory.*could not check provider readiness/i,
    });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("factory-start-provider-blocker").textContent).toContain(
      "Retry the check before starting",
    );
  });

  test("keeps later blocking and failure providers neutral with send-back text", async () => {
    const workspaceId = "wks_two_provider_failures";
    const intake = reviewedIntake(workspaceId);
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));
    rpc.readiness.mockResolvedValue({
      ok: true,
      message: null,
      startBlocked: true,
      fallbackProviderId: null,
      findings: [
        {
          providerId: "claude",
          state: "needs_attention",
          action: "sign_in",
          blocking: true,
          detail: "Sign in",
        },
        {
          providerId: "codex",
          state: "needs_attention",
          action: "choose_provider",
          blocking: true,
          detail: "Choose another provider",
        },
        {
          providerId: "opencode",
          state: "unavailable",
          action: "setup",
          blocking: false,
          detail: "Setup instructions",
        },
      ],
    });

    renderPanel(workspaceId);

    const primary = await screen.findByLabelText("claude provider readiness");
    const secondary = screen.getByLabelText("codex provider readiness");
    const failure = screen.getByLabelText("opencode provider readiness");
    expect(primary.getAttribute("data-background-color")).toBe(TANGERINE);
    expect(document.querySelectorAll(`[data-background-color="${TANGERINE}"]`)).toHaveLength(1);
    expect(secondary.getAttribute("data-background-color")).toBe("#fff");
    expect(failure.getAttribute("data-background-color")).toBe("#fff");
    expect(screen.getByText("codex · Needs attention").getAttribute("data-color")).toBe(SEND_BACK);
    expect(screen.getByText("Choose another provider").getAttribute("data-color")).toBe(SEND_BACK);
    expect(screen.getByText("opencode · Unavailable").getAttribute("data-color")).toBe(SEND_BACK);
    expect(screen.getByText("Setup instructions").getAttribute("data-color")).toBe(SEND_BACK);
    expect(screen.getAllByTestId("factory-provider-mark-generic")).toHaveLength(3);
    expect(
      secondary.querySelector(
        `[data-testid="factory-provider-mark-generic"] [data-background-color="${SEND_BACK}"]`,
      ),
    ).not.toBeNull();
    expect(document.querySelectorAll("img")).toHaveLength(0);
    expect(
      (
        screen.getByRole("button", {
          name: "Start Factory. To start, sign in to claude.",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  test("uses server finding order to select the primary blocking provider", async () => {
    const workspaceId = "wks_provider_server_order";
    const intake = reviewedIntake(workspaceId);
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));
    rpc.readiness.mockResolvedValue({
      ok: true,
      message: null,
      startBlocked: true,
      fallbackProviderId: null,
      findings: [
        {
          providerId: "codex",
          state: "needs_attention",
          action: "sign_in",
          blocking: true,
          detail: "Sign in to Codex",
        },
        {
          providerId: "claude",
          state: "needs_attention",
          action: "sign_in",
          blocking: true,
          detail: "Sign in to Claude",
        },
      ],
    });

    renderPanel(workspaceId);

    const first = await screen.findByLabelText("codex provider readiness");
    const later = screen.getByLabelText("claude provider readiness");
    expect(first.getAttribute("data-background-color")).toBe(TANGERINE);
    expect(later.getAttribute("data-background-color")).toBe("#fff");
    expect(screen.getByText("codex · Needs attention").getAttribute("data-color")).toBe(INK);
    expect(screen.getByText("claude · Needs attention").getAttribute("data-color")).toBe(SEND_BACK);
    expect(document.querySelectorAll(`[data-background-color="${TANGERINE}"]`)).toHaveLength(1);
  });

  test("keeps the send-back neutral when the host has no send-back tokens", async () => {
    const workspaceId = "wks_provider_accent_fallback";
    const intake = reviewedIntake(workspaceId);
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));
    rpc.readiness.mockResolvedValue({
      ok: true,
      message: null,
      startBlocked: true,
      fallbackProviderId: null,
      findings: [
        {
          providerId: "claude",
          state: "needs_attention",
          action: "sign_in",
          blocking: true,
          detail: "Sign in",
        },
        {
          providerId: "codex",
          state: "needs_attention",
          action: "choose_provider",
          blocking: false,
          detail: "Choose another provider",
        },
      ],
    });

    renderPanel(workspaceId, { sendBackTokens: false, statusDanger: "#9d433b" });

    const primary = await screen.findByLabelText("claude provider readiness");
    const laterFailure = screen.getByLabelText("codex provider readiness");
    // Lemon stays with the one primary action. A send-back on a host without
    // the send-back fill is a neutral row with the failure color in the text.
    expect(primary.getAttribute("data-background-color")).toBe(PANEL);
    expect(screen.getByText("claude · Needs attention").getAttribute("data-color")).toBe("#9d433b");
    expect(document.querySelectorAll(`[data-background-color="${ACCENT}"]`)).toHaveLength(0);
    expect(laterFailure.getAttribute("data-background-color")).toBe("#fff");
    expect(screen.getByText("codex · Needs attention").getAttribute("data-color")).toBe("#9d433b");
  });

  test("keeps the inline start confirmation as the only active accent action", async () => {
    const workspaceId = "wks_single_confirmation_accent";
    const intake = reviewedIntake(workspaceId, { makerCount: 2 });
    restoreOpenReview(intake);
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));

    renderPanel(workspaceId);

    const proposalStart = await screen.findByRole("button", { name: "Start the proposed team" });
    // The proposal owns the one filled accent while it is open.
    await waitFor(() => expect(visibleAccentButtonLabels()).toEqual(["Start the proposed team"]));
    await act(async () => {
      fireEvent.click(proposalStart);
    });

    expect(await screen.findByText("3 stations")).not.toBeNull();
    const startActions = screen.getAllByRole("button", { name: "Start Factory" });
    expect(startActions).toHaveLength(2);
    expect(startActions.map((action) => (action as HTMLButtonElement).disabled)).toEqual([
      true,
      false,
    ]);
    expect(visibleAccentButtonLabels()).toEqual(["Start Factory"]);
    expect(rpc.approve).not.toHaveBeenCalled();
  });

  test("keeps a reviewed unsupported parallel strategy blocked", async () => {
    const workspaceId = "wks_f07_parallel";
    const review = {
      sourceRevision: 2,
      briefText: "Build a reading queue with an accessible offline workflow.",
      briefDigest: digest,
      recommendation: {
        schemaVersion: 1 as const,
        status: "ready" as const,
        openQuestions: [],
        rationale: "Three isolated modules need coordinated integration.",
        makers: [{ id: "maker", name: "Maker", responsibility: "Build the queue." }],
        checkers: [{ id: "checker", name: "Checker", responsibility: "Check the queue." }],
        executionStrategy: {
          kind: "parallel_modules" as const,
          requestedWriterConcurrency: 3 as const,
        },
      },
      recommendationDigest: "b".repeat(64),
      template: APP_MAKER_CHECKER_TEMPLATE,
      templateDigest: `sha256:${"c".repeat(64)}`,
      templateSource: { kind: "recommended" as const },
    };
    const intake: FactoryIntakeStateV2 = {
      ...planningIntake(workspaceId),
      status: "reviewed",
      revision: 2,
      review,
    };
    factoryIntakeReviewDraftSession.write("intake-panel-qa", intake.cwd, {
      review: intake,
      reviewOpen: true,
      approvedGoal: "",
    });
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: false }));

    renderPanel(workspaceId);

    const start = await screen.findByRole("button", { name: "Start Factory" });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toBe(
      "Parallel modules need a newer Factory runtime.",
    );
    expect(screen.getByText("3 builders in parallel recommended")).not.toBeNull();
    expect(
      screen.getByText(
        "Simple app · Architecture → Architecture check → 3 module Makers → Integration → 1 reviewed Checker",
      ),
    ).not.toBeNull();
    expect(screen.getByText("Maker · Maker")).not.toBeNull();
    expect(screen.getByText("Checker · Checker")).not.toBeNull();
    expect(screen.queryByText("1 sequential worker recommended")).toBeNull();
    expect(screen.queryByText("Accepted handoff from the previous Maker")).toBeNull();
    expect(screen.queryByText("After the Makers complete")).toBeNull();
    expect(screen.getByLabelText("Model effort")).not.toBeNull();
    expect(screen.getByTestId("factory-model-effort-default")).not.toBeNull();
  });

  test("sends the selected model effort when starting a reviewed Factory", async () => {
    const workspaceId = "wks_f07_effort";
    const review = {
      sourceRevision: 2,
      briefText: "Build a reading queue.",
      briefDigest: digest,
      recommendation: {
        schemaVersion: 1 as const,
        status: "ready" as const,
        openQuestions: [],
        rationale: "A focused build and review.",
        makers: [{ id: "maker", name: "Maker", responsibility: "Build the queue." }],
        checkers: [{ id: "checker", name: "Checker", responsibility: "Check the queue." }],
        executionStrategy: { kind: "serial" as const, requestedWriterConcurrency: 1 as const },
      },
      recommendationDigest: "b".repeat(64),
      template: APP_MAKER_CHECKER_TEMPLATE,
      templateDigest: `sha256:${"c".repeat(64)}`,
      templateSource: { kind: "recommended" as const },
    };
    const intake: FactoryIntakeStateV2 = {
      ...planningIntake(workspaceId),
      status: "reviewed",
      revision: 2,
      review,
    };
    factoryIntakeReviewDraftSession.write("intake-panel-qa", intake.cwd, {
      review: intake,
      reviewOpen: true,
      approvedGoal: "",
    });
    rpc.get.mockResolvedValue(intakeResult(intake, { supported: true }));
    rpc.approve.mockResolvedValue({
      ok: true,
      code: null,
      message: null,
      workspaceId,
      cwd: intake.cwd,
      name: intake.name,
      snapshot: null,
    });

    const firstMount = renderPanel(workspaceId);
    fireEvent.click(await screen.findByTestId("factory-model-effort-high"));
    firstMount.unmount();

    renderPanel(workspaceId);
    expect(await screen.findByTestId("factory-model-effort-high")).not.toBeNull();
    // Start appears once readiness answers, which can come after the effort choice.
    fireEvent.click(await screen.findByRole("button", { name: "Start Factory" }));

    expect(rpc.approve).toHaveBeenCalledWith(expect.objectContaining({ modelEffort: "high" }));
  });

  test("keeps Start disabled and offers Review brief when the saved review is stale", async () => {
    const workspaceId = "wks_stale_review";
    const review = {
      sourceRevision: 2,
      briefText: "Build a reading queue.",
      briefDigest: digest,
      recommendation: {
        schemaVersion: 1 as const,
        status: "ready" as const,
        openQuestions: [],
        rationale: "One Maker and one Checker fit this brief.",
        makers: [{ id: "maker", name: "Maker", responsibility: "Build the queue." }],
        checkers: [{ id: "checker", name: "Checker", responsibility: "Check the queue." }],
      },
      recommendationDigest: "b".repeat(64),
      template: APP_MAKER_CHECKER_TEMPLATE,
      templateDigest: `sha256:${"c".repeat(64)}`,
      templateSource: { kind: "recommended" as const },
    };
    const saved: FactoryIntakeStateV2 = {
      ...planningIntake(workspaceId),
      status: "reviewed",
      revision: 2,
      review,
    };
    const current: FactoryIntakeStateV2 = {
      ...saved,
      status: "planning",
      revision: 3,
      review: null,
    };
    factoryIntakeReviewDraftSession.write("intake-panel-qa", saved.cwd, {
      review: saved,
      reviewOpen: true,
      approvedGoal: "",
    });
    rpc.get.mockResolvedValue(intakeResult(current));
    const refreshed: FactoryIntakeStateV2 = {
      ...current,
      status: "reviewed",
      revision: 4,
      review: { ...review, sourceRevision: 4 },
    };
    rpc.review.mockResolvedValue(intakeResult(refreshed));

    renderPanel(workspaceId);

    const start = await screen.findByRole("button", { name: /Start Factory/ });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    expect(start.getAttribute("aria-label")).toBe(
      "Start Factory. Review the latest brief before starting",
    );
    expect(screen.getByText("Review the latest brief before starting")).not.toBeNull();
    await act(async () => {
      fireEvent.click(start);
      fireEvent.click(screen.getByRole("button", { name: "Review brief" }));
    });
    expect(rpc.approve).not.toHaveBeenCalled();
    expect(rpc.review).toHaveBeenCalledTimes(1);
    const enabled = await screen.findByRole("button", { name: "Start Factory" });
    expect((enabled as HTMLButtonElement).disabled).toBe(false);
  });

  test("keeps the brief when Review start fails and retries the same approval", async () => {
    const workspaceId = "wks_start_failure";
    const review = {
      sourceRevision: 2,
      briefText: "Build a reading queue.",
      briefDigest: digest,
      recommendation: {
        schemaVersion: 1 as const,
        status: "ready" as const,
        openQuestions: [],
        rationale: "One Maker and one Checker fit this brief.",
        makers: [{ id: "maker", name: "Maker", responsibility: "Build the queue." }],
        checkers: [{ id: "checker", name: "Checker", responsibility: "Check the queue." }],
      },
      recommendationDigest: "b".repeat(64),
      template: APP_MAKER_CHECKER_TEMPLATE,
      templateDigest: `sha256:${"c".repeat(64)}`,
      templateSource: { kind: "recommended" as const },
    };
    const intake: FactoryIntakeStateV2 = {
      ...planningIntake(workspaceId),
      status: "reviewed",
      revision: 2,
      review,
    };
    factoryIntakeReviewDraftSession.write("intake-panel-qa", intake.cwd, {
      review: intake,
      reviewOpen: true,
      approvedGoal: "",
    });
    rpc.get.mockResolvedValue(intakeResult(intake));
    rpc.approve.mockResolvedValue({
      ok: false,
      code: "provider_unavailable",
      message: "The required Codex model is unavailable.",
      workspaceId: null,
      cwd: null,
      name: null,
      snapshot: null,
    });

    renderPanel(workspaceId);

    const start = await screen.findByRole("button", { name: "Start Factory" });
    await act(async () => {
      fireEvent.click(start);
    });
    expect(await screen.findByText("Your brief and workflow are saved.")).not.toBeNull();
    expect(screen.getByText("Factory could not start")).not.toBeNull();
    expect(screen.getByText("The required Codex model is unavailable.")).not.toBeNull();
    expect(rpc.openWorkspace).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start Factory" }));
    });
    expect(rpc.approve).toHaveBeenCalledTimes(2);
    expect(rpc.approve.mock.calls[0]?.[0]).toMatchObject({
      briefDigest: digest,
      expectedRevision: 2,
    });
    expect(rpc.approve.mock.calls[1]?.[0]).toMatchObject({
      briefDigest: digest,
      expectedRevision: 2,
    });
  });
});
