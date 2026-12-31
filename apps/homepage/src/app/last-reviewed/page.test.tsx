// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import LastReviewedRoute, { metadata } from "./page";

vi.mock("next/font/google", () => ({
  Montserrat: () => ({ className: "montserrat" }),
}));
vi.mock("./_components/last-reviewed-page", () => ({
  LastReviewedPage: () => <p>due rows</p>,
}));

afterEach(() => {
  cleanup();
});

describe("/last-reviewed route", () => {
  it("renders the page inside the main landmark", () => {
    render(<LastReviewedRoute />);
    expect(screen.queryByRole("link", { name: /Review guide/ })).toBeNull();
    expect(screen.getByRole("main").textContent).toBe("due rows");
  });

  it("titles the page", () => {
    expect(metadata.title).toBe("Annual Map Review | F3 Nation");
  });
});
