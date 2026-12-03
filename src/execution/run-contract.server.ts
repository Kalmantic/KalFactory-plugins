import { randomUUID } from "node:crypto";
import { lstat, link, open, readFile, unlink } from "node:fs/promises";
import path from "node:path";
import {
  FactoryRunContractSchema,
  factoryRunContractDigest,
  type FactoryRunContract,
} from "./run-contract.shared";

export const RUN_CONTRACT_FILE = "run-contract.v1.json";
const MAX_RUN_CONTRACT_BYTES = 1024 * 1024;

export async function writeFactoryRunContract(input: {
  root: string;
  contract: FactoryRunContract;
}): Promise<FactoryRunContract> {
  const contract = FactoryRunContractSchema.parse(input.contract);
  const target = path.join(input.root, RUN_CONTRACT_FILE);
  const bytes = Buffer.from(`${JSON.stringify(contract, null, 2)}\n`, "utf8");
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(temporary, target);
    } catch (error) {
      if (!isAlreadyExists(error)) throw error;
      const existing = await readFactoryRunContract(input.root);
      if (
        existing &&
        factoryRunContractDigest(existing) === factoryRunContractDigest(contract) &&
        existing.contractId === contract.contractId
      ) {
        return existing;
      }
      throw new Error("This Factory already has a different sealed run contract.");
    }
    return contract;
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

export async function readFactoryRunContract(root: string): Promise<FactoryRunContract | null> {
  try {
    const target = path.join(root, RUN_CONTRACT_FILE);
    const info = await lstat(target);
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_RUN_CONTRACT_BYTES) {
      throw new Error("The sealed Factory run contract is not a safe regular file.");
    }
    return FactoryRunContractSchema.parse(JSON.parse(await readFile(target, "utf8")));
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

function isAlreadyExists(error: unknown): boolean {
  return hasCode(error, "EEXIST");
}

function isMissing(error: unknown): boolean {
  return hasCode(error, "ENOENT");
}

function hasCode(error: unknown, code: string): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === code);
}
