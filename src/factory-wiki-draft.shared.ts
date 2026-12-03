export interface WikiDraft {
  source: string;
  baseline: string;
  draft: string;
}

export function createWikiDraft(source: string): WikiDraft {
  return { source, baseline: source, draft: source };
}

export function refreshWikiDraft(state: WikiDraft, source: string): WikiDraft {
  if (source === state.source) return state;
  if (state.draft === state.baseline) return createWikiDraft(source);
  // Refresh the observed source without replacing the user's unsaved work.
  return { ...state, source };
}

export function acknowledgeWikiSave(state: WikiDraft, savedBody: string): WikiDraft {
  return { ...state, baseline: savedBody };
}
