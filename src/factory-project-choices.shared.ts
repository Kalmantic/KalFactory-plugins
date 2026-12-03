export interface FactoryProjectWorkspace {
  projectRootPath?: string;
  workspaceDirectory?: string;
  directory?: string | null;
  workspaceKind?: string;
  kind?: string;
  status?: string;
  archivingAt?: string | null;
}

const INTERNAL_FACTORY_WORKTREES = [
  "/.git/openkals-worktrees/",
  "/.openfactory/worktrees/",
] as const;

export function factoryProjectDirectories(entries: readonly FactoryProjectWorkspace[]): string[] {
  const directories = entries.flatMap((entry) => {
    if (
      entry.status === "archived" ||
      entry.archivingAt ||
      entry.workspaceKind === "worktree" ||
      entry.kind === "worktree"
    ) {
      return [];
    }
    const directory =
      entry.projectRootPath?.trim() ||
      entry.directory?.trim() ||
      entry.workspaceDirectory?.trim() ||
      "";
    if (
      !directory ||
      INTERNAL_FACTORY_WORKTREES.some((segment) => normalizedPath(directory).includes(segment))
    ) {
      return [];
    }
    return [directory];
  });
  return [...new Set(directories)].sort((left, right) => left.localeCompare(right));
}

function normalizedPath(value: string): string {
  return value.replaceAll("\\", "/");
}
