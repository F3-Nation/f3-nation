import { expect, it, vi } from "vitest";

import { viewport } from "@/app/layout";

vi.mock("next/font/google", () => ({
  Inter: () => ({ className: "", variable: "" }),
}));

it("sets the browser theme color to the navbar color", () => {
  expect(viewport.themeColor).toBe("hsl(222 24% 11%)");
});
