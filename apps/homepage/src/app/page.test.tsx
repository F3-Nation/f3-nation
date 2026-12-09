// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import HomePage from "./page";

vi.mock("next/image", () => ({
  default: (props: { alt: string }) => (
    <span role="img" aria-label={props.alt} />
  ),
}));

afterEach(() => {
  cleanup();
});

describe("HomePage", () => {
  it("has a card linking to the last-reviewed page", () => {
    render(<HomePage />);
    const card = screen.getByRole("link", { name: /Last Reviewed/ });
    expect(card.getAttribute("href")).toBe(
      "https://apps.f3nation.com/last-reviewed/",
    );
  });
});
