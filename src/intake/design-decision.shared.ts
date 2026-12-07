const EXPERIENCE_SECTION = "Experience and visual direction";
const VALUE_LIMIT = 500;

const DESIGN_LABELS = [
  "Direction A:",
  "Direction A fit:",
  "Direction A tradeoff:",
  "Direction B:",
  "Direction B fit:",
  "Direction B tradeoff:",
  "Selected direction:",
  "Selection reason:",
  "Product system:",
  "System axis 1:",
  "System axis 2:",
  "Generic inheritance:",
  "Research scope:",
] as const;

export const STRUCTURED_DESIGN_DECISION_PROMPT_BLOCK = `Direction A: <distinct concrete direction name>
Direction A fit: <substantive fit that includes at least one exact distinctive word copied from Direction A's concrete name>
Direction A tradeoff: Risk — <substantive non-negated consequence that includes at least one exact distinctive word copied from Direction A's concrete name>
Direction B: <distinct concrete direction name>
Direction B fit: <substantive fit that includes at least one exact distinctive word copied from Direction B's concrete name>
Direction B tradeoff: Risk — <substantive non-negated consequence that includes at least one exact distinctive word copied from Direction B's concrete name>
Selected direction: <exactly A or B>
Selection reason: <substantive reason that names the selected direction or motif>
Product system: <affirmatively begin Build, Create, or Develop, then choose exactly one of these three mutually exclusive literal shapes: "product-specific system", "product-specific visual system", or "product-specific <full exact selected direction name> system"; never combine "visual" with the selected direction name or add another modifier; audience and job prose follows>
System axis 1: <canonical axis> — <concrete decision>
System axis 2: <canonical axis> — <different concrete decision>
Generic inheritance: Reject — do not inherit a generic preset, template, theme, or KalFactory identity.
Research scope: Proportionate — <bounded audience/job/supplied-evidence/no-external-reference/gap rationale>`;

type DesignLabel = (typeof DESIGN_LABELS)[number];

export type StructuredDesignDecision = {
  directionA: string;
  directionAFit: string;
  directionATradeoff: string;
  directionB: string;
  directionBFit: string;
  directionBTradeoff: string;
  selectedDirection: "A" | "B";
  selectionReason: string;
  productSystem: string;
  systemAxis1: string;
  systemAxis2: string;
  genericInheritance: string;
  researchScope: string;
};

export type StructuredDesignDecisionValidation =
  | { ok: true; decision: StructuredDesignDecision }
  | { ok: false; reason: string };

export type StructuredDesignDecisionValidationOptions = {
  requireNoSuppliedDesignStatement?: boolean;
};

type VisibleMarkdownLine = {
  line: number;
  text: string;
  topLevel: boolean;
};

export function shortGoalDeclaresNoSuppliedDesign(shortGoal: string | undefined): boolean {
  if (!shortGoal?.trim()) return false;
  const visible = shortGoal.replace(/\r\n?/g, "\n").replace(/\s+/g, " ");
  return /\bno\s+(?:existing\s+)?(?:visual\s+direction|visual\s+reference|brand|design\s+system)\b[^.!?\n]{0,160}\b(?:supplied|provided)\b/i.test(
    visible,
  );
}

export function shortGoalRequiresStructuredDesignDecision(shortGoal: string | undefined): boolean {
  if (shortGoalDeclaresNoSuppliedDesign(shortGoal)) return true;
  if (!shortGoal?.trim()) return false;
  const visible = shortGoal.replace(/\r\n?/g, "\n").replace(/\s+/g, " ");
  return /\bcompare\s+(?:exactly\s+)?two\b[^.!?\n]{0,100}\b(?:visual\s+)?directions\b/i.test(
    visible,
  );
}

export function validateStructuredDesignDecisionBrief(
  brief: string,
  options: StructuredDesignDecisionValidationOptions = {},
): StructuredDesignDecisionValidation {
  const visibleLines = visibleMarkdownLines(brief);
  const sectionHeadings = visibleLines.filter(
    (line) => line.topLevel && sectionHeading(line.text) === EXPERIENCE_SECTION,
  );
  if (sectionHeadings.length !== 1) {
    return invalid(
      sectionHeadings.length === 0
        ? `The brief must contain exactly one ## ${EXPERIENCE_SECTION} section.`
        : `The brief contains more than one ## ${EXPERIENCE_SECTION} section.`,
    );
  }

  const sectionStart = sectionHeadings[0]!.line;
  const nextSection = visibleLines.find(
    (line) => line.line > sectionStart && line.topLevel && isLevelTwoHeading(line.text),
  );
  const sectionLines = visibleLines.filter(
    (line) => line.line > sectionStart && (nextSection == null || line.line < nextSection.line),
  );
  if (
    options.requireNoSuppliedDesignStatement &&
    !sectionLines.some(
      (line) =>
        line.topLevel &&
        !DESIGN_LABELS.some((label) => line.text.startsWith(label)) &&
        noSuppliedDesignStatement(line.text),
    )
  ) {
    return invalid(
      "The Experience and visual direction section must visibly state that no design system, brand, visual direction, or visual reference was supplied.",
    );
  }

  const occurrences = new Map<DesignLabel, Array<{ line: number; value: string }>>(
    DESIGN_LABELS.map((label) => [label, []]),
  );
  for (const line of sectionLines) {
    if (!line.topLevel) continue;
    for (const label of DESIGN_LABELS) {
      if (!line.text.startsWith(label)) continue;
      occurrences
        .get(label)!
        .push({ line: line.line, value: line.text.slice(label.length).trim() });
      break;
    }
  }

  for (const label of DESIGN_LABELS) {
    const found = occurrences.get(label)!;
    if (found.length !== 1) {
      return invalid(
        found.length === 0
          ? `The ${EXPERIENCE_SECTION} section is missing ${label}`
          : `The ${EXPERIENCE_SECTION} section repeats ${label}`,
      );
    }
  }

  const ordered = DESIGN_LABELS.map((label) => occurrences.get(label)![0]!);
  for (let index = 1; index < ordered.length; index += 1) {
    if (ordered[index - 1]!.line >= ordered[index]!.line) {
      return invalid(`The ${EXPERIENCE_SECTION} labels must use the required fixed order.`);
    }
  }

  const values = Object.fromEntries(
    DESIGN_LABELS.map((label) => [label, occurrences.get(label)![0]!.value]),
  ) as Record<DesignLabel, string>;
  for (const label of DESIGN_LABELS) {
    const value = values[label];
    if (!value) return invalid(`${label} must have a value on the same line.`);
    if ([...value].length > VALUE_LIMIT)
      return invalid(`${label} exceeds ${VALUE_LIMIT} characters.`);
    if (placeholderValue(value)) return invalid(`${label} must be substantive, not a placeholder.`);
  }

  const directionA = values["Direction A:"];
  const directionB = values["Direction B:"];
  const directionATokens = directionIdentityTokens(directionA);
  const directionBTokens = directionIdentityTokens(directionB);
  if (directionATokens.length === 0 || directionMotifTokens(directionA).length === 0) {
    return invalid("Direction A must name a concrete visual motif.");
  }
  if (directionBTokens.length === 0 || directionMotifTokens(directionB).length === 0) {
    return invalid("Direction B must name a concrete visual motif.");
  }
  if (normalizedIdentity(directionA) === normalizedIdentity(directionB)) {
    return invalid("Direction A and Direction B must be distinct.");
  }
  if (identitySignature(directionATokens) === identitySignature(directionBTokens)) {
    return invalid("Direction A and Direction B must name distinct motifs.");
  }

  const directionAFit = values["Direction A fit:"];
  const directionBFit = values["Direction B fit:"];
  if (!validFit(directionAFit, directionATokens)) {
    return invalid("Direction A fit must substantively explain why Direction A fits.");
  }
  if (!validFit(directionBFit, directionBTokens)) {
    return invalid("Direction B fit must substantively explain why Direction B fits.");
  }

  const directionATradeoff = values["Direction A tradeoff:"];
  const directionBTradeoff = values["Direction B tradeoff:"];
  if (!validTradeoff(directionATradeoff, directionATokens)) {
    return invalid(
      "Direction A tradeoff must begin Risk — or Risk - and name a substantive, non-negated Direction A consequence.",
    );
  }
  if (!validTradeoff(directionBTradeoff, directionBTokens)) {
    return invalid(
      "Direction B tradeoff must begin Risk — or Risk - and name a substantive, non-negated Direction B consequence.",
    );
  }

  const selectedDirection = values["Selected direction:"];
  if (selectedDirection !== "A" && selectedDirection !== "B") {
    return invalid("Selected direction must be exactly A or B.");
  }
  const selectionReason = values["Selection reason:"];
  const selectedTokens = selectedDirection === "A" ? directionATokens : directionBTokens;
  const otherTokens = selectedDirection === "A" ? directionBTokens : directionATokens;
  if (
    !substantive(selectionReason) ||
    !reasonNamesSelectedIdentity(selectionReason, selectedTokens, otherTokens) ||
    reasonPrefersOtherIdentity(selectionReason, otherTokens) ||
    !/\b(?:audience|job|teacher|lesson|user|workflow|task|note|ready|readiness)\b/i.test(
      selectionReason,
    )
  ) {
    return invalid(
      "Selection reason must substantively name the selected direction or motif and ground it in the target user or job.",
    );
  }

  const selectedLine = occurrences.get("Selected direction:")![0]!.line;
  const decisionTail = sectionLines
    .filter((line) => line.line >= selectedLine)
    .map((line) => line.text)
    .join(" ");
  if (contradictsSingleSelection(decisionTail, directionATokens, directionBTokens)) {
    return invalid("The design decision cannot later blend or select both directions equally.");
  }

  const productSystem = values["Product system:"];
  const selectedDirectionName = selectedDirection === "A" ? directionA : directionB;
  if (!/^(?:Build|Create|Develop)\b/.test(productSystem)) {
    return invalid("Product system must affirmatively begin Build, Create, or Develop.");
  }
  const productSpecificSystem = ownedProductSpecificSystem(productSystem, selectedDirectionName);
  if (!productSpecificSystem) {
    return invalid(
      "Product system must use product-specific system, product-specific visual system, or the full selected direction name between product-specific and system.",
    );
  }
  const constructionPrefix = productSystem.slice(0, productSpecificSystem.index);
  if (
    /\b(?:no|not|never|without|avoid(?:ing)?|except(?:ing)?|exclud(?:e|ing))\b/i.test(
      constructionPrefix,
    )
  ) {
    return invalid("Product system must affirmatively construct the product-specific system.");
  }

  const systemAxis1 = values["System axis 1:"];
  const systemAxis2 = values["System axis 2:"];
  const parsedSystemAxis1 = parseSystemAxis("System axis 1:", systemAxis1);
  if (!parsedSystemAxis1.ok) return parsedSystemAxis1;
  const parsedSystemAxis2 = parseSystemAxis("System axis 2:", systemAxis2);
  if (!parsedSystemAxis2.ok) return parsedSystemAxis2;
  if (parsedSystemAxis1.axis === parsedSystemAxis2.axis) {
    return invalid("System axis 1 and System axis 2 must use distinct canonical axes.");
  }
  if (
    normalizedDecision(parsedSystemAxis1.decision) ===
    normalizedDecision(parsedSystemAxis2.decision)
  ) {
    return invalid("System axis 1 and System axis 2 must record distinct concrete decisions.");
  }

  const genericInheritance = values["Generic inheritance:"];
  const genericMatch = /^Reject\s+(?:—|-)\s+do not\s+(.+)$/i.exec(genericInheritance);
  if (
    !genericMatch ||
    !substantive(genericMatch[1]!) ||
    !/(?:\bgeneric\b[^.!?]{0,80}\b(?:preset|template|theme|design\s+system)\b|\b(?:preset|template|theme|design\s+system)\b[^.!?]{0,80}\bgeneric\b|\b(?:Factory|KalFactory|OpenFactory|Quiet Factory)\b[^.!?]{0,50}\b(?:identity|inheritance|theme)\b)/i.test(
      genericMatch[1]!,
    ) ||
    /(?:[.;:]|\bbut\b)\s*(?:also\s+)?(?:use|apply|adopt|inherit|copy|reuse)\b[^.!?]{0,80}\b(?:generic|Factory|KalFactory|OpenFactory)\b/i.test(
      genericMatch[1]!,
    )
  ) {
    return invalid(
      "Generic inheritance must begin Reject — do not or Reject - do not and name generic or Factory identity inheritance.",
    );
  }
  if (containsAffirmativeGenericInheritance(sectionLines.map((line) => line.text).join("\n"))) {
    return invalid(
      "The Experience and visual direction section cannot affirmatively inherit generic or Factory identity.",
    );
  }

  const researchScope = values["Research scope:"];
  const researchMatch = /^Proportionate\s+(?:—|-)\s+(.+)$/.exec(researchScope);
  if (
    !researchMatch ||
    placeholderValue(researchMatch[1]!) ||
    !substantive(researchMatch[1]!) ||
    !researchGrounding(researchMatch[1]!)
  ) {
    return invalid(
      "Research scope must begin Proportionate — or Proportionate - and bound research to the audience/job or an explicit external-reference gap.",
    );
  }

  return {
    ok: true,
    decision: {
      directionA,
      directionAFit,
      directionATradeoff,
      directionB,
      directionBFit,
      directionBTradeoff,
      selectedDirection,
      selectionReason,
      productSystem,
      systemAxis1,
      systemAxis2,
      genericInheritance,
      researchScope,
    },
  };
}

function visibleMarkdownLines(markdown: string): VisibleMarkdownLine[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const visible: VisibleMarkdownLine[] = [];
  let inComment = false;
  let fence: { marker: "`" | "~"; length: number } | null = null;
  for (const [index, raw] of lines.entries()) {
    if (fence) {
      const fenceMatch = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(raw);
      if (
        fenceMatch &&
        fenceMatch[2]![0] === fence.marker &&
        fenceMatch[2]!.length >= fence.length &&
        fenceMatch[3]!.trim() === ""
      ) {
        fence = null;
      }
      continue;
    }
    const commentResult = stripHtmlComments(raw, inComment);
    inComment = commentResult.inComment;
    const withoutComments = commentResult.text;
    const fenceMatch = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(withoutComments);
    if (fenceMatch) {
      fence = {
        marker: fenceMatch[2]![0] as "`" | "~",
        length: fenceMatch[2]!.length,
      };
      continue;
    }
    if (/^(?: {4}|\t)/.test(withoutComments)) continue;
    const text = withoutComments.trimEnd();
    if (!text.trim()) continue;
    visible.push({ line: index, text, topLevel: text === text.trimStart() });
  }
  return visible;
}

function stripHtmlComments(
  line: string,
  initialInComment: boolean,
): { text: string; inComment: boolean } {
  let rest = line;
  let result = "";
  let inComment = initialInComment;
  while (rest) {
    if (inComment) {
      const end = rest.indexOf("-->");
      if (end < 0) return { text: result, inComment };
      inComment = false;
      rest = rest.slice(end + 3);
      continue;
    }
    const start = rest.indexOf("<!--");
    if (start < 0) return { text: result + rest, inComment };
    result += rest.slice(0, start);
    inComment = true;
    rest = rest.slice(start + 4);
  }
  return { text: result, inComment };
}

function sectionHeading(line: string): string | null {
  const match = /^##[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
  return match?.[1]?.trim() ?? null;
}

function isLevelTwoHeading(line: string): boolean {
  return /^##(?:[ \t]+|$)/.test(line) && !line.startsWith("###");
}

function noSuppliedDesignStatement(value: string): boolean {
  return /\bno\s+(?:existing\s+)?(?:design\s+system|brand|visual\s+direction|visual\s+reference)\b[^.!?\n]{0,160}\b(?:supplied|provided)\b/i.test(
    value,
  );
}

function placeholderValue(value: string): boolean {
  const trimmed = value.trim();
  return (
    /^<[^>]+>$/.test(trimmed) ||
    /^(?:tbd|todo|pending|placeholder|none|n\/?a|unknown|not yet (?:defined|decided)|not provided|to (?:clarify|define|finalize|determine)|to be (?:clarified|defined|decided|finalized|determined)|will be (?:clarified|defined|decided|finalized|determined))(?:\b|[.!?])/i.test(
      trimmed,
    )
  );
}

function normalizedIdentity(value: string): string {
  return wordTokens(value).join(" ");
}

function directionIdentityTokens(value: string): string[] {
  const generic = new Set([
    "a",
    "an",
    "approach",
    "b",
    "concept",
    "default",
    "design",
    "direction",
    "generic",
    "one",
    "option",
    "style",
    "the",
    "two",
    "visual",
  ]);
  return wordTokens(value).filter((token) => token.length >= 3 && !generic.has(token));
}

function directionMotifTokens(value: string): string[] {
  const ignored = new Set([
    "a",
    "an",
    "annotated",
    "approach",
    "audience",
    "b",
    "clear",
    "concept",
    "default",
    "design",
    "direction",
    "familiar",
    "fast",
    "feel",
    "from",
    "generic",
    "lesson",
    "music",
    "one",
    "option",
    "personal",
    "restrained",
    "status",
    "style",
    "system",
    "teacher",
    "teachers",
    "that",
    "the",
    "this",
    "two",
    "user",
    "users",
    "visual",
    "warm",
    "with",
  ]);
  return wordTokens(value).filter((token) => token.length >= 3 && !ignored.has(token));
}

function identitySignature(tokens: readonly string[]): string {
  return [...new Set(tokens)].sort().join(" ");
}

function wordTokens(value: string): string[] {
  return value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function substantive(value: string): boolean {
  return wordTokens(value).filter((token) => token.length > 1).length >= 6;
}

function mentionsIdentity(value: string, identityTokens: readonly string[]): boolean {
  const tokens = new Set(wordTokens(value));
  return identityTokens.some((token) => tokens.has(token));
}

function validFit(value: string, identityTokens: readonly string[]): boolean {
  return (
    substantive(value) &&
    mentionsIdentity(value, identityTokens) &&
    !/\b(?:does\s+not|doesn't|cannot|can't)\s+(?:fit|support|serve|suit)\b/i.test(value) &&
    !/\b(?:should|must)\s+be\s+avoided\b/i.test(value)
  );
}

function reasonNamesSelectedIdentity(
  value: string,
  selectedTokens: readonly string[],
  otherTokens: readonly string[],
): boolean {
  const normalizedReason = normalizedIdentity(value);
  const normalizedSelected = selectedTokens.join(" ");
  if (normalizedSelected && normalizedReason.includes(normalizedSelected)) return true;
  const other = new Set(otherTokens);
  return selectedTokens.some((token) => !other.has(token) && wordTokens(value).includes(token));
}

function reasonPrefersOtherIdentity(value: string, otherTokens: readonly string[]): boolean {
  const normalizedReason = normalizedIdentity(value);
  const normalizedOther = otherTokens.join(" ");
  if (!normalizedOther) return false;
  const otherIndex = normalizedReason.indexOf(normalizedOther);
  if (otherIndex < 0) return false;
  const before = normalizedReason.slice(Math.max(0, otherIndex - 32), otherIndex);
  const after = normalizedReason.slice(otherIndex + normalizedOther.length, otherIndex + 96);
  return (
    /\b(?:prefer|choose|select)(?:s|ed)?\s+(?:the\s+)?$/i.test(before) ||
    /^\s+(?:(?:is|would\s+be)\s+)?(?:(?:clearly|materially|far|much|decisively)\s+){0,2}(?:the\s+)?(?:better|best|preferred|superior|stronger)\b/i.test(
      after,
    )
  );
}

function validTradeoff(value: string, identityTokens: readonly string[]): boolean {
  const match = /^Risk\s+(?:—|-)\s+(.+)$/.exec(value);
  if (!match) return false;
  const consequence = match[1]!.trim();
  if (!substantive(consequence) || !mentionsIdentity(consequence, identityTokens)) return false;
  return !(
    /^(?:no|none|nothing|not)\b/i.test(consequence) ||
    /\b(?:no|not)\s+(?:[a-z][a-z-]*\s+){0,3}(?:risk|downside|limitation|trade-?off)\b/i.test(
      consequence,
    ) ||
    /\b(?:risk|downside|limitation|trade-?off)\s+of\s+(?:none|nothing)\b/i.test(consequence)
  );
}

function contradictsSingleSelection(
  value: string,
  directionATokens: readonly string[],
  directionBTokens: readonly string[],
): boolean {
  if (
    /\b(?:blend|combine|merge|mix)\b[^.!?\n]{0,80}\b(?:both|two)\s+(?:directions|options|approaches)\b/i.test(
      value,
    ) ||
    /\b(?:blend|combine|merge|mix)\s+both\b/i.test(value) ||
    /\b(?:both|two)\s+(?:directions|options|approaches)\b[^.!?\n]{0,80}\b(?:equal|equally|symmetric)\b/i.test(
      value,
    ) ||
    /\b(?:equal|equally|symmetric)\b[^.!?\n]{0,80}\b(?:both|two)\s+(?:directions|options|approaches)\b/i.test(
      value,
    )
  ) {
    return true;
  }
  return value
    .split(/[.!?\n]+/)
    .filter((clause) => /\b(?:blend|combine|merge|mix)\b/i.test(clause))
    .some(
      (clause) =>
        mentionsIdentity(clause, directionATokens) &&
        mentionsIdentity(clause, directionBTokens) &&
        directionATokens.every((token) => wordTokens(clause).includes(token)) &&
        directionBTokens.every((token) => wordTokens(clause).includes(token)),
    );
}

const SYSTEM_AXES = new Set([
  "composition",
  "density",
  "typography",
  "color",
  "status",
  "components",
  "interaction",
  "responsive",
  "accessibility",
]);

function parseSystemAxis(
  label: "System axis 1:" | "System axis 2:",
  value: string,
): { ok: true; axis: string; decision: string } | { ok: false; reason: string } {
  const match = /^([a-z]+)\s+(?:—|-)\s+(.+)$/.exec(value);
  if (!match || !SYSTEM_AXES.has(match[1]!)) {
    return {
      ok: false,
      reason: `${label} must use <canonical axis> — <concrete decision> with an exact supported axis name.`,
    };
  }
  const decision = match[2]!.trim();
  if (placeholderValue(decision) || !substantive(decision) || copiedSystemAxisList(decision)) {
    return { ok: false, reason: `${label} must record a substantive concrete decision.` };
  }
  return { ok: true, axis: match[1]!, decision };
}

function copiedSystemAxisList(value: string): boolean {
  const tokens = wordTokens(value);
  const tokenSet = new Set(tokens);
  return (
    [...SYSTEM_AXES].every((axis) => tokenSet.has(axis)) ||
    (tokens.length > 0 &&
      tokens.every((token) => SYSTEM_AXES.has(token) || token === "and" || token === "or"))
  );
}

function normalizedDecision(value: string): string {
  return wordTokens(value.normalize("NFKC")).join(" ");
}

function ownedProductSpecificSystem(
  value: string,
  selectedDirectionName: string,
): { index: number } | null {
  const occurrences = [...value.matchAll(PRODUCT_SPECIFIC_SYSTEM_PATTERN)];
  if (occurrences.length === 0) return null;
  const selectedName = wordTokens(selectedDirectionName);
  const selectedNameIsReserved = selectedName.some((token) =>
    RESERVED_PRODUCT_SYSTEM_MODIFIERS.has(token),
  );
  const accepted = occurrences.every((occurrence) => {
    const modifier = wordTokens(occurrence[1] ?? "");
    return (
      modifier.length === 0 ||
      (modifier.length === 1 && modifier[0] === "visual") ||
      (!selectedNameIsReserved &&
        modifier.length === selectedName.length &&
        modifier.every((token, index) => token === selectedName[index]))
    );
  });
  return accepted ? { index: occurrences[0]!.index! } : null;
}

const PRODUCT_SPECIFIC_SYSTEM_PATTERN =
  /\bproduct-specific(?:\s+((?:(?!product-specific\b)[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*)(?:\s+(?!product-specific\b)[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*)*?))?\s+system\b/giu;
const RESERVED_PRODUCT_SYSTEM_MODIFIERS = new Set([
  "factory",
  "generic",
  "openfactory",
  "kalfactory",
  "preset",
  "template",
  "theme",
]);

function containsAffirmativeGenericInheritance(value: string): boolean {
  const target =
    "(?:generic\\s+(?:preset|template|theme|design\\s+system)|(?:Factory|KalFactory|OpenFactory|Quiet Factory)(?:\\s+(?:identity|theme|design\\s+system))?)";
  const doubleNegation = new RegExp(
    `\\b(?:do not|don't|never)\\s+(?:avoid|reject|prevent|forbid)\\b[^.!?;\\n]{0,80}\\b(?:using|applying|adopting|inheriting|copying|reusing)\\b[^.!?;\\n]{0,80}\\b${target}\\b`,
    "i",
  );
  if (doubleNegation.test(value)) return true;
  const passiveAdoption = new RegExp(
    `\\b${target}\\b[^.!?;\\n]{0,60}\\b(?:(?:will|would|should|can|may|must)\\s+be|is|are|was|were)\\s+(?:used|applied|adopted|inherited|copied|reused)\\b`,
    "i",
  );
  if (passiveAdoption.test(value)) return true;
  const action =
    /\b(?:use|apply|adopt|inherit|copy|reuse)\b[^.!?;\n]{0,100}\b(?:generic\s+(?:preset|template|theme|design\s+system)|(?:Factory|KalFactory|OpenFactory|Quiet Factory)(?:\s+(?:identity|theme|design\s+system))?)\b/gi;
  for (const match of value.matchAll(action)) {
    const prefix = value
      .slice(0, match.index)
      .split(/[.!?;\n]/)
      .at(-1)!
      .trimEnd();
    if (/(?:\bdo\s+not|\bdon't|\bnever|\bavoid)(?:\s+\w+){0,3}$/i.test(prefix)) {
      continue;
    }
    return true;
  }
  return false;
}

function researchGrounding(value: string): boolean {
  if (
    /\b(?:unlimited|unbounded)\b/i.test(value) ||
    /\bas\s+(?:much|many)\s+(?:external\s+)?(?:research|references?|evidence)\s+as\s+possible\b/i.test(
      value,
    ) ||
    /\b(?:before|ahead\s+of|rather\s+than)\s+(?:considering|understanding|grounding\s+in)\b[^.!?]{0,50}\b(?:audience|job|workflow|task)\b/i.test(
      value,
    ) ||
    /\b(?:ignore|ignoring|regardless\s+of)\b[^.!?]{0,40}\b(?:audience|job|workflow|task)\b/i.test(
      value,
    )
  ) {
    return false;
  }
  return (
    /\b(?:audience|user|users|customer|customers|teacher|teachers|job|jobs|workflow|task|tasks|journey|problem)\b/i.test(
      value,
    ) ||
    /\b(?:no|without)\s+(?:external\s+)?(?:reference|references|research)\b/i.test(value) ||
    /\b(?:external\s+)?(?:reference|references|research)\s+(?:is|are)\s+(?:not needed|unavailable)\b/i.test(
      value,
    ) ||
    /\bsupplied\s+(?:evidence|references?|research)\b/i.test(value) ||
    /\bevidence\s+gap\b/i.test(value)
  );
}

function invalid(reason: string): StructuredDesignDecisionValidation {
  return { ok: false, reason };
}
