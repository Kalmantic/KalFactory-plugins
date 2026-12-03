import { parse as parseYaml } from "yaml";
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { pluginSrcRoot } from "../plugin-root.server";
import {
  bindingIndependenceClass,
  transportBindingClass,
} from "./provider-binding-identity.shared";

const ProviderCapabilitySchema = z
  .object({
    id: z.string().min(1),
    independenceClass: z.string().min(1),
    structuredOutput: z.enum(["native", "strict-json"]),
    supportsActiveSteer: z.boolean(),
  })
  .strict();

const ProviderCapabilityFileSchema = z
  .object({
    providers: z.array(ProviderCapabilitySchema).min(1),
  })
  .strict();

export type ProviderCapability = z.infer<typeof ProviderCapabilitySchema>;

export function loadProviderCapabilities(filePath = defaultCapabilityPath()): ProviderCapability[] {
  const parsed = ProviderCapabilityFileSchema.parse(parseYaml(readFileSync(filePath, "utf8")));
  return parsed.providers;
}

export function resolveProviderClasses(capabilities: ProviderCapability[]): Record<string, string> {
  const classes: Record<string, string> = {};
  for (const capability of capabilities) {
    if (capability.id === "pi" || capability.id === "factory-goose") continue;
    classes[capability.id] = capability.independenceClass;
  }
  return classes;
}

/**
 * The classes a run's saved progress is read with: the run's own, over every provider this
 * plugin supports. A run's classes are fixed at launch, but a station switch may later move a
 * station to a provider the plugin added since; reading that progress with the launch classes
 * alone calls it a mismatch and strands the run.
 */
export function runProviderClasses(
  launchClasses: Readonly<Record<string, string>>,
  bindings: Iterable<string> = [],
): Record<string, string> {
  const classes: Record<string, string> = {
    ...resolveProviderClasses(loadProviderCapabilities()),
  };
  // Pi and Goose bindings carry their class per binding: a station moved to one the run did not
  // launch with is read with its vendor's class.
  for (const binding of bindings) {
    const transportClass = transportBindingClass(binding);
    if (transportClass) classes[binding] = transportClass;
  }
  return { ...classes, ...launchClasses };
}

/** Every binding a checkpoint's stations use, for {@link runProviderClasses}. */
export function checkpointBindings(
  tasks: readonly { provider?: string; resolvedBinding?: { provider: string } }[],
): string[] {
  return tasks.flatMap((task) => [
    ...(task.provider ? [task.provider] : []),
    ...(task.resolvedBinding ? [task.resolvedBinding.provider] : []),
  ]);
}

export function withBindingCapabilities(
  capabilities: ProviderCapability[],
  classes: Readonly<Record<string, string>> = {},
): ProviderCapability[] {
  const base = capabilities.filter(
    (entry) => !entry.id.startsWith("pi/") && !entry.id.startsWith("factory-goose/"),
  );
  for (const binding of Object.keys(classes)) {
    const provider = binding.startsWith("pi/")
      ? "pi"
      : binding.startsWith("factory-goose/")
        ? "factory-goose"
        : null;
    if (!provider) continue;
    const template = base.find((entry) => entry.id === provider);
    if (!template) continue;
    const independenceClass = bindingIndependenceClass(binding, classes);
    if (independenceClass) base.push({ ...template, id: binding, independenceClass });
  }
  return base;
}

function defaultCapabilityPath(): string {
  return path.join(pluginSrcRoot(), "harness", "provider-capabilities.yaml");
}
