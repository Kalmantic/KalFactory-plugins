import { expect, test } from "vitest";
import { defaultRolePromptConfiguration } from "../role-prompts/defaults.shared";
import { defaultCoworkerLibrary } from "./defaults.shared";

test("named coworkers reuse the current role guidance and keep the reporting variant separate", () => {
  const roles = defaultRolePromptConfiguration();
  const pm = roles.profiles.find((profile) => profile.id === "pm")!;
  pm.prompt = "## Host guidance\n\nGround the report in observed work.";
  const library = defaultCoworkerLibrary(roles, "/chosen/documents");
  expect(library.coworkers.map((coworker) => coworker.name)).toEqual([
    "Dan Shipper",
    "Boris Cherny",
    "Jason Cohen",
    "Teresa Torres",
    "Julie Zhuo",
    "Marty Cagan",
    "Peter Steinbergh",
    "Michael Bolton",
    "Kent Beck",
    "Martin Fowler",
    "Lisa Crispin",
    "Dan Shipper",
  ]);
  expect(library.coworkers[0]!.instructions).toBe(pm.prompt);
  const reporting = library.coworkers.at(-1)!;
  expect(reporting.role).toBe("Progress reporter");
  expect(reporting.instructions).toContain(pm.prompt);
  expect(new Set(library.coworkers.map((coworker) => coworker.id)).size).toBe(12);
  expect(
    library.coworkers.every(
      (coworker) => coworker.model === null && coworker.saveFolder === "/chosen/documents",
    ),
  ).toBe(true);
});

test("a custom active role supplies instructions without changing the named coworker's responsibility", () => {
  const roles = defaultRolePromptConfiguration();
  const pm = roles.profiles.find((profile) => profile.id === "pm")!;
  roles.profiles.push({
    ...pm,
    id: "custom_reporter",
    name: "My customized planner",
    prompt: "Use the current host's instructions.",
    builtin: false,
  });
  roles.activeByRole = roles.activeByRole.map((assignment) =>
    assignment.role === "pm" ? { role: "pm", profileId: "custom_reporter" } : assignment,
  );
  const library = defaultCoworkerLibrary(roles, "/chosen/documents");
  expect(library.coworkers[0]).toMatchObject({
    name: "Dan Shipper",
    role: "PM",
    instructions: "Use the current host's instructions.",
    description: "Turn a brief into a clear project plan.",
  });
});
