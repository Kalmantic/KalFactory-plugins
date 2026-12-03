import { describe, expect, test, vi } from "vitest";

vi.mock("@openkals/plugin/server", () => ({
  defineRpc: <T>(contract: T): T => contract,
}));
import {
  FactoryStationControlCommandSchema,
  FactoryStationControlResultSchema,
} from "./factory-station-control.shared";

describe("Factory station control wire contract", () => {
  test("accepts exact station generation and activity fences", () => {
    expect(
      FactoryStationControlCommandSchema.parse({
        id: "station_pause_1",
        kind: "pause",
        stationId: "station_implementation",
        expectedGeneration: 2,
        expectedActivityRevision: 14,
      }),
    ).toMatchObject({ kind: "pause", expectedGeneration: 2, expectedActivityRevision: 14 });
  });

  test("rejects stale untyped extras and empty guidance", () => {
    expect(() =>
      FactoryStationControlCommandSchema.parse({
        id: "station_steer_1",
        kind: "steer",
        stationId: "station_implementation",
        expectedGeneration: 2,
        expectedActivityRevision: 14,
        text: " ",
      }),
    ).toThrow();
    expect(() =>
      FactoryStationControlCommandSchema.parse({
        id: "station_pause_2",
        kind: "pause",
        stationId: "station_implementation",
        expectedGeneration: 2,
        expectedActivityRevision: 14,
        provider: "claude/opus",
      }),
    ).toThrow();
  });

  test("returns only discovered provider/model choices", () => {
    expect(
      FactoryStationControlResultSchema.parse({
        ok: false,
        code: "provider_catalog_unavailable",
        message: "Provider discovery is not ready.",
        snapshot: null,
        controls: [],
        providerOptions: ["claude/opus", "codex/gpt-5.4"],
      }).providerOptions,
    ).toEqual(["claude/opus", "codex/gpt-5.4"]);
  });
});
