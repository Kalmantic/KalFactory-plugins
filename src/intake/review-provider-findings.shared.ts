export interface ReviewProviderSource {
  id: string;
  ready: boolean;
  enabled: boolean;
  loading?: boolean;
  error?: string | null;
}

export interface ReviewProviderFinding {
  providerId: string;
  state: "ready" | "checking" | "needs_attention" | "unavailable";
  action: "none" | "sign_in" | "choose_provider" | "setup";
  blocking: boolean;
  detail: string | null;
}

function providerIdFromBinding(binding: string | null): string | null {
  if (!binding) return null;
  const slash = binding.indexOf("/");
  return slash === -1 ? binding : binding.slice(0, slash);
}

function findingFor(provider: ReviewProviderSource, required: boolean): ReviewProviderFinding {
  if (provider.loading) {
    return {
      providerId: provider.id,
      state: "checking",
      action: "none",
      blocking: false,
      detail: "Checking...",
    };
  }
  if (provider.ready) {
    return {
      providerId: provider.id,
      state: "ready",
      action: "none",
      blocking: false,
      detail: null,
    };
  }
  const error = (provider.error ?? "").toLowerCase();
  if (/sign in|log in|login|unauthor|not authenticated/.test(error)) {
    return {
      providerId: provider.id,
      state: "needs_attention",
      action: "sign_in",
      blocking: required,
      detail: "Sign in",
    };
  }
  if (/quota|rate limit|exhausted/.test(error)) {
    return {
      providerId: provider.id,
      state: "needs_attention",
      action: "choose_provider",
      blocking: required,
      detail: "Choose another provider",
    };
  }
  return {
    providerId: provider.id,
    state: "unavailable",
    action: required ? "choose_provider" : "setup",
    blocking: required,
    detail: required ? "Choose provider" : "Setup instructions",
  };
}

export function reviewProviderFindings(input: {
  mode: "auto" | "prefer" | "require";
  binding: string | null;
  providers: readonly ReviewProviderSource[];
  catalogComplete: boolean;
}): {
  findings: ReviewProviderFinding[];
  startBlocked: boolean;
  fallbackProviderId: string | null;
} {
  if (!input.catalogComplete) {
    return {
      findings: [
        {
          providerId: "catalog",
          state: "checking",
          action: "none",
          blocking: false,
          detail: "Checking...",
        },
      ],
      startBlocked: false,
      fallbackProviderId: null,
    };
  }
  const requiredId = input.mode === "require" ? providerIdFromBinding(input.binding) : null;
  const enabled = input.providers.filter((provider) => provider.enabled);
  const findings = enabled.map((provider) => findingFor(provider, provider.id === requiredId));
  if (requiredId && !enabled.some((provider) => provider.id === requiredId)) {
    findings.unshift({
      providerId: requiredId,
      state: "unavailable",
      action: "choose_provider",
      blocking: true,
      detail: "Choose provider",
    });
  }
  const ready = enabled.filter((provider) => provider.ready);
  const requiredReady = requiredId ? ready.some((provider) => provider.id === requiredId) : true;
  const preferredId = input.mode === "prefer" ? providerIdFromBinding(input.binding) : null;
  const preferredReady = preferredId ? ready.some((provider) => provider.id === preferredId) : true;
  const fallback = ready.find((provider) => provider.id !== preferredId);
  const startBlocked = input.mode === "require" ? !requiredReady : ready.length === 0;
  return {
    findings,
    startBlocked,
    fallbackProviderId: preferredId && !preferredReady ? (fallback?.id ?? null) : null,
  };
}
