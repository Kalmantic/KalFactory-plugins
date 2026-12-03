import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  RolePromptConfigurationSchema,
  RolePromptSnapshotSchema,
  resolvedRoleGuidance,
  type RolePromptConfiguration,
  type RolePromptSaveInput,
} from "./contracts.shared";
import { defaultRolePromptConfiguration } from "./defaults.shared";
import {
  captureRolePromptSnapshot,
  loadRolePromptConfiguration,
  resetRolePromptProfile,
  saveRolePromptProfile,
} from "./store.server";

let directory: string;
let file: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "factory-role-prompts-"));
  file = path.join(directory, "role-prompts.json");
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function edit(config: RolePromptConfiguration, role = "design"): RolePromptSaveInput {
  const profile = config.profiles.find((entry) => entry.id === role);
  if (!profile) throw new Error("Missing test role");
  const { builtin: _builtin, ...fields } = profile;
  return {
    expectedRevision: config.revision,
    profile: {
      ...fields,
      prompt: "Follow the existing visual system. Keep the primary journey clear.",
    },
    activate: true,
  };
}

describe("Factory role prompt persistence", () => {
  test("first read supplies all supported role defaults without writing a file", async () => {
    const config = await loadRolePromptConfiguration(file);
    expect(config).toEqual(RolePromptConfigurationSchema.parse(defaultRolePromptConfiguration()));
    expect(config.activeByRole).toHaveLength(13);
    await expect(readFile(file, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(config.profiles.find((p) => p.role === "pm")?.prompt).toContain("Boris Cherny");
    expect(config.profiles.find((p) => p.role === "approach")?.prompt).toContain("Boris Cherny");
  });
  test("saves only bounded guidance and metadata then reloads from disk", async () => {
    const request = edit(await loadRolePromptConfiguration(file));
    request.profile.tags = ["UX", "Quality", "ux"];
    const config = await saveRolePromptProfile(request, file);
    expect(config.revision).toBe(1);
    expect(config.profiles.find((p) => p.id === "design")).toMatchObject({
      prompt: request.profile.prompt,
      tags: ["ux", "Quality"],
    });
    expect(await loadRolePromptConfiguration(file)).toEqual(config);
  });
  test("stale concurrent writes cannot overwrite a newer choice", async () => {
    const request = edit(await loadRolePromptConfiguration(file));
    const results = await Promise.allSettled([
      saveRolePromptProfile(request, file),
      saveRolePromptProfile(
        { ...request, profile: { ...request.profile, prompt: "Stale second write" } },
        file,
      ),
    ]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    const rejected = results[1];
    if (rejected.status !== "rejected") throw new Error("Expected stale revision failure");
    expect(rejected.reason).toMatchObject({ code: "stale_revision" });
    expect(
      (await loadRolePromptConfiguration(file)).profiles.find((p) => p.id === "design")?.prompt,
    ).toBe(request.profile.prompt);
  });
  test("a custom profile must explicitly activate before stations use it", async () => {
    const request = edit(await loadRolePromptConfiguration(file), "checking");
    request.profile = {
      ...request.profile,
      id: null,
      name: "Accessibility reviewer",
      group: "Other",
      icon: "Accessibility",
      tags: ["UX"],
      prompt: "Review keyboard navigation and accessible names independently.",
    };
    request.activate = false;
    const created = await saveRolePromptProfile(request, file);
    const custom = created.profiles.find((p) => !p.builtin);
    if (!custom) throw new Error("Missing custom profile");
    expect(custom.id).toMatch(/^custom_[a-f0-9]{24}$/);
    expect(created.activeByRole.find((a) => a.role === "checking")?.profileId).toBe("checking");
    const { builtin: _builtin, ...profile } = custom;
    const activated = await saveRolePromptProfile(
      { expectedRevision: created.revision, profile, activate: true },
      file,
    );
    expect(activated.activeByRole.find((a) => a.role === "checking")?.profileId).toBe(custom.id);
    const snapshot = await captureRolePromptSnapshot(file);
    expect(snapshot.profiles).toHaveLength(13);
    expect(resolvedRoleGuidance(snapshot, "checking")).toContain(profile.prompt);
    expect(resolvedRoleGuidance(snapshot, "checking")).not.toContain(
      "Follow the existing visual system",
    );
    const deactivated = await saveRolePromptProfile(
      { expectedRevision: activated.revision, profile, activate: false },
      file,
    );
    expect(deactivated.activeByRole.find((a) => a.role === "checking")?.profileId).toBe("checking");
  });
  test("frozen snapshots retain earlier guidance after settings change", async () => {
    const initial = await loadRolePromptConfiguration(file);
    const saved = await saveRolePromptProfile(edit(initial), file);
    const snapshot = await captureRolePromptSnapshot(file);
    const request = edit(saved);
    request.profile.prompt = "A different instruction for future runs.";
    await saveRolePromptProfile(request, file);
    expect(snapshot.revision).toBe(1);
    expect(resolvedRoleGuidance(snapshot, "design")).toContain(edit(initial).profile.prompt);
    expect(resolvedRoleGuidance(await captureRolePromptSnapshot(file), "design")).toContain(
      request.profile.prompt,
    );
    expect(resolvedRoleGuidance(snapshot, "unknown")).toBeNull();
  });
  test("built-in identities and duplicate names cannot be repurposed", async () => {
    const config = await loadRolePromptConfiguration(file);
    const request = edit(config);
    await expect(
      saveRolePromptProfile(
        { ...request, profile: { ...request.profile, role: "checking" } },
        file,
      ),
    ).rejects.toMatchObject({ code: "immutable_role" });
    await expect(
      saveRolePromptProfile(
        { ...request, profile: { ...request.profile, id: null, name: " DESIGN " } },
        file,
      ),
    ).rejects.toMatchObject({ code: "duplicate_name" });
  });
  test("reset restores defaults and preserves another active custom choice", async () => {
    let config = await saveRolePromptProfile(edit(await loadRolePromptConfiguration(file)), file);
    const request = edit(config);
    config = await saveRolePromptProfile(
      {
        ...request,
        profile: { ...request.profile, id: null, name: "Minimal design" },
        activate: true,
      },
      file,
    );
    const activeBefore = config.activeByRole.find((a) => a.role === "design");
    const reset = await resetRolePromptProfile(
      { expectedRevision: config.revision, profileId: "design" },
      file,
    );
    expect(reset.profiles.find((p) => p.id === "design")).toEqual(
      defaultRolePromptConfiguration().profiles.find((p) => p.id === "design"),
    );
    expect(reset.activeByRole.find((a) => a.role === "design")).toEqual(activeBefore);
    if (!activeBefore) throw new Error("Missing assignment");
    await expect(
      resetRolePromptProfile(
        { expectedRevision: reset.revision, profileId: activeBefore.profileId },
        file,
      ),
    ).rejects.toMatchObject({ code: "not_builtin" });
  });
  test("rejects oversized prompt, arbitrary icon markup and unsupported authority fields", async () => {
    const request = edit(await loadRolePromptConfiguration(file));
    await expect(
      saveRolePromptProfile(
        { ...request, profile: { ...request.profile, prompt: "x".repeat(601) } },
        file,
      ),
    ).rejects.toThrow();
    expect(
      RolePromptConfigurationSchema.safeParse({
        ...defaultRolePromptConfiguration(),
        profiles: defaultRolePromptConfiguration().profiles.map((p) => ({
          ...p,
          authority: "write",
        })),
      }).success,
    ).toBe(false);
    expect(
      RolePromptConfigurationSchema.safeParse({
        ...defaultRolePromptConfiguration(),
        profiles: defaultRolePromptConfiguration().profiles.map((p) => ({ ...p, icon: "<svg>" })),
      }).success,
    ).toBe(false);
  });
  test("damaged settings remain untouched instead of silently resetting", async () => {
    await writeFile(file, "{bad data");
    await expect(loadRolePromptConfiguration(file)).rejects.toMatchObject({
      code: "invalid_configuration",
    });
    await expect(
      saveRolePromptProfile(edit(defaultRolePromptConfiguration()), file),
    ).rejects.toMatchObject({ code: "invalid_configuration" });
    expect(await readFile(file, "utf8")).toBe("{bad data");
  });
  test("rejects cross-role assignments and malformed frozen snapshots", async () => {
    const config = defaultRolePromptConfiguration();
    config.activeByRole[0] = { role: "pm", profileId: "design" };
    await writeFile(file, JSON.stringify(config));
    await expect(loadRolePromptConfiguration(file)).rejects.toMatchObject({
      code: "invalid_configuration",
    });
    const profiles = defaultRolePromptConfiguration().profiles;
    profiles[0] = profiles[1];
    expect(
      RolePromptSnapshotSchema.safeParse({ schemaVersion: 1, revision: 0, profiles }).success,
    ).toBe(false);
    const duplicateIds = defaultRolePromptConfiguration().profiles;
    duplicateIds[0] = { ...duplicateIds[0], id: "custom_aaaaaaaaaaaaaaaaaaaaaaaa", builtin: false };
    duplicateIds[1] = { ...duplicateIds[1], id: "custom_aaaaaaaaaaaaaaaaaaaaaaaa", builtin: false };
    expect(
      RolePromptSnapshotSchema.safeParse({ schemaVersion: 1, revision: 0, profiles: duplicateIds })
        .success,
    ).toBe(false);
  });
  test("does not follow a settings symlink", async () => {
    const target = path.join(directory, "target.json");
    await writeFile(target, JSON.stringify(defaultRolePromptConfiguration()));
    await symlink(target, file);
    await expect(loadRolePromptConfiguration(file)).rejects.toMatchObject({
      code: "invalid_configuration",
    });
  });
});
