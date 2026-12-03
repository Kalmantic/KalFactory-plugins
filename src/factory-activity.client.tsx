import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing } from "react-native";
import type { FloorStyles } from "./factory-floor-kit.client";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import {
  claimCompletionPulseToken,
  deriveFactoryActivityTransition,
  factoryActivityFrame,
  factoryActivityToken,
  isNewFactoryActivityFrame,
  reconcileFactoryActivityNotices,
  retainActivityEvents,
  retainCompletionPulseClaims,
  type FactoryActivityEvent,
  type FactoryActivityFrame,
} from "./projections/factory-activity.shared";

const NOTICE_TTL_MS = 5_200;
const PULSE_TTL_MS = 900;
const MAX_NOTICES = 3;

export interface FactoryActivityNotice extends FactoryActivityEvent {
  expiresAt: number;
}

interface FactoryActivityState {
  frame: FactoryActivityFrame | null;
  notices: readonly FactoryActivityNotice[];
  pulseTokens: Readonly<Record<string, string>>;
  pulseExpiries: Readonly<Record<string, number>>;
}

type FactoryActivityAction =
  | { type: "observe"; frame: FactoryActivityFrame; observedAt: number }
  | { type: "dismiss"; id: string }
  | { type: "expire"; now: number }
  | { type: "reset" };

const INITIAL_ACTIVITY_STATE: FactoryActivityState = {
  frame: null,
  notices: [],
  pulseTokens: {},
  pulseExpiries: {},
};

export function useFactoryActivity() {
  const [state, dispatch] = useReducer(reduceFactoryActivity, INITIAL_ACTIVITY_STATE);
  const pulseClaims = useRef<Readonly<Record<string, string>>>({});
  const pulseFactoryId = useRef<string | null>(null);

  useEffect(() => {
    const noticeExpiry = state.notices.reduce(
      (earliest, notice) => Math.min(earliest, notice.expiresAt),
      Number.POSITIVE_INFINITY,
    );
    const pulseExpiry = Object.values(state.pulseExpiries).reduce(
      (earliest, expiresAt) => Math.min(earliest, expiresAt),
      Number.POSITIVE_INFINITY,
    );
    const nextExpiry = Math.min(noticeExpiry, pulseExpiry);
    if (!Number.isFinite(nextExpiry)) {
      return;
    }
    const timer = setTimeout(
      () => dispatch({ type: "expire", now: Date.now() }),
      Math.max(0, nextExpiry - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [state.notices, state.pulseExpiries]);

  const observeSnapshot = useCallback((snapshot: FactorySnapshot) => {
    if (pulseFactoryId.current !== snapshot.factoryId) {
      pulseClaims.current = {};
      pulseFactoryId.current = snapshot.factoryId;
    }
    pulseClaims.current = retainCompletionPulseClaims(
      pulseClaims.current,
      snapshot.watch.tasks.map((task) => task.id),
    );
    dispatch({ type: "observe", frame: factoryActivityFrame(snapshot), observedAt: Date.now() });
  }, []);
  const dismissNotice = useCallback((id: string) => dispatch({ type: "dismiss", id }), []);
  const claimCompletionPulse = useCallback((taskId: string, token: string | null) => {
    const claim = claimCompletionPulseToken(pulseClaims.current, taskId, token);
    pulseClaims.current = claim.claims;
    return claim.claimed;
  }, []);
  const resetActivity = useCallback(() => {
    pulseClaims.current = {};
    pulseFactoryId.current = null;
    dispatch({ type: "reset" });
  }, []);

  return {
    notices: state.notices,
    pulseTokens: state.pulseTokens,
    claimCompletionPulse,
    observeSnapshot,
    dismissNotice,
    resetActivity,
  };
}

function reduceFactoryActivity(
  state: FactoryActivityState,
  action: FactoryActivityAction,
): FactoryActivityState {
  if (action.type === "reset") {
    return INITIAL_ACTIVITY_STATE;
  }
  if (action.type === "dismiss") {
    return { ...state, notices: state.notices.filter((notice) => notice.id !== action.id) };
  }
  if (action.type === "expire") {
    const pulseTokens: Record<string, string> = {};
    const pulseExpiries: Record<string, number> = {};
    for (const [taskId, expiresAt] of Object.entries(state.pulseExpiries)) {
      if (expiresAt <= action.now) {
        continue;
      }
      const token = state.pulseTokens[taskId];
      if (token) {
        pulseTokens[taskId] = token;
        pulseExpiries[taskId] = expiresAt;
      }
    }
    return {
      ...state,
      notices: state.notices.filter((notice) => notice.expiresAt > action.now),
      pulseTokens,
      pulseExpiries,
    };
  }
  if (state.frame && state.frame.factoryId !== action.frame.factoryId) {
    return { frame: action.frame, notices: [], pulseTokens: {}, pulseExpiries: {} };
  }
  if (state.frame && !isNewFactoryActivityFrame(state.frame, action.frame)) {
    return state;
  }

  const transition = deriveFactoryActivityTransition(state.frame, action.frame);
  const activeNotices = state.notices.filter((notice) => notice.expiresAt > action.observedAt);
  const existingIds = new Set(activeNotices.map((notice) => notice.id));
  const nextNotices = transition.events
    .filter((event) => !existingIds.has(event.id))
    .map((event) => ({ ...event, expiresAt: action.observedAt + NOTICE_TTL_MS }));
  const notices = reconcileFactoryActivityNotices(
    retainActivityEvents([...activeNotices, ...nextNotices], MAX_NOTICES),
    action.frame.status,
  );
  const pulseTokens = { ...state.pulseTokens };
  const pulseExpiries = { ...state.pulseExpiries };
  for (const taskId of transition.completedTaskIds) {
    pulseTokens[taskId] = `${factoryActivityToken(action.frame)}:${taskId}`;
    pulseExpiries[taskId] = action.observedAt + PULSE_TTL_MS;
  }
  return { frame: action.frame, notices, pulseTokens, pulseExpiries };
}

export function useReducedMotionPreference(): boolean {
  const [reducedMotion, setReducedMotion] = useState(true);
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => {
        if (active) {
          setReducedMotion(value);
        }
      })
      .catch(() => {
        if (active) {
          setReducedMotion(true);
        }
      });
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (value) => {
      setReducedMotion(value);
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);
  return reducedMotion;
}

export function StationCompletionPulse({
  styles,
  taskId,
  token,
  reducedMotion,
  claimPulse,
}: {
  styles: FloorStyles;
  taskId: string;
  token: string | null;
  reducedMotion: boolean;
  claimPulse: (taskId: string, token: string | null) => boolean;
}) {
  const opacity = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    opacity.stopAnimation();
    opacity.setValue(0);
    const claimed = claimPulse(taskId, token);
    if (!claimed || reducedMotion) {
      return;
    }
    const animation = Animated.sequence([
      Animated.timing(opacity, {
        toValue: 0.78,
        duration: 140,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      }),
      Animated.timing(opacity, {
        toValue: 0,
        duration: 620,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      }),
    ]);
    animation.start();
    return () => animation.stop();
  }, [claimPulse, opacity, reducedMotion, taskId, token]);
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.termCompletionPulse, { opacity }]}
    />
  );
}
