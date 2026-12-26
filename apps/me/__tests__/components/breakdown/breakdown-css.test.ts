import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(
  join(process.cwd(), "src/components/breakdown/breakdown.css"),
  "utf8",
);

/** The body of every rule for exactly this selector, outside any media query. */
function baseRules(selector: string): string[] {
  const outside = css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
  return outside
    .split("}")
    .map((rule) => rule.split("{"))
    .filter(([selectors]) => selectors?.trim() === selector)
    .map(([, body]) => body ?? "");
}

describe("the Previous and Next buttons on a phone", () => {
  // jsdom lays nothing out, so this reads the rule itself: with no room
  // beside the stage the buttons must stay in the accessibility tree, since
  // a screen reader takes the taps and swipes the stage listens for
  const base = baseRules(".bb-side").join("\n");

  it("are out of sight but never removed", () => {
    expect(base).not.toBe("");
    expect(base).not.toMatch(/display:\s*none/);
    expect(base).not.toMatch(/visibility:\s*hidden/);
    expect(base).toMatch(/clip-path:\s*inset\(50%\)/);
    expect(base).toMatch(/width:\s*1px/);
  });

  it("are shown beside the stage where there is room", () => {
    const wide =
      /@media \(min-width: 760px\) and \(min-height: 600px\) \{\s*\.bb-side \{([^}]*)\}/.exec(
        css,
      )?.[1];

    expect(wide).toMatch(/display:\s*flex/);
    expect(wide).toMatch(/clip-path:\s*none/);
    expect(wide).toMatch(/position:\s*static/);
  });
});

describe("for a man who asks for less motion", () => {
  // A very short transition is still a transition: a scene that sets a size
  // and measures it at once would read the old size, so they are off
  it("turns transitions off instead of shortening them", () => {
    const reduced =
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.bb-root \*,[^{]*\{([^}]*)\}/.exec(
        css,
      )?.[1];

    expect(reduced).toMatch(/transition:\s*none\s*!important/);
    expect(reduced).not.toMatch(/transition-duration/);
  });
});
