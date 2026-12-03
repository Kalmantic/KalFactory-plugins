import { providerVendor } from "./projections/watch-squads.shared";

export interface ProviderAssetProvenance {
  readonly vendor: string;
  readonly assetSha256: string;
  readonly sourceUrl: string;
  readonly rights: {
    readonly license: string;
    readonly evidenceUrl: string;
    readonly redistributionAllowed: boolean;
  };
}

/**
 * Provider-specific marks are opt-in. Add an entry only with the exact asset digest,
 * upstream source, and affirmative redistribution evidence in this repository.
 */
export const APPROVED_PROVIDER_ASSETS: readonly ProviderAssetProvenance[] = [];

/** Asset bytes stay digest-addressed so a provenance row cannot approve different bytes. */
export const APPROVED_PROVIDER_ASSET_BYTES: Readonly<Record<string, string>> = {};

export interface ApprovedProviderAsset extends ProviderAssetProvenance {
  readonly assetUri: string;
}

const SHA256 = /^[a-f0-9]{64}$/;
const IMAGE_DATA_URI = /^data:image\/(?:png|svg\+xml);base64,[a-z0-9+/]+=*$/i;

function isExactHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.trim() !== value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.length > 0;
  } catch {
    return false;
  }
}

function hasApprovedProvenance(value: unknown): value is ProviderAssetProvenance {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ProviderAssetProvenance>;
  const rights = candidate.rights as Partial<ProviderAssetProvenance["rights"]> | undefined;
  return (
    typeof candidate.vendor === "string" &&
    candidate.vendor.trim() === candidate.vendor &&
    candidate.vendor.length > 0 &&
    typeof candidate.assetSha256 === "string" &&
    SHA256.test(candidate.assetSha256) &&
    isExactHttpsUrl(candidate.sourceUrl) &&
    typeof rights?.license === "string" &&
    rights.license.trim().length > 0 &&
    isExactHttpsUrl(rights.evidenceUrl) &&
    rights.redistributionAllowed === true
  );
}

export function approvedProviderAsset(
  provider: string | undefined,
  manifest: readonly unknown[] = APPROVED_PROVIDER_ASSETS,
  bytesByDigest: Readonly<Record<string, string>> = APPROVED_PROVIDER_ASSET_BYTES,
): ApprovedProviderAsset | undefined {
  const vendor = providerVendor(provider);
  const matches = manifest.filter(
    (candidate): candidate is ProviderAssetProvenance =>
      hasApprovedProvenance(candidate) && candidate.vendor === vendor,
  );
  if (matches.length !== 1) return undefined;
  const candidate = matches[0]!;
  const assetUri = Object.prototype.hasOwnProperty.call(bytesByDigest, candidate.assetSha256)
    ? bytesByDigest[candidate.assetSha256]
    : undefined;
  if (typeof assetUri !== "string" || !IMAGE_DATA_URI.test(assetUri)) return undefined;
  return { ...candidate, assetUri };
}
