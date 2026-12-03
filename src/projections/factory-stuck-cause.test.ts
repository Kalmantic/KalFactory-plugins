import { describe, expect, test } from "vitest";
import fixture from "../fixtures/greenfield-run.json";
import { FactorySnapshotSchema } from "./factory-snapshot.shared";
import { factoryStuckCause } from "./factory-stuck-cause.shared";

const base = FactorySnapshotSchema.parse(fixture);

describe("persisted Factory stuck cause", () => {
  test("decision reason takes priority over a failed station", () => {
    const snapshot = {
      ...base,
      status: "needs_attention" as const,
      watch: {
        ...base.watch,
        tasks: base.watch.tasks.map((task) =>
          task.role === "implementation" ? { ...task, status: "failed" as const } : task,
        ),
      },
      pendingDecision: {
        id: "review_exhausted",
        question: "Approve a bounded repair?",
        whyNow: "The checker found two unresolved failures.",
        options: [{ id: "retry", label: "Repair", tradeoff: "Another run" }],
        recommendation: "retry",
        allowsFreeText: true as const,
      },
    };
    expect(factoryStuckCause(snapshot)).toEqual({
      source: "decision",
      title: "Factory needs your decision",
      detail: "Approve a bounded repair? The checker found two unresolved failures.",
    });
  });

  test("permission is visible without inventing a time-based stall", () => {
    const snapshot = {
      ...base,
      watch: {
        ...base.watch,
        tasks: base.watch.tasks.map((task) =>
          task.role === "implementation"
            ? { ...task, status: "started" as const, agentActivity: "permission" as const }
            : task,
        ),
      },
    };
    expect(factoryStuckCause(snapshot)).toMatchObject({
      source: "permission",
      title: "Creator Kai needs permission",
    });
    expect(factoryStuckCause(base)).toBeNull();
  });

  test("failed task uses persisted error, then a truthful unknown-cause fallback", () => {
    const failed = {
      ...base,
      watch: {
        ...base.watch,
        tasks: base.watch.tasks.map((task) =>
          task.role === "implementation" ? { ...task, status: "failed" as const } : task,
        ),
      },
    };
    expect(factoryStuckCause({ ...failed, error: "Provider could not complete." })?.detail).toBe(
      "Provider could not complete.",
    );
    expect(factoryStuckCause(failed)?.detail).toContain("inspect the cause");
  });
});
