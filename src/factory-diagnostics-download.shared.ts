/**
 * Trigger a browser/Electron download of base64 bytes.
 * Returns false when DOM download is unavailable (native).
 */
export function downloadBase64File(input: {
  fileName: string;
  base64: string;
  mimeType?: string;
}): boolean {
  const fileName = input.fileName.trim();
  const base64 = input.base64.trim();
  if (!fileName || !base64) {
    return false;
  }
  if (typeof document === "undefined" || typeof document.createElement !== "function") {
    return false;
  }
  if (typeof atob !== "function" || typeof URL === "undefined" || typeof Blob === "undefined") {
    return false;
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: input.mimeType ?? "application/zip" });
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    anchor.rel = "noopener";
    anchor.style.display = "none";
    document.body?.appendChild(anchor);
    anchor.click();
    anchor.remove();
    return true;
  } finally {
    URL.revokeObjectURL(url);
  }
}
