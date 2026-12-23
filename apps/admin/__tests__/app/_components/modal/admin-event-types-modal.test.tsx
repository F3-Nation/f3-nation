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

import AdminEventTypesModal from "~/app/_components/modal/admin-event-types-modal";

it("offers the categories of the shared label map, in its order", () => {
  render(<AdminEventTypesModal data={{ id: null }} />);

  const options = screen.getByRole("list", { name: "Event Category" });
  expect([...options.children].map((option) => option.textContent)).toEqual([
    "second_f: Label B",
    "first_f: Label A",
  ]);
});
