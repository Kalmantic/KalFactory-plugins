import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Animated,
  Easing,
  Text,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import type { PluginTheme } from "@openkals/plugin";
import { useReducedMotionPreference } from "../factory-activity.client";
import { factoryTypography } from "../factory-typography.client";
import { factoryStatusColor } from "../factory-visual-signals.shared";
import { formatPrepareElapsed, type FactoryPrepareStage } from "./build-now-view.shared";

export function usePrepareElapsed(running: boolean): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!running) {
      setSeconds(0);
      return;
    }
    const startedAt = Date.now();
    setSeconds(0);
    const id = setInterval(() => {
      setSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => clearInterval(id);
  }, [running]);
  return seconds;
}

export function FactoryPreparingProgress({
  theme,
  title,
  message,
  activity,
  elapsedSeconds,
  working,
  stages,
  testID,
  children,
}: {
  theme: PluginTheme;
  title: string;
  message: string;
  activity: string;
  elapsedSeconds: number;
  working: boolean;
  stages: readonly FactoryPrepareStage[];
  testID: string;
  children?: ReactNode;
}) {
  const styles = createStyles(theme);
  const workingColor = factoryStatusColor(theme, "success");
  const reducedMotion = useReducedMotionPreference();
  const sweep = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (!working || reducedMotion) {
      sweep.setValue(reducedMotion && working ? 0.5 : 0);
      pulse.setValue(1);
      return;
    }
    sweep.setValue(0);
    const bar = Animated.loop(
      Animated.timing(sweep, {
        toValue: 1,
        duration: 1400,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: false,
      }),
    );
    const glow = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 0.35,
          duration: 700,
          useNativeDriver: false,
        }),
        Animated.timing(pulse, {
          toValue: 1,
          duration: 700,
          useNativeDriver: false,
        }),
      ]),
    );
    bar.start();
    glow.start();
    return () => {
      bar.stop();
      glow.stop();
    };
  }, [pulse, reducedMotion, sweep, working]);

  const barShift = sweep.interpolate({
    inputRange: [0, 1],
    outputRange: ["-30%", "100%"],
  });

  return (
    <View testID={testID} accessibilityLiveRegion="polite">
      <View style={styles.headerRow}>
        {working ? (
          <View
            style={[styles.workingBadge, { backgroundColor: theme.colors.surface1 }]}
            testID="factory-prepare-working"
          >
            <Animated.View
              style={[styles.workingDot, { opacity: pulse, backgroundColor: workingColor }]}
            />
            <Text style={[styles.workingLabel, { color: workingColor }]}>Working</Text>
          </View>
        ) : null}
        {working ? (
          <Text
            accessibilityLabel={`Elapsed ${formatPrepareElapsed(elapsedSeconds)}`}
            style={[styles.elapsed, { color: theme.colors.foregroundMuted }]}
            testID="factory-prepare-elapsed"
          >
            {formatPrepareElapsed(elapsedSeconds)}
          </Text>
        ) : null}
        {working && !reducedMotion ? (
          <ActivityIndicator testID="factory-prepare-spinner" color={workingColor} />
        ) : null}
      </View>
      <Text style={[styles.title, { color: theme.colors.foreground }]}>{title}</Text>
      <Text
        style={[styles.activity, { color: working ? workingColor : theme.colors.foreground }]}
        testID="factory-prepare-activity"
      >
        {activity}
      </Text>
      {working ? (
        <View
          accessibilityRole="progressbar"
          accessibilityLabel={activity}
          style={[styles.track, { backgroundColor: theme.colors.surface1 }]}
          testID="factory-prepare-bar"
        >
          <Animated.View style={[styles.bar, { left: barShift, backgroundColor: workingColor }]} />
        </View>
      ) : null}
      {message !== activity ? (
        <Text style={[styles.message, { color: theme.colors.foregroundMuted }]}>{message}</Text>
      ) : null}
      <View accessibilityLabel="Factory start steps" style={styles.stages}>
        {stages.map((item) => (
          <Text
            key={item.label}
            accessibilityLabel={`${item.label}: ${item.detail}`}
            style={[
              styles.stage,
              { color: theme.colors.foregroundMuted },
              item.state === "current" && { color: workingColor, fontWeight: "600" },
            ]}
          >
            {item.state === "complete" ? "✓" : item.state === "current" ? "●" : "○"} {item.label} ·{" "}
            {item.detail}
          </Text>
        ))}
      </View>
      {children}
    </View>
  );
}

function createStyles(theme: PluginTheme) {
  const typography = factoryTypography(theme);
  return {
    headerRow: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 10,
      minHeight: 28,
    },
    workingBadge: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 6,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 0,
    },
    workingDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
    },
    workingLabel: {
      ...typography.ui,
      fontSize: typography.size(12),
      fontWeight: "600" as const,
    },
    elapsed: {
      ...typography.ui,
      fontSize: typography.size(13),
      fontWeight: "500" as const,
    },
    title: {
      ...typography.ui,
      fontSize: typography.size(20),
      fontWeight: "600" as const,
      marginTop: 12,
    },
    activity: {
      ...typography.ui,
      fontSize: typography.size(15),
      lineHeight: typography.size(22),
      marginTop: 8,
    },
    message: {
      ...typography.ui,
      fontSize: typography.size(13),
      lineHeight: typography.size(19),
      marginTop: 6,
    },
    track: {
      height: 4,
      borderRadius: 0,
      overflow: "hidden" as const,
      marginTop: 12,
    },
    bar: {
      position: "absolute" as const,
      width: "35%",
      height: 4,
      borderRadius: 0,
      backgroundColor: "transparent",
    },
    stages: { gap: 6, marginTop: 16 },
    stage: {
      ...typography.ui,
      fontSize: typography.size(13),
      lineHeight: typography.size(20),
    } satisfies TextStyle,
  } satisfies Record<string, ViewStyle | TextStyle>;
}
