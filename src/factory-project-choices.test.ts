import { describe, expect, test } from "vitest";
import { factoryProjectDirectories } from "./factory-project-choices.shared";

describe("Factory project choices", () => {
  test("shows unique project roots without Factory-owned worktrees", () => {
    expect(
      factoryProjectDirectories([
        {
          projectRootPath: "/repo/app",
          workspaceDirectory: "/repo/app",
          workspaceKind: "local_checkout",
        },
        {
          projectRootPath: "/repo/app",
          workspaceDirectory: "/repo/app/.git/openkals-worktrees/factory-maker",
          workspaceKind: "worktree",
        },
        {
          projectRootPath: "/repo/docs",
          workspaceDirectory: "/repo/docs",
          kind: "directory",
        },
        {
          directory: "/repo/archived",
          status: "archived",
        },
      ]),
    ).toEqual(["/repo/app", "/repo/docs"]);
  });

  test("filters legacy Factory worktree paths even when kind metadata is missing", () => {
    expect(
      factoryProjectDirectories([
        { directory: "/repo/app/.git/openkals-worktrees/factory-check" },
        { directory: "/repo/app/.openfactory/worktrees/factory-check" },
        { directory: String.raw`C:\repo\app\.git\openkals-worktrees\factory-check` },
        { directory: String.raw`C:\repo\app\.openfactory\worktrees\factory-check` },
        { directory: " /repo/kept " },
      ]),
    ).toEqual(["/repo/kept"]);
  });
});
