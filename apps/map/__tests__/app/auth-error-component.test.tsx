import type { ComponentProps } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ErrorComponent from "~/app/auth/error/error-component";

const searchParamsMock = vi.hoisted((): { error: string | null } => ({
  error: null,
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => ({
    get: (key: string) => (key === "error" ? searchParamsMock.error : null),
  }),
}));

// Marks anchors rendered through next/link, which a raw <a> would lack.
vi.mock("next/link", () => ({
  default: ({ children, ...props }: ComponentProps<"a">) => (
    <a data-next-link {...props}>
      {children}
    </a>
  ),
}));

vi.mock("~/app/_components/version-info", () => ({
  VersionInfo: () => null,
}));

describe("auth error screen sign-in recovery link", () => {
  beforeEach(() => {
    searchParamsMock.error = null;
  });

  it.each(["Verification", "AccessDenied"])(
    "points the %s Sign in action at the real sign-in route",
    (error) => {
      searchParamsMock.error = error;
      render(<ErrorComponent />);

      expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
        "href",
        "/auth/sign-in",
      );
    },
  );

  it.each([
    ["default", "Back to the map", "/"],
    ["AccessDenied", "Sign in", "/auth/sign-in"],
    ["Verification", "Sign in", "/auth/sign-in"],
  ])("navigates client-side from the %s %s link", (error, name, href) => {
    searchParamsMock.error = error;
    render(<ErrorComponent />);

    const link = screen.getByRole("link", { name });
    expect(link).toHaveAttribute("href", href);
    expect(link).toHaveAttribute("data-next-link");
  });
});
