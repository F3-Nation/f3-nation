// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { appVersion } from "@/lib/app-version";
import HomePage from "./page";

vi.mock("next/image", () => ({
  default: (props: { alt: string }) => (
    <span role="img" aria-label={props.alt} />
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("HomePage", () => {
  it("has a card linking to the last-reviewed page", () => {
    render(<HomePage />);
    const card = screen.getByRole("link", { name: /Last Reviewed/ });
    expect(card.getAttribute("href")).toBe(
      "https://apps.f3nation.com/last-reviewed/",
    );
  });

  it("links to the last-reviewed page on its own origin in local dev", async () => {
    vi.stubEnv("NEXT_PUBLIC_LOCAL_DEV", "true");
    vi.resetModules();
    const { default: LocalHomePage } = await import("./page");
    render(<LocalHomePage />);
    const card = screen.getByRole("link", { name: /Last Reviewed/ });
    expect(card.getAttribute("href")).toBe("/last-reviewed/");
  });

  it("passes its development check for duplicate card keys", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.resetModules();
    await expect(import("./page")).resolves.toHaveProperty("default");
  });

  it("displays the release version in an inconspicuous footer", () => {
    render(<HomePage />);
    expect(screen.getByRole("contentinfo").textContent).toBe(`v${appVersion}`);
  });
});
