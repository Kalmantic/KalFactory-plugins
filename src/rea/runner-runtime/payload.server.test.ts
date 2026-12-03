import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { expect, test } from "vitest";
test("frozen data/profile/ownership payloads remain byte identical to reviewed pins", async () => {
  const pins = {
    "profile.server.d.mts": "55d6d024148624f2a2f2bba549ebf3c36b2c7d01b292ebcc986b41075cef7c7c",
    "protocol.server.mjs": "4534194b5a9f59c7b0386a7536209c4870d22c108a750fde7ca22979a407e054",
    "protocol.server.d.mts": "492b62836f6adda844bc6e4b1802f04fd797f65a0639d21a7e0216a1508400c2",
    "owned-launch.server.mjs": "b0f4b1090690a4bdd1f92d67f8eea19f02be65f37d0a5332112a4386e0353cc8",
    "profile.server.mjs": "a9cb80b16bcce595b4b568e8019a5fe68b43d248a1d89f506a5b42c0faf91d9b",
  };
  for (const [name, hash] of Object.entries(pins))
    expect(
      createHash("sha256")
        .update(await readFile(new URL(name, import.meta.url)))
        .digest("hex"),
    ).toBe(hash);
});

test("copied versioned profile and binding namespace preserve public payload behavior", async () => {
  const { PROFILE_VERSION, createProfile } = await import("./profile.server.mjs");
  expect(PROFILE_VERSION).toBe("owned-static-attestation-v2");
  const policy = createProfile({
    jobRoot: "/private/owned",
    runtimeRoot: "/Applications/App.app/Contents/Resources/rea",
    frameworkRoot: "/Applications/App.app/Contents/Frameworks",
    helper: "/Applications/App.app/Contents/Frameworks/App Helper.app/Contents/MacOS/App Helper",
    userReadRoot: "/Users/owner",
  });
  expect(policy).toContain('(literal "/usr/bin/codesign")');
  expect(policy).toContain('(subpath "/Applications/App.app")');
  const { parseManifest, inventoryDigest } = await import("./protocol.server.mjs");
  const { fixture } = await import("../runner-test-fixtures.server");
  const { manifest } = fixture();
  manifest.inventory.push({
    path: "runtime-binding-v1/binding.mjs",
    bytes: 1,
    sha256: "a".repeat(64),
  });
  manifest.inventory.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  manifest.inventorySha256 = inventoryDigest(manifest.inventory);
  expect(
    parseManifest(JSON.stringify(manifest)).inventory.some(
      (row) => row.path === "runtime-binding-v1/binding.mjs",
    ),
  ).toBe(true);
});
