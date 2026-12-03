import { describe, expect, it } from "vitest";
import {
  displayNameForStation,
  displayNameForTask,
  groupWatchTasks,
  handoffForTask,
  hostLabel,
  jobForRole,
  modelLine,
  labelForFact,
  labelForRole,
  loopForRole,
  providerLine,
  roleLineForTask,
  squadForRole,
  terminalStatusForTask,
  unfinishedFloorTasks,
  verificationLabelForTask,
  visibleWatchSquadIds,
  watchLead,
  watchHeaderPresentation,
  watchTaskPresentation,
  watchTaskProviderLabel,
  workingCountLabel,
} from "./watch-squads.shared";
import type { WatchTask } from "./watch-squads.shared";

function task(role: string, id = role, status: WatchTask["status"] = "queued"): WatchTask {
  return {
    id,
    role,
    label: role,
    status,
    dependsOn: [],
    ...(status === "started" ? { agentActivity: "running" as const } : {}),
  };
}

describe("watch squads", () => {
  it("makes a permission wait visible without presenting it as working", () => {
    const checker: WatchTask = {
      ...task("checking", "station_checker", "started"),
      label: "Checker",
      attentionReason: "permission",
    };
    expect(watchTaskPresentation(checker, false, false)).toEqual({
      statusLabel: "needs permission",
      footerLabel: "Needs permission",
      live: false,
    });
    expect(watchHeaderPresentation([checker], false)).toEqual({
      count: 0,
      label: "0 of 1 stations done · Checker needs permission",
      live: false,
    });
    expect(
      watchHeaderPresentation([checker, task("implementation", "maker", "started")], false),
    ).toEqual({
      count: 1,
      label: "0 of 2 stations done · Checker needs permission · 1 working",
      live: false,
    });
    expect(watchTaskPresentation({ ...checker, attentionReason: undefined }, false, false)).toEqual(
      {
        statusLabel: "working",
        footerLabel: "live",
        live: true,
      },
    );
    expect(watchTaskPresentation(checker, false, true)).toEqual({
      statusLabel: "paused",
      footerLabel: "ready to resume",
      live: false,
    });
    expect(watchHeaderPresentation([checker], true)).toEqual({
      count: 1,
      label: "1 station ready to resume",
      live: false,
    });
    for (const status of ["completed", "failed", "canceled"] as const) {
      expect(watchTaskPresentation({ ...checker, status }, false, false).statusLabel).not.toBe(
        "needs permission",
      );
    }
  });

  it("puts the governor in Control, discovery in Shape, writers in Build, checks in Verify", () => {
    const grouped = groupWatchTasks([
      task("governor", "station_governor"),
      task("discovery"),
      task("architecture"),
      task("implementation"),
      task("integration"),
      task("checking"),
      task("documentation"),
    ]);
    expect(grouped.control.map((item) => item.role)).toEqual(["governor"]);
    expect(grouped.shape.map((item) => item.role)).toEqual(["discovery", "architecture"]);
    expect(grouped.build.map((item) => item.role)).toEqual(["implementation", "integration"]);
    expect(grouped.verify.map((item) => item.role)).toEqual(["checking", "documentation"]);
  });

  it("keeps unknown roles in Build so they still appear on Floor", () => {
    expect(squadForRole("customWriter")).toBe("build");
    expect(groupWatchTasks([task("customWriter")]).build).toHaveLength(1);
  });

  it("omits empty lanes from a Factory Floor", () => {
    const grouped = groupWatchTasks([
      task("governor", "station_governor"),
      task("implementation", "station_maker"),
      task("checking", "station_checker"),
    ]);
    expect(visibleWatchSquadIds(grouped, { showControl: true })).toEqual([
      "control",
      "build",
      "verify",
    ]);
  });

  it("shows the coordinator only when it needs the user, unless asked", () => {
    const quiet = groupWatchTasks([
      task("governor", "station_governor", "started"),
      task("implementation", "station_maker", "started"),
    ]);
    expect(visibleWatchSquadIds(quiet)).toEqual(["build"]);
    expect(visibleWatchSquadIds(quiet, { showControl: true })).toEqual(["control", "build"]);
    for (const status of ["waiting", "failed"] as const) {
      const needed = groupWatchTasks([
        task("governor", "station_governor", status),
        task("implementation", "station_maker", "started"),
      ]);
      expect(visibleWatchSquadIds(needed)).toEqual(["control", "build"]);
    }
  });

  it("uses product labels, not engine slugs", () => {
    expect(labelForRole("checking")).toBe("Independent review");
    expect(labelForRole("governor")).toBe("Governor");
    expect(labelForRole("design")).toBe("Designer");
    expect(labelForRole("architecture")).toBe("CTO");
    expect(labelForFact("started")).toBe("working");
    expect(
      watchTaskPresentation(
        {
          id: "stopped",
          role: "implementation",
          label: "Maker",
          status: "canceled",
          dependsOn: [],
        },
        false,
        false,
      ),
    ).toEqual({ statusLabel: "stopped", footerLabel: "Stopped", live: false });
    expect(verificationLabelForTask("completed")).toBe("verified");
    expect(verificationLabelForTask("failed")).toBe("not verified");
    expect(verificationLabelForTask("started")).toBe("not verified");
    expect(hostLabel("codex/gpt-5.4")).toBe("Codex");
    expect(hostLabel("claude/opus")).toBe("Claude");
    expect(hostLabel("cursor/composer-2.5")).toBe("Cursor");
    expect(providerLine("codex/gpt-5.4")).toBe("Codex");
    expect(providerLine("claude/opus")).toBe("Claude");
    expect(
      watchTaskProviderLabel({
        ...task("governor", "station_governor"),
        provider: "claude/opus",
      }),
    ).toBe("Factory control");
    expect(
      watchTaskProviderLabel({
        ...task("governor", "station_governor"),
        provider: "claude/opus",
        agentId: "agent_governor",
      }),
    ).toBe("Claude");
    expect(loopForRole("governor")).toBe("governor");
    expect(loopForRole("approachReview")).toBe("reviewer");
    expect(loopForRole("implementation")).toBe("creator");
    expect(watchLead(true)).toContain("Approve the team, then this Agent Squad runs.");
    expect(watchLead(false)).toBe(
      "PM Maya governs. Creators write. Reviewers check. Below the quality bar, work goes back to the creator.",
    );
    expect(watchLead(false, { question: "OpenWiki CLI is missing. Accept a knowledge gap?" })).toBe(
      "PM Maya: OpenWiki CLI is missing. Accept a knowledge gap?",
    );
    expect(
      watchLead(false, {
        question: "Sign in to Claude or Codex, then Retry.",
        whyNow: "Type /login in that chat and finish the browser sign-in.",
      }),
    ).toContain("/login");
    expect(
      watchLead(false, {
        id: "archived_restart",
        question: "This Factory was stopped. Restart from the last checkpoint?",
        whyNow: "Stop archived the agents.",
      }),
    ).toBe(
      "PM Maya governs. Creators write. Reviewers check. Below the quality bar, work goes back to the creator.",
    );
  });

  it("Governor Watch cards use engine-control labels, not worker working/done", () => {
    expect(
      watchTaskPresentation(task("governor", "station_governor", "started"), false, false),
    ).toMatchObject({ statusLabel: "running", live: true });
    expect(
      watchTaskPresentation(task("governor", "station_governor", "waiting"), false, false)
        .statusLabel,
    ).toBe("waiting");
    expect(
      watchTaskPresentation(task("governor", "station_governor", "canceled"), false, false)
        .statusLabel,
    ).toBe("stopped");
    expect(
      watchTaskPresentation(task("governor", "station_governor", "completed"), false, false)
        .statusLabel,
    ).toBe("completed");
    expect(
      watchTaskPresentation(task("implementation", "station_maker", "started"), false, false)
        .statusLabel,
    ).toBe("working");
    expect(
      watchTaskPresentation(task("checking", "station_checker", "completed"), false, false)
        .statusLabel,
    ).toBe("done");
  });

  it("keeps essential station states understandable from text without color", () => {
    expect(
      [
        task("implementation", "station_working", "started"),
        task("implementation", "station_waiting", "waiting"),
        task("checking", "station_done", "completed"),
        task("checking", "station_failed", "failed"),
        task("checking", "station_stopped", "canceled"),
      ].map((candidate) => {
        const presentation = watchTaskPresentation(candidate, false, false);
        return [presentation.statusLabel, presentation.footerLabel];
      }),
    ).toEqual([
      ["working", "live"],
      ["waiting", "waiting"],
      ["done", "done"],
      ["failed", "failed"],
      ["stopped", "Stopped"],
    ]);
  });

  it("names people on Floor, not engine slugs", () => {
    expect(displayNameForStation("governor", "station_governor")).toBe("PM Maya");
    expect(roleLineForTask(task("governor", "station_governor"))).toBe("Governor");
    expect(displayNameForStation("implementation", "station_implementation_api")).toBe(
      "Creator Kai · API",
    );
    expect(displayNameForStation("implementation", "station_implementation_ui")).toBe(
      "Creator Kai · UI",
    );
    expect(roleLineForTask(task("implementation", "station_implementation_api"))).toBe(
      "Implementation",
    );
    expect(jobForRole(task("implementation", "station_implementation_api"))).toBe(
      "Implementation goal\nCreator. Writes the API. Reviewer sends it back until quality holds.",
    );
    expect(jobForRole(task("implementation", "station_implementation_ui"))).toBe(
      "Implementation goal\nCreator. Writes the UI. Reviewer sends it back until quality holds.",
    );
    expect(jobForRole(task("governor", "station_governor"))).toBe(
      "Governor goal\nAuthorize the Factory plan from the Factory Goal. Keep pack roles and independent review gates. Do not write product files. Use Boris Cherny-inspired working principles: inspect context before planning, choose a small verifiable scope, define concrete pass/fail checks, and hand off concise evidence. Do not claim to be Boris Cherny or speak for him.",
    );
    expect(jobForRole(task("checking", "station_checking"))).toBe(
      "Check goal\nReviewer. Checks the creator. Below the bar, work goes back.",
    );
    expect(
      jobForRole({
        ...task("discovery", "station_discovery"),
        instructions:
          "Decipher the Factory goal into audience, jobs, constraints, and outcomes. Write docs/requirements.md and docs/test-cases.md. Do not write app source. Tick the ## Checklist on docs/requirements.md and docs/test-cases.md as items land.",
      }),
    ).toBe(
      "Discovery goal\nDecipher the Factory goal into audience, jobs, constraints, and outcomes. Write docs/requirements.md and docs/test-cases.md. Do not write app source.",
    );
    expect(
      jobForRole({
        ...task("implementation", "station_maker"),
        instructions:
          "Build the app and tests/ for this slice. Do not re-plan or replace an existing design. Tick the ## Checklist on docs/plan.md, docs/design.md, and docs/test-cases.md as items land.",
      }),
    ).toBe(
      "Implementation goal\nBuild the app and tests/ for this slice. Do not re-plan or replace an existing design.",
    );
    expect(
      jobForRole({
        ...task("checking", "station_checker"),
        instructions:
          "Verdict only. Independently verify the original user intent, run the app and tests, and inspect design fit. Do not author product files. Prefer host-browser verification; if Chrome is missing, name that blocker. Tick the ## Checklist on docs/verification.md as items land.",
      }),
    ).toBe(
      "Check goal\nVerdict only. Independently verify the original user intent, run the app and tests, and inspect design fit. Do not author product files. Prefer host-browser verification; if Chrome is missing, name that blocker.",
    );
  });

  it("keeps a plan's station label on Floor", () => {
    expect(
      displayNameForTask({
        ...task("implementation", "station_maker"),
        label: "Maker",
      }),
    ).toBe("Maker");
    expect(
      displayNameForTask({
        ...task("checking", "station_checker"),
        label: "Checker",
      }),
    ).toBe("Checker");
  });

  it("shows exact worker progress and excludes the virtual Governor", () => {
    expect(
      workingCountLabel([
        task("governor", "station_governor", "completed"),
        task("implementation", "station_implementation_api", "started"),
        task("integration", "station_integration", "waiting"),
      ]),
    ).toBe("0 of 2 stations done · Creator Kai · API working");
    expect(workingCountLabel([task("checking", "station_checking", "queued")])).toBe(
      "0 of 1 stations done · Reviewer Noor queued",
    );
  });

  it("names the actual active, waiting, and failed station without guessing stuck state", () => {
    const tasks = [
      task("governor", "station_governor", "started"),
      { ...task("implementation", "station_api", "started"), label: "API Maker" },
      { ...task("implementation", "station_ui", "started"), label: "UI Maker" },
      { ...task("checking", "station_checker", "queued"), label: "Final Checker" },
    ];
    expect(watchHeaderPresentation(tasks, false, "station_ui")).toEqual({
      count: 2,
      label: "0 of 3 stations done · UI Maker working + 1 more",
      live: true,
    });
    expect(
      watchHeaderPresentation(
        [
          task("governor", "station_governor", "started"),
          { ...task("implementation", "station_maker", "completed"), label: "Maker" },
          { ...task("checking", "station_checker", "waiting"), label: "Checker" },
        ],
        false,
      ).label,
    ).toBe("1 of 2 stations done · Checker waiting — Inspect the station or Resume if detached");
    expect(
      watchHeaderPresentation(
        [{ ...task("checking", "station_checker", "failed"), label: "Checker" }],
        false,
      ).label,
    ).toBe("0 of 1 stations done · Checker failed");
  });

  it.each(["accepted", "queued", "waiting"] as const)(
    "keeps an unstarted %s station's recorded status when the engine is detached",
    (status) => {
      const checker = {
        ...task("checking", "station_checker", status),
        agentActivity: "missing" as const,
      };
      expect(watchTaskPresentation(checker, false, false, false)).toEqual({
        statusLabel: status === "accepted" ? "planned" : status,
        footerLabel: status === "accepted" ? "planned" : status,
        live: false,
      });
    },
  );

  it("keeps an owned waiting station detached until its engine is restored", () => {
    const checker = {
      ...task("checking", "station_checker", "waiting"),
      agentId: "retained-checker-agent",
      agentActivity: "closed" as const,
    };
    expect(watchTaskPresentation(checker, false, false, false)).toEqual({
      statusLabel: "detached",
      footerLabel: "not attached",
      live: false,
    });
  });

  it("does not paint live working when the engine is detached", () => {
    const tasks = [
      task("governor", "station_governor", "started"),
      { ...task("implementation", "station_product", "started"), label: "Product Sam" },
    ];
    expect(watchTaskPresentation(tasks[1]!, false, false, false)).toEqual({
      statusLabel: "detached",
      footerLabel: "not attached",
      live: false,
    });
    expect(watchHeaderPresentation(tasks, false, null, false).label).toBe(
      "0 of 1 stations done · detached",
    );
    expect(watchHeaderPresentation(tasks, false, null, false).label).not.toContain(
      "Resume Factory to continue",
    );
    expect(watchHeaderPresentation(tasks, false, null, false).live).toBe(false);
  });

  it("keeps unstarted workers planned and only the synthetic Governor waiting during a provider stall", () => {
    const governor = {
      ...task("governor", "station_governor", "waiting"),
      agentActivity: "missing" as const,
    };
    const acceptedWorker = task("discovery", "station_discovery", "accepted");
    const staleStartedWorker = task("implementation", "station_implementation", "started");
    const context = { providerStalled: true };

    expect(watchTaskPresentation(governor, false, false, false, undefined, context)).toEqual({
      statusLabel: "waiting",
      footerLabel: "waiting",
      live: false,
    });
    expect(watchTaskPresentation(acceptedWorker, false, false, false, undefined, context)).toEqual({
      statusLabel: "planned",
      footerLabel: "planned",
      live: false,
    });
    expect(
      watchTaskPresentation(staleStartedWorker, false, false, false, undefined, context),
    ).toEqual({ statusLabel: "detached", footerLabel: "not attached", live: false });
    expect(
      watchTaskPresentation(staleStartedWorker, false, false, false, undefined, {
        providerStalled: false,
      }),
    ).toEqual({ statusLabel: "detached", footerLabel: "not attached", live: false });
    expect(watchTaskPresentation(governor, true, false, false, undefined, context)).toEqual({
      statusLabel: "planned",
      footerLabel: "planned",
      live: false,
    });
    expect(watchTaskPresentation(governor, false, false, false)).toEqual({
      statusLabel: "detached",
      footerLabel: "not attached",
      live: false,
    });
    expect(
      watchHeaderPresentation(
        [governor, acceptedWorker, staleStartedWorker],
        false,
        staleStartedWorker.id,
        false,
        undefined,
        context,
      ),
    ).toEqual({ count: 0, label: "0 of 2 stations done", live: false });
  });

  it("keeps a completed detached Floor on progress-only header copy", () => {
    const tasks = [
      task("governor", "station_governor", "started"),
      { ...task("implementation", "station_product", "completed"), label: "Product Sam" },
      { ...task("checking", "station_checker", "completed"), label: "Checker" },
    ];
    expect(watchHeaderPresentation(tasks, false, null, false).label).toBe("2 of 2 stations done");
    expect(watchHeaderPresentation(tasks, false, null, false).label).not.toContain("detached");
  });

  it("prefers PM Maya over a ledger label that only restates Governor", () => {
    expect(
      displayNameForTask({
        id: "station_governor",
        role: "governor",
        label: "Governor",
        status: "started",
        dependsOn: [],
      }),
    ).toBe("PM Maya");
  });

  it("keeps failed terminal status distinct from completed work", () => {
    expect(terminalStatusForTask(task("checking", "station_checking", "failed"), false)).toBe(
      "failed",
    );
    expect(terminalStatusForTask(task("checking", "station_checking", "completed"), false)).toBe(
      "done",
    );
    expect(terminalStatusForTask(task("checking", "station_checking", "started"), false)).toBe(
      "working",
    );
    expect(terminalStatusForTask(task("checking", "station_checking", "started"), true)).toBe(
      "planned",
    );
  });

  it("projects retained started facts as paused at an archived restart checkpoint", () => {
    const started = task("research", "station_research", "started");

    expect(watchTaskPresentation(started, false, true)).toEqual({
      statusLabel: "paused",
      footerLabel: "ready to resume",
      live: false,
    });
    expect(watchHeaderPresentation([started], true)).toEqual({
      count: 1,
      label: "1 station ready to resume",
      live: false,
    });
    expect(watchHeaderPresentation([], true)).toEqual({
      count: 0,
      label: "Factory stopped",
      live: false,
    });
    expect(
      watchHeaderPresentation(
        [
          task("implementation", "station_maker", "canceled"),
          task("checking", "station_checker", "canceled"),
        ],
        true,
      ),
    ).toEqual({
      count: 0,
      label: "Factory stopped",
      live: false,
    });
    // Strip owns “· Restart to continue” — Watch must not echo that CTA.
    expect(watchHeaderPresentation([], true).label).not.toContain("Restart to continue");
  });

  it("preserves live working presentation outside the restart checkpoint", () => {
    const started = task("research", "station_research", "started");
    const second = task("design", "station_design", "started");

    expect(watchTaskPresentation(started, false, false)).toEqual({
      statusLabel: "working",
      footerLabel: "live",
      live: true,
    });
    expect(watchTaskPresentation(started, true, true)).toEqual({
      statusLabel: "planned",
      footerLabel: "planned",
      live: false,
    });
    expect(watchHeaderPresentation([started, second], false)).toEqual({
      count: 2,
      label: "0 of 2 stations done · Researcher Jules working + 1 more",
      live: true,
    });
    expect(
      watchHeaderPresentation([task("governor", "station_governor", "started"), started], false),
    ).toEqual({
      count: 1,
      label: "0 of 1 stations done · Researcher Jules working",
      live: true,
    });
    expect(watchHeaderPresentation([started, second], true)).toEqual({
      count: 2,
      label: "2 stations ready to resume",
      live: false,
    });
  });

  it("does not paint WORKING when station controlState is paused or pausing", () => {
    const started = {
      ...task("research", "station_research", "started"),
      label: "Researcher Jules",
    };
    expect(watchTaskPresentation(started, false, false, true, "paused")).toEqual({
      statusLabel: "paused",
      footerLabel: "ready to resume",
      live: false,
    });
    expect(watchTaskPresentation(started, false, false, true, "pausing")).toEqual({
      statusLabel: "pausing",
      footerLabel: "pausing",
      live: false,
    });
    expect(
      watchHeaderPresentation(
        [started],
        false,
        null,
        true,
        new Map([["station_research", "paused"]]),
      ),
    ).toEqual({
      count: 0,
      label: "0 of 1 stations done · Researcher Jules paused",
      live: false,
    });
    // Old live path still works when controlState is absent or null.
    expect(watchTaskPresentation(started, false, false, true, null)).toEqual({
      statusLabel: "working",
      footerLabel: "live",
      live: true,
    });
    expect(watchHeaderPresentation([started], false, null, true, new Map())).toEqual({
      count: 1,
      label: "0 of 1 stations done · Researcher Jules working",
      live: true,
    });
  });

  it("does not paint WORKING after Checker’s host turn is idle", () => {
    const checker: WatchTask = {
      ...task("checking", "station_checker", "started"),
      label: "Checker",
      agentActivity: "idle",
    };
    expect(watchTaskPresentation(checker, false, false)).toEqual({
      statusLabel: "Awaiting result",
      footerLabel: "No agent turn running",
      live: false,
    });
    expect(watchHeaderPresentation([checker], false)).toEqual({
      count: 0,
      label: "0 of 1 stations done · Checker Awaiting result",
      live: false,
    });
    expect(
      watchTaskPresentation({ ...checker, agentActivity: "running" }, false, false),
    ).toMatchObject({ statusLabel: "working", live: true });
  });

  it.each([
    ["initializing", "Starting", "Starting"],
    ["idle", "Awaiting result", "No agent turn running"],
    ["finished", "Awaiting result", "No agent turn running"],
    ["closed", "Not running", "Agent closed"],
    ["missing", "Not running", "No active agent"],
    ["error", "Agent error", "Agent error"],
    ["unavailable", "Status unavailable", "Status unavailable"],
  ] as const)(
    "does not infer live work from a %s host observation",
    (agentActivity, statusLabel, footerLabel) => {
      const observed = { ...task("implementation", "station_maker", "started"), agentActivity };
      expect(watchTaskPresentation(observed, false, false)).toEqual({
        statusLabel,
        footerLabel,
        live: false,
      });
      expect(watchHeaderPresentation([observed], false)).toEqual({
        count: 0,
        label: `0 of 1 stations done · Creator Kai ${statusLabel}`,
        live: false,
      });
    },
  );

  it("names the handoff from upstream stations", () => {
    const product = task("discovery", "station_product");
    const research = {
      ...task("research", "station_research"),
      dependsOn: ["station_product"],
    };
    expect(handoffForTask(research, [product, research])).toBe("Product Sam → Researcher Jules");
  });

  it("prints host and model together for Verification columns", () => {
    expect(modelLine("codex/gpt-5.4")).toBe("Codex gpt-5.4");
    expect(modelLine("claude/opus")).toBe("Claude opus");
    expect(modelLine("cursor/composer-2.5")).toBe("Cursor composer-2.5");
    expect(modelLine("unassigned")).toBe("unassigned");
  });

  it("lists unfinished Floor jobs after a prototype", () => {
    expect(
      unfinishedFloorTasks([
        task("design", "station_design", "completed"),
        task("architecture", "station_architecture", "queued"),
        task("checking", "station_checking", "canceled"),
      ]).map((item) => item.role),
    ).toEqual(["architecture"]);
  });
});
