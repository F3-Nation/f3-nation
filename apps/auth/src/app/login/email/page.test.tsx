// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import EmailLoginPage from "./page";

vi.mock("~/env", () => ({ env: { AUTH_USE_BETTER_AUTH: true } }));
vi.mock("./email-login-form", () => ({
  default: ({ useBetterAuth }: { useBetterAuth: boolean }) => (
    <div>better auth: {String(useBetterAuth)}</div>
  ),
}));

it("passes the Better Auth flag to the login form", () => {
  render(<EmailLoginPage />);
  expect(screen.getByText("better auth: true")).toBeTruthy();
});
