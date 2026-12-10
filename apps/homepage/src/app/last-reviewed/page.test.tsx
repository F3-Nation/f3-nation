// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import LastReviewedRoute, { metadata } from "./page";

vi.mock("./_components/last-reviewed-page", () => ({
  LastReviewedPage: () => <p>due rows</p>,
}));

afterEach(() => {
  cleanup();
});

describe("/last-reviewed route", () => {
  it("renders the page inside the main landmark", () => {
    render(<LastReviewedRoute />);
    expect(screen.getByRole("main").textContent).toBe("due rows");
  });

  it("titles the page", () => {
    expect(metadata.title).toBe("Last Reviewed | F3 Nation");
  });
});
