export type StationChecklistOutcome = {
  id: string;
  statement?: string;
};

export type StationChecklistPage = {
  relative: string;
  title: string;
  items: string[];
};

export type ManagedChecklistSection = {
  prefix: string;
  items: { checked: boolean; text: string }[];
  suffix: string;
};

const CHECKLIST_HEADING = /^## Checklist[ \t]*\r?$/m;
const CHECKLIST_ITEM = /^\s*[-*]\s+\[([ xX])\]\s+(.*)$/;

export function splitManagedChecklist(body: string): ManagedChecklistSection | null {
  const match = CHECKLIST_HEADING.exec(body);
  if (!match || match.index === undefined) {
    return null;
  }
  const prefix = body.slice(0, match.index);
  const afterHeading = body.slice(match.index + match[0].length).replace(/^\r?\n/, "");
  // Own only the leading checkbox list. Prose beneath it is station-authored
  // content even when the author did not introduce another Markdown heading.
  const items: ManagedChecklistSection["items"] = [];
  let cursor = 0;
  let managedEnd = 0;
  for (const line of afterHeading.match(/[^\n]*(?:\n|$)/g) ?? []) {
    const item = CHECKLIST_ITEM.exec(line.replace(/\r?\n$/, ""));
    if (item) {
      items.push({ checked: item[1] !== " ", text: item[2].trim() });
      managedEnd = cursor + line.length;
    } else if (line.trim()) {
      break;
    }
    cursor += line.length;
  }
  const suffix = afterHeading.slice(managedEnd);
  return { prefix, items, suffix };
}

export function hasSubstantiveContentOutsideChecklist(body: string): boolean {
  let outside = body;
  for (;;) {
    const checklist = splitManagedChecklist(outside);
    if (!checklist) break;
    outside = `${checklist.prefix}\n${checklist.suffix}`;
  }
  return outside
    .replace(/<!--[\s\S]*?-->/g, "")
    .split(/\r?\n/)
    .some((line) => {
      const value = line.trim();
      return (
        value.length > 0 &&
        /[\p{L}\p{N}]/u.test(value) &&
        !/^#{1,6}(?:\s+|$)/.test(value) &&
        !CHECKLIST_ITEM.test(value) &&
        !/^(?:-{3,}|\*{3,}|_{3,})$/.test(value)
      );
    });
}

const REQUIREMENTS = "docs/requirements.md";
const TEST_CASES = "docs/test-cases.md";
const DESIGN = "docs/design.md";
const PLAN = "docs/plan.md";
const VERIFICATION = "docs/verification.md";
const HANDOFF = "docs/handoff.md";

export function stationChecklistPages(input: {
  role?: string;
  stationId?: string;
  packId?: string;
  outcomes?: StationChecklistOutcome[];
}): StationChecklistPage[] {
  const role = input.role ?? "";
  const id = (input.stationId ?? "").replace(/^station_/, "");
  if (role === "research" || id === "research") {
    return [];
  }
  if (role === "discovery" || id === "discovery" || id === "inspect" || id === "scope") {
    return [
      {
        relative: REQUIREMENTS,
        title: "Requirements",
        items: [
          "Name audience, jobs, constraints, and outcomes for the Factory goal",
          "Keep attached start-file jobs if they already exist",
        ],
      },
      {
        relative: TEST_CASES,
        title: "Test cases",
        items: [
          "One Given / When / Then section per outcome id",
          "Each Then names a workspace-relative tests/ file",
        ],
      },
    ];
  }
  if (role === "design" || id === "design") {
    return [designPage()];
  }
  if (role === "approach" || id === "approach" || id === "plan") {
    return [
      {
        relative: PLAN,
        title: "Project plan",
        items: [
          ...sliceItems(input.outcomes, "Slice"),
          "Name the tests/ files that prove each slice",
        ],
      },
    ];
  }
  if (role === "architecture" || id === "architecture") {
    return [
      {
        relative: PLAN,
        title: "Project plan",
        items: ["Architecture: existing contract, module boundaries, and verification on disk"],
      },
    ];
  }
  if (role === "implementation" || id === "implementation" || id === "maker" || id === "fix") {
    const pages: StationChecklistPage[] = [];
    if (input.packId === "app-maker-checker.v1") {
      pages.push(designPage(), testCasesPage());
    }
    pages.push({
      relative: PLAN,
      title: "Project plan",
      items: sliceItems(input.outcomes, "Build slice"),
    });
    return pages;
  }
  if (role === "integration" || id === "integration") {
    return [
      {
        relative: PLAN,
        title: "Project plan",
        items: ["Runnable app with a start command"],
      },
    ];
  }
  if (
    role === "checking" ||
    role === "approachReview" ||
    role === "architectureReview" ||
    role.endsWith("Review") ||
    id === "checking" ||
    id === "checker" ||
    id.includes("review") ||
    id.endsWith("_check") ||
    id === "product_check"
  ) {
    return [
      {
        relative: VERIFICATION,
        title: "Verification summary",
        items: checkItems(input.outcomes),
      },
    ];
  }
  if (role === "documentation" || id === "documentation") {
    return [
      {
        relative: VERIFICATION,
        title: "Verification summary",
        items: ["Record delivered product, operation, and verified behavior"],
      },
    ];
  }
  if (role === "handoff" || id === "handoff") {
    return [
      {
        relative: HANDOFF,
        title: "Handoff",
        items: ["Runnable actions a later owner can follow", "Final evidence summary"],
      },
    ];
  }
  return [];
}

function designPage(): StationChecklistPage {
  return {
    relative: DESIGN,
    title: "Design",
    items: [
      "Primary journey, states, and visual direction",
      "Acceptance a host can see without reading source",
    ],
  };
}

function testCasesPage(): StationChecklistPage {
  return {
    relative: TEST_CASES,
    title: "Test cases",
    items: [
      "One Given / When / Then section per outcome id",
      "Each Then names a workspace-relative tests/ file",
    ],
  };
}

function sliceItems(
  outcomes: StationChecklistOutcome[] | undefined,
  verb: "Slice" | "Build slice",
): string[] {
  if (!outcomes || outcomes.length === 0) {
    return verb === "Slice"
      ? ["Ordered slices to implement the Factory goal"]
      : ["Build the current slice (app + tests/)"];
  }
  return outcomes.map((outcome) => {
    const statement = outcome.statement?.trim();
    if (verb === "Slice") {
      return statement ? `Slice ${outcome.id}: ${statement}` : `Slice ${outcome.id}`;
    }
    return `Build slice ${outcome.id} (app + tests/)`;
  });
}

function checkItems(outcomes: StationChecklistOutcome[] | undefined): string[] {
  if (!outcomes || outcomes.length === 0) {
    return ["Pass or fail the plan.md checklist against the named tests and visible evidence"];
  }
  return outcomes.map(
    (outcome) => `Pass or fail ${outcome.id} against the named tests and visible evidence`,
  );
}
