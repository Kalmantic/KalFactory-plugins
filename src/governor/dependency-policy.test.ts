import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { dependencyFinding, scanDependencies } from "./dependency-policy.server";

describe("dependency policy", () => {
  test("proprietary package.json licenses ask the user", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "factory-deps-"));
    await writeFile(
      path.join(cwd, "package.json"),
      JSON.stringify({ license: "BUSL-1.1", dependencies: { paid: "1.0.0" } }),
    );
    const scanned = await scanDependencies(cwd);
    expect(scanned.paidOrNonMit).toBe(true);
    expect(dependencyFinding(true)).toBe("ask_user");
    expect(dependencyFinding(false)).toBe("backlog");
  });
});
