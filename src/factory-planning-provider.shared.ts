export function bindingForProvider(
  providerId: string | null | undefined,
  eligible: readonly string[],
): string | undefined {
  if (!providerId) return undefined;
  return eligible.find((binding) => binding === providerId || binding.startsWith(`${providerId}/`));
}

export async function readFactoryPlanningProvider(host: {
  readLaunchProviderDefault?(
    context: "factory_planning" | "factory_station",
  ): Promise<string | null>;
}): Promise<string | undefined> {
  const providerId = await host.readLaunchProviderDefault?.("factory_planning");
  return providerId || undefined;
}
