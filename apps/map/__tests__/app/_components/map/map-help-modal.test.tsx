import type { ComponentProps } from "react";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { MapHelpModal } from "~/app/_components/map/map-help-modal";

vi.mock("~/app/help/submit-bug-report-card", () => ({
  SubmitBugReportCard: () => null,
}));

vi.mock("~/app/_components/version-info", () => ({
  VersionInfo: () => null,
}));

// Render Next links as anchors so we can inspect the final DOM structure.
vi.mock("next/link", () => ({
  default: ({ children, ...props }: ComponentProps<"a">) => (
    <a data-next-link {...props}>
      {children}
    </a>
  ),
}));

const VIDEO_URLS = [
  "https://www.loom.com/share/264d77bc331d48519e05b1a2976b9761",
  "https://www.loom.com/share/8db7309cd4944cecb7c618b45582ece1",
] as const;

describe("MapHelpModal help videos", () => {
  it("renders exactly one link per help video and no nested links", () => {
    render(<MapHelpModal />);

    const dialog = screen.getByRole("dialog");
    const links = within(dialog).getAllByRole("link");

    for (const url of VIDEO_URLS) {
      const videoLinks = links.filter(
        (link) => link.getAttribute("href") === url,
      );
      expect(videoLinks).toHaveLength(1);
      expect(videoLinks[0]?.querySelector("a")).toBeNull();
    }

    expect(dialog.querySelectorAll("a a")).toHaveLength(0);
  });
});
