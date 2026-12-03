import { useRpc, type PluginWorkspacePanelProps } from "@openkals/plugin";
import { useEffect, useState } from "react";
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type ColorValue,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { ProviderMark } from "../factory-provider-mark.client";
import { factoryIntakeProviderReadinessRpc } from "./contracts.shared";

type Finding = {
  providerId: string;
  state: "ready" | "checking" | "needs_attention" | "unavailable";
  action: "none" | "sign_in" | "choose_provider" | "setup";
  blocking: boolean;
  detail: string | null;
};

export type ProviderStartBlocker = {
  reason: string;
  actionLabel: string | null;
  providerId: string | null;
};

export const PROVIDER_CHECKING_BLOCKER: ProviderStartBlocker = {
  reason: "Checking provider readiness before starting.",
  actionLabel: null,
  providerId: null,
};

const PROVIDER_CHECK_FAILED_BLOCKER: ProviderStartBlocker = {
  reason: "Could not check provider readiness. Retry the check before starting.",
  actionLabel: null,
  providerId: null,
};

function startBlocker(findings: readonly Finding[], blocked: boolean): ProviderStartBlocker | null {
  if (!blocked) return null;
  const finding = findings.find((item) => item.blocking);
  if (!finding) {
    if (findings.some((item) => item.state === "checking")) return PROVIDER_CHECKING_BLOCKER;
    return {
      reason: "No provider is ready to start this Factory.",
      actionLabel: "Choose provider",
      providerId: null,
    };
  }
  if (finding.action === "sign_in") {
    return {
      reason: `To start, sign in to ${finding.providerId}.`,
      actionLabel: `Sign in to ${finding.providerId}`,
      providerId: finding.providerId,
    };
  }
  if (finding.state === "needs_attention") {
    return {
      reason: `Required ${finding.providerId} provider has no available quota.`,
      actionLabel: "Choose provider",
      providerId: null,
    };
  }
  return {
    reason: `Required ${finding.providerId} provider is unavailable.`,
    actionLabel: "Choose provider",
    providerId: null,
  };
}

export function ReviewProviderLines({
  cwd,
  intakeId,
  readinessKey,
  host,
  styles,
  onBlocked,
}: {
  cwd: string;
  intakeId: string;
  readinessKey: string;
  host: PluginWorkspacePanelProps["host"];
  styles: {
    button: ViewStyle;
    content: ViewStyle;
    body: TextStyle & { color: ColorValue };
    muted: TextStyle;
    providerRow: ViewStyle;
    providerPrimaryRow: ViewStyle;
    providerPrimaryText: TextStyle & { color: ColorValue };
    providerAttentionText: TextStyle & { color: ColorValue };
  };
  onBlocked: (readinessKey: string, blocker: ProviderStartBlocker | null) => void;
}) {
  const readinessRpc = useRpc(factoryIntakeProviderReadinessRpc);
  const openProviderSetup = (host as { openProviderSetup?: (providerId: string | null) => void })
    .openProviderSetup;
  const [findings, setFindings] = useState<Finding[]>([]);
  const [fallback, setFallback] = useState<string | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [canRecheck, setCanRecheck] = useState(false);
  const [retry, setRetry] = useState(0);
  const [retryFocused, setRetryFocused] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFindings([]);
    setFallback(null);
    setCheckError(null);
    setCanRecheck(false);
    setRetryFocused(false);
    onBlocked(readinessKey, PROVIDER_CHECKING_BLOCKER);
    void readinessRpc({ cwd, intakeId })
      .then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          setFindings([]);
          setFallback(null);
          setCheckError(result.message ?? "Provider readiness could not be checked.");
          setCanRecheck(false);
          onBlocked(readinessKey, PROVIDER_CHECK_FAILED_BLOCKER);
          return;
        }
        setFindings(result.findings);
        setFallback(result.fallbackProviderId);
        setCheckError(null);
        setCanRecheck(
          result.startBlocked || result.findings.some((finding) => finding.state === "checking"),
        );
        onBlocked(readinessKey, startBlocker(result.findings, result.startBlocked));
      })
      .catch(() => {
        if (cancelled) return;
        setFindings([]);
        setFallback(null);
        setCheckError("Provider readiness could not be checked.");
        setCanRecheck(false);
        onBlocked(readinessKey, PROVIDER_CHECK_FAILED_BLOCKER);
      });
    return () => {
      cancelled = true;
    };
  }, [cwd, intakeId, readinessKey, onBlocked, readinessRpc, retry]);

  if (findings.length === 0 && !fallback && !checkError && !canRecheck) return null;
  const primaryBlockingFinding = findings.find((finding) => finding.blocking);
  return (
    <ScrollView style={styles.content} keyboardShouldPersistTaps="handled">
      {checkError ? (
        <View accessibilityRole="alert" style={styles.providerRow}>
          <Text style={styles.muted}>{checkError}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Retry provider check"
            testID="factory-provider-check-retry"
            onFocus={() => setRetryFocused(true)}
            onBlur={() => setRetryFocused(false)}
            onPress={() => setRetry((count) => count + 1)}
            style={[
              styles.button,
              {
                alignSelf: "flex-start",
                borderWidth: 2,
                borderColor: retryFocused ? styles.body.color : "transparent",
              },
            ]}
          >
            <Text style={styles.body}>Retry provider check</Text>
          </Pressable>
        </View>
      ) : null}
      {findings.map((finding) => {
        const primary = finding === primaryBlockingFinding;
        const attention = !primary && isAttentionFinding(finding);
        const textStyle = primary
          ? styles.providerPrimaryText
          : attention
            ? styles.providerAttentionText
            : styles.body;
        const detailStyle = primary
          ? styles.providerPrimaryText
          : attention
            ? styles.providerAttentionText
            : styles.muted;
        return (
          <View
            key={finding.providerId}
            accessibilityLabel={`${finding.providerId} provider readiness`}
            style={[styles.providerRow, primary && styles.providerPrimaryRow]}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <ProviderMark provider={finding.providerId} color={textStyle.color} />
              <Text style={textStyle}>
                {finding.providerId} · {labelFor(finding.state)}
              </Text>
            </View>
            {finding.detail && finding.action !== "none" && openProviderSetup ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={finding.detail}
                onPress={() => openProvider(openProviderSetup, finding)}
              >
                <Text style={detailStyle}>{finding.detail}</Text>
              </Pressable>
            ) : finding.detail ? (
              <Text style={detailStyle}>{finding.detail}</Text>
            ) : null}
          </View>
        );
      })}
      {fallback ? (
        <View accessibilityLabel={`${fallback} fallback provider`} style={styles.providerRow}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <ProviderMark provider={fallback} color={styles.body.color} />
            <Text style={styles.body}>Fallback: {fallback}</Text>
          </View>
        </View>
      ) : null}
      {canRecheck ? (
        <View style={styles.providerRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Check providers again"
            testID="factory-provider-check-again"
            onFocus={() => setRetryFocused(true)}
            onBlur={() => setRetryFocused(false)}
            onPress={() => setRetry((count) => count + 1)}
            style={[
              styles.button,
              {
                alignSelf: "flex-start",
                borderWidth: 2,
                borderColor: retryFocused ? styles.body.color : "transparent",
              },
            ]}
          >
            <Text style={styles.body}>Check providers again</Text>
          </Pressable>
        </View>
      ) : null}
    </ScrollView>
  );
}

function isAttentionFinding(finding: Finding): boolean {
  return finding.blocking || finding.state === "needs_attention" || finding.state === "unavailable";
}

function labelFor(state: Finding["state"]): string {
  if (state === "ready") return "Ready";
  if (state === "checking") return "Checking...";
  if (state === "needs_attention") return "Needs attention";
  return "Unavailable";
}

function openProvider(opener: (providerId: string | null) => void, finding: Finding): void {
  if (finding.action === "choose_provider") {
    opener(null);
    return;
  }
  opener(finding.providerId === "catalog" ? null : finding.providerId);
}
