import "~/utils/frontendDayjs";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { EventChip } from "~/app/_components/map/event-chip";
import { setSelectedItem } from "~/utils/store/selected-item";
import { setView } from "~/utils/set-view";

vi.mock("~/utils/store/selected-item", () => ({ setSelectedItem: vi.fn() }));
vi.mock("~/utils/set-view", () => ({ setView: vi.fn() }));

it("previews and opens the dated workout rather than its weekly neighbor", () => {
  const location = { id: 7, lat: 35.5, lon: -80.5 };
  const event = {
    id: -42,
    locationId: 7,
    dayOfWeek: "thursday" as const,
    startTime: "0530",
    eventTypes: [{ id: 1, name: "Ruck" }],
  };
  const { rerender } = render(
    <EventChip
      location={location}
      event={{ ...event, datedLabel: "Thu Nov 26" }}
    />,
  );
  const date = screen.getByText(/Thu Nov 26 · 5:30/);
  expect(date.textContent).not.toContain("Thursday");
  fireEvent.mouseEnter(date);
  expect(setSelectedItem).toHaveBeenCalledWith({
    eventId: -42,
    locationId: 7,
    showPanel: false,
  });
  fireEvent.click(date);
  expect(setSelectedItem).toHaveBeenCalledWith({
    eventId: -42,
    locationId: 7,
    showPanel: true,
  });
  expect(setView).toHaveBeenCalledWith({ lat: 35.5, lng: -80.5 });
  rerender(
    <EventChip
      location={location}
      event={{ ...event, datedLabel: "Closed Thu Nov 26", startTime: null }}
    />,
  );
  expect(screen.getByText("Closed Thu Nov 26")).toBeTruthy();
  rerender(<EventChip location={location} event={{ ...event, id: 5 }} />);
  expect(screen.getByText(/Thursday 5:30/)).toBeTruthy();
});
