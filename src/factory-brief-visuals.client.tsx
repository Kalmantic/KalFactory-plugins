import type { PluginTheme } from "@openkals/plugin";
import { Text, View, type TextStyle, type ViewStyle } from "react-native";
import { factoryStatusColor } from "./factory-visual-signals.shared";
import type {
  BriefDeliverableState,
  BriefDoneState,
  BriefStepState,
} from "./projections/factory-brief-reading.shared";

export type BriefIconName = "built" | "people" | "actors" | "plan" | "done" | "links";

const hidden = {
  accessible: false,
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants",
} as const;

/** Section marks drawn from plain Views: plugin client modules cannot import an icon set. */
export function BriefIcon({ name, color }: { name: BriefIconName; color: string }) {
  const line = { position: "absolute", backgroundColor: color } as const;
  const outline = { position: "absolute", borderWidth: 1.5, borderColor: color } as const;
  return (
    <View {...hidden} style={{ width: 16, height: 16 }}>
      {name === "built" ? (
        <>
          <View style={[outline, { left: 1, top: 1, width: 14, height: 14, borderRadius: 3 }]} />
          <View style={[line, { left: 5, top: 5, width: 6, height: 6, borderRadius: 1 }]} />
        </>
      ) : null}
      {name === "people" ? (
        <>
          <View style={[outline, { left: 5, top: 1, width: 6, height: 6, borderRadius: 3 }]} />
          <View
            style={[
              outline,
              {
                left: 2,
                top: 9,
                width: 12,
                height: 6,
                borderTopLeftRadius: 6,
                borderTopRightRadius: 6,
                borderBottomWidth: 0,
              },
            ]}
          />
        </>
      ) : null}
      {name === "actors" ? (
        <>
          <View style={[outline, { left: 1, top: 2, width: 14, height: 12, borderRadius: 2 }]} />
          <View style={[line, { left: 1, top: 6, width: 14, height: 1.5 }]} />
          <View style={[line, { left: 6, top: 2, width: 1.5, height: 12 }]} />
        </>
      ) : null}
      {name === "plan" ? (
        <>
          <View style={[line, { left: 1, top: 3, width: 8, height: 2, borderRadius: 1 }]} />
          <View style={[line, { left: 4, top: 7, width: 8, height: 2, borderRadius: 1 }]} />
          <View style={[line, { left: 7, top: 11, width: 8, height: 2, borderRadius: 1 }]} />
        </>
      ) : null}
      {name === "done" ? (
        <>
          <View style={[outline, { left: 1, top: 1, width: 14, height: 14, borderRadius: 7 }]} />
          <Tick color={color} left={6} top={3.5} />
        </>
      ) : null}
      {name === "links" ? (
        <>
          <View
            style={[
              outline,
              {
                left: 0,
                top: 7,
                width: 10,
                height: 6,
                borderRadius: 3,
                transform: [{ rotate: "-45deg" }],
              },
            ]}
          />
          <View
            style={[
              outline,
              {
                left: 6,
                top: 3,
                width: 10,
                height: 6,
                borderRadius: 3,
                transform: [{ rotate: "-45deg" }],
              },
            ]}
          />
        </>
      ) : null}
    </View>
  );
}

function Tick({ color, left, top }: { color: string; left: number; top: number }) {
  return (
    <View
      style={{
        position: "absolute",
        left,
        top,
        width: 4,
        height: 7,
        borderRightWidth: 1.5,
        borderBottomWidth: 1.5,
        borderColor: color,
        transform: [{ rotate: "45deg" }],
      }}
    />
  );
}

/** A station's state as a mark that still reads in grayscale: filled, ringed or hollow. */
export function BriefStepDot({ theme, state }: { theme: PluginTheme; state: BriefStepState }) {
  const success = factoryStatusColor(theme, "success");
  const mark: Record<BriefStepState, ViewStyle> = {
    done: { backgroundColor: success, borderColor: success },
    working: { borderColor: success },
    waiting: {
      backgroundColor: factoryStatusColor(theme, "warning"),
      borderColor: factoryStatusColor(theme, "warning"),
    },
    failed: {
      backgroundColor: factoryStatusColor(theme, "danger"),
      borderColor: factoryStatusColor(theme, "danger"),
    },
    queued: { borderColor: theme.colors.foregroundMuted, opacity: 0.5 },
  };
  return (
    <View
      {...hidden}
      style={[{ width: 10, height: 10, borderRadius: 5, borderWidth: 2 }, mark[state]]}
    />
  );
}

/** An acceptance outcome's state: a filled tick, a ring that asks for a person, or an empty ring. */
export function BriefCheckMark({ theme, state }: { theme: PluginTheme; state: BriefDoneState }) {
  const success = factoryStatusColor(theme, "success");
  const warning = factoryStatusColor(theme, "warning");
  const base: ViewStyle = {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  };
  if (state === "verified") {
    return (
      <View {...hidden} style={[base, { backgroundColor: success, borderColor: success }]}>
        <Tick color={theme.colors.surface0} left={5.5} top={2} />
      </View>
    );
  }
  if (state === "human") {
    return (
      <View {...hidden} style={[base, { borderColor: warning }]}>
        <View style={{ width: 2, height: 6, borderRadius: 1, backgroundColor: warning }} />
        <View
          style={{ width: 2, height: 2, borderRadius: 1, backgroundColor: warning, marginTop: 1 }}
        />
      </View>
    );
  }
  return (
    <View {...hidden} style={[base, { borderColor: theme.colors.foregroundMuted, opacity: 0.5 }]} />
  );
}

/**
 * A deliverable's state: a filled tick when verified, a ring with a center dot while it is
 * worked on, an empty ring before it starts, and a small dot when nothing says where it stands.
 */
export function BriefDeliverableMark({
  theme,
  state,
}: {
  theme: PluginTheme;
  state: BriefDeliverableState | null;
}) {
  const success = factoryStatusColor(theme, "success");
  if (state === "verified") return <BriefCheckMark theme={theme} state="verified" />;
  if (state === "working") {
    return (
      <View
        {...hidden}
        style={{
          width: 18,
          height: 18,
          borderRadius: 9,
          borderWidth: 1.5,
          borderColor: success,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: success }} />
      </View>
    );
  }
  if (state === "open") return <BriefCheckMark theme={theme} state="open" />;
  return (
    <View
      {...hidden}
      style={{ width: 18, height: 18, alignItems: "center", justifyContent: "center" }}
    >
      <View
        style={{
          width: 6,
          height: 6,
          borderRadius: 3,
          backgroundColor: theme.colors.foregroundMuted,
          opacity: 0.5,
        }}
      />
    </View>
  );
}

/**
 * A two-half ring: each half clips a rotating half disc, so it needs no SVG.
 * The center is filled with the page ground to leave only the band.
 */
export function BriefRing({
  theme,
  ratio,
  label,
  labelStyle,
  accessibilityLabel,
  size = 64,
  stroke = 7,
}: {
  theme: PluginTheme;
  ratio: number;
  label: string;
  labelStyle: TextStyle | TextStyle[];
  accessibilityLabel: string;
  size?: number;
  stroke?: number;
}) {
  const part = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
  const half = size / 2;
  const fill = factoryStatusColor(theme, "success");
  const disc = { position: "absolute", top: 0, width: size, height: size } as const;
  const side = { position: "absolute", top: 0, width: half, height: size } as const;
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(part * 100) }}
      style={{
        width: size,
        height: size,
        borderRadius: half,
        overflow: "hidden",
        backgroundColor: theme.colors.surface1,
      }}
    >
      <View style={[side, { left: half, overflow: "hidden" }]}>
        <View
          style={[
            disc,
            { left: -half, transform: [{ rotate: `${Math.min(part, 0.5) * 360}deg` }] },
          ]}
        >
          <View style={[side, { left: 0, backgroundColor: fill }]} />
        </View>
      </View>
      <View style={[side, { left: 0, overflow: "hidden" }]}>
        <View
          style={[
            disc,
            { left: 0, transform: [{ rotate: `${Math.max(part - 0.5, 0) * 360}deg` }] },
          ]}
        >
          <View style={[side, { left: half, backgroundColor: fill }]} />
        </View>
      </View>
      <View
        style={{
          position: "absolute",
          left: stroke,
          top: stroke,
          width: size - stroke * 2,
          height: size - stroke * 2,
          borderRadius: half,
          backgroundColor: theme.colors.surface0,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Text style={labelStyle}>{label}</Text>
      </View>
    </View>
  );
}
