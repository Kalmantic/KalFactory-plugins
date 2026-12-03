import type { PluginTheme } from "@openkals/plugin";
import React, { useState } from "react";
import { Linking, Pressable, ScrollView, Text, View } from "react-native";
import {
  BriefCheckMark,
  BriefDeliverableMark,
  BriefIcon,
  BriefRing,
  BriefStepDot,
  type BriefIconName,
} from "./factory-brief-visuals.client";
import { FactoryDocument } from "./factory-document-preview.client";
import { PrimaryButton, QuietLinkButton, type FloorStyles } from "./factory-floor-kit.client";
import { factoryTypography } from "./factory-typography.client";
import { factoryStatusColor, factoryStatusTone } from "./factory-visual-signals.shared";
import { MarkdownText, withoutDocumentTitle } from "./markdown-text.client";
import type { BriefContinueTarget } from "./projections/factory-brief.shared";
import {
  BRIEF_DELIVERABLE_LABELS,
  BRIEF_DONE_LABELS,
  BRIEF_STEP_LABELS,
  briefBlockMarkdown,
  briefReading,
  briefSupportingLabel,
  type BriefActor,
  type BriefDetail,
  type BriefDone,
  type BriefLink,
  type BriefPhase,
  type BriefPlan,
  type BriefReading,
} from "./projections/factory-brief-reading.shared";
import type { WikiBlock, WikiSectionId } from "./projections/factory-knowledge.shared";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";

/** Lines of prose stop here; the table and the visuals may use the full column. */
const READING_MEASURE = 680;

interface BriefContext {
  theme: PluginTheme;
  styles: FloorStyles;
  compact: boolean;
}

type BriefTab = "overview" | "plan" | "done" | "full";

/** A phone shows the short name, so all four tabs and the next action fit one row. */
const BRIEF_TABS: readonly { id: BriefTab; label: string; short: string }[] = [
  { id: "overview", label: "Overview", short: "Overview" },
  { id: "plan", label: "Project plan", short: "Plan" },
  { id: "done", label: "What defines done", short: "Done" },
  { id: "full", label: "Full brief", short: "Brief" },
];

/**
 * The Brief as a short report in four tabs. Overview says what is built and for whom, the
 * project plan says what reaches the customer when, done says how it is checked, and the
 * full brief holds the request itself. A tab with nothing recorded says so in one line.
 */
export function BriefReadingPane({
  theme,
  styles,
  compact,
  platform,
  snapshot,
  busy,
  factoryName,
  onContinue,
}: {
  theme: PluginTheme;
  styles: FloorStyles;
  compact: boolean;
  platform: "ios" | "android" | "web";
  snapshot: FactorySnapshot | null;
  busy: boolean;
  factoryName?: string | null;
  /** `wikiSection` names the Wiki page a link is about, when the target is Wiki. */
  onContinue: (target: BriefContinueTarget, wikiSection?: WikiSectionId) => void;
}) {
  const reading = briefReading(snapshot, factoryName);
  const { brief } = reading;
  // Another run opens on its Overview, not on the tab the last one was left at.
  const [selection, setSelection] = useState<{ run: string | null; tab: BriefTab }>({
    run: snapshot?.factoryId ?? null,
    tab: "overview",
  });
  const tab = selection.run === (snapshot?.factoryId ?? null) ? selection.tab : "overview";
  const context: BriefContext = { theme, styles, compact };
  const typography = factoryTypography(theme);
  const prose = [styles.body, { lineHeight: typography.size(22) }];
  // The selected tab's ground grows outward so its label stays on the report's left rail.
  const tabs = (
    <View
      accessibilityRole="tablist"
      accessibilityLabel="Brief sections"
      style={{ flexDirection: "row", flexWrap: compact ? "nowrap" : "wrap", gap: 4 }}
    >
      {BRIEF_TABS.map((item) => {
        const on = item.id === tab;
        return (
          <Pressable
            key={item.id}
            testID={`factory-brief-tab-${item.id}`}
            accessibilityRole="tab"
            accessibilityLabel={item.label}
            accessibilityState={{ selected: on }}
            aria-selected={on}
            onPress={() => setSelection({ run: snapshot?.factoryId ?? null, tab: item.id })}
            style={[styles.tab, on ? styles.tabActive : null]}
          >
            <Text style={on ? styles.tabLabelActive : styles.tabLabel}>
              {compact ? item.short : item.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
  return (
    <ScrollView testID="factory-brief-reading" style={styles.main}>
      <View
        style={[
          styles.pad,
          {
            width: "100%",
            maxWidth: 920,
            alignSelf: "center",
            gap: compact ? 24 : 32,
            paddingBottom: 48,
          },
        ]}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: compact ? 12 : 16 }}>
          {compact ? (
            // A phone row scrolls sideways instead of wrapping the four tabs onto three lines.
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ flex: 1, marginLeft: -10 }}
            >
              {tabs}
            </ScrollView>
          ) : (
            <View style={{ flex: 1, minWidth: 0, marginLeft: -10 }}>{tabs}</View>
          )}
          <PrimaryButton
            styles={styles}
            label={reading.actionLabel}
            accessibilityLabel={`${reading.actionLabel}: ${brief.nextDecisionTitle}`}
            disabled={busy}
            testID="factory-brief-next-action"
            onPress={() => onContinue(brief.nextDecisionTarget)}
          />
        </View>

        {tab === "overview" ? <Overview {...context} reading={reading} prose={prose} /> : null}

        {tab === "plan" ? (
          <View style={{ gap: 16 }}>
            {reading.plan ? (
              <PlanSummary {...context} plan={reading.plan} prose={prose} />
            ) : (
              <EmptyLine styles={styles} text="No delivery plan recorded yet." />
            )}
            {reading.hasPlanPage ? (
              <QuietLinkButton
                styles={styles}
                label="Open project plan"
                glyph="→"
                testID="factory-brief-open-plan"
                onPress={() => onContinue("wiki", "plan")}
              />
            ) : null}
          </View>
        ) : null}

        {tab === "done" ? (
          <View style={{ gap: 16 }}>
            {reading.done ? (
              <DoneSummary {...context} done={reading.done} prose={prose} />
            ) : (
              <EmptyLine styles={styles} text="No done checklist recorded yet." />
            )}
            {reading.hasDonePage ? (
              <QuietLinkButton
                styles={styles}
                label="Open done checklists"
                glyph="→"
                testID="factory-brief-open-done"
                onPress={() => onContinue("wiki", "tests")}
              />
            ) : null}
          </View>
        ) : null}

        {tab === "full" ? (
          reading.detail ? (
            <FullBrief {...context} platform={platform} detail={reading.detail} />
          ) : (
            <EmptyLine styles={styles} text="No brief recorded yet." />
          )
        ) : null}
      </View>
    </ScrollView>
  );
}

function EmptyLine({ styles, text }: { styles: FloorStyles; text: string }) {
  return (
    <Text testID="factory-brief-empty" style={styles.muted}>
      {text}
    </Text>
  );
}

function Overview({
  theme,
  styles,
  compact,
  reading,
  prose,
}: BriefContext & {
  reading: BriefReading;
  prose: React.ComponentProps<typeof MarkdownText>["textStyle"];
}) {
  const context: BriefContext = { theme, styles, compact };
  const typography = factoryTypography(theme);
  const statusTone = reading.statusLine ? factoryStatusTone(reading.statusLine) : "neutral";
  return (
    <View testID="factory-brief-overview" style={{ gap: compact ? 32 : 40 }}>
      <View style={{ gap: 12 }}>
        <SectionHeading {...context} icon="built" title={reading.builtHeading} />
        <Text
          accessibilityRole="header"
          style={[
            styles.headline,
            {
              fontSize: typography.size(compact ? 26 : 32),
              lineHeight: typography.size(compact ? 34 : 40),
              marginBottom: 0,
            },
          ]}
        >
          {reading.title}
        </Text>
        {reading.summary ? (
          <View style={{ maxWidth: READING_MEASURE }}>
            <MarkdownText
              theme={theme}
              source={reading.summary}
              textStyle={prose}
              density="compact"
              testID="factory-brief-summary"
            />
          </View>
        ) : !reading.hasRequirement ? (
          <Text style={styles.muted}>No project requirement recorded yet</Text>
        ) : null}
        {reading.statusLine ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: 4,
                backgroundColor:
                  statusTone === "neutral"
                    ? theme.colors.foregroundMuted
                    : factoryStatusColor(theme, statusTone),
              }}
            />
            <Text testID="factory-brief-status" style={styles.muted}>
              {reading.statusLine}
            </Text>
          </View>
        ) : null}
        {reading.waitingOn ? (
          <Text style={[styles.body, { maxWidth: READING_MEASURE }]}>
            <Text style={styles.muted}>Waiting on you · </Text>
            {reading.waitingOn}
          </Text>
        ) : null}
      </View>

      {reading.personas.length > 0 || reading.audienceNote ? (
        <View style={{ gap: 12 }}>
          <SectionHeading {...context} icon="people" title="Who it is for" />
          {reading.personas.length > 0 ? (
            <View
              testID="factory-brief-personas"
              style={{ flexDirection: "row", flexWrap: "wrap", gap: compact ? 12 : 24 }}
            >
              {reading.personas.map((name, index) => (
                <Persona key={`${name}-${index}`} {...context} name={name} />
              ))}
            </View>
          ) : null}
          {reading.audienceNote ? (
            <View style={{ maxWidth: READING_MEASURE }}>
              <MarkdownText
                theme={theme}
                source={reading.audienceNote}
                textStyle={prose}
                density="compact"
                maxBlocks={6}
                testID="factory-brief-audience"
              />
            </View>
          ) : null}
        </View>
      ) : null}

      {reading.actors.length > 0 ? (
        <View style={{ gap: 12 }}>
          <SectionHeading {...context} icon="actors" title="How it helps each actor" />
          <ActorTable {...context} actors={reading.actors} />
        </View>
      ) : null}

      {reading.links.length > 0 ? (
        <View style={{ gap: 8 }}>
          <SectionHeading {...context} icon="links" title="Links" />
          <View testID="factory-brief-links">
            {reading.links.map((link) => (
              <BriefLinkRow key={link.id} styles={styles} compact={compact} link={link} />
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}

function SectionHeading({
  theme,
  styles,
  icon,
  title,
}: BriefContext & { icon: BriefIconName; title: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 32 }}>
      <BriefIcon name={icon} color={theme.colors.foregroundMuted} />
      <Text accessibilityRole="header" style={[styles.body, { fontWeight: "500" }]}>
        {title}
      </Text>
    </View>
  );
}

function Persona({ theme, styles, name }: BriefContext & { name: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <View
        accessible={false}
        style={{
          width: 28,
          height: 28,
          borderRadius: 14,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: theme.colors.surface1,
        }}
      >
        <Text style={[styles.muted, { fontWeight: "500" }]}>
          {(name.match(/[\p{L}\p{N}]/u)?.[0] ?? "·").toUpperCase()}
        </Text>
      </View>
      <Text style={styles.body}>{name}</Text>
    </View>
  );
}

function ActorTable({ theme, styles, compact, actors }: BriefContext & { actors: BriefActor[] }) {
  const helps = actors.some((actor) => actor.help);
  if (compact) {
    return (
      <View testID="factory-brief-actors" style={{ gap: 16 }}>
        {actors.map((actor, index) => (
          <View key={`${actor.name}-${index}`} style={{ gap: 4 }}>
            <Text style={[styles.body, { fontWeight: "500" }]}>{actor.name}</Text>
            <ActorCell theme={theme} styles={styles} label="Their job" text={actor.job} />
            {actor.help ? (
              <ActorCell theme={theme} styles={styles} label="How this helps" text={actor.help} />
            ) : null}
          </View>
        ))}
      </View>
    );
  }
  const row = { flexDirection: "row", gap: 24, paddingHorizontal: 12 } as const;
  return (
    // The header band grows outward so every cell's text stays on the section's left rail.
    <View testID="factory-brief-actors" style={{ gap: 4, marginHorizontal: -12 }}>
      <View
        style={[
          row,
          { paddingVertical: 8, borderRadius: 8, backgroundColor: theme.colors.surface1 },
        ]}
      >
        <Text style={[styles.muted, { flex: 1 }]}>Actor</Text>
        <Text style={[styles.muted, { flex: 2 }]}>Their job</Text>
        {helps ? <Text style={[styles.muted, { flex: 2 }]}>How this helps</Text> : null}
      </View>
      {actors.map((actor, index) => (
        <View key={`${actor.name}-${index}`} style={[row, { paddingVertical: 8 }]}>
          <Text style={[styles.body, { flex: 1, fontWeight: "500" }]}>{actor.name}</Text>
          <View style={{ flex: 2, minWidth: 0 }}>
            <MarkdownText
              theme={theme}
              source={actor.job}
              textStyle={styles.body}
              density="compact"
            />
          </View>
          {helps ? (
            <View style={{ flex: 2, minWidth: 0 }}>
              <MarkdownText
                theme={theme}
                source={actor.help ?? ""}
                textStyle={styles.body}
                density="compact"
              />
            </View>
          ) : null}
        </View>
      ))}
    </View>
  );
}

function ActorCell({
  theme,
  styles,
  label,
  text,
}: {
  theme: PluginTheme;
  styles: FloorStyles;
  label: string;
  text: string;
}) {
  return (
    <View style={{ gap: 2 }}>
      <Text style={styles.muted}>{label}</Text>
      <MarkdownText theme={theme} source={text} textStyle={styles.body} density="compact" />
    </View>
  );
}

function PlanSummary({
  theme,
  styles,
  compact,
  plan,
  prose,
}: BriefContext & {
  plan: BriefPlan;
  prose: React.ComponentProps<typeof MarkdownText>["textStyle"];
}) {
  const context: BriefContext = { theme, styles, compact };
  return (
    <View testID="factory-brief-plan" style={{ gap: compact ? 28 : 32 }}>
      {plan.progressLabel ? (
        <Text testID="factory-brief-plan-progress" style={styles.body}>
          {plan.progressLabel}
          {plan.estimateLabel ? (
            <Text style={styles.muted}>{` · ${plan.estimateLabel}`}</Text>
          ) : null}
        </Text>
      ) : null}
      {plan.phases.length > 0 ? (
        <View testID="factory-brief-phases">
          {plan.phases.map((phase, index) => (
            <PhaseBlock
              key={phase.id}
              {...context}
              phase={phase}
              number={index + 1}
              last={index === plan.phases.length - 1}
            />
          ))}
        </View>
      ) : null}
      {plan.note ? (
        <View style={{ maxWidth: READING_MEASURE }}>
          <MarkdownText
            theme={theme}
            source={plan.note}
            textStyle={prose}
            density="compact"
            maxBlocks={12}
            testID="factory-brief-plan-note"
          />
        </View>
      ) : null}
      {plan.howItRuns ? (
        <View style={{ gap: 8 }}>
          <SectionHeading {...context} icon="plan" title="How the run works" />
          <View style={{ maxWidth: READING_MEASURE }}>
            <MarkdownText
              theme={theme}
              source={plan.howItRuns}
              textStyle={prose}
              density="compact"
              maxBlocks={4}
              testID="factory-brief-how-it-runs"
            />
          </View>
        </View>
      ) : null}
      {plan.team.length > 0 ? <TeamBlock {...context} plan={plan} /> : null}
    </View>
  );
}

/** One delivery phase on a numbered rail, so the order of releases reads at a glance. */
function PhaseBlock({
  theme,
  styles,
  compact,
  phase,
  number,
  last,
}: BriefContext & { phase: BriefPhase; number: number; last: boolean }) {
  const typography = factoryTypography(theme);
  const firstLine = typography.size(20);
  const owners = phase.items.some((item) => item.owner);
  const byline = [
    phase.owner ? `Owned by ${phase.owner}` : null,
    phase.checkedBy ? `Checked by ${phase.checkedBy}` : null,
  ].filter((part): part is string => part !== null);
  return (
    <View testID={`factory-brief-phase-${phase.id}`} style={{ flexDirection: "row", gap: 12 }}>
      <View accessible={false} style={{ width: 24, alignItems: "center" }}>
        <View
          style={{
            width: 24,
            height: 24,
            borderRadius: 12,
            marginTop: (firstLine - 24) / 2,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: theme.colors.surface1,
          }}
        >
          <Text style={[styles.muted, { fontWeight: "500", fontSize: typography.size(12) }]}>
            {String(number)}
          </Text>
        </View>
        {last ? null : (
          <View
            style={{
              flex: 1,
              width: 2,
              marginTop: 4,
              borderRadius: 1,
              backgroundColor: theme.colors.surface1,
            }}
          />
        )}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 10, paddingBottom: last ? 0 : 28 }}>
        <View style={{ gap: 2 }}>
          <Text
            accessibilityRole="header"
            style={[styles.body, { fontWeight: "500", lineHeight: firstLine }]}
          >
            {phase.name}
          </Text>
          {phase.summary ? (
            <Text style={[styles.muted, { maxWidth: READING_MEASURE }]}>{phase.summary}</Text>
          ) : null}
        </View>
        {phase.items.length > 0 ? (
          <View style={{ gap: 8 }}>
            {phase.items.map((item) => (
              <View
                key={item.id}
                style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}
              >
                {/* The mark is 18 tall; this centers it on the label's first line at any font size. */}
                <View style={{ marginTop: (firstLine - 18) / 2 }}>
                  <BriefDeliverableMark theme={theme} state={item.state} />
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={[styles.body, { lineHeight: firstLine }]}>{item.label}</Text>
                  {compact && (item.owner || item.state) ? (
                    <Text style={styles.muted}>
                      {[item.owner, item.state ? BRIEF_DELIVERABLE_LABELS[item.state] : null]
                        .filter(Boolean)
                        .join(" · ")}
                    </Text>
                  ) : null}
                </View>
                {compact ? null : (
                  <>
                    {owners ? (
                      <Text
                        style={[styles.muted, { width: 112, lineHeight: firstLine }]}
                        numberOfLines={1}
                      >
                        {item.owner ?? ""}
                      </Text>
                    ) : null}
                    <Text
                      style={[
                        styles.muted,
                        { width: 96, textAlign: "right", lineHeight: firstLine },
                      ]}
                    >
                      {item.state ? BRIEF_DELIVERABLE_LABELS[item.state] : ""}
                    </Text>
                  </>
                )}
              </View>
            ))}
            {phase.more > 0 ? (
              <Text style={styles.muted}>{`and ${String(phase.more)} more in this phase`}</Text>
            ) : null}
          </View>
        ) : null}
        {byline.length > 0 ? <Text style={styles.muted}>{byline.join(" · ")}</Text> : null}
      </View>
    </View>
  );
}

/** The stations, last and quiet: who builds and checks, on which model, and where each stands. */
function TeamBlock({ theme, styles, compact, plan }: BriefContext & { plan: BriefPlan }) {
  const context: BriefContext = { theme, styles, compact };
  return (
    <View testID="factory-brief-team" style={{ gap: 8 }}>
      <SectionHeading {...context} icon="people" title="Who works on it" />
      <View style={{ gap: 6 }}>
        {plan.team.map((member) => (
          <View
            key={member.id}
            style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 24 }}
          >
            <BriefStepDot theme={theme} state={member.state} />
            <Text style={[styles.body, { flexShrink: 1 }]} numberOfLines={1}>
              {member.name}
              <Text style={styles.muted}>
                {` · ${member.role}${member.model ? ` · ${member.model}` : ""}`}
              </Text>
            </Text>
            <View style={{ flex: 1 }} />
            <Text style={styles.muted}>{BRIEF_STEP_LABELS[member.state]}</Text>
          </View>
        ))}
        {plan.teamMore > 0 ? (
          <Text style={styles.muted}>{`and ${String(plan.teamMore)} more on the Floor`}</Text>
        ) : null}
      </View>
    </View>
  );
}

function DoneSummary({
  theme,
  styles,
  compact,
  done,
  prose,
}: BriefContext & {
  done: BriefDone;
  prose: React.ComponentProps<typeof MarkdownText>["textStyle"];
}) {
  const typography = factoryTypography(theme);
  const rest = [
    done.human > 0 ? `${String(done.human)} for a human` : null,
    done.open > 0 ? `${String(done.open)} open` : null,
  ].filter((part): part is string => part !== null);
  const summary = `${String(done.verified)} of ${String(done.total)} verified`;
  return (
    <View testID="factory-brief-done" style={{ gap: 12 }}>
      {done.total > 0 ? (
        <View
          style={{
            flexDirection: compact ? "column" : "row",
            alignItems: compact ? "stretch" : "flex-start",
            gap: compact ? 16 : 32,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <BriefRing
              theme={theme}
              ratio={done.verified / done.total}
              label={`${String(done.verified)}/${String(done.total)}`}
              labelStyle={[styles.body, { fontWeight: "500", fontSize: typography.size(13) }]}
              accessibilityLabel={summary}
            />
            <View style={{ gap: 2 }}>
              <Text style={styles.body}>{summary}</Text>
              {rest.length > 0 ? <Text style={styles.muted}>{rest.join(" · ")}</Text> : null}
            </View>
          </View>
          <View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 8 }}>
            {done.items.map((item) => (
              <View
                key={item.id}
                style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}
              >
                {/* The mark is 18 tall; this centers it on the label's first line at any font size. */}
                <View style={{ marginTop: (typography.size(20) - 18) / 2 }}>
                  <BriefCheckMark theme={theme} state={item.state} />
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={[styles.body, { lineHeight: typography.size(20) }]}>
                    {item.label}
                  </Text>
                  {compact ? (
                    <Text style={styles.muted}>{BRIEF_DONE_LABELS[item.state]}</Text>
                  ) : null}
                </View>
                {compact ? null : (
                  <Text style={[styles.muted, { width: 96, textAlign: "right" }]}>
                    {BRIEF_DONE_LABELS[item.state]}
                  </Text>
                )}
              </View>
            ))}
            {done.more > 0 ? (
              <Text
                style={styles.muted}
              >{`and ${String(done.more)} more in the done checklists`}</Text>
            ) : null}
          </View>
        </View>
      ) : null}
      {done.note ? (
        <View style={{ maxWidth: READING_MEASURE }}>
          <MarkdownText
            theme={theme}
            source={done.note}
            textStyle={prose}
            density="compact"
            maxBlocks={6}
          />
        </View>
      ) : null}
      {done.gap ? (
        <Text
          style={[
            styles.body,
            { maxWidth: READING_MEASURE, color: factoryStatusColor(theme, "warning") },
          ]}
        >
          {done.gap}
        </Text>
      ) : null}
    </View>
  );
}

function BriefLinkRow({
  styles,
  compact,
  link,
}: {
  styles: FloorStyles;
  compact: boolean;
  link: BriefLink;
}) {
  return (
    <QuietLinkButton
      styles={styles}
      label={link.label}
      detail={link.display}
      stacked={compact}
      glyph="↗"
      accessibilityRole="link"
      accessibilityLabel={`${link.label}: ${link.display}`}
      testID={`factory-brief-link-${link.id}`}
      onPress={() => {
        void Linking.openURL(link.url);
      }}
    />
  );
}

function FullBrief({
  theme,
  styles,
  compact,
  platform,
  detail,
}: BriefContext & { platform: "ios" | "android" | "web"; detail: BriefDetail }) {
  const heading = [styles.body, { fontWeight: "500" as const }];
  return (
    <View testID="factory-brief-detail" style={{ gap: 32 }}>
      {detail.original ? (
        <View style={{ gap: 12 }}>
          <Text accessibilityRole="header" style={heading}>
            Original request
          </Text>
          <View testID="factory-brief-original-content">
            <FactoryDocument
              theme={theme}
              styles={styles}
              compact={compact}
              platform={platform}
              value={withoutDocumentTitle(detail.original)}
              editable={false}
              viewMode="preview"
              previewMinHeight={0}
            />
          </View>
        </View>
      ) : null}
      {detail.sections.map((section) => (
        <View key={section.id} style={{ gap: 16 }}>
          <Text accessibilityRole="header" style={heading}>
            {briefSupportingLabel(section)}
          </Text>
          {section.blocks.map((block, index) => (
            <BriefBlock
              key={`${block.path}-${index}`}
              block={block}
              value={briefBlockMarkdown(section, block)}
              styles={styles}
              theme={theme}
              compact={compact}
              platform={platform}
            />
          ))}
        </View>
      ))}
      {detail.designVsShipped ? (
        <View style={{ gap: 8, maxWidth: READING_MEASURE }}>
          <Text accessibilityRole="header" style={heading}>
            Design and shipped
          </Text>
          <Text style={styles.body}>
            <Text style={styles.muted}>Designed · </Text>
            {detail.designVsShipped.designed}
          </Text>
          <Text style={styles.body}>
            <Text style={styles.muted}>Shipped · </Text>
            {detail.designVsShipped.shipped}
          </Text>
        </View>
      ) : null}
      {detail.notice ? <Text style={styles.muted}>{detail.notice}</Text> : null}
    </View>
  );
}

function BriefBlock({
  block,
  value,
  styles,
  theme,
  compact,
  platform,
}: {
  block: WikiBlock;
  value: string;
  styles: FloorStyles;
  theme: PluginTheme;
  compact: boolean;
  platform: "ios" | "android" | "web";
}) {
  return (
    <View style={{ gap: 8 }}>
      <FactoryDocument
        theme={theme}
        styles={styles}
        compact={compact}
        platform={platform}
        value={value}
        editable={false}
        viewMode="preview"
        previewMinHeight={0}
      />
      <Text style={styles.muted}>Source · {block.path}</Text>
    </View>
  );
}
