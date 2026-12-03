export type WikiViewMode = "preview" | "edit" | "split";

export function defaultWikiViewMode(): WikiViewMode {
  return "preview";
}

export function wikiViewModes(input: {
  editable: boolean;
  compact: boolean;
}): readonly WikiViewMode[] {
  if (!input.editable) {
    return ["preview"];
  }
  if (input.compact) {
    return ["preview", "edit"];
  }
  return ["preview", "edit", "split"];
}

export function wikiModeLabel(mode: WikiViewMode): string {
  if (mode === "preview") {
    return "Preview";
  }
  if (mode === "edit") {
    return "Edit";
  }
  return "Split";
}

export function wikiByteMdKind(input: {
  editable: boolean;
  mode: WikiViewMode;
}): "viewer" | "editor" {
  if (!input.editable || input.mode === "preview") {
    return "viewer";
  }
  return "editor";
}

export function wikiByteMdEditorMode(mode: WikiViewMode): "split" | "tab" {
  return mode === "split" ? "split" : "tab";
}

export function wikiMountMinHeight(input: { preview: boolean; compact: boolean }): number {
  if (input.preview) {
    return 120;
  }
  if (input.compact) {
    return 280;
  }
  return 420;
}
