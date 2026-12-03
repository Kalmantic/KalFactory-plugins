/**
 * A station's Goal, Progress and Plan: the quiet meter on its Floor row and the three sections
 * of its sheet. Marks carry state without color: done is filled, the current step is a ring
 * with a dot, a pending step is hollow. Finished steps fold behind "n done".
 */
import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@openkals/plugin";
import type { FloorPalette } from "./factory-floor.client";
import type { FloorStyles } from "./factory-floor-kit.client";
import { factoryTypography } from "./factory-typography.client";
import { floorSvg } from "./floor-svg.client";
import type {
  StationPlanStep,
  StationProgress,
  StationProgressCount,
} from "./projections/station-plan.shared";

/** 28 min, 1 h 05 min. */
function duration(minutes: number): string {
  const whole = Math.max(1, Math.round(minutes));
  if (whole < 60) return `${String(whole)} min`;
  const rest = whole % 60;
  return `${String(Math.floor(whole / 60))} h${rest ? ` ${String(rest).padStart(2, "0")} min` : ""}`;
}

/** The Floor row's meter: a short bar filled by the share of steps done. Fixed size. */
export function PlanMeter({
  palette,
  progress,
}: {
  palette: FloorPalette;
  progress: StationProgressCount;
}) {
  const share = progress.total ? progress.done / progress.total : 0;
  return (
    <View
      style={{
        width: 22,
        height: 3,
        borderRadius: 2,
        overflow: "hidden",
        backgroundColor: palette.hairline,
      }}
    >
      <View
        style={{
          width: Math.round(share * 22),
          height: 3,
          backgroundColor: palette.working,
        }}
      />
    </View>
  );
}

type IconKind = "goal" | "progress" | "plan" | "clock";
const FALLBACK_GLYPH: Record<IconKind, string> = {
  goal: "◎",
  progress: "◔",
  plan: "≡",
  clock: "◷",
};

/** Small line icons, drawn with the host's react-native-svg; a glyph on hosts without it. */
function SheetIcon({
  kind,
  palette,
  share = 0,
}: {
  kind: IconKind;
  palette: FloorPalette;
  share?: number;
}) {
  const svg = floorSvg;
  const stroke = palette.caption;
  if (!svg) {
    return (
      <Text style={{ color: stroke, fontSize: 13, width: 16, textAlign: "center" }}>
        {FALLBACK_GLYPH[kind]}
      </Text>
    );
  }
  const ring = 2 * Math.PI * 5.5;
  return (
    <svg.Svg width={16} height={16} viewBox="0 0 16 16">
      {kind === "goal" ? (
        <>
          <svg.Circle cx={8} cy={8} r={6.25} stroke={stroke} strokeWidth={1.4} fill="none" />
          <svg.Circle cx={8} cy={8} r={3.25} stroke={stroke} strokeWidth={1.4} fill="none" />
          <svg.Circle cx={8} cy={8} r={1} fill={stroke} />
        </>
      ) : kind === "progress" ? (
        <>
          <svg.Circle cx={8} cy={8} r={5.5} stroke={palette.hairline} strokeWidth={2} fill="none" />
          {share > 0 ? (
            <svg.Circle
              cx={8}
              cy={8}
              r={5.5}
              stroke={palette.working}
              strokeWidth={2}
              fill="none"
              strokeLinecap="round"
              strokeDasharray={`${String(ring * Math.min(1, share))} ${String(ring)}`}
              transform="rotate(-90 8 8)"
            />
          ) : null}
        </>
      ) : kind === "plan" ? (
        <>
          {[4, 8, 12].map((y) => (
            <React.Fragment key={y}>
              <svg.Circle cx={3} cy={y} r={1} fill={stroke} />
              <svg.Line
                x1={6}
                y1={y}
                x2={14}
                y2={y}
                stroke={stroke}
                strokeWidth={1.4}
                strokeLinecap="round"
              />
            </React.Fragment>
          ))}
        </>
      ) : (
        <>
          <svg.Circle cx={8} cy={8} r={6.25} stroke={stroke} strokeWidth={1.4} fill="none" />
          <svg.Polyline
            points="8,4.75 8,8 10.25,9.5"
            stroke={stroke}
            strokeWidth={1.4}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </>
      )}
    </svg.Svg>
  );
}

/** Filled for done, a ring with a dot for the step in progress, hollow for pending. */
function StepMark({ state, palette }: { state: StationPlanStep["state"]; palette: FloorPalette }) {
  return (
    <View style={{ width: 16, alignItems: "center", justifyContent: "center" }}>
      {state === "done" ? (
        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: palette.done }} />
      ) : state === "current" ? (
        <View
          style={{
            width: 12,
            height: 12,
            borderRadius: 6,
            borderWidth: 2,
            borderColor: palette.working,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <View
            style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: palette.working }}
          />
        </View>
      ) : (
        <View
          style={{
            width: 8,
            height: 8,
            borderRadius: 4,
            borderWidth: 1.5,
            borderColor: palette.caption,
          }}
        />
      )}
    </View>
  );
}

function SectionHead({
  styles,
  palette,
  icon,
  share,
  label,
  trailing,
  children,
}: {
  styles: FloorStyles;
  palette: FloorPalette;
  icon: IconKind;
  share?: number;
  label: string;
  trailing?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 28 }}>
      <SheetIcon kind={icon} palette={palette} share={share} />
      <Text style={[styles.body, { fontWeight: "500" }]}>{label}</Text>
      {children}
      <View style={{ flex: 1 }} />
      {trailing}
    </View>
  );
}

function StepRow({
  styles,
  palette,
  step,
  testID,
}: {
  styles: FloorStyles;
  palette: FloorPalette;
  step: StationPlanStep;
  testID?: string;
}) {
  return (
    <View
      style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 4 }}
      testID={testID}
    >
      {/* The mark sits on the first line of the step, however many lines it wraps to. */}
      <View style={{ height: 20, justifyContent: "center" }}>
        <StepMark state={step.state} palette={palette} />
      </View>
      <Text
        style={[
          step.state === "current" ? styles.body : styles.muted,
          { flex: 1, minWidth: 0, lineHeight: 20 },
        ]}
      >
        {step.text}
      </Text>
    </View>
  );
}

/**
 * The sheet's Goal, Progress and Plan. The Goal reads in one sentence; its full charge stays
 * behind the disclosure. A station that recorded no plan shows its Goal alone.
 */
export function StationGoalPlan({
  theme,
  styles,
  palette,
  progress,
  roleLabel,
  job,
}: {
  theme: PluginTheme;
  styles: FloorStyles;
  palette: FloorPalette;
  progress: StationProgress;
  /** "Implementation", for the disclosure's name. */
  roleLabel: string;
  /** The full `{Keyword} goal` charge. */
  job: string;
}) {
  const typography = factoryTypography(theme);
  const caption = [styles.muted, { fontSize: typography.size(12) }];
  const [goalExpanded, setGoalExpanded] = useState(false);
  const [doneOpen, setDoneOpen] = useState(false);
  const plan = progress.plan;
  const count = progress.progress;
  const done = plan?.steps.filter((step) => step.state === "done") ?? [];
  const open = plan?.steps.filter((step) => step.state !== "done") ?? [];
  const share = count && count.total ? count.done / count.total : 0;
  const live = progress.status === "started" || progress.status === "waiting";
  const source = plan
    ? plan.source === "agent"
      ? "From the agent's task list"
      : `From the checklist in ${plan.page ?? "docs/"}`
    : null;

  return (
    <View style={{ gap: 20, maxWidth: 640 }} testID="factory-station-goal-plan">
      <View style={{ gap: 4 }} testID="factory-station-goal">
        <SectionHead
          styles={styles}
          palette={palette}
          icon="goal"
          label="Goal"
          trailing={
            progress.elapsedMinutes !== null ? (
              <View
                style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
                accessibilityLabel={`${live ? "Working for" : "Worked"} ${duration(progress.elapsedMinutes)}`}
              >
                <SheetIcon kind="clock" palette={palette} />
                <Text style={caption} testID="factory-station-elapsed">
                  {duration(progress.elapsedMinutes)}
                </Text>
              </View>
            ) : null
          }
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${goalExpanded ? "Hide" : "Show"} ${roleLabel} goal`}
            accessibilityState={{ expanded: goalExpanded }}
            onPress={() => setGoalExpanded((expanded) => !expanded)}
            style={{ minWidth: 28, minHeight: 28, alignItems: "center", justifyContent: "center" }}
            testID="factory-agent-sheet-goal-toggle"
          >
            <Text style={caption}>{goalExpanded ? "⌃" : "ⓘ"}</Text>
          </Pressable>
        </SectionHead>
        <View style={{ paddingLeft: 24, gap: 8 }}>
          <Text style={[styles.body, { lineHeight: 21 }]} testID="factory-station-goal-summary">
            {progress.goal.summary || progress.goal.heading}
          </Text>
          {goalExpanded ? (
            <Text style={[styles.muted, { lineHeight: 20 }]} testID="factory-agent-sheet-goal">
              {job}
            </Text>
          ) : null}
          {!plan && live ? <Text style={caption}>No plan shared yet</Text> : null}
        </View>
      </View>

      {plan && count ? (
        <View style={{ gap: 6 }} testID="factory-station-progress">
          <SectionHead
            styles={styles}
            palette={palette}
            icon="progress"
            share={share}
            label="Progress"
            trailing={
              <Text style={caption} testID="factory-station-progress-count">
                {`${String(count.done)} of ${String(count.total)}`}
              </Text>
            }
          />
          <View
            style={{ flexDirection: "row", gap: 2, height: 4, marginLeft: 24 }}
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel="Plan steps done"
            accessibilityValue={{ min: 0, max: count.total, now: count.done }}
          >
            {plan.steps.map((step, index) => (
              <View
                key={index}
                style={{
                  flex: 1,
                  borderRadius: 2,
                  backgroundColor:
                    step.state === "done"
                      ? palette.done
                      : step.state === "current"
                        ? palette.working
                        : palette.hairline,
                }}
              />
            ))}
          </View>
        </View>
      ) : null}

      {plan ? (
        <View style={{ gap: 0 }} testID="factory-station-plan">
          <SectionHead styles={styles} palette={palette} icon="plan" label="Plan" />
          <View style={{ paddingLeft: 0 }}>
            {done.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${doneOpen ? "Hide" : "Show"} ${String(done.length)} done`}
                accessibilityState={{ expanded: doneOpen }}
                onPress={() => setDoneOpen((value) => !value)}
                style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 28 }}
                testID="factory-station-plan-done-toggle"
              >
                {(state) => (
                  <>
                    <StepMark state="done" palette={palette} />
                    <Text
                      style={[
                        styles.muted,
                        {
                          textDecorationLine:
                            state.pressed || (state as { hovered?: boolean }).hovered
                              ? "underline"
                              : "none",
                        },
                      ]}
                    >
                      {`${String(done.length)} done`}
                    </Text>
                    <Text style={caption}>{doneOpen ? "⌃" : "⌄"}</Text>
                  </>
                )}
              </Pressable>
            ) : null}
            {doneOpen
              ? done.map((step, index) => (
                  <StepRow
                    key={`done-${String(index)}`}
                    styles={styles}
                    palette={palette}
                    step={step}
                    testID="factory-station-plan-done-step"
                  />
                ))
              : null}
            {open.map((step, index) => (
              <StepRow
                key={`open-${String(index)}`}
                styles={styles}
                palette={palette}
                step={step}
                testID={
                  step.state === "current"
                    ? "factory-station-plan-current"
                    : "factory-station-plan-pending"
                }
              />
            ))}
          </View>
          {source ? (
            <Text style={[caption, { marginTop: 6, paddingLeft: 24 }]}>{source}</Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
