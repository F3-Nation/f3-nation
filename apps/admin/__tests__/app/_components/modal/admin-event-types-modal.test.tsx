import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("~/orpc/client", () => ({ client: {} }));
vi.mock("~/orpc/react", () => ({
  invalidateQueries: vi.fn(),
  ORPCError: class extends Error {},
  orpc: {
    eventType: {
      byId: { queryOptions: vi.fn() },
      crupdate: { mutationOptions: vi.fn() },
    },
  },
  useMutation: () => ({ mutateAsync: vi.fn() }),
  useQuery: () => ({ data: undefined }),
}));
vi.mock("~/utils/hooks/use-fetch-all-pages", () => ({
  useFetchAllPages: () => ({ data: [] }),
}));
vi.mock("@acme/shared/app/constants", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  EVENT_CATEGORY_LABEL_MAP: { second_f: "Label B", first_f: "Label A" },
}));
vi.mock("@acme/ui/select", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ControlledSelect: (props: {
    label: string;
    options: { label: string; value: string }[];
  }) => (
    <ul aria-label={props.label}>
      {props.options.map((option) => (
        <li key={option.value}>{`${option.value}: ${option.label}`}</li>
      ))}
    </ul>
  ),
}));

import { EventTypeInsertSchema } from "@acme/validators";

import AdminEventTypesModal from "~/app/_components/modal/admin-event-types-modal";

it("offers the categories of the shared label map, in its order", () => {
  render(<AdminEventTypesModal data={{ id: null }} />);

  const options = screen.getByRole("list", { name: "Event Category" });
  expect([...options.children].map((option) => option.textContent)).toEqual([
    "second_f: Label B",
    "first_f: Label A",
  ]);
});

it("keeps the F categories in order in the shared label map", async () => {
  const { EVENT_CATEGORY_LABEL_MAP } = await vi.importActual<{
    EVENT_CATEGORY_LABEL_MAP: Record<string, string>;
  }>("@acme/shared/app/constants");

  expect(Object.entries(EVENT_CATEGORY_LABEL_MAP)).toEqual([
    ["first_f", "1st F"],
    ["second_f", "2nd F"],
    ["third_f", "3rd F"],
  ]);
});

const issueMessages = (input: object) =>
  EventTypeInsertSchema.safeParse(input).error?.issues.map((issue) => [
    issue.path.join("."),
    issue.message,
  ]);

it("shows Required for both an empty name and an unset category", () => {
  const required = [
    ["name", "Required"],
    ["eventCategory", "Required"],
  ];
  expect(issueMessages({ name: "" })).toEqual(required);
  expect(issueMessages({ name: "", eventCategory: null })).toEqual(required);
});

it.each(["first_f", "second_f", "third_f"])(
  "accepts the %s category",
  (eventCategory) => {
    expect(
      EventTypeInsertSchema.parse({ name: "Bootcamp", eventCategory }),
    ).toEqual({ name: "Bootcamp", eventCategory });
  },
);

it("lists the accepted categories when the category is unknown", () => {
  expect(
    issueMessages({ name: "Bootcamp", eventCategory: "fourth_f" }),
  ).toEqual([
    [
      "eventCategory",
      'Invalid option: expected one of "first_f"|"second_f"|"third_f"',
    ],
  ]);
});
