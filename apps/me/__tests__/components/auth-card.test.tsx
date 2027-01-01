import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AuthCard } from "@/components/auth-card";

vi.mock("next/image", () => ({
  default: (props: { alt: string }) => <span>{props.alt}</span>,
}));
afterEach(cleanup);

it("tells someone whose account was merged away which email to use", () => {
  render(<AuthCard error="user_not_found" />);
  expect(
    screen.getByText(
      /If your accounts were merged, sign in with the email you kept/,
    ),
  ).toBeDefined();
  expect(
    screen.getByRole("link", { name: "Sign in with F3 Nation" }),
  ).toBeDefined();
});
