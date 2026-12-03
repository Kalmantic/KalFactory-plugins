/**
 * The Floor: a stack for time and a ribbon for status and plan, drawn as the
 * prototype draws them (design/agent-squad-stack in the host repo): isometric
 * slabs, a winding path through stacked tiles, who is on each step beside it.
 *
 * Geometry, colors and timing are the prototype's numbers. Each slab and tile
 * is its own small SVG inside an Animated.View, so it can drop in, glow, lift
 * on hover and be pressed. Labels are type, never boxes, and never overlap:
 * every step owns a column and every line truncates inside it.
 *
 * react-native-svg comes from the host; without it (an older host) or when
 * drawing fails, a plain list of stations shows instead.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Pressable,
  ScrollView,
  Text,
  View,
  type PressableStateCallbackType,
} from "react-native";
import type { PluginTheme } from "@openkals/plugin";
import { useReducedMotionPreference } from "./factory-activity.client";
import { floorSvg, type SvgModule } from "./floor-svg.client";
import { PlanMeter } from "./factory-station-progress.client";
import { stationProgressLine } from "./projections/station-plan.shared";
import type {
  FloorModel,
  FloorStation,
  FloorStationState,
  FloorStep,
} from "./projections/floor-model.shared";

/* ============================== palette ============================== */

/** [top, left side, right side, ink] */
type Faces = readonly [string, string, string, string];

const STATUS: Record<"done" | "working" | "waiting" | "failed", Faces> = {
  done: ["#5C8FE0", "#4677C8", "#3A63AB", "#FFFFFF"],
  working: ["#5DB37E", "#479A67", "#3A8156", "#FFFFFF"],
  waiting: ["#F59E0B", "#DB8A07", "#B87405", "#14120D"],
  // A stopped step is not an alarm: it waits, amber, like any step that needs you.
  failed: ["#F59E0B", "#DB8A07", "#B87405", "#14120D"],
};

/** Before the run starts, each kind of step has its own color; the first is the brand's Lemon. */
function lanes(lemon: string): readonly Faces[] {
  return [[lemon, "#DDB013", "#C29A0C", "#14120D"], ...LATER_LANES];
}

const LATER_LANES: readonly Faces[] = [
  ["#F59A4B", "#E07F2C", "#C46A1E", "#14120D"],
  ["#E8737F", "#D35A67", "#B84A56", "#FFFFFF"],
  ["#8B74D6", "#7560C0", "#6150A6", "#FFFFFF"],
  ["#5C8FE0", "#4677C8", "#3A63AB", "#FFFFFF"],
  ["#5FA8A4", "#4C918D", "#3E7975", "#FFFFFF"],
  ["#8BC26E", "#73AA57", "#5E9046", "#14120D"],
];

export interface FloorPalette {
  dark: boolean;
  off: Faces;
  floor: string;
  hairline: string;
  fg: string;
  body: string;
  caption: string;
  done: string;
  working: string;
  amber: string;
  amberSoft: string;
  lemon: string;
  ground: string;
  panel: string;
}

function isDark(color: string): boolean {
  const hex = /^#([0-9a-f]{6})$/i.exec(color.trim())?.[1];
  if (!hex) return false;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! < 110;
}

export function floorPalette(theme: PluginTheme): FloorPalette {
  const dark = isDark(theme.colors.surface0);
  const caption = theme.colors.foregroundCaption ?? theme.colors.foregroundMuted;
  return {
    dark,
    off: dark
      ? ["#34301F", "#2A2619", "#221F14", caption]
      : ["#E4E8DC", "#D6DBCB", "#C8CEBB", caption],
    floor: dark ? "rgba(0,0,0,0.35)" : "rgba(20,18,13,0.07)",
    hairline: theme.colors.border,
    fg: theme.colors.foreground,
    body: theme.colors.foregroundMuted,
    caption,
    done: dark ? "#7EA6EC" : "#4677C8",
    working: dark ? "#74C393" : "#479A67",
    amber: "#F59E0B",
    amberSoft: dark ? "rgba(245,158,11,0.16)" : "rgba(245,158,11,0.14)",
    lemon: theme.colors.accent,
    ground: theme.colors.surface0,
    panel: theme.colors.surface2 ?? theme.colors.surface1,
  };
}

/* ============================== timing ============================== */

const ease = () => Easing.bezier(0.32, 0.72, 0, 1);
export const FLOOR_TIMING = {
  bootLine: 700,
  bootOut: 1400,
  bootFade: 350,
  bootSlab: 600,
  bootSlabDelays: [50, 300, 550] as const,
  drop: 550,
  stagger: 110,
  carry: 650,
  glow: 1400,
} as const;

/* ============================== geometry ============================== */

interface Z {
  s: number;
  r: number;
  d: number;
}
/** Half the width of a slab's top face, a rounded square turned 45°. */
const half = (z: Pick<Z, "s" | "r">) => (z.s / 2 - z.r) * Math.SQRT2 + z.r;
const num = (index: number) => String(index + 1).padStart(2, "0");

let clipIds = 0;
function useClipId(): string {
  return useMemo(() => `floorclip${String((clipIds += 1))}`, []);
}

function Face({ svg, z, fill, dy }: { svg: SvgModule; z: Z; fill: string; dy: number }) {
  return (
    <svg.Rect
      x={-z.s / 2}
      y={-z.s / 2}
      width={z.s}
      height={z.s}
      rx={z.r}
      transform={`translate(0 ${String(dy)}) scale(1 0.5) rotate(45)`}
      fill={fill}
    />
  );
}

/** One isometric slab: base, both sides (the left one darker), top face. Origin at the top face's center. */
function SlabShape({ svg, z, c, clipId }: { svg: SvgModule; z: Z; c: Faces; clipId: string }) {
  const A = half(z);
  return (
    <svg.G>
      <Face svg={svg} z={z} fill={c[2]} dy={z.d} />
      <svg.Rect x={-A} y={0} width={2 * A} height={z.d} fill={c[2]} />
      <svg.G clipPath={`url(#${clipId})`}>
        <Face svg={svg} z={z} fill={c[1]} dy={z.d} />
        <svg.Rect x={-A} y={0} width={A} height={z.d} fill={c[1]} />
      </svg.G>
      <Face svg={svg} z={z} fill={c[0]} dy={0} />
    </svg.G>
  );
}

function LeftHalfClip({ svg, id }: { svg: SvgModule; id: string }) {
  return (
    <svg.Defs>
      <svg.ClipPath id={id}>
        <svg.Rect x={-400} y={-400} width={400} height={800} />
      </svg.ClipPath>
    </svg.Defs>
  );
}

/* ============================== motion ============================== */

/** Lands from 24 px above, fading in, 550 ms on the prototype's ease; null = already there. */
function Drop({
  delay,
  style,
  children,
}: {
  delay: number | null;
  style?: object;
  children: React.ReactNode;
}) {
  const progress = useRef(new Animated.Value(delay === null ? 1 : 0)).current;
  const delayRef = useRef(delay);
  useEffect(() => {
    if (delayRef.current === null) return;
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: FLOOR_TIMING.drop,
      delay: delayRef.current,
      easing: ease(),
      useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [progress]);
  return (
    <Animated.View
      pointerEvents="box-none"
      style={[
        style,
        {
          opacity: progress,
          transform: [
            { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [-24, 0] }) },
          ],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

/** Working steps breathe: 1.4 s, 12% to 45%. */
function Breathe({ children, style }: { children: React.ReactNode; style: object }) {
  const reduced = useReducedMotionPreference();
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduced) return;
    const halfTime = FLOOR_TIMING.glow / 2;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: halfTime,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: false,
        }),
        Animated.timing(pulse, {
          toValue: 0,
          duration: halfTime,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: false,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, reduced]);
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        style,
        {
          opacity: reduced
            ? 0.25
            : pulse.interpolate({ inputRange: [0, 1], outputRange: [0.12, 0.45] }),
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

function hovered(state: PressableStateCallbackType): boolean {
  return state.pressed || Boolean((state as { hovered?: boolean }).hovered);
}

/* ============================== data ============================== */

type Phase = "boot" | "assemble" | "live";
const booted = new Set<string>();
// The thickest a step's estimate has been in this session: a finished step keeps its size.
const fullMinutesSeen = new Map<string, number>();

function stepKey(step: FloorStep): string {
  return step.stations.map((station) => station.id).join(",");
}

function stepColors(steps: readonly FloorStep[], live: boolean, palette: FloorPalette): Faces[] {
  const seen: string[] = [];
  return steps.map((step) => {
    if (live) return step.state === "pending" ? palette.off : STATUS[step.state];
    if (!seen.includes(step.title)) seen.push(step.title);
    const faces = lanes(palette.lemon);
    return faces[seen.indexOf(step.title) % faces.length]!;
  });
}

function stationTone(state: FloorStationState, palette: FloorPalette): string {
  if (state === "done") return palette.done;
  if (state === "working") return palette.working;
  if (state === "waiting" || state === "failed") return palette.amber;
  return palette.off[2];
}

const active = (state: FloorStationState) =>
  state === "working" || state === "waiting" || state === "failed";

/* ============================== the Floor ============================== */

export interface FactoryFloorProps {
  theme: PluginTheme;
  compact: boolean;
  model: FloorModel;
  /** Keys the boot and the remembered slab sizes: one Floor per Factory. */
  factoryId: string | null;
  /** The team is still forming: steps land as they arrive. */
  forming: boolean;
  /** Running or finished. Before that, steps wear their kind's color, not their status. */
  live: boolean;
  /** Opens a station's sheet: its controls, plan and agent. */
  onInspect: (source: unknown) => void;
  /**
   * Opens a station's conversation in one click (a tile, a slab, a person's row); a station
   * with no agent yet opens its sheet instead. Titles and tower labels keep the sheet.
   */
  onOpen?: (source: unknown) => void;
}

/** 28 min, 1 h 05 min: a duration read at a glance. */
export function minutesWord(minutes: number): string {
  const whole = Math.max(1, Math.round(minutes));
  if (whole < 60) return `${String(whole)} min`;
  const hours = Math.floor(whole / 60);
  const rest = whole % 60;
  return rest === 0
    ? `${String(hours)} h`
    : `${String(hours)} h ${String(rest).padStart(2, "0")} min`;
}

/** The station a step's tile speaks for: the one that needs you, else working, else the first. */
function leadStation(step: FloorStep): FloorStation | undefined {
  return (
    step.stations.find((station) => station.state === "waiting" || station.state === "failed") ??
    step.stations.find((station) => station.state === "working") ??
    step.stations[0]
  );
}

export function FactoryFloor(props: FactoryFloorProps) {
  const svg = floorSvg;
  return (
    <FloorBoundary key={props.factoryId ?? "none"} fallback={<PlainStationList {...props} />}>
      {svg ? <FloorStage {...props} svg={svg} /> : <PlainStationList {...props} />}
    </FloorBoundary>
  );
}

function useFloorPhase(
  factoryId: string | null,
  forming: boolean,
  stepCount: number,
  finished: boolean,
): Phase | "undecided" {
  // Decided once, when the run's steps are known and the OS has said whether to reduce
  // motion. Deciding on first render would read the hooks' defaults and never boot.
  const [phase, setPhase] = useState<Phase | "undecided">("undecided");
  useEffect(() => {
    if (phase !== "undecided" || stepCount === 0) return;
    // Reopening a run that is still going replays the boot; a finished run just shows.
    if (forming || finished || !factoryId || booted.has(factoryId)) {
      setPhase("live");
      return;
    }
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((reduced) => {
        if (active) setPhase(reduced ? "live" : "boot");
        return reduced;
      })
      .catch(() => {
        if (active) setPhase("live");
      });
    return () => {
      active = false;
    };
  }, [phase, stepCount, forming, finished, factoryId]);
  useEffect(() => {
    if (phase !== "boot" || !factoryId) return;
    booted.add(factoryId);
    const out = setTimeout(() => setPhase("assemble"), FLOOR_TIMING.bootOut);
    return () => clearTimeout(out);
  }, [phase, factoryId]);
  useEffect(() => {
    if (phase !== "assemble") return;
    const live = setTimeout(
      () => setPhase("live"),
      FLOOR_TIMING.drop + stepCount * FLOOR_TIMING.stagger,
    );
    return () => clearTimeout(live);
  }, [phase, stepCount]);
  return phase;
}

interface SharedProps extends FactoryFloorProps {
  svg: SvgModule;
  palette: FloorPalette;
  colors: Faces[];
  full: number[];
  /** Minutes the run actually estimated per step; null where it has none. */
  known: Array<number | null>;
  drop: (index: number) => number | null;
}

function FloorStage(props: FactoryFloorProps & { svg: SvgModule }) {
  const { theme, compact, model, factoryId, forming, live } = props;
  const palette = useMemo(() => floorPalette(theme), [theme]);
  const reduced = useReducedMotionPreference();
  const phase = useFloorPhase(
    factoryId,
    forming,
    model.steps.length,
    model.total > 0 && model.done === model.total,
  );
  const carry = useHandoffCarry(model.steps, phase === "live" && !reduced);
  // Slab size: the largest estimate seen for the step. Without one, a medium slab and no minutes.
  const known = model.steps.map((step) => {
    const key = `${factoryId ?? ""}:${stepKey(step)}`;
    const seen = Math.max(fullMinutesSeen.get(key) ?? 0, step.minutesLeft ?? 0);
    if (seen > 0) fullMinutesSeen.set(key, seen);
    return seen > 0 ? seen : null;
  });
  const full = known.map((minutes) => minutes ?? 8);

  if (phase === "boot") return <FloorBoot palette={palette} />;
  // A few milliseconds while the boot is decided: nothing, rather than a Floor that then boots.
  if (phase === "undecided" && model.steps.length > 0) return <View style={{ minHeight: 200 }} />;
  if (model.steps.length === 0) {
    return (
      <Text
        style={{ color: palette.caption, padding: 16, fontSize: 13 }}
        testID="factory-floor-empty"
      >
        {forming
          ? "The team lands here as the plan forms."
          : "The team appears here once the plan is ready."}
      </Text>
    );
  }
  const drop = (index: number) =>
    phase === "assemble" ? index * FLOOR_TIMING.stagger : reduced ? null : forming ? 0 : null;
  const finished = model.total > 0 && model.done === model.total;
  // Finished, the column says what the run took; it falls back to Done only without timings.
  const totalWord = finished
    ? model.minutesSpent === null
      ? "Done"
      : minutesWord(model.minutesSpent)
    : live
      ? model.minutesLeft === null
        ? "—"
        : `${String(Math.max(1, Math.round(model.minutesLeft)))} min`
      : known.every((minutes) => minutes === null)
        ? "—"
        : `${String(Math.round(known.reduce<number>((sum, minutes) => sum + (minutes ?? 0), 0)))} min`;
  const shared: SharedProps = {
    ...props,
    known,
    palette,
    colors: stepColors(model.steps, live, palette),
    full,
    drop,
  };

  return (
    <View
      style={{ flexDirection: compact ? "column" : "row", gap: 8, alignItems: "flex-start" }}
      testID="factory-floor"
    >
      <View style={{ width: compact ? "100%" : 270, flexShrink: 0 }}>
        <ColumnHead
          palette={palette}
          label={finished && model.minutesSpent !== null ? "took" : live ? "left" : "estimated"}
          value={totalWord}
          clock
        />
        <TimeStack {...shared} />
      </View>
      <View style={{ flex: compact ? undefined : 1, minWidth: 0 }}>
        <ColumnHead palette={palette} label="Status and plan" />
        {compact ? (
          <Ribbon {...shared} carry={carry} />
        ) : (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            testID="factory-floor-ribbon"
          >
            <Ribbon {...shared} carry={carry} />
          </ScrollView>
        )}
      </View>
    </View>
  );
}

function ColumnHead({
  palette,
  label,
  value,
  clock = false,
}: {
  palette: FloorPalette;
  label: string;
  value?: string;
  clock?: boolean;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "baseline",
        gap: 8,
        paddingTop: 6,
        paddingHorizontal: 10,
      }}
    >
      {clock ? <Text style={{ color: palette.caption, fontSize: 13 }}>◷</Text> : null}
      <Text
        style={{
          color: palette.caption,
          fontSize: 11,
          letterSpacing: 1.1,
          textTransform: "uppercase",
        }}
      >
        {label}
      </Text>
      {value ? (
        <Text style={{ color: palette.fg, fontSize: 18, fontWeight: "600", letterSpacing: -0.2 }}>
          {value}
        </Text>
      ) : null}
    </View>
  );
}

/* ------------------------------ the stack: time ------------------------------ */

function TimeStack({
  svg,
  model,
  compact,
  palette,
  colors,
  full,
  known,
  drop,
  live,
  onInspect,
  onOpen,
}: SharedProps) {
  const open = onOpen ?? onInspect;
  const z0 = compact ? { s: 74, r: 9 } : { s: 104, r: 12 };
  const A = half(z0);
  const total = full.reduce((sum, minutes) => sum + minutes, 0) || 1;
  // The prototype's 330 px of time, fitted to a real window rather than its 780 px frame.
  // A few steps make a short tower; the full height is for long plans, so the stack never
  // outweighs the ribbon beside it.
  const budget = Math.min(compact ? 150 : 240, 40 * model.steps.length + 60);
  const k = Math.min(4.2, budget / total);
  const gap = 3;
  const cx = (compact ? 12 : 18) + A;
  const W = compact ? 366 : 270;
  const slabs: Array<{ i: number; d: number; y: number }> = [];
  let bottom = 0;
  model.steps.forEach((_, i) => {
    const d = Math.max(6, Math.round(full[i]! * k));
    slabs.push({ i, d, y: -(bottom + d) });
    bottom += d + gap;
  });
  const top = A / 2 + 30;
  const height = top + bottom + A / 2 + 24;
  for (const slab of slabs) slab.y += top + bottom;
  // Label rows sit at their slab's face, then keep 22 px apart from the base up.
  const labelX = cx + A + 18;
  const rows = slabs.map((slab) => ({ i: slab.i, want: slab.y + 0.225 * A + slab.d / 2, y: 0 }));
  let floorY = Infinity;
  for (const row of rows) {
    row.y = Math.min(row.want, floorY - 22);
    floorY = row.y;
  }
  // Every row says something: its time when the run knows one, otherwise what the step is doing.
  const shift = Math.max(0, 12 - Math.min(...rows.map((row) => row.y)));
  const fullHeight = height + shift;
  return (
    <View style={{ width: W, height: fullHeight }} testID="factory-floor-stack">
      <svg.Svg width={W} height={fullHeight} style={{ position: "absolute", left: 0, top: 0 }}>
        {slabs[0] ? (
          <svg.Ellipse
            cx={cx + 8}
            cy={slabs[0].y + slabs[0].d + 10 + shift}
            rx={A + 10}
            ry={(A + 10) / 2.2}
            fill={palette.floor}
          />
        ) : null}
        {rows.map((row) => {
          const x0 = cx + A * 0.55;
          const want = row.want + shift;
          const at = row.y + shift;
          return (
            <svg.Polyline
              key={row.i}
              points={`${String(x0)},${String(want)} ${String(labelX - 22)},${String(want)} ${String(labelX - 8)},${String(at)} ${String(labelX - 4)},${String(at)}`}
              fill="none"
              stroke={palette.hairline}
              strokeWidth={1}
            />
          );
        })}
      </svg.Svg>
      {slabs.map((slab) => {
        const step = model.steps[slab.i]!;
        const out = live && active(step.state) ? 12 : 0;
        const ghost = live && step.state === "pending";
        const z = { ...z0, d: slab.d };
        const pad = A / 2 + 8;
        const boxHeight = slab.d + 2 * pad;
        return (
          <Drop
            key={stepKey(step)}
            delay={drop(slab.i)}
            style={{
              position: "absolute",
              left: 0,
              top: slab.y + shift - pad,
              width: W,
              height: boxHeight,
              opacity: ghost ? 0.5 : 1,
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Step ${num(slab.i)}, ${step.title}`}
              onPress={() => {
                const station = leadStation(step);
                if (station) open(station.source);
              }}
              onLongPress={() => {
                const station = leadStation(step);
                if (station) onInspect(station.source);
              }}
              style={(state) => ({
                position: "absolute",
                left: 0,
                top: 0,
                width: cx + A + 12 + out,
                height: boxHeight,
                transform: [{ translateX: hovered(state) ? 5 : 0 }],
              })}
              testID={`factory-floor-slab-${String(slab.i)}`}
            >
              {out ? (
                <Breathe style={{ position: "absolute", left: 0, top: 0 }}>
                  <SlabSvg
                    svg={svg}
                    z={z}
                    c={colors[slab.i]!}
                    x={cx + out}
                    y={pad}
                    width={W}
                    height={boxHeight}
                    glowOnly
                  />
                </Breathe>
              ) : null}
              <SlabSvg
                svg={svg}
                z={z}
                c={colors[slab.i]!}
                x={cx + out}
                y={pad}
                width={W}
                height={boxHeight}
                index={slab.i}
              />
            </Pressable>
          </Drop>
        );
      })}
      {rows.map((row) => {
        const step = model.steps[row.i]!;
        const status = step.state;
        const estimate = known[row.i];
        const said =
          step.stations.find((station) => station.state === status)?.stateLabel ??
          step.stations[0]?.stateLabel ??
          "";
        const word =
          status === "done"
            ? step.minutesSpent === null
              ? "Done"
              : minutesWord(step.minutesSpent)
            : !live || status === "pending"
              ? estimate === null || estimate === undefined
                ? said
                : `${String(Math.max(1, Math.round(estimate)))} min`
              : step.minutesLeft === null
                ? said
                : `${String(Math.max(1, Math.round(step.minutesLeft)))} min left`;
        const tone = !live
          ? palette.caption
          : status === "done"
            ? palette.done
            : status === "working"
              ? palette.working
              : status === "pending"
                ? palette.caption
                : palette.fg;
        return (
          <Pressable
            key={`label-${String(row.i)}`}
            accessibilityRole="button"
            onPress={() => step.stations[0] && onInspect(step.stations[0].source)}
            style={{
              position: "absolute",
              left: labelX,
              top: row.y - 8 + shift,
              width: W - labelX - 4,
              height: 18,
              flexDirection: "row",
              alignItems: "center",
            }}
          >
            <Text
              style={{ color: palette.caption, fontSize: 12, fontWeight: "700", marginRight: 8 }}
            >
              {num(row.i)}
            </Text>
            <View style={{ flex: 1 }} />
            <Text style={{ color: tone, fontSize: 12, flexShrink: 1 }} numberOfLines={1}>
              {word}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function SlabSvg({
  svg,
  z,
  c,
  x,
  y,
  width,
  height,
  index,
  glowOnly = false,
}: {
  svg: SvgModule;
  z: Z;
  c: Faces;
  x: number;
  y: number;
  width: number;
  height: number;
  index?: number;
  glowOnly?: boolean;
}) {
  const clipId = useClipId();
  const A = half(z);
  return (
    <svg.Svg width={width} height={height} style={{ position: "absolute", left: 0, top: 0 }}>
      <LeftHalfClip svg={svg} id={clipId} />
      <svg.G transform={`translate(${String(x)} ${String(y)})`}>
        {glowOnly ? (
          <Face svg={svg} z={z} fill={c[0]} dy={-2} />
        ) : (
          <>
            <SlabShape svg={svg} z={z} c={c} clipId={clipId} />
            {index !== undefined && z.d >= 12 ? (
              <svg.Text
                transform={`matrix(1 0.5 0 1 ${String(-A * 0.78)} ${String(0.11 * A + z.d * 0.5 + 4)})`}
                fontSize={Math.min(13, z.d - 2)}
                fontWeight="800"
                fill={c[3]}
              >
                {num(index)}
              </svg.Text>
            ) : null}
          </>
        )}
      </svg.G>
    </svg.Svg>
  );
}

/* ------------------------------ the ribbon: status and plan ------------------------------ */

interface RibbonNode {
  x: number;
  y: number;
  z: Z;
  label: { left: number; width: number; top?: number; bottom?: number; center: boolean };
}

/** Where each step sits: desktop, it rises and falls left to right; phone, it zigzags down. */
export function ribbonGeometry(
  stepSizes: readonly number[],
  compact: boolean,
): { width: number; height: number; nodes: RibbonNode[] } {
  const n = stepSizes.length;
  const z = { s: 58, r: 12, d: 12 };
  if (compact) {
    const scaled = { s: z.s * 0.85, r: z.r * 0.85, d: z.d * 0.85 };
    const nodes: RibbonNode[] = [];
    let y = 14;
    for (let i = 0; i < n; i++) {
      const k = stepSizes[i]!;
      const labelH = 22 + Math.min(k, 3) * 21 + (k > 3 ? 18 : 0);
      const h = Math.max(92, labelH + 20);
      nodes.push({
        x: i % 2 ? 112 : 54,
        y: y + h / 2,
        z: scaled,
        label: { left: 166, top: y + Math.max(6, h / 2 - labelH / 2), width: 208, center: false },
      });
      y += h;
    }
    return { width: 390, height: y + 16, nodes };
  }
  const W = n > 7 ? 150 : n > 4 ? 168 : 200;
  const RB = 140;
  const lw = 2 * W - 20;
  // Each label band is as tall as the tallest label it holds (title, up to three people, a
  // count), so a plan of one-person steps does not carry the room of a crowded one.
  const labelH = (k: number) => 26 + Math.min(k, 3) * 20 + (k > 3 ? 18 : 0);
  const band = (odd: boolean) =>
    Math.max(48, ...stepSizes.filter((_, i) => i % 2 === (odd ? 1 : 0)).map(labelH));
  const above = band(false);
  // The lower labels sit 4 px under their band's top edge.
  const below = n > 1 ? band(true) + 4 : 16;
  const height = above + RB + below;
  const nodes = stepSizes.map((_, i): RibbonNode => {
    const x = W + i * W;
    const up = i % 2 === 1; // 01 low, 02 high: it rises
    return {
      x,
      y: up ? above + 42 : above + RB - 40,
      z,
      label: up
        ? { left: x - lw / 2, top: above + RB + 4, width: lw, center: true }
        : { left: x - lw / 2, bottom: height - above, width: lw, center: true },
    };
  });
  return { width: W * (n + 1), height, nodes };
}

function Ribbon({
  svg,
  model,
  compact,
  palette,
  colors,
  drop,
  live,
  onInspect,
  onOpen,
  carry,
}: SharedProps & { carry: Carry | null }) {
  const geo = ribbonGeometry(
    model.steps.map((step) => step.stations.length),
    compact,
  );
  const points = geo.nodes.map((node) => [node.x, node.y + node.z.d / 2] as const);
  const done = model.steps.filter((step) => step.state === "done").length;
  const order = geo.nodes.map((_, i) => i).sort((a, b) => geo.nodes[a]!.y - geo.nodes[b]!.y);
  const line = (list: ReadonlyArray<readonly [number, number]>) =>
    list.map((p) => `${String(p[0])},${String(p[1])}`).join(" ");
  return (
    <View style={{ width: geo.width, height: geo.height }} testID="factory-floor-flow">
      <svg.Svg
        width={geo.width}
        height={geo.height}
        style={{ position: "absolute", left: 0, top: 0 }}
      >
        {points.length > 1 ? (
          <svg.Polyline
            points={line(points)}
            fill="none"
            stroke={palette.off[0]}
            strokeWidth={16}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ) : null}
        {done > 0 && points.length > 1 ? (
          <svg.Polyline
            points={line(points.slice(0, Math.min(done + 1, points.length)))}
            fill="none"
            stroke={palette.done}
            strokeWidth={3}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ) : null}
      </svg.Svg>
      {order.map((i) => (
        <RibbonTile
          key={stepKey(model.steps[i]!)}
          svg={svg}
          node={geo.nodes[i]!}
          step={model.steps[i]!}
          c={colors[i]!}
          palette={palette}
          live={live}
          delay={drop(i)}
          onOpen={onOpen ?? onInspect}
          onInspect={onInspect}
        />
      ))}
      {geo.nodes.map((node, i) => (
        <RibbonLabel
          key={`label-${stepKey(model.steps[i]!)}`}
          step={model.steps[i]!}
          slot={node.label}
          palette={palette}
          live={live}
          onInspect={onInspect}
          onOpen={onOpen ?? onInspect}
        />
      ))}
      {carry && points[carry.from] && points[carry.to] ? (
        <HandoffCarry
          key={carry.key}
          carry={carry}
          from={points[carry.from]!}
          to={points[carry.to]!}
          palette={palette}
        />
      ) : null}
    </View>
  );
}

function RibbonTile({
  svg,
  node,
  step,
  c,
  palette,
  live,
  delay,
  onOpen,
  onInspect,
}: {
  svg: SvgModule;
  node: RibbonNode;
  step: FloorStep;
  c: Faces;
  palette: FloorPalette;
  live: boolean;
  delay: number | null;
  onOpen: (source: unknown) => void;
  /** Long-press: the station's sheet, with its controls. */
  onInspect: (source: unknown) => void;
}) {
  const clipId = useClipId();
  const z = node.z;
  const A = half(z);
  const layers = Math.min(step.stations.length, 3);
  const topY = -(layers - 1) * (z.d + 4);
  const glowing = live && active(step.state);
  // The tile's own canvas: room for the glow around it and the lift above it.
  const ox = A + 16;
  const oy = Math.max(A / 2 - topY, (A + 14) / 2 - z.d / 2) + 10;
  const w = 2 * (A + 16);
  const h = oy + z.d + 6 + A / 2.2 + 6;
  return (
    <Drop
      delay={delay}
      style={{ position: "absolute", left: node.x - ox, top: node.y - oy, width: w, height: h }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Step ${num(step.index)}, ${step.title}`}
        onPress={() => {
          const station = leadStation(step);
          if (station) onOpen(station.source);
        }}
        onLongPress={() => {
          const station = leadStation(step);
          if (station) onInspect(station.source);
        }}
        style={(state) => ({
          width: w,
          height: h,
          transform: [{ translateY: hovered(state) ? -4 : 0 }],
        })}
        testID={`factory-floor-tile-${String(step.index)}`}
      >
        <svg.Svg width={w} height={h} style={{ position: "absolute", left: 0, top: 0 }}>
          <svg.Ellipse cx={ox + 6} cy={oy + z.d + 6} rx={A} ry={A / 2.2} fill={palette.floor} />
        </svg.Svg>
        {glowing ? (
          <Breathe style={{ position: "absolute", left: 0, top: 0 }}>
            <svg.Svg width={w} height={h}>
              <svg.Ellipse cx={ox} cy={oy + z.d / 2} rx={A + 14} ry={(A + 14) / 2} fill={c[0]} />
            </svg.Svg>
          </Breathe>
        ) : null}
        <svg.Svg width={w} height={h} style={{ position: "absolute", left: 0, top: 0 }}>
          <LeftHalfClip svg={svg} id={clipId} />
          {Array.from({ length: layers }, (_, l) => (
            <svg.G key={l} transform={`translate(${String(ox)} ${String(oy - l * (z.d + 4))})`}>
              <SlabShape svg={svg} z={z} c={c} clipId={clipId} />
            </svg.G>
          ))}
          <svg.Text
            transform={`translate(${String(ox)} ${String(oy + topY)}) scale(1 0.5) rotate(-45)`}
            textAnchor="middle"
            alignmentBaseline="central"
            fontSize={21 * (z.s / 58)}
            fontWeight="800"
            fill={c[3]}
          >
            {num(step.index)}
          </svg.Text>
        </svg.Svg>
      </Pressable>
    </Drop>
  );
}

function RibbonLabel({
  step,
  slot,
  palette,
  live,
  onInspect,
  onOpen,
}: {
  step: FloorStep;
  slot: RibbonNode["label"];
  palette: FloorPalette;
  live: boolean;
  onInspect: (source: unknown) => void;
  onOpen: (source: unknown) => void;
}) {
  // Who needs the user comes first; three show, the rest is a count.
  const needs = (station: FloorStation) =>
    Number(station.state === "waiting" || station.state === "failed");
  const shown = [...step.stations].sort((a, b) => needs(b) - needs(a)).slice(0, 3);
  const first = step.stations[0];
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        left: slot.left,
        width: slot.width,
        ...(slot.bottom !== undefined ? { bottom: slot.bottom } : { top: slot.top }),
        gap: 3,
        alignItems: slot.center ? "center" : "flex-start",
      }}
      testID={`factory-floor-step-${String(step.index)}`}
    >
      <Pressable
        accessibilityRole="button"
        onPress={() => first && onInspect(first.source)}
        style={{ flexDirection: "row", alignItems: "baseline", gap: 6, maxWidth: "100%" }}
      >
        <Text style={{ color: palette.caption, fontSize: 12, fontWeight: "700" }}>
          {num(step.index)}
        </Text>
        <Text
          style={{
            color: palette.fg,
            fontSize: 11,
            letterSpacing: 1.1,
            textTransform: "uppercase",
            fontWeight: "600",
            flexShrink: 1,
          }}
          numberOfLines={1}
        >
          {step.title}
        </Text>
        {step.stations.length > 1 ? (
          <Text style={{ color: palette.caption, fontSize: 12, fontWeight: "700" }}>
            ×{step.stations.length}
          </Text>
        ) : null}
      </Pressable>
      {shown.map((station) => (
        <StationRow
          key={station.id}
          station={station}
          palette={palette}
          live={live}
          several={step.stations.length > 1}
          onOpen={onOpen}
          onInspect={onInspect}
        />
      ))}
      {step.stations.length > 3 ? (
        <Pressable accessibilityRole="button" onPress={() => first && onInspect(first.source)}>
          <Text style={{ color: palette.caption, fontSize: 12 }}>
            +{step.stations.length - 3} more
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** A person's name when the team gives one; else the model, since the step title already says the role. */
function rowName(station: FloorStation): string {
  if (station.name !== station.label) return station.name;
  const model = station.provider?.split("/").pop();
  return model || station.label;
}

function stationTail(station: FloorStation, live: boolean, several: boolean): string {
  const model = station.provider?.split("/").slice(1).join("/") || station.provider || "";
  const showsModel = station.name === station.label;
  // A named station reads as a person with a role ("Ana · Maker 1"), as in the design: before
  // it starts, the role is what you need; once it works, its state.
  if (!showsModel && (!live || station.state === "pending")) return station.label;
  if (!live) return several ? station.label : showsModel ? "" : model;
  if (station.state === "done")
    return station.minutesSpent === null ? "Done" : `Done · ${minutesWord(station.minutesSpent)}`;
  if (station.state === "pending") return station.stateLabel;
  return [station.stateLabel, station.rounds > 1 ? `round ${String(station.rounds)}` : null]
    .filter(Boolean)
    .join(" · ");
}

/** A working station's plan, counted: "3 of 7 · Writing the API tests". Null without one. */
function planLine(station: FloorStation, live: boolean): string | null {
  return live && station.state === "working" ? stationProgressLine(station.progress) : null;
}

function StationRow({
  station,
  palette,
  live,
  several,
  onOpen,
  onInspect,
}: {
  station: FloorStation;
  palette: FloorPalette;
  live: boolean;
  several: boolean;
  onOpen: (source: unknown) => void;
  /** Long-press, or the plan line: the station's sheet, with its goal, plan and controls. */
  onInspect: (source: unknown) => void;
}) {
  const needsYou = live && (station.state === "waiting" || station.state === "failed");
  const plan = needsYou ? null : planLine(station, live);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        maxWidth: "100%",
        paddingVertical: 1,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${station.name}, ${station.stateLabel}`}
        onPress={() => onOpen(station.source)}
        onLongPress={() => onInspect(station.source)}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          flexShrink: plan ? 0 : 1,
          maxWidth: plan ? "45%" : "100%",
        }}
        testID={`factory-floor-station-${station.id}`}
      >
        {(state) => (
          <>
            <View
              style={{
                width: 7,
                height: 7,
                borderRadius: 4,
                backgroundColor: live ? stationTone(station.state, palette) : palette.off[2],
              }}
            />
            <Text
              style={{
                color: palette.body,
                fontSize: 12.5,
                flexShrink: 1,
                textDecorationLine: hovered(state) ? "underline" : "none",
              }}
              numberOfLines={1}
            >
              {rowName(station)}
            </Text>
            {needsYou ? (
              <Text
                style={{
                  fontSize: 11,
                  paddingHorizontal: 7,
                  paddingVertical: 1,
                  borderRadius: 999,
                  overflow: "hidden",
                  backgroundColor: palette.amberSoft,
                  color: palette.fg,
                }}
                numberOfLines={1}
              >
                {station.stateLabel}
              </Text>
            ) : plan ? null : (
              <Text
                style={{ color: palette.caption, fontSize: 12.5, flexShrink: 1 }}
                numberOfLines={1}
              >
                {stationTail(station, live, several)}
              </Text>
            )}
          </>
        )}
      </Pressable>
      {plan && station.progress ? (
        // The plan line opens the station's goal and plan, in one click.
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${station.name}'s plan, ${plan}`}
          onPress={() => onInspect(station.source)}
          style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0 }}
          testID={`factory-floor-station-plan-${station.id}`}
        >
          {(state) => (
            <>
              <PlanMeter palette={palette} progress={station.progress!} />
              <Text
                style={{
                  color: palette.caption,
                  fontSize: 12.5,
                  flexShrink: 1,
                  textDecorationLine: hovered(state) ? "underline" : "none",
                }}
                numberOfLines={1}
              >
                {plan}
              </Text>
            </>
          )}
        </Pressable>
      ) : null}
    </View>
  );
}

/* ------------------------------ the mini-map ------------------------------ */

/** The Floor, small, while the conversation has the screen. Pressing it brings the Floor back. */
export function FloorMiniMap({
  theme,
  model,
  live,
  compact = false,
  onPress,
}: {
  theme: PluginTheme;
  model: FloorModel;
  live: boolean;
  compact?: boolean;
  onPress: () => void;
}) {
  const svg = floorSvg;
  const palette = floorPalette(theme);
  const n = Math.max(1, model.steps.length);
  const W = Math.min(34, 270 / n);
  const z = { s: 58, r: 12, d: 12 };
  const scale = Math.min(0.4, W / 90);
  const colors = stepColors(model.steps, live, palette);
  const finished = model.total > 0 && model.done === model.total;
  const summary = finished
    ? "Delivered"
    : [
        model.minutesLeft === null
          ? null
          : `${String(Math.max(1, Math.round(model.minutesLeft)))} min left`,
        `${String(model.done)}/${String(model.total)}`,
      ]
        .filter(Boolean)
        .join(" · ");
  const clipId = useClipId();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Back to the Floor"
      onPress={onPress}
      style={(state) => ({
        width: compact ? undefined : 300,
        alignSelf: compact ? "stretch" : "flex-start",
        borderRadius: 18,
        paddingHorizontal: 12,
        paddingVertical: 10,
        gap: 4,
        backgroundColor: palette.ground,
        // The prototype's raised card: a hairline ring and a soft drop, deeper on hover.
        shadowColor: "#14120D",
        shadowOffset: { width: 0, height: hovered(state) ? 14 : 10 },
        shadowOpacity: hovered(state) ? 0.22 : 0.16,
        shadowRadius: hovered(state) ? 22 : 18,
        borderWidth: 1,
        borderColor: palette.hairline,
        transform: [{ translateY: hovered(state) ? -1 : 0 }],
      })}
      testID="factory-floor-minimap"
    >
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
        <Text style={{ color: palette.fg, fontSize: 13, fontWeight: "600" }}>Floor</Text>
        <View style={{ flex: 1 }} />
        <Text style={{ color: palette.caption, fontSize: 12 }} numberOfLines={1}>
          {summary}
        </Text>
      </View>
      {svg ? (
        <svg.Svg width={276} height={46}>
          <LeftHalfClip svg={svg} id={clipId} />
          {model.steps.map((step, i) => {
            const layers = Math.min(step.stations.length, 3);
            return (
              <svg.G
                key={stepKey(step)}
                transform={`translate(${String(W / 2 + 2 + i * W)} ${String(i % 2 ? 14 : 26)}) scale(${String(scale)})`}
              >
                {Array.from({ length: layers }, (_, l) => (
                  <svg.G key={l} transform={`translate(0 ${String(-l * (z.d + 4))})`}>
                    <SlabShape svg={svg} z={z} c={colors[i]!} clipId={clipId} />
                  </svg.G>
                ))}
              </svg.G>
            );
          })}
        </svg.Svg>
      ) : null}
    </Pressable>
  );
}

/* ------------------------------ context hand-off ------------------------------ */

interface Carry {
  key: string;
  from: number;
  to: number;
  what: string;
}

function useHandoffCarry(steps: readonly FloorStep[], enabled: boolean): Carry | null {
  const previous = useRef<Map<string, FloorStationState> | null>(null);
  const [carry, setCarry] = useState<Carry | null>(null);
  const signature = steps.map((step) => `${stepKey(step)}=${step.state}`).join("|");
  useEffect(() => {
    const now = new Map(steps.map((step) => [stepKey(step), step.state]));
    const before = previous.current;
    previous.current = now;
    if (!enabled || !before) return;
    const finished = steps.find(
      (step) =>
        step.state === "done" && before.has(stepKey(step)) && before.get(stepKey(step)) !== "done",
    );
    const next = finished ? steps[finished.index + 1] : undefined;
    if (!finished || !next) return;
    setCarry({
      key: `${stepKey(finished)}>${stepKey(next)}:${String(Date.now())}`,
      from: finished.index,
      to: next.index,
      what: `${finished.title.toLowerCase()} handoff`,
    });
    // steps is read through signature; enabled only gates playing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, enabled]);
  return carry;
}

/** The context a finished step hands to the next, arcing along the ribbon: 650 ms, 26 px high. */
function HandoffCarry({
  carry,
  from,
  to,
  palette,
}: {
  carry: Carry;
  from: readonly [number, number];
  to: readonly [number, number];
  palette: FloorPalette;
}) {
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: FLOOR_TIMING.carry,
      easing: Easing.inOut(Easing.quad),
      useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [progress]);
  const samples = [0, 0.25, 0.5, 0.75, 1];
  return (
    <Animated.View
      pointerEvents="none"
      testID="factory-floor-handoff"
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        width: 120,
        alignItems: "center",
        opacity: progress.interpolate({ inputRange: [0, 0.85, 1], outputRange: [1, 1, 0] }),
        transform: [
          {
            translateX: progress.interpolate({
              inputRange: [0, 1],
              outputRange: [from[0] - 60, to[0] - 60],
            }),
          },
          {
            translateY: progress.interpolate({
              inputRange: samples,
              outputRange: samples.map(
                (k) => from[1] + (to[1] - from[1]) * k - Math.sin(Math.PI * k) * 26 - 34,
              ),
            }),
          },
        ],
      }}
    >
      <Text style={{ color: palette.caption, fontSize: 11 }} numberOfLines={1}>
        {carry.what}
      </Text>
      <View
        style={{
          width: 18,
          height: 22,
          borderRadius: 4,
          backgroundColor: palette.lemon,
          borderWidth: 2,
          borderColor: palette.ground,
          paddingHorizontal: 3,
          paddingTop: 4,
          gap: 2,
          marginTop: 2,
        }}
      >
        <View style={{ height: 1.4, backgroundColor: "#14120D" }} />
        <View style={{ height: 1.4, backgroundColor: "#14120D" }} />
        <View style={{ height: 1.4, width: 6, backgroundColor: "#14120D" }} />
      </View>
    </Animated.View>
  );
}

/* ------------------------------ reopening ------------------------------ */

/** Opening a running Factory: three slabs land while the Floor is read back, then it assembles. */
function FloorBoot({ palette }: { palette: FloorPalette }) {
  const [line, setLine] = useState("Reading what the Factory did");
  useEffect(() => {
    const change = setTimeout(() => setLine("Building the floor"), FLOOR_TIMING.bootLine);
    return () => clearTimeout(change);
  }, []);
  const fade = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const animation = Animated.timing(fade, {
      toValue: 0,
      duration: FLOOR_TIMING.bootFade,
      delay: FLOOR_TIMING.bootOut - FLOOR_TIMING.bootFade,
      easing: ease(),
      useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [fade]);
  const slabs = [
    { top: palette.off[0], edge: palette.off[2], y: 10 },
    { top: "#5C8FE0", edge: "#4677C8", y: -8 },
    { top: palette.lemon, edge: "#DDB013", y: -26 },
  ];
  return (
    <Animated.View
      accessibilityLiveRegion="polite"
      style={{
        alignItems: "center",
        justifyContent: "center",
        paddingVertical: 48,
        gap: 6,
        opacity: fade,
      }}
      testID="factory-floor-boot"
    >
      <View style={{ width: 120, height: 110 }}>
        {slabs.map((slab, index) => (
          <BootSlab
            key={String(index)}
            delay={FLOOR_TIMING.bootSlabDelays[index]!}
            top={slab.top}
            edge={slab.edge}
            y={slab.y}
          />
        ))}
      </View>
      <Text style={{ color: palette.fg, fontSize: 15, fontWeight: "600" }}>{line}</Text>
    </Animated.View>
  );
}

function BootSlab({
  delay,
  top,
  edge,
  y,
}: {
  delay: number;
  top: string;
  edge: string;
  y: number;
}) {
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: FLOOR_TIMING.bootSlab,
      delay,
      easing: ease(),
      useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [progress, delay]);
  const face = (color: string, offset: number) => (
    <View
      style={{
        position: "absolute",
        left: 30,
        top: 30 + y + offset,
        width: 60,
        height: 60,
        borderRadius: 12,
        backgroundColor: color,
        transform: [{ scaleY: 0.5 }, { rotate: "45deg" }],
      }}
    />
  );
  return (
    <Animated.View
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        opacity: progress,
        transform: [
          { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [-24, 0] }) },
        ],
      }}
    >
      {face(edge, 8)}
      {face(top, 0)}
    </Animated.View>
  );
}

/* ------------------------------ fallback ------------------------------ */

/** What shows when the Floor cannot draw: every station and its state, nothing more. */
function PlainStationList({ theme, model, onInspect, onOpen }: FactoryFloorProps) {
  return (
    <View style={{ gap: 6, padding: 8 }} testID="factory-floor-fallback">
      {model.steps.flatMap((step) =>
        step.stations.map((station) => (
          <View key={station.id} style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
            <Pressable
              accessibilityRole="button"
              onPress={() => (onOpen ?? onInspect)(station.source)}
              onLongPress={() => onInspect(station.source)}
            >
              <Text style={{ color: theme.colors.foreground, fontSize: 13 }} numberOfLines={1}>
                {num(step.index)} {station.name} · {station.stateLabel}
              </Text>
            </Pressable>
            {planLine(station, true) ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${station.name}'s plan, ${planLine(station, true)!}`}
                onPress={() => onInspect(station.source)}
                testID={`factory-floor-station-plan-${station.id}`}
              >
                <Text
                  style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}
                  numberOfLines={1}
                >
                  {planLine(station, true)}
                </Text>
              </Pressable>
            ) : null}
          </View>
        )),
      )}
    </View>
  );
}

class FloorBoundary extends React.Component<
  { fallback: React.ReactNode; children: React.ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
