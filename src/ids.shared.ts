import { z } from "zod";

export const VersionedIdSchema = z.string().regex(/^[a-z0-9-]+\.v[0-9]+$/);
export const ProviderModelRefSchema = z.string().regex(/^[^/\s]+\/[^/\s]+(?:\/[^/\s]+)*$/);
export const FactoryIdSchema = z.string().regex(/^factory_[a-z0-9]+$/);
export const StationIdSchema = z.string().regex(/^station_[a-z0-9_]+$/);
export const PackDigestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);

export type VersionedId = z.infer<typeof VersionedIdSchema>;
export type ProviderModelRef = z.infer<typeof ProviderModelRefSchema>;
export type FactoryId = z.infer<typeof FactoryIdSchema>;
export type StationId = z.infer<typeof StationIdSchema>;
export type PackDigest = z.infer<typeof PackDigestSchema>;
