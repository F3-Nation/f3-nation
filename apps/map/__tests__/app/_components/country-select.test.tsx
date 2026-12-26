import { render, screen } from "@testing-library/react";
import { useForm } from "react-hook-form";
import { expect, it, vi } from "vitest";

import type * as Constants from "@acme/shared/app/constants";

// The real list is already alphabetical, so reverse it: only the component's
// own sort can put it back in order.
vi.mock("@acme/shared/app/constants", async (importOriginal) => {
  const actual = await importOriginal<typeof Constants>();
  return { ...actual, COUNTRIES: [...actual.COUNTRIES].reverse() };
});

vi.mock("@acme/ui/select", () => ({
  Select: (props: { children: React.ReactNode }) => <>{props.children}</>,
  SelectContent: (props: { children: React.ReactNode }) => (
    <ul>{props.children}</ul>
  ),
  SelectItem: (props: { children: React.ReactNode }) => (
    <li>{props.children}</li>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
}));

import { CountrySelect } from "@acme/ui/country-select";

function Harness({ usFirst }: { usFirst?: boolean }) {
  const { control } = useForm({ defaultValues: { country: "" } });
  return <CountrySelect control={control} name="country" usFirst={usFirst} />;
}

const countries = () =>
  screen.getAllByRole("listitem").map((item) => item.textContent);
const byName = (names: string[]) =>
  [...names].sort((a, b) => a.localeCompare(b));

it("lists countries alphabetically by default", () => {
  render(<Harness />);

  expect(countries()).toEqual(byName(countries()));
  expect(countries()[0]).not.toBe("United States");
});

it("puts the US first and keeps the rest alphabetical with usFirst", () => {
  const { rerender } = render(<Harness />);
  rerender(<Harness usFirst />);

  const [first, ...rest] = countries();
  expect(first).toBe("United States");
  expect(rest).toEqual(byName(rest));
});
