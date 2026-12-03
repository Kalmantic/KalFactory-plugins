import type { FactoryModelEffort } from "./contracts.shared";

export const MODEL_EFFORT_CHOICES: ReadonlyArray<{
  value: FactoryModelEffort;
  label: string;
}> = [
  { value: "default", label: "Provider default" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "Extra high" },
];

export const MODEL_EFFORT_DESCRIPTION =
  "Sets the reasoning level when a model supports it. Other models keep their provider default.";
