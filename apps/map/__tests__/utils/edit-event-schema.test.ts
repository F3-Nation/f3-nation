import { describe, expect, it } from "vitest";

import {
  AOFields,
  EditEventSchema,
  EventFields,
  LocationFields,
} from "@acme/validators/request-schemas";

import { base, expectInvalidAt, expectValid } from "./request-schema-fixtures";

const valid = {
  ...base,
  requestType: "edit_event" as const,
  originalEventId: 20,
  currentValues: { eventName: "Old name" },
};

describe("EditEventSchema", () => {
  it("accepts an edit-event request with partial fields", () =>
    expectValid(EditEventSchema, valid));

  it("rejects a non-positive originalEventId", () =>
    expectInvalidAt(
      EditEventSchema,
      { ...valid, originalEventId: 0 },
      "originalEventId",
    ));

  it("rejects an event name shorter than 3 characters when provided", () =>
    expectInvalidAt(
      EditEventSchema,
      { ...valid, eventName: "AB" },
      "eventName",
    ));

  it("keeps prior values that break today's rules", () => {
    const currentValues = {
      eventName: "AB",
      eventStartTime: "530",
      eventEndTime: "6:15",
      eventDescription: null,
      eventTypeIds: [],
    };
    const result = EditEventSchema.parse({ ...valid, currentValues });
    expect(result.currentValues).toEqual(currentValues);
  });

  it("accepts null for every prior field", () => {
    const currentValues = Object.fromEntries(
      Object.keys(EventFields.shape).map((key) => [key, null]),
    );
    const result = EditEventSchema.parse({ ...valid, currentValues });
    expect(result.currentValues).toEqual(currentValues);
  });

  it("rejects a prior value of the wrong type", () =>
    expectInvalidAt(
      EditEventSchema,
      { ...valid, currentValues: { eventName: 42 } },
      "currentValues",
    ));

  it("keeps AO and location values that break today's rules", () => {
    const stored = {
      aoName: "A",
      aoLogo: "logo.png",
      aoWebsite: "f3nation.com",
      locationAddress: "123",
      locationCity: "C",
      locationState: "N",
      locationZip: "1",
      locationCountry: "U",
    };
    expect(EditEventSchema.parse({ ...valid, ...stored })).toMatchObject(
      stored,
    );
  });

  it("accepts null for every AO and location value", () => {
    const stored = Object.fromEntries(
      Object.keys({ ...AOFields.shape, ...LocationFields.shape }).map((key) => [
        key,
        null,
      ]),
    );
    expect(EditEventSchema.parse({ ...valid, ...stored })).toMatchObject(
      stored,
    );
  });

  it.each([
    "aoName",
    "aoLogo",
    "aoWebsite",
    "locationAddress",
    "locationCity",
    "locationState",
    "locationZip",
    "locationCountry",
  ])("treats a blank %s as missing", (field) => {
    const result = EditEventSchema.parse({ ...valid, [field]: "" });
    expect(result[field as keyof typeof result]).toBeUndefined();
  });

  it("rejects an AO or location value of the wrong type", () =>
    expectInvalidAt(
      EditEventSchema,
      { ...valid, locationZip: 28202 },
      "locationZip",
    ));
});
