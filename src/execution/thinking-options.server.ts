import type { openKalsApi } from "@openkals/client";
import type { CatalogThinkingModel } from "../harness/thinking-option.shared";

export async function resolveProviderThinkingCatalog(
  api: openKalsApi,
  provider: string,
  cwd: string,
): Promise<CatalogThinkingModel[]> {
  if (!api.providers.listModels) {
    return [];
  }
  try {
    const listed = await api.providers.listModels(provider, { cwd });
    return (listed.models ?? []).map((model) => ({
      id: model.id,
      aliases: model.aliases,
      isDefault: model.isDefault,
      thinkingOptions: model.thinkingOptions,
    }));
  } catch {
    return [];
  }
}
