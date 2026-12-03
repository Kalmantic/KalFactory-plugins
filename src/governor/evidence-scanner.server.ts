import { access, readdir } from "node:fs/promises";
import path from "node:path";
import type { ProjectEvidenceScanner } from "../ports.shared";
import { resolveGitCommonDir } from "../recovery/git-common-dir.server";
import { listFactoryIds, loadFactory } from "../recovery/local-fs.server";

export function createProjectEvidenceScanner(): ProjectEvidenceScanner {
  return {
    async scan(input) {
      const names = await readdir(input.cwd);
      const files = names.filter((name) => name !== ".git");
      return { files };
    },
  };
}

export async function projectHasGit(cwd: string): Promise<boolean> {
  try {
    await access(path.join(cwd, ".git"));
    return true;
  } catch {
    return false;
  }
}

export interface ProjectEvidence {
  files: string[];
  git: boolean;
  damaged: boolean;
  blockWrites: boolean;
  proposedGoal: string | null;
}

export async function inspectProject(
  cwd: string,
  options: { inspectSharedFactoryHistory?: boolean } = {},
): Promise<ProjectEvidence> {
  const files = (await createProjectEvidenceScanner().scan({ cwd })).files;
  const git = await projectHasGit(cwd);
  if (!git) {
    return {
      files,
      git: false,
      damaged: false,
      blockWrites: false,
      proposedGoal: null,
    };
  }
  if (options.inspectSharedFactoryHistory === false) {
    return { files, git: true, damaged: false, blockWrites: false, proposedGoal: null };
  }
  const gitCommonDir = await resolveGitCommonDir(cwd);
  const ids = await listFactoryIds(gitCommonDir);
  for (const id of ids) {
    const loaded = await loadFactory(gitCommonDir, id);
    if (
      loaded.health === "corrupt" ||
      loaded.health === "incomplete" ||
      loaded.health === "unsupported_version"
    ) {
      return {
        files,
        git: true,
        damaged: true,
        blockWrites: true,
        proposedGoal:
          "Factory configuration is damaged. Confirm recovery before any product writes. Do not resume unprovable history.",
      };
    }
  }
  return { files, git: true, damaged: false, blockWrites: false, proposedGoal: null };
}
