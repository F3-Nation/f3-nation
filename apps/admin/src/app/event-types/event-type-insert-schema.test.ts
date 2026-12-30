import { expect, it } from "vitest";

import { EventTypeInsertSchema } from "@acme/validators";

it("shows Required for both empty event type fields", () => {
  const result = EventTypeInsertSchema.safeParse({ name: "" });

  expect(result.error?.issues).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ path: ["name"], message: "Required" }),
      expect.objectContaining({ path: ["eventCategory"], message: "Required" }),
    ]),
  );
});

it.each(["first_f", "second_f", "third_f"])(
  "accepts the event category %s",
  (eventCategory) => {
    const input = { name: "Group run", eventCategory };

    expect(EventTypeInsertSchema.parse(input)).toMatchObject(input);
  },
);

it("rejects a category outside the list", () => {
  const result = EventTypeInsertSchema.safeParse({
    name: "Group run",
    eventCategory: "other",
  });

  expect(result.success).toBe(false);
});
