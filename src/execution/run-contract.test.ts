import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { StationAssignment } from "../contracts.shared";
import { writeFactoryRunContract, readFactoryRunContract } from "./run-contract.server";
import {
  assertRunContractMatchesPlan,
  createFactoryRunContract,
  factoryRunContractDigest,
} from "./run-contract.shared";
import { assertDispatchRunContract } from "../factory-dispatch.server";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function station(overrides: Partial<StationAssignment> = {}): StationAssignment {
  return {
    stationId: "station_implementation",
    role: "implementation",
    sourceRole: "implementation",
    name: "Maker",
    skillId: "implementation",
    authority: "write",
    provider: "codex/gpt-6-astra",
    independenceClass: "openai-codex",
    providerPin: "preferred",
    parallelizable: false,
    reviewsOutput: null,
    ...overrides,
  };
}

function contract() {
  return createFactoryRunContract({
    factoryId: "factory_contract01",
    revision: 1,
    requestId: "approval-1",
    briefDigest: "a".repeat(64),
    goal: "Ship the complete product",
    stations: [station()],
    dependenciesByStation: { station_implementation: [] },
  });
}

describe("Factory run contract", () => {
  test("seals brief, station, provider, authority, and authorship identities", () => {
    const sealed = contract();
    expect(sealed).toMatchObject({
      contractId: expect.stringMatching(/^run_[a-f0-9]{64}$/),
      factoryId: "factory_contract01",
      briefDigest: "a".repeat(64),
      stations: [
        {
          stationId: "station_implementation",
          provider: "codex/gpt-6-astra",
          model: "gpt-6-astra",
          independenceClass: "openai-codex",
          authority: "write",
          requestId: "approval-1:station_implementation",
          authorHost: "codex",
        },
      ],
    });
    expect(factoryRunContractDigest(sealed)).toMatch(/^[a-f0-9]{64}$/);
  });

  test("writes once and refuses a different contract for the same Factory", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "factory-run-contract-"));
    roots.push(root);
    const first = contract();
    await writeFactoryRunContract({ root, contract: first });
    await writeFactoryRunContract({ root, contract: first });
    expect(await readFactoryRunContract(root)).toEqual(first);

    const changed = createFactoryRunContract({
      factoryId: "factory_contract01",
      revision: 2,
      requestId: "approval-2",
      briefDigest: "b".repeat(64),
      goal: "Ship a different product",
      stations: [station()],
    });
    await expect(writeFactoryRunContract({ root, contract: changed })).rejects.toThrow(
      /different sealed run contract/,
    );
    expect(await readFile(path.join(root, "run-contract.v1.json"), "utf8")).toContain(
      first.contractId,
    );
  });

  test("dispatch refuses a contract that does not match its ledger receipt", () => {
    const sealed = contract();
    const receipt = {
      contractId: sealed.contractId,
      digest: factoryRunContractDigest(sealed),
    };
    const plan = {
      revision: 1,
      resolvedAssurance: "single_path" as const,
      stations: [station()],
    };
    expect(() => assertDispatchRunContract(receipt, sealed, plan)).not.toThrow();
    expect(() =>
      assertDispatchRunContract({ ...receipt, digest: "b".repeat(64) }, sealed, plan),
    ).toThrow(/ledger receipt/);
    expect(() => assertDispatchRunContract(receipt, null, plan)).toThrow(/missing/);
    expect(() =>
      assertDispatchRunContract(receipt, sealed, {
        ...plan,
        stations: [station({ provider: "claude/opus" })],
      }),
    ).toThrow(/does not match/);
  });

  test("rejects a plan that changed after sealing", () => {
    const sealed = contract();
    expect(() =>
      assertRunContractMatchesPlan(sealed, {
        revision: 1,
        resolvedAssurance: "single_path",
        stations: [station({ provider: "claude/opus" })],
      }),
    ).toThrow(/does not match/);
  });
});
