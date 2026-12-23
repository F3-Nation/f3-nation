import { render, screen } from "@testing-library/react";
import { useForm } from "react-hook-form";
import { expect, it, vi } from "vitest";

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
