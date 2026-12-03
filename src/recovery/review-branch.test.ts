import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { createGitArtifactStore } from "../execution/git-artifact.server";
import {
  createFactoryReviewBranch,
  normalizeUserIssueIdentifier,
  reviewReadyBranch,
} from "./review-branch.shared";

const source = {
  kind: "pull_request" as const,
  number: 42,
  headOid: "a".repeat(40),
  remoteDigest: "b".repeat(64),
  sourceDigest: "c".repeat(64),
};

describe("review-ready branch identity", () => {
  test("accepts explicit issue numbers and keys as unverified labels", () => {
    expect(normalizeUserIssueIdentifier(" #123 ")).toBe("123");
    expect(normalizeUserIssueIdentifier("eng-123")).toBe("ENG-123");
    expect(normalizeUserIssueIdentifier("fix ENG-123")).toBeNull();
    expect(normalizeUserIssueIdentifier("../../main")).toBeNull();
    const source = { kind: "user_provided_issue" as const, identifier: "ENG-123" };
    const saved = createFactoryReviewBranch("factory_abc123", source);
    expect(saved.branch).toBe("issue-eng-123-factory_abc123");
    expect(reviewReadyBranch("factory_abc123", JSON.parse(JSON.stringify(saved)))).toBe(
      saved.branch,
    );
    expect(() =>
      createFactoryReviewBranch("factory_abc123", { ...source, identifier: "../x" }),
    ).toThrow();
  });
  test("pins verified PR identity, preserves legacy names, and rejects corruption", () => {
    const saved = createFactoryReviewBranch("factory_abc123", source);
    expect(saved.branch).toBe("pr-42-factory_abc123");
    expect(reviewReadyBranch("factory_abc123", JSON.parse(JSON.stringify(saved)))).toBe(
      saved.branch,
    );
    expect(reviewReadyBranch("factory_old123")).toBe("factory/factory_old123");
    expect(createFactoryReviewBranch("factory_def456", source).branch).not.toBe(saved.branch);
    expect(() =>
      reviewReadyBranch("factory_abc123", { ...saved, branch: "pr-43-factory_abc123" }),
    ).toThrow();
    expect(() => createFactoryReviewBranch("factory_abc123", { ...source, number: 0 })).toThrow();
    expect(() =>
      createFactoryReviewBranch("factory_abc123", { ...source, headOid: "not-verified" }),
    ).toThrow();
  });

  test("promotes locally with safe same-commit replay and rejects a conflicting branch", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-review-branch-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    try {
      git("init");
      git("config", "user.email", "factory@test.local");
      git("config", "user.name", "Factory Test");
      await writeFile(path.join(cwd, "test.txt"), "first\n");
      git("add", "test.txt");
      git("commit", "-m", "first");
      const first = git("rev-parse", "HEAD");
      await writeFile(path.join(cwd, "test.txt"), "second\n");
      git("commit", "-am", "second");
      const second = git("rev-parse", "HEAD");
      const store = await createGitArtifactStore({ repoRoot: cwd });
      const saved = createFactoryReviewBranch("factory_abc123", source);
      const branch = reviewReadyBranch("factory_abc123", saved);
      await store.promote({ commit: first, branch, expectedOld: null });
      await store.promote({
        commit: first,
        branch: reviewReadyBranch("factory_abc123", saved),
        expectedOld: null,
      });
      await expect(
        store.promote({ commit: second, branch, expectedOld: null }),
      ).rejects.toMatchObject({ code: "conflicting_promotion" });
      expect(git("rev-parse", `refs/heads/${branch}`)).toBe(first);
      expect(git("remote")).toBe("");
      const legacy = reviewReadyBranch("factory_old123");
      await store.promote({ commit: second, branch: legacy, expectedOld: null });
      expect(git("rev-parse", `refs/heads/${legacy}`)).toBe(second);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
});
