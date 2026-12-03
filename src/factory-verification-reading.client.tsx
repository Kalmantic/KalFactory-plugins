import { type PluginTheme, useRpc } from "@openkals/plugin";
import React, { useEffect, useState } from "react";
import { Image, Pressable, ScrollView, Text, View } from "react-native";
import {
  BriefCheckMark,
  BriefIcon,
  BriefRing,
  type BriefIconName,
} from "./factory-brief-visuals.client";
import { type FloorStyles, QuietLinkButton } from "./factory-floor-kit.client";
import { factoryArtifactReadRpc } from "./factory-rpc.shared";
import { factoryTypography } from "./factory-typography.client";
import { factoryStatusColor } from "./factory-visual-signals.shared";
import { MarkdownText } from "./markdown-text.client";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import {
  verificationReading,
  type VerificationCheck,
  type VerificationCheckState,
  type VerificationRequirement,
  type VerificationReviewDetail,
} from "./projections/factory-verification-reading.shared";

/** Lines of prose stop here; rows may use the full column. */
const READING_MEASURE = 680;

export interface VerificationReadingPaneProps {
  theme: PluginTheme;
  styles: FloorStyles;
  compact: boolean;
  snapshot: FactorySnapshot | null;
  busy: boolean;
  cwd: string;
  onOpenWiki: () => void;
  actions?: React.ReactNode;
}

interface ReadingContext {
  theme: PluginTheme;
  styles: FloorStyles;
  compact: boolean;
}

/**
 * Verification as requirements. The verdict says in one line how many of the brief's
 * requirements are verified; each requirement opens to how it is tested and checked. Checks on
 * the running app follow, then documentation, which is never counted. Who ran each review sits
 * in a closed details area.
 */
export function VerificationReadingPane({
  theme,
  styles,
  compact,
  snapshot,
  cwd,
  onOpenWiki,
  actions,
}: VerificationReadingPaneProps) {
  const scope = `${cwd}:${snapshot?.factoryId ?? "none"}`;
  const reading = verificationReading(snapshot);
  const { verdict } = reading;
  const [opened, setOpened] = useState<{ scope: string; id: string | null } | null>(null);
  const [detailsOpen, setDetailsOpen] = useState<string | null>(null);
  const firstFailed =
    reading.requirements.find((item) => item.state === "failed")?.id ??
    reading.productChecks.find((check) => check.state === "failed")?.id ??
    null;
  const openId = opened?.scope === scope ? opened.id : firstFailed;
  const toggle = (id: string) => setOpened({ scope, id: id === openId ? null : id });
  const context: ReadingContext = { theme, styles, compact };
  const typography = factoryTypography(theme);
  const empty = verdict.tone === "empty";
  return (
    <ScrollView style={styles.main} testID="factory-verification-reading">
      <View
        style={[
          styles.pad,
          {
            width: "100%",
            maxWidth: 920,
            alignSelf: "center",
            gap: compact ? 28 : 36,
            paddingBottom: 48,
          },
        ]}
      >
        {actions}
        <VerdictBlock
          {...context}
          testID={empty ? "factory-verification-empty-state" : "factory-verification-status"}
          headline={verdict.headline}
          lead={verdict.lead}
          ring={
            verdict.requirements.total > 0
              ? { done: verdict.requirements.verified, total: verdict.requirements.total }
              : null
          }
        />

        {reading.requirements.length > 0 ? (
          <View style={{ gap: 8 }} testID="factory-verification-requirements">
            <ReadingSectionHeading {...context} icon="done" title="Requirements" />
            <View style={{ gap: 4 }}>
              {reading.requirements.map((item) => (
                <RequirementRow
                  key={`${scope}:${item.id}`}
                  {...context}
                  requirement={item}
                  open={openId === item.id}
                  onToggle={() => toggle(item.id)}
                />
              ))}
            </View>
          </View>
        ) : null}

        {reading.productChecks.length > 0 ? (
          <View style={{ gap: 8 }} testID="factory-verification-results">
            <ReadingSectionHeading
              {...context}
              icon="built"
              title={
                reading.requirements.length === 0
                  ? "Checks"
                  : reading.productChecks.some((check) => check.id.startsWith("agent:"))
                    ? "Other checks"
                    : "Checks on the running app"
              }
              aside={reading.productSummary}
              asideTestID="factory-verification-host-summary"
            />
            <View style={{ gap: 4 }}>
              {reading.productChecks.map((check) => (
                <CheckRow
                  key={`${scope}:${check.id}`}
                  {...context}
                  check={check}
                  open={openId === check.id}
                  onToggle={() => toggle(check.id)}
                  cwd={cwd}
                  scope={scope}
                  onOpenWiki={onOpenWiki}
                />
              ))}
            </View>
          </View>
        ) : null}

        {reading.documentation.length > 0 ? (
          <View style={{ gap: 8 }} testID="factory-verification-documentation">
            <ReadingSectionHeading
              {...context}
              icon="plan"
              title="Documentation"
              aside={reading.documentationSummary}
            />
            <View style={{ gap: 4 }}>
              {reading.documentation.map((check) => (
                <CheckRow
                  key={`${scope}:${check.id}`}
                  {...context}
                  check={check}
                  open={openId === check.id}
                  onToggle={() => toggle(check.id)}
                  cwd={cwd}
                  scope={scope}
                  onOpenWiki={onOpenWiki}
                />
              ))}
            </View>
          </View>
        ) : null}

        {reading.missing.length > 0 ? (
          <View style={{ gap: 6 }} testID="factory-verification-supporting-sources">
            {reading.missing.map((item) => (
              <View
                key={item.id}
                style={{ flexDirection: "row", gap: 12, alignItems: "flex-start" }}
                testID={`factory-verification-evidence-missing:${item.id}`}
              >
                <View style={{ marginTop: (typography.size(20) - 18) / 2 }}>
                  <BriefCheckMark theme={theme} state="open" />
                </View>
                <Text style={[styles.muted, { flex: 1, lineHeight: typography.size(20) }]}>
                  {item.text}
                </Text>
              </View>
            ))}
          </View>
        ) : null}

        {reading.reviewDetails.length > 0 ? (
          <View style={{ gap: 12 }}>
            <View style={{ alignSelf: "flex-start" }}>
              <QuietLinkButton
                styles={styles}
                label="Maker and Checker details"
                glyph={detailsOpen === scope ? "−" : "+"}
                expanded={detailsOpen === scope}
                testID="factory-verification-review-details"
                onPress={() => setDetailsOpen(detailsOpen === scope ? null : scope)}
              />
            </View>
            {detailsOpen === scope ? (
              <View style={{ gap: 20, maxWidth: READING_MEASURE }}>
                {reading.reviewDetails.map((detail) => (
                  <ReviewDetailBlock key={detail.id} styles={styles} detail={detail} />
                ))}
              </View>
            ) : null}
          </View>
        ) : null}

        <View style={{ gap: 8 }}>
          <View style={{ alignSelf: "flex-start" }}>
            <QuietLinkButton
              styles={styles}
              label={reading.hasTestPage ? "Open test cases in Wiki" : "Open Game Plan in Wiki"}
              glyph="→"
              testID="factory-verification-open-wiki"
              onPress={onOpenWiki}
            />
          </View>
          <Text style={[styles.muted, { fontSize: typography.size(12) }]}>
            Checks do not approve changes, merge a pull request, or publish the product.
          </Text>
        </View>
      </View>
    </ScrollView>
  );
}

/** The verdict both Verification and Output lead with: a ring, the line, and what to do next. */
export function VerdictBlock({
  theme,
  styles,
  compact,
  headline,
  lead,
  ring,
  testID,
}: ReadingContext & {
  headline: string;
  lead: string | null;
  ring: { done: number; total: number } | null;
  testID?: string;
}) {
  const typography = factoryTypography(theme);
  const [first, ...more] = headline.split(" · ");
  const rest = more.join(" · ");
  return (
    <View testID={testID} style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
      {ring ? (
        <BriefRing
          theme={theme}
          ratio={ring.done / ring.total}
          label={`${String(ring.done)}/${String(ring.total)}`}
          labelStyle={[styles.body, { fontWeight: "500", fontSize: typography.size(13) }]}
          accessibilityLabel={headline}
          size={compact ? 56 : 64}
        />
      ) : null}
      <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
        <Text
          accessibilityRole="header"
          testID="factory-verification-verdict"
          style={[
            styles.headline,
            {
              fontSize: typography.size(compact ? 20 : 24),
              lineHeight: typography.size(compact ? 28 : 32),
              marginBottom: 0,
            },
          ]}
        >
          {first}
          {rest ? (
            // On a wide pane the counts after the first sit a step smaller on the same line;
            // a phone wraps them, so they keep the headline's size there.
            <Text
              style={
                compact ? null : { fontSize: typography.size(18), lineHeight: typography.size(32) }
              }
            >{` · ${rest}`}</Text>
          ) : null}
        </Text>
        {lead ? <Text style={[styles.muted, { maxWidth: READING_MEASURE }]}>{lead}</Text> : null}
      </View>
    </View>
  );
}

export function ReadingSectionHeading({
  theme,
  styles,
  icon,
  title,
  aside,
  asideTestID,
}: ReadingContext & {
  icon: BriefIconName;
  title: string;
  aside?: string | null;
  asideTestID?: string;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: 8,
        rowGap: 2,
        minHeight: 32,
      }}
    >
      <BriefIcon name={icon} color={theme.colors.foregroundMuted} />
      <Text accessibilityRole="header" style={[styles.body, { fontWeight: "500" }]}>
        {title}
      </Text>
      {aside ? (
        <Text testID={asideTestID} style={[styles.muted, { flexShrink: 1 }]}>
          {aside}
        </Text>
      ) : null}
    </View>
  );
}

export type ReadingMarkState = "verified" | "failed" | "waiting" | "open";

/** A result as a mark that reads in grayscale: a filled tick, a ring with a bar, a ring, a faint ring. */
export function ReadingMark({ theme, state }: { theme: PluginTheme; state: ReadingMarkState }) {
  if (state === "verified") return <BriefCheckMark theme={theme} state="verified" />;
  if (state === "open") return <BriefCheckMark theme={theme} state="open" />;
  const color = factoryStatusColor(theme, state === "failed" ? "danger" : "warning");
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={{
        width: 18,
        height: 18,
        borderRadius: 9,
        borderWidth: 1.5,
        borderColor: color,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {state === "failed" ? (
        <>
          <View style={{ width: 2, height: 6, borderRadius: 1, backgroundColor: color }} />
          <View
            style={{ width: 2, height: 2, borderRadius: 1, backgroundColor: color, marginTop: 1 }}
          />
        </>
      ) : (
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} />
      )}
    </View>
  );
}

export function readingStateColor(theme: PluginTheme, state: ReadingMarkState): string {
  if (state === "verified") return factoryStatusColor(theme, "success");
  if (state === "failed") return factoryStatusColor(theme, "danger");
  if (state === "waiting") return factoryStatusColor(theme, "warning");
  return theme.colors.foregroundMuted;
}

function checkMark(state: VerificationCheckState): ReadingMarkState {
  if (state === "passed") return "verified";
  if (state === "failed") return "failed";
  if (state === "waiting") return "waiting";
  return "open";
}

/** The pressable line of a row: mark, label, state, and the glyph that says it opens. */
function RowHeader({
  theme,
  styles,
  compact,
  mark,
  label,
  stateLabel,
  note,
  open,
  onToggle,
}: ReadingContext & {
  mark: ReadingMarkState;
  label: string;
  stateLabel: string;
  note: string | null;
  open: boolean;
  onToggle: () => void;
}) {
  const typography = factoryTypography(theme);
  const line = typography.size(20);
  const color = readingStateColor(theme, mark);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label} — ${stateLabel}`}
      accessibilityState={{ expanded: open }}
      aria-expanded={open}
      onPress={onToggle}
      style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, paddingVertical: 6 }}
    >
      {/* The mark is 18 tall; this centers it on the label's first line at any font size. */}
      <View style={{ marginTop: (line - 18) / 2 }}>
        <ReadingMark theme={theme} state={mark} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={[styles.body, { lineHeight: line }]}>{label}</Text>
        {/* On a phone a passed row's filled tick says it; the others name their state. */}
        {compact && mark !== "verified" ? (
          <Text style={[styles.muted, { color }]}>{stateLabel}</Text>
        ) : null}
        {note && !open ? (
          <Text style={styles.muted} numberOfLines={2}>
            {note}
          </Text>
        ) : null}
      </View>
      {compact ? null : (
        <Text style={[styles.muted, { color, width: 184, textAlign: "right", lineHeight: line }]}>
          {stateLabel}
        </Text>
      )}
      <Text style={[styles.muted, { width: 12, textAlign: "center", lineHeight: line }]}>
        {open ? "−" : "+"}
      </Text>
    </Pressable>
  );
}

function RequirementRow({
  theme,
  styles,
  compact,
  requirement,
  open,
  onToggle,
}: ReadingContext & {
  requirement: VerificationRequirement;
  open: boolean;
  onToggle: () => void;
}) {
  const context: ReadingContext = { theme, styles, compact };
  const typography = factoryTypography(theme);
  const mark: ReadingMarkState =
    requirement.state === "verified"
      ? "verified"
      : requirement.state === "failed"
        ? "failed"
        : "waiting";
  return (
    <View testID={`factory-verification-requirement-${requirement.id}`}>
      <RowHeader
        {...context}
        mark={mark}
        label={requirement.label}
        stateLabel={requirement.stateLabel}
        note={requirement.reason}
        open={open}
        onToggle={onToggle}
      />
      {open ? (
        <View style={{ gap: 16, paddingLeft: 30, paddingTop: 4, paddingBottom: 12 }}>
          {/* A reason that is a review's finding is said once, under that review. */}
          {requirement.reason &&
          !requirement.checks.some(
            (check) =>
              check.detail === requirement.reason || check.findings.includes(requirement.reason!),
          ) ? (
            <Text style={[styles.body, { maxWidth: READING_MEASURE }]}>{requirement.reason}</Text>
          ) : null}
          {requirement.test ? (
            <View style={{ gap: 4, maxWidth: READING_MEASURE }}>
              <Text style={styles.muted}>How it is tested</Text>
              <MarkdownText
                theme={theme}
                source={requirement.test}
                textStyle={[styles.body, { lineHeight: typography.size(22) }]}
                density="compact"
                maxBlocks={6}
              />
            </View>
          ) : null}
          <View style={{ gap: 8 }}>
            <Text style={styles.muted}>How it was checked</Text>
            {requirement.checks.length === 0 ? (
              <Text style={styles.body}>No review covers this requirement yet.</Text>
            ) : (
              requirement.checks.map((check) => (
                <View
                  key={check.id}
                  style={{ gap: 6 }}
                  testID={`factory-verification-check-${requirement.id}-${check.id}`}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                    <ReadingMark theme={theme} state={checkMark(check.state)} />
                    <Text style={[styles.body, { flexShrink: 1 }]}>
                      {check.title}
                      <Text
                        style={[
                          styles.muted,
                          { color: readingStateColor(theme, checkMark(check.state)) },
                        ]}
                      >{` · ${check.stateLabel}`}</Text>
                    </Text>
                  </View>
                  <CheckEvidence styles={styles} check={check} />
                </View>
              ))
            )}
          </View>
        </View>
      ) : null}
    </View>
  );
}

function CheckEvidence({ styles, check }: { styles: FloorStyles; check: VerificationCheck }) {
  return (
    <View style={{ gap: 6, paddingLeft: 28, maxWidth: READING_MEASURE + 28 }}>
      {check.detail ? (
        <Text selectable style={styles.muted}>
          {check.detail}
        </Text>
      ) : null}
      {check.findings.map((finding, index) => (
        <Text
          key={`${check.id}:finding:${String(index)}`}
          selectable
          style={finding.startsWith("Fixed") ? styles.muted : styles.body}
        >
          {finding}
        </Text>
      ))}
    </View>
  );
}

function CheckRow({
  theme,
  styles,
  compact,
  check,
  open,
  onToggle,
  cwd,
  scope,
  onOpenWiki,
}: ReadingContext & {
  check: VerificationCheck;
  open: boolean;
  onToggle: () => void;
  cwd: string;
  scope: string;
  onOpenWiki: () => void;
}) {
  const image = useEvidenceImage(cwd, scope, open && check.image ? check.path : null);
  return (
    <View testID={`factory-verification-evidence-${check.id}`}>
      <RowHeader
        theme={theme}
        styles={styles}
        compact={compact}
        mark={checkMark(check.state)}
        label={check.title}
        stateLabel={check.stateLabel}
        note={check.state === "passed" ? null : (check.findings.at(-1) ?? null)}
        open={open}
        onToggle={onToggle}
      />
      {open ? (
        <View style={{ gap: 12, paddingLeft: 30, paddingTop: 4, paddingBottom: 12 }}>
          {check.detail ? (
            <Text selectable style={[styles.body, { maxWidth: READING_MEASURE }]}>
              {check.detail}
            </Text>
          ) : null}
          {check.findings.map((finding, index) => (
            <Text
              key={`${check.id}:finding:${String(index)}`}
              selectable
              style={[styles.body, { maxWidth: READING_MEASURE }]}
            >
              {finding}
            </Text>
          ))}
          {check.counted ? null : (
            <Text style={styles.muted}>A second copy of this result; counted once.</Text>
          )}
          {image.loading ? <Text style={styles.muted}>Loading the screenshot…</Text> : null}
          {image.uri ? (
            <Image
              accessibilityIgnoresInvertColors
              accessibilityLabel={check.title}
              source={{ uri: image.uri }}
              style={{
                width: "100%",
                height: compact ? 220 : 360,
                backgroundColor: theme.colors.surface1,
              }}
              resizeMode="contain"
            />
          ) : null}
          {image.error ? (
            <Text accessibilityRole="alert" style={styles.danger}>
              {image.error}
            </Text>
          ) : null}
          {check.path ? (
            <Text selectable style={styles.term}>
              {check.path}
            </Text>
          ) : null}
          {check.opensWiki ? (
            <View style={{ alignSelf: "flex-start" }}>
              <QuietLinkButton styles={styles} label="Open Wiki" glyph="→" onPress={onOpenWiki} />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function ReviewDetailBlock({
  styles,
  detail,
}: {
  styles: FloorStyles;
  detail: VerificationReviewDetail;
}) {
  return (
    <View style={{ gap: 6 }} testID={`factory-verification-pair-${detail.id}`}>
      <Text style={[styles.body, { fontWeight: "500" }]}>{detail.gate}</Text>
      <Text style={styles.body}>{detail.people}</Text>
      <Text style={styles.muted}>{detail.independence}</Text>
      <Text style={styles.body} testID={`factory-verification-finding-${detail.id}`}>
        <Text style={styles.muted}>Found · </Text>
        {detail.found}
      </Text>
      <Text style={styles.body}>
        <Text style={styles.muted}>Outcome · </Text>
        {detail.outcome}
      </Text>
    </View>
  );
}

function useEvidenceImage(cwd: string, scope: string, path: string | null) {
  const read = useRpc(factoryArtifactReadRpc);
  const [result, setResult] = useState<{
    key: string;
    uri: string | null;
    error: string | null;
  } | null>(null);
  const key = JSON.stringify([cwd, scope, path]);
  useEffect(() => {
    let cancelled = false;
    if (!path) return;
    void read({ cwd, path })
      .then((response) => {
        if (cancelled) return;
        setResult({
          key,
          uri: response.ok && response.uri ? response.uri : null,
          error:
            response.ok && response.uri
              ? null
              : "Recorded screenshot is unavailable. This does not count as passed evidence.",
        });
      })
      .catch(() => {
        if (!cancelled)
          setResult({
            key,
            uri: null,
            error: "Could not load the recorded screenshot. Check the host connection and retry.",
          });
      });
    return () => {
      cancelled = true;
    };
  }, [cwd, key, path, read]);
  return {
    loading: Boolean(path && result?.key !== key),
    uri: path && result?.key === key ? result.uri : null,
    error: path && result?.key === key ? result.error : null,
  };
}
