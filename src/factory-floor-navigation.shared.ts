import { z } from "zod";
import { FactoryIdSchema } from "./ids.shared";

const ExactFactoryPanelContextSchema = z
  .object({
    factoryId: FactoryIdSchema,
    cwd: z.string().trim().min(1),
  })
  .strict();

function directoryIdentity(value: string): string {
  return value.trim().replace(/\\/g, "/").replace(/\/+$/, "") || "/";
}

/** Navigation selects existing evidence; it never grants workspace adoption authority. */
export function resolveFactoryFloorNavigation(
  context: unknown,
  workspaceDirectory: string,
):
  | { kind: "default" }
  | { kind: "exact"; factoryId: string }
  | { kind: "invalid"; message: string } {
  if (context === undefined) return { kind: "default" };
  const parsed = ExactFactoryPanelContextSchema.safeParse(context);
  if (!parsed.success) {
    return {
      kind: "invalid",
      message: "This squad link is invalid. Open the squad again from its project.",
    };
  }
  if (directoryIdentity(parsed.data.cwd) !== directoryIdentity(workspaceDirectory)) {
    return {
      kind: "invalid",
      message: "This squad belongs to a different workspace. Open it from its project.",
    };
  }
  return { kind: "exact", factoryId: parsed.data.factoryId };
}
