import type { FactoryTemplateV1, FactoryTemplateValidation } from "./template.shared";
import { loadHostProviderCatalog } from "./providers.server";
import { validateFactoryTemplate } from "./validate.shared";

export async function validateFactoryTemplateForHost(input: {
  template: FactoryTemplateV1;
  openkals?: unknown;
  clientAvailableProviders?: readonly string[];
  supportedProviderIds?: readonly string[];
  providerCatalogTimeoutMs?: number;
}): Promise<FactoryTemplateValidation> {
  if (!input.openkals) {
    return validateFactoryTemplate(input.template, {
      availableProviders: input.clientAvailableProviders,
    });
  }

  const catalog = await loadHostProviderCatalog(input.openkals, {
    supportedProviderIds: input.supportedProviderIds,
    timeoutMs: input.providerCatalogTimeoutMs,
  });
  const validation = validateFactoryTemplate(input.template, {
    availableProviders: catalog.bindings.length > 0 ? catalog.bindings : undefined,
  });
  if (!catalog.complete) {
    validation.issues.push({
      severity: "warning",
      code: "provider_catalog_incomplete",
      message:
        catalog.message ??
        "The server could not verify every model yet; model availability will be checked again when the Factory starts.",
    });
  }
  return validation;
}
