import { readFile } from "node:fs/promises";
import path from "node:path";
import { FactoryServiceError } from "../factory-service.server";
import {
  ARTIFACT_IMAGE_MAX_BYTES,
  isArtifactImagePath,
  mimeForArtifactImage,
} from "./artifact-image.shared";
import { isPngBuffer } from "./capture-page-screenshot.server";
import { readHostScenarioImage } from "./host-scenario-presentation.server";

export async function readArtifactImage(input: {
  cwd: string;
  path: string;
}): Promise<{ uri: string }> {
  const relative = input.path.replaceAll("\\", "/");
  if (!isArtifactImagePath(relative)) {
    throw new FactoryServiceError(
      "artifact_path_rejected",
      "Verification shots are limited to .openfactory/artifacts images",
    );
  }
  const root = path.resolve(input.cwd, ".openfactory", "artifacts");
  const target = path.resolve(input.cwd, relative);
  const inside = path.relative(root, target);
  if (inside.startsWith("..") || path.isAbsolute(inside)) {
    throw new FactoryServiceError(
      "artifact_path_rejected",
      "Verification shots are limited to .openfactory/artifacts images",
    );
  }
  let bytes: Buffer;
  try {
    bytes = (await readHostScenarioImage(input.cwd, relative)) ?? (await readFile(target));
  } catch {
    throw new FactoryServiceError("artifact_missing", "shot skipped");
  }
  if (bytes.length > ARTIFACT_IMAGE_MAX_BYTES) {
    throw new FactoryServiceError(
      "artifact_too_large",
      "That host screenshot is too large to show",
    );
  }
  if (mimeForArtifactImage(relative) === "image/png" && !isPngBuffer(bytes)) {
    throw new FactoryServiceError("artifact_invalid", "That host screenshot is not a PNG");
  }
  return { uri: `data:${mimeForArtifactImage(relative)};base64,${bytes.toString("base64")}` };
}
