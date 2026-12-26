import { expect, it, vi } from "vitest";

vi.mock("~/app/register/register-form", () => ({ default: () => null }));
vi.mock("~/env", () => ({ env: { AUTH_USE_BETTER_AUTH: false } }));

import { viewport } from "~/app/register/page";

it("matches the browser bar to the white page on phones", () => {
  expect(viewport.themeColor).toEqual([
    { media: "(max-width: 639.98px)", color: "white" },
    { media: "(min-width: 640px)", color: "hsl(39 33% 94%)" },
  ]);
});
