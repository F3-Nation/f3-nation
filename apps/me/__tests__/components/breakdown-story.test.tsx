import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { BreakdownStory } from "@/components/breakdown/breakdown-story";
import { breakdownFixture } from "../lib/breakdown/fixture";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));

afterEach(cleanup);

const heading = () => screen.getByRole("heading", { level: 2 }).textContent;
const step = () =>
  Number(screen.getByRole("progressbar").getAttribute("aria-valuenow"));
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

/** Press Next until the last scene. */
function toTheEnd() {
  while (screen.queryByRole("button", { name: "Next" })) press("Next");
}

describe("BreakdownStory", () => {
  it("opens on the post count, with last year for comparison", () => {
    render(<BreakdownStory breakdown={breakdownFixture()} />);

    expect(
      screen.getByRole("region", { name: "2025 Beatdown Breakdown" }),
    ).toBeDefined();
    expect(heading()).toBe("You posted");
    expect(screen.getByText("96")).toBeDefined();
    expect(screen.getByText(/94 mornings/).textContent).toContain(
      "16 more than 2024.",
    );
    expect(step()).toBe(1);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuemax")).toBe(
      "9",
    );
  });

  it("says so when the year is not over", () => {
    render(
      <BreakdownStory breakdown={breakdownFixture({ complete: false })} />,
    );
    expect(screen.getByText("Your 2025, so far")).toBeDefined();
  });

  it("walks every scene in order with Next, and back again", () => {
    render(<BreakdownStory breakdown={breakdownFixture()} />);
    const seen = [heading()];
    while (screen.queryByRole("button", { name: "Next" })) {
      press("Next");
      seen.push(heading());
    }
    expect(seen).toEqual([
      "You posted",
      "July was your month",
      "Wednesdays are yours",
      "Your longest run",
      "7 AOs in 2 regions",
      "Where you post most",
      "You posted with 143 men",
      "You led",
      "Sandbag",
    ]);

    press("Back");
    expect(heading()).toBe("You led");
    expect(step()).toBe(8);
  });

  it("moves with the arrow keys and stops at either end", () => {
    render(<BreakdownStory breakdown={breakdownFixture()} />);

    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(step()).toBe(1);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(heading()).toBe("July was your month");
    fireEvent.keyDown(window, { key: "ArrowRight", metaKey: true });
    fireEvent.keyDown(window, { key: "Enter" });
    expect(step()).toBe(2);
    for (let i = 0; i < 20; i++) {
      fireEvent.keyDown(window, { key: "ArrowRight" });
    }
    expect(step()).toBe(9);
  });

  it("moves on with a tap on the card, but not on one of its buttons", () => {
    render(<BreakdownStory breakdown={breakdownFixture()} />);

    fireEvent.click(screen.getByText("96"));
    expect(step()).toBe(2);
    press("Back");
    expect(step()).toBe(1);
  });

  it("reads the charts out as lists", () => {
    render(<BreakdownStory breakdown={breakdownFixture()} />);
    press("Next");
    expect(screen.getByText("July: 12")).toBeDefined();
    expect(screen.getByText("12 posts in July.")).toBeDefined();
    press("Next");
    expect(screen.getByText("Wednesday: 30")).toBeDefined();
    expect(screen.getByText("Sunday: 0")).toBeDefined();
  });

  it("lists the top five places and counts the rest", () => {
    render(<BreakdownStory breakdown={breakdownFixture()} />);
    for (let i = 0; i < 4; i++) press("Next");

    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    expect(screen.getByText("The Depot")).toBeDefined();
    expect(screen.getByText("An AO")).toBeDefined();
    expect(screen.queryByText("Foundry")).toBeNull();
    expect(screen.getByText("and 2 more")).toBeDefined();
  });

  it("names the home AO and its share of the year", () => {
    render(<BreakdownStory breakdown={breakdownFixture()} />);
    for (let i = 0; i < 5; i++) press("Next");

    expect(screen.getByText("The Depot")).toBeDefined();
    expect(screen.getByText("Riverside")).toBeDefined();
    expect(
      screen.getByText("43 posts there: 45% of your year. You led 6 times."),
    ).toBeDefined();
  });

  it("shows the crew by name, with a stand-in for a man without one", () => {
    render(<BreakdownStory breakdown={breakdownFixture()} />);
    for (let i = 0; i < 6; i++) press("Next");

    expect(screen.getByText("Hammer")).toBeDefined();
    expect(screen.getByText("51 times")).toBeDefined();
    expect(screen.getByText("A PAX")).toBeDefined();
    expect(screen.getByText("1 time")).toBeDefined();
  });

  it("tells a first Q apart from another year of leading", () => {
    const first = breakdownFixture({
      leading: {
        count: 1,
        firstEverDate: "2025-05-06",
        firstThisYear: true,
        biggestPaxCount: null,
      },
    });
    first.totals.qs = 1;
    first.totals.coQs = 0;
    render(<BreakdownStory breakdown={first} />);
    for (let i = 0; i < 7; i++) press("Next");

    expect(heading()).toBe("You led");
    expect(screen.getByText("time")).toBeDefined();
    expect(screen.getByText(/Your first Q was May 6, 2025\./)).toBeDefined();
    cleanup();

    render(<BreakdownStory breakdown={breakdownFixture()} />);
    for (let i = 0; i < 7; i++) press("Next");
    expect(
      screen.getByText("10 Qs and 2 co-Qs. Your biggest crowd: 31 PAX."),
    ).toBeDefined();
  });

  it("ends on the year's numbers, a way back to last year and a restart", () => {
    render(<BreakdownStory breakdown={breakdownFixture()} />);
    toTheEnd();

    expect(screen.getByText("PAX beside you")).toBeDefined();
    expect(
      screen.getByText(
        "310 posts all-time, 5 years in. Your first post on record: March 4, 2021 at The Depot.",
      ),
    ).toBeDefined();
    expect(
      screen.getByRole("link", { name: "See 2024" }).getAttribute("href"),
    ).toBe("/2024");

    press("Start over");
    expect(heading()).toBe("You posted");
  });

  it("welcomes a first-year man and offers no earlier year", () => {
    const rookie = breakdownFixture({
      previousYear: { posts: 0 },
      lifetime: {
        postsThroughYear: 96,
        firstPostDate: "2025-02-03",
        firstPostAoName: null,
        yearsIn: 1,
        isFirstYear: true,
      },
    });
    render(<BreakdownStory breakdown={rookie} />);
    toTheEnd();

    expect(
      screen.getByText(
        "Your first year on record. Welcome. Your first post on record: February 3, 2025.",
      ),
    ).toBeDefined();
    expect(screen.queryByRole("link", { name: /See/ })).toBeNull();
  });

  it("skips the scenes a thin year has nothing for", () => {
    const thin = breakdownFixture({
      streak: { longestWeeks: 1, bestWeekPosts: 1 },
      home: null,
      crew: [],
      leading: {
        count: 0,
        firstEverDate: null,
        firstThisYear: false,
        biggestPaxCount: null,
      },
    });
    thin.places = thin.places.slice(0, 1);
    thin.totals.posts = 1;
    thin.totals.daysPosted = 1;
    render(<BreakdownStory breakdown={thin} />);

    expect(screen.getByText("time")).toBeDefined();
    expect(screen.getByText(/1 morning you/)).toBeDefined();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuemax")).toBe(
      "4",
    );
  });

  it("renders nothing for a year without posts", () => {
    const empty = breakdownFixture();
    empty.totals.posts = 0;
    const { container } = render(<BreakdownStory breakdown={empty} />);
    expect(container.innerHTML).toBe("");
  });
});
