const PI_VENDOR_CLASSES: Readonly<Record<string, string>> = {
  anthropic: "anthropic-claude",
  openai: "openai-codex",
  "openai-codex": "openai-codex",
  google: "google-gemini",
  "google-gemini-cli": "google-gemini",
  minimax: "minimax",
  zai: "zai-glm",
  "zai-coding-cn": "zai-glm",
  // The user's dedicated OpenFactory endpoint, registered as a Pi provider whose
  // model ids begin with the "dedicated" vendor segment.
  dedicated: "openfactory",
};

// OpenRouter is a router, not a model vendor: every model id carries the
// real owner between the vendor and the model name. The owner defines the
// independence class, so an OpenRouter-served Claude stays anthropic-claude
// and can never pose as an independent checker family. Unknown owners stay
// unclassified and are excluded from Factory bindings.
const OPENROUTER_OWNER_CLASSES: Readonly<Record<string, string>> = {
  anthropic: "anthropic-claude",
  openai: "openai-codex",
  google: "google-gemini",
  minimax: "minimax",
  "z-ai": "zai-glm",
  moonshotai: "moonshot",
};

function openRouterOwnerClass(owner: string | undefined): string | null {
  if (!owner) return null;
  return Object.hasOwn(OPENROUTER_OWNER_CLASSES, owner)
    ? (OPENROUTER_OWNER_CLASSES[owner] ?? null)
    : null;
}

// Goose, like Pi, is an agent transport. Its backend vendor defines the
// independence class, not the Goose executable itself.
const GOOSE_BACKENDS: Readonly<Record<string, { provider: string; independenceClass: string }>> = {
  zai_coding_plan: { provider: "zai", independenceClass: "zai-glm" },
  // The user's dedicated OpenFactory endpoint, registered as a Goose custom
  // provider; the same model family as the Pi "dedicated" vendor.
  openfactory: { provider: "openfactory", independenceClass: "openfactory" },
};

/** Pi is a transport, never an independent model family by itself. */
export function bindingIndependenceClass(
  binding: string,
  classes: Readonly<Record<string, string>>,
): string | null {
  if (binding.startsWith("pi/")) {
    const parts = binding.split("/");
    const vendor = parts[1];
    if (!vendor || parts.length < 3 || !parts.slice(2).join("/")) return null;
    const expected = Object.hasOwn(PI_VENDOR_CLASSES, vendor)
      ? PI_VENDOR_CLASSES[vendor]
      : undefined;
    if (expected) return expected && classes[binding] === expected ? expected : null;
    if (vendor === "openrouter") {
      if (parts.length < 4 || !parts.slice(3).join("/")) return null;
      const ownerClass = openRouterOwnerClass(parts[2]);
      return ownerClass && classes[binding] === ownerClass ? ownerClass : null;
    }
    return null;
  }
  if (binding.startsWith("factory-goose/")) {
    const parts = binding.split("/");
    const backend = parts[1];
    if (!backend || parts.length < 3 || !parts.slice(2).join("/")) return null;
    const expected = Object.hasOwn(GOOSE_BACKENDS, backend)
      ? GOOSE_BACKENDS[backend]?.independenceClass
      : undefined;
    return expected && classes[binding] === expected ? expected : null;
  }
  return classes[binding] ?? classes[binding.split("/")[0]!] ?? null;
}

/**
 * The class a Pi or Goose binding has by its vendor or backend, or null for any other binding.
 * Pi and Goose classes are per binding, so a run's launch classes name only the bindings it
 * started with; a station switched to another one needs its class from here.
 */
export function transportBindingClass(binding: string): string | null {
  const parts = binding.split("/");
  if (parts.length < 3 || !parts.slice(2).join("/")) return null;
  if (parts[0] === "pi" && Object.hasOwn(PI_VENDOR_CLASSES, parts[1]!)) {
    return PI_VENDOR_CLASSES[parts[1]!] ?? null;
  }
  if (parts[0] === "pi" && parts[1] === "openrouter") {
    if (parts.length < 4 || !parts.slice(3).join("/")) return null;
    return openRouterOwnerClass(parts[2]);
  }
  if (parts[0] === "factory-goose" && Object.hasOwn(GOOSE_BACKENDS, parts[1]!)) {
    return GOOSE_BACKENDS[parts[1]!]?.independenceClass ?? null;
  }
  return null;
}

/** Only the host Goose adapter's pinned backend and model qualify a binding. */
export function gooseCatalogIndependenceClass(model: Record<string, unknown>): string | null {
  const metadata = model.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const fields = metadata as Record<string, unknown>;
  if (
    fields.factoryGoose !== true ||
    typeof fields.provider !== "string" ||
    typeof fields.backend !== "string" ||
    typeof fields.modelId !== "string" ||
    !fields.modelId ||
    model.id !== `${fields.backend}/${fields.modelId}` ||
    !Object.hasOwn(GOOSE_BACKENDS, fields.backend) ||
    GOOSE_BACKENDS[fields.backend]?.provider !== fields.provider
  )
    return null;
  return GOOSE_BACKENDS[fields.backend]?.independenceClass ?? null;
}

/** Only the host Pi adapter's exact catalog identity can qualify a binding. */
export function piCatalogIndependenceClass(model: Record<string, unknown>): string | null {
  const metadata = model.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const fields = metadata as Record<string, unknown>;
  if (
    fields.factoryManagedGoalContext !== true ||
    typeof fields.provider !== "string" ||
    typeof fields.modelId !== "string"
  )
    return null;
  if (model.id !== `${fields.provider}/${fields.modelId}`) return null;
  if (fields.provider === "openrouter") {
    const [owner, ...rest] = fields.modelId.split("/");
    if (rest.length === 0 || !rest.join("/")) return null;
    return openRouterOwnerClass(owner);
  }
  return Object.hasOwn(PI_VENDOR_CLASSES, fields.provider)
    ? (PI_VENDOR_CLASSES[fields.provider] ?? null)
    : null;
}
