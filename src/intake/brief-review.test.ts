import { describe, expect, test } from "vitest";
import { briefAssumptionsExcerpt, briefOutcome, briefSection } from "./brief-review.shared";

describe("brief review excerpts", () => {
  test("retains nested assumptions and delivery authority from a Just build brief", () => {
    const section =
      "### Assumptions\n\n- Assumption: localStorage keeps tasks.\n\n### Delivery authority\n\nLocal preview only.";
    const brief = `# Factory brief\n\n## Outcome\n\nTrack tasks.\n\n## Assumptions and delivery\n\n${section}\n\n## Initial run checks\n\nAdd a task.`;
    expect(briefAssumptionsExcerpt(brief)).toBe(section);
    expect(briefSection(brief, "Assumptions")).toBe("- Assumption: localStorage keeps tasks.");
    expect(briefSection(brief, "Outcome")).toBe("Track tasks.");
  });

  test("keeps a compact assumptions section from the canonical brief", () => {
    const brief = `# Factory brief

## Outcome

Track shared workshop tools.

## Assumptions and delivery

Local preview only. Deployment is not requested.
Use supplied sample data until a real inventory export is attached.

## Initial run checks

Open the inventory and test a missing item.`;

    expect(briefAssumptionsExcerpt(brief)).toBe(
      "Local preview only. Deployment is not requested.\nUse supplied sample data until a real inventory export is attached.",
    );
    expect(briefSection(brief, "Initial run checks")).toBe(
      "Open the inventory and test a missing item.",
    );
  });

  test("does not manufacture an excerpt for legacy or incomplete briefs", () => {
    expect(briefAssumptionsExcerpt("# Factory brief\n\n## Outcome\n\nTo clarify.")).toBeNull();
    expect(briefAssumptionsExcerpt("## Assumptions and delivery\n\n")).toBeNull();
  });

  test("reads Assumptions and delivery when the planner used h1 section headings", () => {
    const brief = `# Outcome
Hello.

# Assumptions and delivery
### Assumptions
- Local preview is enough.

### Delivery authority
Local preview only.

# Initial run checks
Open /.`;
    expect(briefAssumptionsExcerpt(brief)).toContain("### Assumptions");
    expect(briefSection(brief, "Assumptions and delivery")).toContain("### Delivery authority");
  });

  test("reads the complete normalized Outcome after an earlier Project section", () => {
    const brief = `# Factory brief

## Project

Cadence workspace

## Outcome

Prepare lessons from local notes,
retain the teacher's review context, and keep deployment out of scope.

## Initial run checks

Open a saved lesson.`;

    expect(briefOutcome(brief)).toBe(
      "Prepare lessons from local notes, retain the teacher's review context, and keep deployment out of scope.",
    );
  });

  test("reads Outcome when canonical sections use h1 headings", () => {
    expect(
      briefOutcome(
        "# Project\nCadence\n\n# Outcome\nPrepare a local lesson.\n\n# Checks\nOpen it.",
      ),
    ).toBe("Prepare a local lesson.");
  });

  test("returns null for missing, empty, or malformed Outcome sections", () => {
    expect(briefOutcome("# Factory brief\n\n## Project\n\nCadence")).toBeNull();
    expect(briefOutcome("# Factory brief\n\n## Outcome\n\n## Checks\n\nOpen it.")).toBeNull();
    expect(briefOutcome("# Factory brief\n\n##Outcome\n\nNot a canonical section.")).toBeNull();
  });

  test("does not truncate a long Outcome", () => {
    const outcome = `Prepare ${"carefully reviewed local lesson material ".repeat(8).trim()} without deployment.`;
    expect(outcome.length).toBeGreaterThan(220);
    expect(briefOutcome(`# Factory brief\n\n## Outcome\n\n${outcome}`)).toBe(outcome);
  });
});
