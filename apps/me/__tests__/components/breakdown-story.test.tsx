import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { BreakdownStory } from "@/components/breakdown/breakdown-story";
import type { SceneProps } from "@/components/breakdown/scene";
import { yearFixture } from "../lib/breakdown/year-fixture";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock("next/font/google", () => ({
  Barlow_Condensed: () => ({ variable: "font-bb-display" }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

// Three stand-in scenes: the real ones are tested on their own
vi.mock("@/components/breakdown/scenes", () => {
  const One = ({ data }: SceneProps) => (
    <section>
      <h2>{`One: ${data.totals.posts} posts`}</h2>
      <p>
        {data.versus ? `against ${data.versus.previousYear}` : "no last year"}
      </p>
      <p>{`today it is ${data.currentYear}`}</p>
    </section>
  );
  const Two = ({ advance, hold }: SceneProps) => (
    <section>
      <h2>Two</h2>
      <button type="button" onClick={() => hold(true)}>
        Hold
      </button>
      <button type="button" onClick={() => hold(false)}>
        Let go
      </button>
      <button type="button" onClick={advance}>
        Move on
      </button>
      <div data-bb-hold="">
        <span>Draggable</span>
      </div>
      <input aria-label="Goal" />
    </section>
  );
  const Three = () => (
    <section>
      <h2>Three</h2>
    </section>
  );
  const scenes = [
    { id: "count", label: "First", Scene: One },
    { id: "ring", label: "Second", Scene: Two },
    { id: "finale", label: "Third", Scene: Three },
  ];
  return { SCENES: scenes, scenesFor: () => scenes };
});

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

const breakdown = yearFixture();
const stage = () =>
  screen.getByRole("region", { name: "2025 Beatdown Breakdown" });
const heading = () => screen.getByRole("heading", { level: 2 }).textContent;
const step = () =>
  Number(screen.getByRole("progressbar").getAttribute("aria-valuenow"));
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const key = (name: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document, { key: name, ...init });

/** Tap the stage a share of the way across (it is 400 wide here). */
function tap(across: number, target: Element = stage()) {
  vi.spyOn(stage(), "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 400,
    height: 800,
    right: 400,
    bottom: 800,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  fireEvent.click(target, { clientX: across * 400, clientY: 400 });
}

function swipe(dx: number, dy = 0, target: Element = stage()) {
  fireEvent.touchStart(target, { touches: [{ clientX: 200, clientY: 300 }] });
  fireEvent.touchEnd(target, {
    changedTouches: [{ clientX: 200 + dx, clientY: 300 + dy }],
  });
}

function start() {
  render(<BreakdownStory breakdown={breakdown} currentYear={2026} />);
  press("Let's roll");
}

describe("BreakdownStory", () => {
  it("opens on a title page that names the man and the year", () => {
    render(<BreakdownStory breakdown={breakdown} currentYear={2026} />);

    expect(stage()).toBeDefined();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "2025BeatdownBreakdown",
    );
    expect(screen.getByText("Sandbag")).toBeDefined();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    expect(
      screen.getByRole("link", { name: "Close" }).getAttribute("href"),
    ).toBe("/profile");
  });

  it("does not move from the title page on a tap or a key", () => {
    render(<BreakdownStory breakdown={breakdown} currentYear={2026} />);

    tap(0.8);
    key("ArrowRight");
    swipe(-120);

    expect(screen.getByRole("heading", { level: 1 })).toBeDefined();
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
  });

  it("starts the story at the first scene", () => {
    start();

    expect(heading()).toBe(`One: ${breakdown.totals.posts} posts`);
    expect(screen.getByText("no last year")).toBeDefined();
    expect(step()).toBe(1);
    const bar = screen.getByRole("progressbar");
    expect(bar.getAttribute("aria-valuemax")).toBe("3");
    expect(bar.getAttribute("aria-valuetext")).toBe("First");
    expect(screen.getByText("Tap to continue")).toBeDefined();
    expect(screen.getByRole("button", { name: "Previous" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("hands the scenes last year when it has it", () => {
    render(
      <BreakdownStory
        breakdown={breakdown}
        previous={yearFixture({ year: 2024, every: 5 })}
        currentYear={2026}
        initialScene="count"
      />,
    );

    expect(screen.getByText("against 2024")).toBeDefined();
  });

  it("hands the scenes the year it is today", () => {
    render(<BreakdownStory breakdown={breakdown} currentYear={2028} />);
    press("Let's roll");

    expect(screen.getByText("today it is 2028")).toBeDefined();
  });

  it("can open straight at a scene, past the title page", () => {
    render(
      <BreakdownStory
        breakdown={breakdown}
        currentYear={2026}
        initialScene="finale"
      />,
    );

    expect(heading()).toBe("Three");
    expect(step()).toBe(3);
  });

  it("moves with the side buttons and stops at either end", () => {
    start();

    press("Next");
    expect(heading()).toBe("Two");
    expect(screen.queryByText("Tap to continue")).toBeNull();
    press("Next");
    expect(heading()).toBe("Three");
    expect(screen.getByRole("button", { name: "Next" })).toHaveProperty(
      "disabled",
      true,
    );
    press("Previous");
    press("Previous");
    expect(step()).toBe(1);
  });

  it("moves with the arrow keys and the space bar", () => {
    start();

    key("ArrowRight");
    expect(step()).toBe(2);
    key(" ");
    expect(step()).toBe(3);
    key("ArrowRight");
    expect(step()).toBe(3);
    key("ArrowLeft");
    expect(step()).toBe(2);
    key("ArrowLeft");
    key("ArrowLeft");
    expect(step()).toBe(1);
  });

  it("leaves keys alone in a field, on a button, or with a modifier", () => {
    start();
    key("ArrowRight");

    fireEvent.keyDown(screen.getByRole("textbox", { name: "Goal" }), {
      key: "ArrowRight",
    });
    fireEvent.keyDown(screen.getByRole("button", { name: "Hold" }), {
      key: " ",
    });
    key("ArrowRight", { metaKey: true });
    key("Escape", { ctrlKey: true });

    expect(step()).toBe(2);
    expect(push).not.toHaveBeenCalled();
  });

  it("leaves on Escape, from the title page too", () => {
    render(<BreakdownStory breakdown={breakdown} currentYear={2026} />);
    key("Escape");
    expect(push).toHaveBeenCalledWith("/profile");

    press("Let's roll");
    key("Escape");
    expect(push).toHaveBeenCalledTimes(2);
  });

  it("leaves a key alone that something else has already dealt with", () => {
    start();

    // the changelog dialog closes itself on Escape, and says it has
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    escape.preventDefault();
    document.dispatchEvent(escape);
    expect(push).not.toHaveBeenCalled();

    const arrow = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      bubbles: true,
      cancelable: true,
    });
    arrow.preventDefault();
    document.dispatchEvent(arrow);
    expect(step()).toBe(1);
  });

  it("leaves the keys to an open dialog, and to a part of a scene that scrolls", () => {
    start();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const inside = document.createElement("button");
    dialog.append(inside);
    document.body.append(dialog);

    fireEvent.keyDown(inside, { key: "ArrowRight" });
    fireEvent.keyDown(inside, { key: "Escape" });
    expect(step()).toBe(1);
    expect(push).not.toHaveBeenCalled();
    dialog.remove();

    press("Next");
    // the arrows scroll a held part; they don't also change the scene
    fireEvent.keyDown(screen.getByText("Draggable"), { key: "ArrowRight" });
    fireEvent.keyDown(screen.getByText("Draggable"), { key: "ArrowLeft" });
    expect(step()).toBe(2);
    // Escape still leaves from there
    fireEvent.keyDown(screen.getByText("Draggable"), { key: "Escape" });
    expect(push).toHaveBeenCalledWith("/profile");
  });

  it("moves on with a tap on the right and back with one on the left edge", () => {
    start();

    tap(0.6);
    expect(step()).toBe(2);
    tap(0.1);
    expect(step()).toBe(1);
    tap(0.1);
    expect(step()).toBe(1);
  });

  it("leaves a tap on a button, a field or a held part to the scene", () => {
    start();
    press("Next");

    tap(0.8, screen.getByRole("button", { name: "Let go" }));
    tap(0.8, screen.getByRole("textbox", { name: "Goal" }));
    tap(0.8, screen.getByText("Draggable"));

    expect(step()).toBe(2);
  });

  it("moves with a swipe, but not a short or a mostly vertical one", () => {
    start();

    swipe(-30);
    swipe(-60, 200);
    expect(step()).toBe(1);

    swipe(-120);
    expect(step()).toBe(2);
    // the click a browser sends after a swipe is not a second step
    fireEvent.click(stage(), { clientX: 300, clientY: 400 });
    expect(step()).toBe(2);

    swipe(-120, 0, screen.getByText("Draggable"));
    expect(step()).toBe(2);
    // nor is a swipe that starts on anything a tap is left to
    swipe(-120, 0, screen.getByRole("button", { name: "Let go" }));
    swipe(-120, 0, screen.getByRole("textbox", { name: "Goal" }));
    expect(step()).toBe(2);

    swipe(120);
    expect(step()).toBe(1);
  });

  it("lets a scene move the story on itself", () => {
    start();
    press("Next");

    press("Move on");

    expect(heading()).toBe("Three");
  });

  it("stays put while a scene holds it, except to go back", () => {
    start();
    press("Next");
    press("Hold");

    expect(screen.getByRole("button", { name: "Next" })).toHaveProperty(
      "disabled",
      true,
    );
    key("ArrowRight");
    tap(0.8);
    swipe(-120);
    expect(step()).toBe(2);

    press("Let go");
    key("ArrowRight");
    expect(step()).toBe(3);
  });

  it("forgets a hold once the story has moved off the scene", () => {
    start();
    press("Next");
    press("Hold");

    key("ArrowLeft");
    expect(step()).toBe(1);
    key("ArrowRight");
    key("ArrowRight");

    expect(step()).toBe(3);
  });

  it("measures the stage for the scenes, and again when it changes size", () => {
    let resized: (() => void) | undefined;
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe() {
          return undefined;
        }
        disconnect = disconnect;
      },
    );
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ width: 400, height: 800 } as DOMRect);

    const { unmount } = render(
      <BreakdownStory breakdown={breakdown} currentYear={2026} />,
    );
    expect(stage().style.getPropertyValue("--bb-u")).toBe("4px");
    expect(stage().style.getPropertyValue("--bb-v")).toBe("8px");

    rect.mockReturnValue({ width: 300, height: 600 } as DOMRect);
    resized?.();
    expect(stage().style.getPropertyValue("--bb-u")).toBe("3px");

    unmount();
    expect(disconnect).toHaveBeenCalled();
    rect.mockRestore();
    vi.unstubAllGlobals();
  });
  it("shows the selected year on the title page", () => {
    render(<BreakdownStory breakdown={breakdown} currentYear={2026} />);

    expect(screen.getByRole("combobox", { name: "Year" })).toHaveValue("2025");
  });
  it("does not advance the story when using the year dropdown", () => {
    start();

    const select = screen.getByRole("combobox", {
      name: "Year",
    });

    tap(0.8, select);
    swipe(-120, 0, select);

    expect(step()).toBe(1);
    expect(push).not.toHaveBeenCalled();
  });
  it("leaves keyboard interactions to the year dropdown", () => {
    start();
    press("Next");

    const select = screen.getByRole("combobox", {
      name: "Year",
    });

    fireEvent.keyDown(select, { key: "ArrowRight" });
    fireEvent.keyDown(select, { key: "ArrowLeft" });
    fireEvent.keyDown(select, { key: " " });
    fireEvent.keyDown(select, { key: "Escape" });

    expect(step()).toBe(2);
    expect(push).not.toHaveBeenCalled();
  });
  it("navigates to another year without advancing the story", () => {
    start();

    fireEvent.change(screen.getByRole("combobox", { name: "Year" }), {
      target: { value: "2024" },
    });

    expect(push).toHaveBeenCalledWith("/2024");
    expect(step()).toBe(1);
  });
});
