import { execFile } from "node:child_process";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  relativeStartAttachmentPath,
  type FactoryStartAttachment,
} from "./factory-start-attachments.shared";

const execFileAsync = promisify(execFile);

const AUTHOR_ENV = {
  GIT_AUTHOR_NAME: "openkals-factory",
  GIT_AUTHOR_EMAIL: "factory@openkals.local",
  GIT_AUTHOR_DATE: "1970-01-01T00:00:00Z",
  GIT_COMMITTER_NAME: "openkals-factory",
  GIT_COMMITTER_EMAIL: "factory@openkals.local",
  GIT_COMMITTER_DATE: "1970-01-01T00:00:00Z",
};

export async function materializeStartAttachments(
  cwd: string,
  attachments: readonly FactoryStartAttachment[],
): Promise<string[]> {
  const written: string[] = [];
  const root = path.resolve(cwd);
  for (const attachment of attachments) {
    if (!attachment.body && !attachment.sourcePath) {
      continue;
    }
    const relative = relativeStartAttachmentPath(attachment.fileName);
    const dest = path.resolve(root, relative);
    if (!dest.startsWith(`${root}${path.sep}`) && dest !== root) {
      continue;
    }
    await mkdir(path.dirname(dest), { recursive: true });
    if (attachment.body !== undefined) {
      await writeFile(dest, attachment.body);
    } else if (attachment.sourcePath) {
      const source = path.isAbsolute(attachment.sourcePath)
        ? attachment.sourcePath
        : path.resolve(root, attachment.sourcePath);
      await copyFile(source, dest);
    }
    written.push(relative);
  }
  if (written.length === 0) {
    return [];
  }
  await execFileAsync("git", ["add", "--", ...written], { cwd: root });
  await execFileAsync(
    "git",
    [
      "-c",
      "user.email=factory@openkals.local",
      "-c",
      "user.name=openkals-factory",
      "commit",
      "-m",
      "factory attached specs",
    ],
    { cwd: root, env: { ...process.env, ...AUTHOR_ENV } },
  );
  return written;
}
