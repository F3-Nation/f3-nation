import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { EventTypeIsActiveFilter } from "~/app/event-types/event-type-is-active-filter";

// Radix's popper measures its trigger, and cmdk scrolls the active item into
// view; jsdom has neither ResizeObserver nor scrollIntoView.
beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {
        /* no-op */
      }
      unobserve() {
        /* no-op */
      }
      disconnect() {
        /* no-op */
      }
    },
  );
  Object.assign(Element.prototype, {
    scrollIntoView: () => {
      /* no-op */
    },
  });
});

describe("EventTypeIsActiveFilter", () => {
  it("shows the placeholder when nothing is selected", () => {
    render(
      <EventTypeIsActiveFilter
        onStatusSelect={vi.fn()}
        selectedStatuses={[]}
      />,
    );

    expect(screen.getByRole("combobox").textContent).toContain(
      "Filter by status",
    );
  });

  it("pluralizes the selected-status count", () => {
    const { unmount } = render(
      <EventTypeIsActiveFilter
        onStatusSelect={vi.fn()}
        selectedStatuses={["active"]}
      />,
    );
    expect(screen.getByRole("combobox").textContent).toContain(
      "1 status selected",
    );
    unmount();

    render(
      <EventTypeIsActiveFilter
        onStatusSelect={vi.fn()}
        selectedStatuses={["active", "inactive"]}
      />,
    );
    expect(screen.getByRole("combobox").textContent).toContain(
      "2 statuses selected",
    );
  });

  it("checks only the selected statuses and reports the chosen one", () => {
    const onStatusSelect = vi.fn();
    render(
      <EventTypeIsActiveFilter
        onStatusSelect={onStatusSelect}
        selectedStatuses={["active"]}
      />,
    );

    fireEvent.click(screen.getByRole("combobox"));
    const active = screen.getByRole("option", { name: "Active" });
    const inactive = screen.getByRole("option", { name: "Inactive" });
    expect(active.querySelector("svg")?.getAttribute("class")).toContain(
      "opacity-100",
    );
    expect(inactive.querySelector("svg")?.getAttribute("class")).toContain(
      "opacity-0",
    );

    fireEvent.click(inactive);

    expect(onStatusSelect).toHaveBeenCalledWith("inactive");
  });
});
