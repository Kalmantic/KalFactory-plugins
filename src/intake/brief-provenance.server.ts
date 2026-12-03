import { createHash } from "node:crypto";
import {
  extractStagedDocumentProvenance,
  type StagedDocumentProvenance,
} from "./brief-provenance.shared";

export interface StagedDocumentProvenanceExpectation {
  relativePaths: string[];
  digest: string;
}

export function stagedDocumentProvenanceExpectation(
  brief: string,
): StagedDocumentProvenanceExpectation | null {
  const documents = extractStagedDocumentProvenance(brief);
  if (documents.length === 0) return null;
  return {
    relativePaths: documents.map((document) => document.relativePath),
    digest: stagedDocumentProvenanceDigest(documents),
  };
}

export function stagedDocumentProvenanceDigest(
  documents: readonly StagedDocumentProvenance[],
): string {
  const canonical = documents.map(({ relativePath, sha256, size }) => ({
    relativePath,
    sha256,
    size,
  }));
  return createHash("sha256")
    .update("factory-attached-requirement-provenance:v1\0")
    .update(JSON.stringify(canonical))
    .digest("hex");
}
