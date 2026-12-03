import { z } from "zod";
import { ProviderModelRefSchema } from "./ids.shared";

const Sha256DigestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);

export const FactoryProviderSelectionPolicyV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    automaticDefaults: z.array(ProviderModelRefSchema),
    explicitBindings: z.array(ProviderModelRefSchema),
  })
  .strict();

export const FactoryProviderSelectionSnapshotV1Schema =
  FactoryProviderSelectionPolicyV1Schema.extend({ digest: Sha256DigestSchema }).strict();

export type FactoryProviderSelectionPolicyV1 = z.infer<
  typeof FactoryProviderSelectionPolicyV1Schema
>;
export type FactoryProviderSelectionSnapshotV1 = z.infer<
  typeof FactoryProviderSelectionSnapshotV1Schema
>;
