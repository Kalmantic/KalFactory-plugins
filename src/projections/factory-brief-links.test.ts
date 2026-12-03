import { describe, expect, test } from "vitest";
import {
  briefLinks,
  KnowledgeLinkSchema,
  normalizeRepositoryUrl,
} from "./factory-brief-links.shared";

describe("normalizeRepositoryUrl", () => {
  test.each([
    ["git@github.com:acme/ledger.git", "https://github.com/acme/ledger"],
    ["github.com:acme/ledger", "https://github.com/acme/ledger"],
    ["ssh://git@github.com/acme/ledger.git", "https://github.com/acme/ledger"],
    ["ssh://git@git.example.com:2222/team/app.git", "https://git.example.com/team/app"],
    ["https://github.com/acme/ledger.git", "https://github.com/acme/ledger"],
    ["https://github.com/acme/ledger/", "https://github.com/acme/ledger"],
    ["http://gitlab.example.com/group/sub/app.git", "https://gitlab.example.com/group/sub/app"],
    ["git://github.com/acme/ledger.git", "https://github.com/acme/ledger"],
    ["  git@GitHub.com:acme/ledger.git\n", "https://github.com/acme/ledger"],
  ])("%s → %s", (remote, expected) => {
    expect(normalizeRepositoryUrl(remote)).toBe(expected);
  });

  test("never carries credentials, queries or fragments", () => {
    for (const remote of [
      "https://kashi:ghp_secret@github.com/acme/ledger.git",
      "https://x-access-token:ghs_secret@github.com/acme/ledger",
      "https://github.com/acme/ledger.git?token=ghp_secret#frag",
    ]) {
      const url = normalizeRepositoryUrl(remote);
      expect(url).toBe("https://github.com/acme/ledger");
      expect(url).not.toMatch(/secret|kashi|token|@/);
    }
  });

  test.each([
    null,
    undefined,
    "",
    "/Users/k/work/ledger",
    "../ledger.git",
    "file:///Users/k/work/ledger",
    "C:\\work\\ledger",
    "localhost:acme/ledger.git",
    "git@github.com:acme/../../etc/passwd",
    "https://github.com/acme/led ger",
    "https://github.com/acme/%2e%2e/ledger",
    "ext::sh -c touch% /tmp/pwned",
    `https://github.com/acme/${"a".repeat(400)}`,
  ])("a remote that is not a browsable address is no link: %s", (remote) => {
    expect(normalizeRepositoryUrl(remote)).toBeNull();
  });
});

describe("briefLinks", () => {
  test("orders the repository, then the pull request, then tickets, each once", () => {
    const text = [
      "Ticket: https://linear.app/northwind/issue/ops-142/dispatch-board.",
      "See (https://github.com/northwind/ledger/issues/17) and **https://github.com/northwind/ledger/pull/39**",
      "PR: https://github.com/northwind/ledger/pull/39/files?diff=split#r1",
      "Jira: https://northwind.atlassian.net/browse/LED-212?focusedCommentId=4",
      "Self-hosted: http://jira.example.org/jira/browse/OPS-7,",
      "Again https://linear.app/northwind/issue/OPS-142",
    ].join("\n");
    expect(briefLinks({ repositoryUrl: "git@github.com:northwind/ledger.git", text })).toEqual([
      {
        id: "repository",
        label: "Project repository",
        url: "https://github.com/northwind/ledger",
      },
      {
        id: "pull:northwind/ledger#39",
        label: "Pull request #39",
        url: "https://github.com/northwind/ledger/pull/39",
      },
      {
        id: "linear:OPS-142",
        label: "Linear OPS-142",
        url: "https://linear.app/northwind/issue/OPS-142",
      },
      {
        id: "issue:northwind/ledger#17",
        label: "GitHub issue #17",
        url: "https://github.com/northwind/ledger/issues/17",
      },
      {
        id: "ticket:northwind.atlassian.net:LED-212",
        label: "Ticket LED-212",
        url: "https://northwind.atlassian.net/browse/LED-212",
      },
      {
        id: "ticket:jira.example.org:OPS-7",
        label: "Ticket OPS-7",
        url: "https://jira.example.org/jira/browse/OPS-7",
      },
    ]);
  });

  test("ignores addresses that are not a repository, pull request or ticket", () => {
    const text = [
      "Docs https://example.com/guide and https://github.com/northwind/ledger",
      "Blob https://github.com/northwind/ledger/blob/main/README.md",
      "Preview http://localhost:3000/browse/ABC-1",
      "Script javascript:alert(1) and ftp://linear.app/a/issue/OPS-1",
      "Credentials https://user:pw@github.com/acme/app/pull/5",
    ].join("\n");
    expect(briefLinks({ text })).toEqual([
      {
        id: "pull:acme/app#5",
        label: "Pull request #5",
        url: "https://github.com/acme/app/pull/5",
      },
    ]);
    expect(briefLinks({ repositoryUrl: "/local/path", text: "" })).toEqual([]);
  });

  test("bounds the list and every link fits the schema", () => {
    const text = Array.from(
      { length: 40 },
      (_, index) => `https://github.com/acme/app/issues/${index + 1}`,
    ).join(" ");
    const links = briefLinks({ repositoryUrl: "https://github.com/acme/app", text });
    expect(links).toHaveLength(9);
    for (const link of links) expect(KnowledgeLinkSchema.safeParse(link).success).toBe(true);
    expect(briefLinks({ text: `https://github.com/${"a".repeat(250)}/app/pull/1` })).toEqual([]);
  });
});
