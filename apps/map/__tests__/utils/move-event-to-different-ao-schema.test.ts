import { describe, expect, it } from "vitest";

import { MoveEventToDifferentAOSchema } from "@acme/validators/request-schemas";

import { base, expectInvalidAt, expectValid } from "./request-schema-fixtures";

const valid = {
  ...base,
  requestType: "move_event_to_different_ao" as const,
  originalEventId: 20,
  originalAoId: 30,
  newAoId: 31,
};

describe("MoveEventToDifferentAOSchema", () => {
  it("accepts a move-event-to-different-ao request", () =>
    expectValid(MoveEventToDifferentAOSchema, valid));

  it("accepts optional new* targets when positive", () =>
    expectValid(MoveEventToDifferentAOSchema, {
      ...valid,
      newAoId: 31,
      newLocationId: 11,
    }));

  it("rejects a non-positive originalEventId", () =>
    expectInvalidAt(
      MoveEventToDifferentAOSchema,
      { ...valid, originalEventId: 0 },
      "originalEventId",
    ));

  it("rejects a non-positive newLocationId when provided", () =>
    expectInvalidAt(
      MoveEventToDifferentAOSchema,
      { ...valid, newLocationId: 0 },
      "newLocationId",
    ));

  it("keeps the workout's stored location values that break today's rules", () => {
    const stored = {
      locationAddress: "123",
      locationCity: "C",
      locationState: "N",
      locationZip: "1",
      locationCountry: "U",
    };
    expect(
      MoveEventToDifferentAOSchema.parse({ ...valid, ...stored }),
    ).toMatchObject(stored);
  });

  it.each([
    "locationAddress",
    "locationCity",
    "locationState",
    "locationZip",
    "locationCountry",
  ])("treats a blank %s as missing", (field) => {
    const result = MoveEventToDifferentAOSchema.parse({
      ...valid,
      [field]: "",
    });
    expect(result[field as keyof typeof result]).toBeUndefined();
  });

  it("accepts null for every stored location value", () => {
    const stored = {
      locationLat: null,
      locationLng: null,
      locationAddress: null,
      locationAddress2: null,
      locationCity: null,
      locationState: null,
      locationZip: null,
      locationCountry: null,
      locationDescription: null,
    };
    expect(
      MoveEventToDifferentAOSchema.parse({ ...valid, ...stored }),
    ).toMatchObject(stored);
  });

  it("rejects a stored location value of the wrong type", () =>
    expectInvalidAt(
      MoveEventToDifferentAOSchema,
      { ...valid, locationZip: 28202 },
      "locationZip",
    ));
});
