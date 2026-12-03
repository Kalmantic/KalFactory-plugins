import { describe, expect, test } from "vitest";
import {
  applyPrSizeLine,
  classifyPrSize,
  measureFromNumstat,
  prSizeLine,
  withoutGeneratedPrSizeLine,
} from "./pull-request.shared";

describe("classifyPrSize", () => {
  test("treats an empty diff as unknown", () => {
    expect(classifyPrSize({ files: 0, insertions: 0, deletions: 0 })).toBe("unknown");
  });

  test("keeps a small diff small", () => {
    expect(classifyPrSize({ files: 8, insertions: 200, deletions: 100 })).toBe("small");
  });

  test("promotes on files or churn", () => {
    expect(classifyPrSize({ files: 9, insertions: 200, deletions: 100 })).toBe("medium");
    expect(classifyPrSize({ files: 8, insertions: 201, deletions: 100 })).toBe("medium");
    expect(classifyPrSize({ files: 31, insertions: 1, deletions: 0 })).toBe("large");
    expect(classifyPrSize({ files: 10, insertions: 1500, deletions: 1 })).toBe("large");
  });
});

describe("measureFromNumstat", () => {
  test("sums text files and counts binaries as files without churn", () => {
    const measure = measureFromNumstat("4\t1\tsrc/a.ts\n-\t-\tlogo.png\n0\t2\tsrc/b.ts\n");
    expect(measure).toEqual({
      files: 3,
      insertions: 4,
      deletions: 3,
      sizeClass: "small",
    });
  });

  test("unknown when git prints nothing", () => {
    expect(measureFromNumstat("")).toEqual({
      files: 0,
      insertions: 0,
      deletions: 0,
      sizeClass: "unknown",
    });
  });
});

describe("prSizeLine", () => {
  test("tells a small diff to keep discovery brief", () => {
    expect(prSizeLine({ sizeClass: "small", files: 2, insertions: 4, deletions: 0 })).toBe(
      "PR size: small (2 files, +4/-0). Keep discovery brief. Stay inside that diff.",
    );
  });

  test("does not append twice", () => {
    const first = applyPrSizeLine(
      "Work this PR",
      "PR size: small (1 files, +1/-0). Keep discovery brief. Stay inside that diff.",
    );
    expect(
      applyPrSizeLine(
        first,
        "PR size: large (99 files, +1/-0). Name the risky files. Do not expand the change.",
      ),
    ).toBe(first);
  });
});

describe("withoutGeneratedPrSizeLine", () => {
  test.each(["unknown", "small", "medium", "large"] as const)(
    "omits generated %s guidance from the visible PR goal",
    (sizeClass) => {
      const generated = prSizeLine({ sizeClass, files: 2, insertions: 4, deletions: 0 });
      const stored = applyPrSizeLine("Check issues in the repo", generated);
      expect(withoutGeneratedPrSizeLine(stored)).toBe("Check issues in the repo");
      expect(stored).toContain(generated);
    },
  );

  test("retains user-authored PR size lines", () => {
    const goal = "Check issues in the repo\nPR size: small improvements to onboarding";
    expect(withoutGeneratedPrSizeLine(goal)).toBe(goal);
  });
});
