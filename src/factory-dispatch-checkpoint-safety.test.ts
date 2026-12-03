import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import {
  ENGINE_CHECKPOINT_FILE,
  MANAGED_PI_CHECKPOINT_MARKER,
} from "./engine/native-checkpoint-io.server";
import type { AgentHost } from "./execution/agent-host.shared";
import { startDispatch } from "./factory-dispatch.server";
import type { FactoryService } from "./factory-service.server";
import type { LoadedPack } from "./packs/pack-io.server";
import { factoryRoot } from "./recovery/git-common-dir.server";

test.each(["absent", "invalid", "unsupported", "missing_managed"] as const)(
  "checkpoint %s is handled before any worker is created",
  async (scenario) => {
    const common = await mkdtemp(path.join(tmpdir(), "factory-checkpoint-boundary-"));
    const id = "factory_checkpoint";
    const root = factoryRoot(common, id);
    try {
      await mkdir(root, { recursive: true });
      if (scenario === "invalid")
        await writeFile(path.join(root, ENGINE_CHECKPOINT_FILE), "{broken");
      if (scenario === "unsupported")
        await writeFile(
          path.join(root, ENGINE_CHECKPOINT_FILE),
          JSON.stringify({ schemaVersion: 9 }),
        );
      if (scenario === "missing_managed")
        await writeFile(path.join(root, MANAGED_PI_CHECKPOINT_MARKER), "factory-managed-pi-v1\n");
      const updateStatus = vi.fn(async () => undefined);
      const service = {
        ledger: async () => ({ status: "running", gitCommonDir: common, plan: null }),
        updateStatus,
      } as unknown as FactoryService;
      const create = vi.fn(async () => {
        throw new Error("Unexpected worker");
      });
      const host = { create } as unknown as AgentHost;
      const pack = {
        pack: { completion: { primaryOutcome: "working_application" } },
      } as unknown as LoadedPack;
      const result = await startDispatch({
        service,
        factoryId: id,
        cwd: common,
        host,
        pack,
        restore: true,
      });
      expect(create).not.toHaveBeenCalled();
      if (scenario === "absent") {
        expect(result).toMatchObject({ overlay: { error: "No accepted plan to dispatch" } });
        expect(updateStatus).not.toHaveBeenCalled();
      } else {
        expect(result).toMatchObject({
          overlay: { error: expect.stringContaining("checkpoint cannot be safely read") },
        });
        expect(updateStatus).toHaveBeenCalledWith(id, "needs_attention", "checkpoint_unreadable");
      }
    } finally {
      await rm(common, { recursive: true, force: true });
    }
  },
);
