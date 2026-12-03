import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  APPROVED_PROVIDER_ASSET_BYTES,
  APPROVED_PROVIDER_ASSETS,
  approvedProviderAsset,
  type ProviderAssetProvenance,
} from "./factory-provider-assets.shared";

const ASSET_URI = "data:image/png;base64,YXBwcm92ZWQ=";
const ASSET_SHA256 = createHash("sha256").update(Buffer.from("approved")).digest("hex");
const APPROVED_ASSET: ProviderAssetProvenance = {
  vendor: "claude",
  assetSha256: ASSET_SHA256,
  sourceUrl: "https://example.test/provider-assets/claude.png",
  rights: {
    license: "Example redistribution grant",
    evidenceUrl: "https://example.test/provider-assets/rights",
    redistributionAllowed: true,
  },
};

describe("provider asset provenance", () => {
  test("ships no provider-specific mark without an affirmative in-repo rights record", () => {
    expect(APPROVED_PROVIDER_ASSETS).toEqual([]);
    expect(approvedProviderAsset("claude/claude-opus-5")).toBeUndefined();
    expect(approvedProviderAsset("codex/gpt-6-sol")).toBeUndefined();
    expect(approvedProviderAsset("cursor/auto")).toBeUndefined();
  });

  test("binds every future manifest entry to the recorded exact asset digest", () => {
    for (const asset of APPROVED_PROVIDER_ASSETS) {
      const assetUri = APPROVED_PROVIDER_ASSET_BYTES[asset.assetSha256];
      expect(assetUri).toBeDefined();
      const encoded = assetUri!.split(",", 2)[1];
      expect(encoded).toBeDefined();
      expect(createHash("sha256").update(Buffer.from(encoded!, "base64")).digest("hex")).toBe(
        asset.assetSha256,
      );
    }
  });

  test("accepts only the exact vendor asset with complete source and redistribution evidence", () => {
    const bytes = { [ASSET_SHA256]: ASSET_URI };
    expect(approvedProviderAsset("claude/claude-opus-5", [APPROVED_ASSET], bytes)).toEqual({
      ...APPROVED_ASSET,
      assetUri: ASSET_URI,
    });
    expect(approvedProviderAsset("codex/gpt-6-sol", [APPROVED_ASSET], bytes)).toBeUndefined();

    for (const invalid of [
      { ...APPROVED_ASSET, assetSha256: "not-a-digest" },
      { ...APPROVED_ASSET, sourceUrl: "https://" },
      { ...APPROVED_ASSET, sourceUrl: " https://example.test/provider-assets/claude.png" },
      { ...APPROVED_ASSET, vendor: " claude " },
      { ...APPROVED_ASSET, rights: { ...APPROVED_ASSET.rights, evidenceUrl: "" } },
      {
        ...APPROVED_ASSET,
        rights: { ...APPROVED_ASSET.rights, redistributionAllowed: false },
      },
    ]) {
      expect(approvedProviderAsset("claude/claude-opus-5", [invalid], bytes)).toBeUndefined();
    }

    expect(
      approvedProviderAsset("claude/claude-opus-5", [APPROVED_ASSET, APPROVED_ASSET], bytes),
    ).toBeUndefined();
    expect(
      approvedProviderAsset(
        "claude/claude-opus-5",
        [{ ...APPROVED_ASSET, assetSha256: "a".repeat(64) }],
        bytes,
      ),
    ).toBeUndefined();
  });

  test("does not bypass the manifest with embedded vendor marks", () => {
    const providerMarkSource = readFileSync(
      new URL("./factory-provider-mark.client.tsx", import.meta.url),
      "utf8",
    );

    expect(providerMarkSource).not.toContain("data:image");
    expect(providerMarkSource).not.toMatch(/\b(?:claude|codex|cursor):\s*["']/i);
    expect(providerMarkSource).toContain("accessible={false}");
  });
});
