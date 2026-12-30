import { expect, it } from "vitest";

import { EventTypeInsertSchema } from "@acme/validators";

it.each([
  { name: "" },
  { name: "", eventCategory: "" },
  { name: "", eventCategory: null },
])("shows Required for both empty event type fields with %j", (input) => {
  const result = EventTypeInsertSchema.safeParse(input);

  expect(result.error?.issues).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ path: ["name"], message: "Required" }),
      expect.objectContaining({
        path: ["eventCategory"],
        message: "Required",
      }),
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

  expect(result.error?.issues).toEqual([
    expect.objectContaining({
      path: ["eventCategory"],
      message: "Invalid event category",
    }),
  ]);
});
