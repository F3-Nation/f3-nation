import { expect, it, vi } from "vitest";

import { viewport } from "@/app/layout";

vi.mock("next/font/google", () => ({
  Inter: () => ({ className: "", variable: "" }),
}));

it("sets the browser theme color to the page background", () => {
  expect(viewport.themeColor).toBe("hsl(39 33% 94%)");
});
