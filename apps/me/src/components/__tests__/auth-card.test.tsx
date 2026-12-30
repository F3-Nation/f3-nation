import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import { AuthCard } from "../auth-card";

it("explains a known sign-in error in plain words", () => {
  render(<AuthCard error="expired_state" />);
  expect(
    screen.getByText("Login session expired. Please try again."),
  ).toBeTruthy();
});
