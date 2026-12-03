const ARTIFACT_IMAGE_PATH =
  /^\.openfactory\/artifacts\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\.(png|jpe?g|webp|gif)$/i;

export const ARTIFACT_IMAGE_MAX_BYTES = 8_388_608;

export function isArtifactImagePath(relativePath: string): boolean {
  return ARTIFACT_IMAGE_PATH.test(relativePath.replaceAll("\\", "/"));
}

export function mimeForArtifactImage(relativePath: string): string {
  const ext = relativePath.replaceAll("\\", "/").split(".").pop()?.toLowerCase() ?? "";
  if (ext === "jpg" || ext === "jpeg") {
    return "image/jpeg";
  }
  if (ext === "webp") {
    return "image/webp";
  }
  if (ext === "gif") {
    return "image/gif";
  }
  return "image/png";
}
