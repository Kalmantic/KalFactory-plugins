import type { PluginTheme } from "@openkals/plugin";
import React from "react";
import { describe, expect, test, vi } from "vitest";
import {
  createFloorStyles,
  FloorActionButton,
  PrimaryButton,
  SendBackButton,
} from "./factory-floor-kit.client";
import { NextRunBar } from "./factory-panes.client";
import {
  factoryPanelPrimaryActionTone,
  factorySquadStatusSurface,
} from "./factory-visual-signals.shared";

vi.mock("@openkals/plugin", () => ({ bindFactoryFloorStartComposer: vi.fn() }));
vi.mock("react-native", () => ({
  Pressable: "button",
  Text: "span",
  TextInput: "textarea",
  View: "div",
}));

// Pressables take their style as a function of press and hover; read it at rest unless told.
function pressableStyle(
  element: { props: { style: unknown } },
  state: { pressed?: boolean; hovered?: boolean } = {},
): Record<string, unknown>[] {
  const style = element.props.style;
  const resolved =
    typeof style === "function" ? style({ pressed: false, hovered: false, ...state }) : style;
  return resolved as Record<string, unknown>[];
}

function theme(dark: boolean): PluginTheme {
  return {
    colors: {
      surface0: dark ? "#06202b" : "#f9f8f6",
      surface1: dark ? "#1a303a" : "#f2f0eb",
      foreground: dark ? "#ffffff" : "#303841",
      foregroundMuted: dark ? "#c8c4bc" : "#6b6863",
      border: dark ? "#3b4b53" : "#e6e3dc",
      accent: dark ? "#ffffff" : "#303841",
      accentForeground: dark ? "#06202b" : "#ffffff",
      statusDanger: "#b44638",
      statusSuccess: dark ? "#6cb17b" : "#3e704a",
    },
  };
}

describe.each([false, true])("Factory chrome (dark=%s)", (dark) => {
  test("gives Factory-owned shared fields a neutral visible boundary", () => {
    const colors = theme(dark).colors;
    const field = createFloorStyles(theme(dark), false).field;
    // A field is a shared control: 8px corners and the app's 44px field tier.
    expect(field).toMatchObject({
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 8,
      backgroundColor: colors.surface1,
      minHeight: 44,
    });
    expect(field.backgroundColor).not.toBe(colors.accent);
  });

  test("Agent Squad cards use flexible headers and scoped soft status surfaces", () => {
    for (const compact of [false, true]) {
      const styles = createFloorStyles(theme(dark), compact);
      expect(styles.termCard).toMatchObject({
        backgroundColor: theme(dark).colors.surface1,
        borderWidth: 0,
        borderRadius: 5,
      });
      expect(styles.tab.borderRadius).toBe(5);
      expect(styles.tabActive.backgroundColor).toBe(theme(dark).colors.surface1);
      expect(styles.tabLabelActive.color).toBe(theme(dark).colors.foreground);
      expect(styles.estimateValueProminent.fontSize).toBeGreaterThan(
        styles.estimateValue.fontSize as number,
      );
      expect(styles.termBar).toMatchObject({
        backgroundColor: "transparent",
      });
      expect(styles.termBar.height).toBeUndefined();
      expect(styles.termBarTop).toMatchObject({
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        minWidth: 0,
      });
      expect(styles.termPv).toMatchObject({ minWidth: 0, flexShrink: 1 });
      expect(styles.termStatusBadge).toMatchObject({
        alignSelf: "flex-start",
        minHeight: 24,
        borderWidth: 0,
        backgroundColor: "transparent",
      });
      expect(styles.termStatusBadge.maxWidth).toBeUndefined();
      expect(styles.termStatusBadge.height).toBeUndefined();
      expect(styles.termPin.height).toBeUndefined();
      expect(styles.termFt.flexWrap).toBe("wrap");
    }
  });

  test("keeps the Goal heading compact at wide and compact widths", () => {
    const wide = createFloorStyles(theme(dark), false);
    const compact = createFloorStyles(theme(dark), true);
    expect(wide.goalHeadline).toMatchObject({ fontSize: 22, lineHeight: 28 });
    expect(compact.goalHeadline).toMatchObject({ fontSize: 20, lineHeight: 26 });
    expect(wide.goalHeadline.color).toBe(theme(dark).colors.foreground);
    expect(wide.goalHeadline.fontSize).toBeLessThan(wide.headline.fontSize as number);
  });

  test("blocker controls blend with the station palette without colored button fills", () => {
    const currentTheme = theme(dark);
    for (const tone of ["resume", "stop", "diagnostics"] as const) {
      const button = FloorActionButton({
        theme: currentTheme,
        label: tone,
        tone,
        onPress: vi.fn(),
      });
      // Borderless until the pointer or a press asks for it.
      expect(pressableStyle(button)[0]).toMatchObject({
        backgroundColor: "transparent",
        borderWidth: 0,
        borderRadius: 999,
      });
      expect(pressableStyle(button, { pressed: true })[0]).toMatchObject({
        backgroundColor: currentTheme.colors.surface1,
      });
      expect(button.props.children[1].props.style.color).toBe(
        tone === "stop" ? currentTheme.colors.statusDanger : currentTheme.colors.foreground,
      );
    }
  });

  test("status keeps text and marks while only Agent Squad cards receive a muted wash", () => {
    const styles = createFloorStyles(theme(dark), false);
    const success = theme(dark).colors.statusSuccess;
    const danger = theme(dark).colors.statusDanger;
    const warning = theme(dark).colors.foreground;
    expect(styles.termCard.backgroundColor).toBe(theme(dark).colors.surface1);
    expect(styles.termCardSuccess.backgroundColor).toBe(
      factorySquadStatusSurface(theme(dark), "success"),
    );
    expect(styles.termCardWarning.backgroundColor).toBe(
      factorySquadStatusSurface(theme(dark), "warning"),
    );
    expect(styles.termCardDanger.backgroundColor).toBe(
      factorySquadStatusSurface(theme(dark), "danger"),
    );
    expect(styles.termCardDanger.backgroundColor).not.toBe(danger);
    expect(styles.termCardSuccess.backgroundColor).not.toBe(success);
    expect(styles.cardWorking.backgroundColor).toBeUndefined();
    expect(styles.termStRun.color).toBe(success);
    expect(styles.termStatusDotRun.backgroundColor).toBe(success);
    expect(styles.termStDone.color).toBe(success);
    expect(styles.termStatusDotDone.backgroundColor).toBe(success);
    expect(styles.termStWarning.color).toBe(warning);
    expect(styles.termStatusDotWarning.backgroundColor).toBe(warning);
    expect(styles.termStDanger.color).toBe(danger);
    expect(styles.termStatusDotDanger.backgroundColor).toBe(danger);
    for (const state of ["Run", "Warning", "Danger", "Done"] as const) {
      expect(styles[`termStatusBadge${state}`].backgroundColor).toBeUndefined();
    }
    expect(styles.watchProgressSegment.backgroundColor).toBe(theme(dark).colors.surface1);
    expect(styles.watchProgressDone.backgroundColor).toBe(success);
    expect(styles.watchProgressActive).toMatchObject({ borderWidth: 1, borderColor: success });
    expect(styles.watchProgressActive.backgroundColor).toBeUndefined();
    expect(styles.watchProgressWaiting.backgroundColor).toBe(warning);
    expect(styles.watchProgressFailed.backgroundColor).toBe(danger);
    expect(styles.working.color).toBe(success);
    expect(styles.termCurRun.backgroundColor).toBe(success);
    expect(styles.cardWorking.borderColor).toBeUndefined();
    expect(styles.primary.backgroundColor).toBe(theme(dark).colors.accent);
    expect(styles.primaryLabel.color).toBe(theme(dark).colors.accentForeground);
    // A host without the send-back fill keeps the send-back neutral, with the
    // failure color in the text. Lemon stays with the one primary action.
    expect(styles.sendBack.backgroundColor).toBe(theme(dark).colors.surface1);
    expect(styles.sendBackLabel.color).toBe(theme(dark).colors.statusDanger);
  });

  test("gives workspace-panel emphasis to the host capability owner", () => {
    const currentHostTone = factoryPanelPrimaryActionTone({
      supportsPluginPanelPrimaryAction: true,
    });
    const legacyHostTone = factoryPanelPrimaryActionTone({});
    const currentHostStyles = createFloorStyles(theme(dark), false, currentHostTone);
    const legacyHostStyles = createFloorStyles(theme(dark), false, legacyHostTone);

    expect(currentHostStyles.primary.backgroundColor).toBe(theme(dark).colors.accent);
    expect(currentHostStyles.primaryLabel.color).toBe(theme(dark).colors.accentForeground);
    expect(legacyHostStyles.primary.backgroundColor).toBe(theme(dark).colors.surface1);
    expect(legacyHostStyles.primaryLabel.color).toBe(theme(dark).colors.foreground);
  });

  test("keeps accent as the default for standalone launcher surfaces", () => {
    const styles = createFloorStyles(theme(dark), false);

    expect(styles.primary.backgroundColor).toBe(theme(dark).colors.accent);
    expect(styles.primaryLabel.color).toBe(theme(dark).colors.accentForeground);
  });

  test("renders disabled primary and send-back actions with neutral Panel treatment", () => {
    const styles = createFloorStyles(theme(dark), false);
    const primary = PrimaryButton({
      styles,
      label: "Start Factory",
      disabled: true,
      onPress: vi.fn(),
    });
    const sendBack = SendBackButton({
      styles,
      label: "Move run to recovery storage",
      disabled: true,
      onPress: vi.fn(),
    });

    expect(pressableStyle(primary)).toEqual([styles.secondary, styles.disabled]);
    expect(primary.props.children.props.style).toBe(styles.secondaryLabel);
    expect(sendBack.props.style).toEqual([styles.secondary, styles.disabled]);
    expect(sendBack.props.children.props.style).toBe(styles.secondaryLabel);
  });

  test("keeps ordinary error chrome unfilled", () => {
    const styles = createFloorStyles(theme(dark), false);

    // No Lemon fill on ordinary error chrome. The send-back keeps the failure
    // color in the text.
    expect(styles.sendBack.backgroundColor).toBe(theme(dark).colors.surface1);
    expect(styles.sendBackLabel.color).toBe(theme(dark).colors.statusDanger);
    expect(styles.danger).toEqual({ color: theme(dark).colors.statusDanger });
  });

  test("does not spend Tangerine fill on repeatable Wiki gap indicators", () => {
    const styles = createFloorStyles(theme(dark), false);
    const repeatedGapFills = ["requirements", "verification"].filter(
      () => styles.wikiStatusDotGap.backgroundColor === theme(dark).colors.statusDanger,
    );

    expect(repeatedGapFills).toEqual([]);
  });

  test("instruction sections keep spacing without a fill or card border", () => {
    const styles = createFloorStyles(theme(dark), false);
    expect(styles.listRow.backgroundColor).toBeUndefined();
    expect(styles.listRow.borderWidth).toBeUndefined();
    expect(styles.listRow.padding).toBe(16);
    expect(styles.listRow.gap).toBe(8);
  });

  test("Verification tables and Wiki blocks use spacing rather than borders", () => {
    const styles = createFloorStyles(theme(dark), false);
    expect(styles.table.borderWidth ?? 0).toBe(0);
    expect(styles.tableRow.borderTopWidth ?? 0).toBe(0);
    expect(styles.wikiDocumentCard.borderTopWidth ?? 0).toBe(0);
    expect(styles.wikiNavOn.borderLeftColor).toBe(theme(dark).colors.foreground);
    expect(styles.wikiNavOn.borderLeftWidth).toBe(2);
    expect(styles.tableRow.padding).toBeGreaterThan(0);
    expect(styles.wikiDocumentCard.paddingTop).toBeGreaterThan(0);
  });
});

test("completed-run actions wrap together when high text makes the row wider than compact Floor", () => {
  const styles = createFloorStyles(theme(false), true);
  const bar = NextRunBar({
    styles,
    busy: false,
    continueImproving: true,
    title: "This Factory is done. Start a new run?",
    body: "This checkpoint stays.",
    onStartNewRun: vi.fn(),
    onContinueImproving: vi.fn(),
  });
  const row = React.Children.toArray(bar.props.children)[2] as React.ReactElement<{
    style: unknown;
    children: React.ReactNode;
  }>;
  const actions = React.Children.toArray(row.props.children) as React.ReactElement<{
    label: string;
  }>[];

  expect(row.props.style).toEqual([styles.row, { flexWrap: "wrap" }]);
  expect(actions.map((action) => action.props.label)).toEqual([
    "Start a new run",
    "Continue improving",
  ]);
});

describe("Factory typography roles", () => {
  test("keeps old-host defaults and applies current-host UI, data, and scale roles", () => {
    const legacy = createFloorStyles(theme(false), false);
    const current = createFloorStyles(
      {
        ...theme(false),
        typography: {
          uiFamily: "Instrument Sans",
          dataFamily: "IBM Plex Mono",
          displayFamily: "Young Serif",
          baseSize: 21,
        },
      },
      false,
    );

    expect(legacy.body.fontFamily).toBeUndefined();
    expect(legacy.kicker.fontFamily).toBeUndefined();
    expect(legacy.kicker.fontSize).toBe(11);
    expect(current.body.fontFamily).toBe("Instrument Sans");
    expect(current.headline.fontFamily).toBe("Instrument Sans");
    expect(current.kicker.fontFamily).toBe("Instrument Sans");
    expect(current.lab.fontFamily).toBe("Instrument Sans");
    expect(current.statLabel.fontFamily).toBe("Instrument Sans");
    expect(current.tableHeadLabel.fontFamily).toBe("Instrument Sans");
    expect(current.msgWho.fontFamily).toBe("Instrument Sans");
    expect(current.termPv.fontFamily).toBe("IBM Plex Mono");
    expect(current.termName.fontFamily).toBe("Instrument Sans");
    expect(current.kicker.fontSize).toBe(16.5);
    expect(current.headline.fontSize).toBe(42);
  });

  test("scales Floor action copy and dismiss controls with UI type on current hosts", () => {
    const currentTheme: PluginTheme = {
      ...theme(false),
      typography: {
        uiFamily: "Instrument Sans",
        dataFamily: "IBM Plex Mono",
        displayFamily: "Young Serif",
        baseSize: 21,
      },
    };
    const currentAction = FloorActionButton({
      theme: currentTheme,
      label: "Pause Factory",
      tone: "pause",
      onPress: vi.fn(),
    });
    const legacyAction = FloorActionButton({
      theme: theme(false),
      label: "Pause Factory",
      tone: "pause",
      onPress: vi.fn(),
    });
    const [currentGlyph, currentLabel] = currentAction.props.children;
    const [legacyGlyph, legacyLabel] = legacyAction.props.children;
    expect(pressableStyle(currentAction)[0].borderRadius).toBe(999);

    expect(currentGlyph.props.style).toMatchObject({
      fontFamily: "Instrument Sans",
      fontSize: 18,
    });
    expect(currentLabel.props.style).toMatchObject({
      fontFamily: "Instrument Sans",
      fontSize: 18,
    });
    expect(legacyGlyph.props.style.fontFamily).toBeUndefined();
    expect(legacyGlyph.props.style.fontSize).toBe(12);
    expect(legacyLabel.props.style.fontFamily).toBeUndefined();
    expect(legacyLabel.props.style.fontSize).toBe(12);
  });
});

describe("Factory compact layout", () => {
  test("wraps the Floor action rail instead of clipping controls off screen", () => {
    const wide = createFloorStyles(theme(false), false);
    const compact = createFloorStyles(theme(false), true);

    expect(wide.toolbar).toMatchObject({
      justifyContent: "space-between",
      flexWrap: "nowrap",
    });
    expect(compact.toolbar).toMatchObject({
      justifyContent: "flex-start",
      flexWrap: "wrap",
    });
  });
});
