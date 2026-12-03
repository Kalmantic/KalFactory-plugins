// @vitest-environment jsdom
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "../../../Software-Factory-Core/node_modules/@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { PluginTheme } from "@openkals/plugin";
import {
  FactoryProposalOverlay,
  type ProposalPoolEntry,
  type ProposalStandardsLink,
} from "./proposal.client";
import type { ProposalView } from "./proposal-view.shared";

vi.mock("react-native", () => {
  const flattenStyle = (style: unknown): Record<string, unknown> => {
    if (!style) return {};
    if (Array.isArray(style))
      return style.reduce<Record<string, unknown>>(
        (flattened, entry) => Object.assign(flattened, flattenStyle(entry)),
        {},
      );
    return typeof style === "object" ? (style as Record<string, unknown>) : {};
  };
  return {
    Modal: (props: {
      children?: React.ReactNode;
      visible?: boolean;
      onRequestClose?: () => void;
    }) =>
      props.visible === false
        ? null
        : React.createElement(
            "div",
            {
              "data-testid": "modal",
              role: "dialog",
              onKeyDown: (event: React.KeyboardEvent) => {
                if (event.key === "Escape") props.onRequestClose?.();
              },
            },
            props.children,
          ),
    Pressable: (props: {
      accessibilityLabel?: string;
      accessibilityRole?: string;
      accessibilityState?: { checked?: boolean; expanded?: boolean };
      children?: React.ReactNode;
      disabled?: boolean;
      onPress?: () => void;
      style?: unknown;
      testID?: string;
    }) => {
      const style = flattenStyle(props.style);
      return React.createElement(
        "button",
        {
          "aria-label": props.accessibilityLabel,
          "data-checked": props.accessibilityState?.checked,
          "data-expanded": props.accessibilityState?.expanded,
          "data-style": JSON.stringify(style),
          "data-testid": props.testID,
          disabled: props.disabled,
          onClick: props.onPress,
          role: props.accessibilityRole,
        },
        props.children,
      );
    },
    ScrollView: (props: { children?: React.ReactNode }) =>
      React.createElement("div", null, props.children),
    Text: (props: {
      accessibilityRole?: string;
      children?: React.ReactNode;
      numberOfLines?: number;
      style?: unknown;
      testID?: string;
    }) =>
      React.createElement(
        "span",
        {
          "data-style": JSON.stringify(flattenStyle(props.style)),
          "data-testid": props.testID,
          role: props.accessibilityRole,
        },
        props.children,
      ),
    TextInput: (props: {
      accessibilityLabel?: string;
      editable?: boolean;
      multiline?: boolean;
      onChangeText?: (value: string) => void;
      style?: unknown;
      value?: string;
    }) =>
      React.createElement("input", {
        "aria-label": props.accessibilityLabel,
        onChange: (event: { target: { value: string } }) =>
          props.onChangeText?.(event.target.value),
        value: props.value,
      }),
    View: (props: { children?: React.ReactNode; style?: unknown; testID?: string }) =>
      React.createElement(
        "div",
        {
          "data-style": JSON.stringify(flattenStyle(props.style)),
          "data-testid": props.testID,
        },
        props.children,
      ),
  };
});

const theme = {
  colors: {
    accent: "#f5c518",
    accentForeground: "#14120d",
    border: "#dee3d5",
    foreground: "#14120d",
    foregroundMuted: "#666a5c",
    statusDanger: "#c2410c",
    surface0: "#fafdf7",
    surface1: "#f1f4eb",
  },
} as PluginTheme;

const view: ProposalView = {
  goal: "Ship the checkout change end to end.",
  teamShape: "1 maker and 1 checker",
  independence: "Maker and Checker run on different provider classes.",
  authority: "Kai writes · Noor verifies",
  stations: [
    {
      id: "maker",
      role: "maker",
      name: "Kai",
      responsibility: "Build the integrated path.",
      authority: "write",
      authorityLabel: "writes",
      binding: "claude/opus",
      layers: [
        { origin: "pack_lens", text: "Pack lens text." },
        { origin: "role_library", text: "Role library text." },
        { origin: "goal_responsibility", text: "Goal responsibility text." },
      ],
      merged: "Goal responsibility text.",
    },
    {
      id: "checker",
      role: "checker",
      name: "Noor",
      responsibility: "Verify the integrated path.",
      authority: "verify",
      authorityLabel: "verifies",
      binding: null,
      layers: [{ origin: "pack_lens", text: "Checker lens text." }],
      merged: "Checker lens text.",
    },
  ],
};

const pool: ProposalPoolEntry[] = [
  {
    provider: "claude/opus",
    independenceClass: "anthropic-claude",
    isDefault: true,
    signedOut: false,
  },
  {
    provider: "codex/gpt-6-astra",
    independenceClass: "openai-codex",
    isDefault: false,
    signedOut: true,
  },
  {
    provider: "codex/gpt-6.1-sol",
    independenceClass: "openai-codex",
    isDefault: false,
    signedOut: false,
  },
];

function renderOverlay(
  overrides: Partial<React.ComponentProps<typeof FactoryProposalOverlay>> = {},
) {
  const props = {
    visible: true,
    theme,
    compact: false,
    view,
    pool,
    signedOutProviders: ["codex"],
    standards: [] as ProposalStandardsLink[],
    busy: false,
    blocked: null,
    error: null,
    onBack: vi.fn(),
    onStart: vi.fn(),
    onSkip: vi.fn(),
    onEditDraft: vi.fn(),
    onSaveTeam: vi.fn(),
    savedTeamName: null,
    pendingStart: null,
    onConfirmStart: vi.fn(),
    onDismissStart: vi.fn(),
    ...overrides,
  };
  render(<FactoryProposalOverlay {...props} />);
  return props;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Factory proposal overlay", () => {
  test("the sheet is 90% of the window in both directions", () => {
    renderOverlay();
    const sheet = screen.getByTestId("factory-proposal-overlay");
    const style = JSON.parse(sheet.getAttribute("data-style") ?? "{}");
    expect(style.width).toBe("90%");
    expect(style.height).toBe("90%");
  });

  test("it shows the team, and its layer stack with the winning layer on request", () => {
    renderOverlay();
    expect(screen.getByTestId("factory-proposal-station-maker")).not.toBeNull();
    expect(screen.getByText("Build the integrated path.")).not.toBeNull();
    expect(screen.queryByTestId("factory-proposal-layers-maker")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show the charge stack for Kai" }));
    const layers = screen.getByTestId("factory-proposal-layers-maker");
    expect(layers.textContent).toContain("pack lens");
    expect(layers.textContent).toContain("role library");
    expect(layers.textContent).toContain("this goal");
    expect(layers.textContent).toContain("this goal wins.");
  });

  test("the provider pool is collapsed until it is opened, and names signed-out providers", () => {
    renderOverlay();
    expect(screen.queryByText("anthropic-claude")).toBeNull();
    expect(screen.getByText(/Signed out: codex/)).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show provider pool" }));
    expect(screen.getByText("anthropic-claude")).not.toBeNull();
    expect(screen.getByText("signed out")).not.toBeNull();
  });

  test("the standards this run follows are listed with their paths", () => {
    renderOverlay({
      standards: [
        { kind: "designSystem", path: "docs/design-system.md" },
        { kind: "brand", path: "docs/brand.md" },
      ],
    });
    const standards = screen.getByTestId("factory-proposal-standards");
    expect(standards.textContent).toContain("Design system");
    expect(standards.textContent).toContain("docs/design-system.md");
    expect(standards.textContent).toContain("Brand");
  });

  test.each([false, true])("Back returns to planning while start is blocked: %s", (blocked) => {
    const props = renderOverlay({ blocked: blocked ? "Sign in before starting" : null });
    fireEvent.click(screen.getByTestId("factory-proposal-back"));
    expect(props.onBack).toHaveBeenCalledTimes(1);
    expect(props.onStart).not.toHaveBeenCalled();
    expect(props.onSkip).not.toHaveBeenCalled();
  });

  test("native modal Back returns to planning and never approves the team", () => {
    const props = renderOverlay();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(props.onBack).toHaveBeenCalledTimes(1);
    expect(props.onStart).not.toHaveBeenCalled();
    expect(props.onSkip).not.toHaveBeenCalled();
  });

  test("Start and Skip reach their own handlers", () => {
    const props = renderOverlay();
    fireEvent.click(screen.getByTestId("factory-proposal-start"));
    expect(props.onStart).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("factory-proposal-skip"));
    expect(props.onSkip).toHaveBeenCalledTimes(1);
  });

  test("a blocked start resolves to a neutral action", () => {
    renderOverlay({ blocked: "To start, sign in to claude." });
    expect(screen.getByTestId("factory-proposal-blocked").textContent).toBe(
      "To start, sign in to claude.",
    );
    const start = screen.getByTestId("factory-proposal-start") as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(start.getAttribute("data-style")).not.toContain("#f5c518");
  });

  test("a model picked in the editor survives the proposal refreshing", () => {
    const onEditDraft = vi.fn();
    const base = {
      visible: true,
      theme,
      compact: false,
      pool,
      signedOutProviders: ["codex"],
      standards: [] as ProposalStandardsLink[],
      busy: false,
      blocked: null,
      error: null,
      onBack: vi.fn(),
      onStart: vi.fn(),
      onSkip: vi.fn(),
      onEditDraft,
      onSaveTeam: vi.fn(),
      savedTeamName: null,
      pendingStart: null,
      onConfirmStart: vi.fn(),
      onDismissStart: vi.fn(),
    };
    const { rerender } = render(<FactoryProposalOverlay {...base} view={view} />);
    fireEvent.click(screen.getByTestId("factory-proposal-edit-maker"));
    fireEvent.click(screen.getByTestId("factory-proposal-binding-maker-codex/gpt-6.1-sol"));
    // A poll rebuilds the view with equal data and new objects.
    rerender(<FactoryProposalOverlay {...base} view={structuredClone(view)} />);
    act(() => {
      fireEvent.click(screen.getByTestId("factory-proposal-save-maker"));
    });
    expect(onEditDraft).toHaveBeenCalledWith(
      "maker",
      expect.objectContaining({ binding: "codex/gpt-6.1-sol" }),
    );
  });

  test("the editor sends the name, charge, authority and binding as one edit", () => {
    const props = renderOverlay();
    fireEvent.click(screen.getByTestId("factory-proposal-edit-maker"));
    expect(screen.getByTestId("factory-proposal-editor-maker")).not.toBeNull();
    fireEvent.change(screen.getByLabelText("Station name"), {
      target: { value: "Integration Kai" },
    });
    fireEvent.change(screen.getByLabelText("Station charge"), {
      target: { value: "Build the whole path." },
    });
    fireEvent.click(screen.getByTestId("factory-proposal-authority-maker-verify"));
    fireEvent.click(screen.getByTestId("factory-proposal-binding-maker-codex/gpt-6.1-sol"));
    act(() => {
      fireEvent.click(screen.getByTestId("factory-proposal-save-maker"));
    });
    expect(props.onEditDraft).toHaveBeenCalledWith("maker", {
      name: "Integration Kai",
      charge: "Build the whole path.",
      authority: "verify",
      binding: "codex/gpt-6.1-sol",
    });
  });

  test("the charge stack stays behind the station's own control on a phone too", () => {
    renderOverlay({ compact: true });
    expect(screen.queryByTestId("factory-proposal-layers-maker")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show the charge stack for Kai" }));
    expect(screen.getByTestId("factory-proposal-layers-maker")).not.toBeNull();
  });

  test("the team can be saved as a reusable template", () => {
    const props = renderOverlay();
    fireEvent.click(screen.getByTestId("factory-proposal-save-team"));
    expect(props.onSaveTeam).toHaveBeenCalledTimes(1);
  });

  test("a signed-out provider cannot be bound", () => {
    renderOverlay();
    fireEvent.click(screen.getByTestId("factory-proposal-edit-maker"));
    const signedOut = screen.getByTestId(
      "factory-proposal-binding-maker-codex/gpt-6-astra",
    ) as HTMLButtonElement;
    expect(signedOut.disabled).toBe(true);
  });
});
