import { render, screen } from "@testing-library/react";
import { FormProvider, useForm } from "react-hook-form";
import { expect, it, vi } from "vitest";

import { LocationDetailsForm } from "~/app/_components/forms/form-inputs/location-details-form";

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

function Harness() {
  return (
    <FormProvider {...useForm()}>
      <LocationDetailsForm />
    </FormProvider>
  );
}

it("lists the United States first", () => {
  render(<Harness />);

  expect(screen.getAllByRole("listitem")[0]?.textContent).toBe("United States");
});
