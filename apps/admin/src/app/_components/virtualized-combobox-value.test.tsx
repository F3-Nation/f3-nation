import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { VirtualizedCombobox } from "@acme/ui/virtualized-combobox";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(44);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(320);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(320);
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const options = [
  { value: "a", label: "Alpha" },
  { value: "b", label: "Bravo" },
  { value: "c", label: "Charlie" },
];

describe("VirtualizedCombobox value sync", () => {
  it("positions following choices below a wrapped row and updates them after narrowing", async () => {
    let wrappedHeight = 140;
    let width = 320;
    const deliveries = new Map<Element, () => void>();
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.getAttribute("role") === "option" &&
          this.textContent === "Wrapped address"
          ? wrappedHeight
          : 44;
      },
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      () => width,
    );
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private callback: ResizeObserverCallback) {}
        observe = (target: Element) => {
          deliveries.set(target, () => {
            const blockSize = (target as HTMLElement).offsetHeight;
            const size = [{ blockSize, inlineSize: width }];
            this.callback(
              [
                {
                  target,
                  borderBoxSize: size,
                  contentBoxSize: size,
                  devicePixelContentBoxSize: size,
                  contentRect: new DOMRect(0, 0, width, blockSize),
                },
              ],
              this,
            );
          });
        };
        unobserve = (target: Element) => {
          deliveries.delete(target);
        };
        disconnect = vi.fn();
      },
    );
    render(
      <VirtualizedCombobox
        options={[
          { value: "a", label: "First" },
          { value: "b", label: "Wrapped address" },
          { value: "c", label: "Following choice" },
        ]}
        searchPlaceholder="Pick"
      />,
    );
    fireEvent.click(screen.getByRole("combobox"));
    const wrapped = await screen.findByRole("option", {
      name: "Wrapped address",
    });
    const following = screen.getByRole("option", { name: "Following choice" });
    await waitFor(() =>
      expect(following.style.transform).toBe("translateY(184px)"),
    );

    act(() => {
      width = 200;
      wrappedHeight = 220;
      deliveries.get(screen.getByRole("listbox"))?.();
      deliveries.get(wrapped)?.();
    });
    await waitFor(() =>
      expect(following.style.transform).toBe("translateY(264px)"),
    );
  });

  it("scrolls the active choice into view when navigating to either end", async () => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(88);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(
      4400,
    );
    Element.prototype.scrollTo = vi.fn(function (
      this: HTMLElement,
      scrollOptions?: ScrollToOptions | number,
      y?: number,
    ) {
      const top = typeof scrollOptions === "number" ? y : scrollOptions?.top;
      if (top !== undefined && this.scrollTop !== top) {
        this.scrollTop = top;
        this.dispatchEvent(new Event("scroll"));
      }
    });
    render(
      <VirtualizedCombobox
        options={Array.from({ length: 100 }, (_, index) => ({
          value: String(index),
          label: `Place ${index}`,
        }))}
        searchPlaceholder="Pick"
      />,
    );
    fireEvent.click(screen.getByRole("combobox"));
    const search = screen.getByPlaceholderText("Pick");
    const list = screen.getByRole("listbox");
    fireEvent.keyDown(search, { key: "End" });
    await waitFor(() => {
      const last = screen.getByRole("option", {
        name: "Place 99",
        selected: true,
      });
      const contentTop = Number(
        /translateY\((.+)px\)/.exec(last.style.transform)?.[1],
      );
      const visibleTop = contentTop - list.scrollTop;
      expect(list.scrollTop).toBeGreaterThan(0);
      expect(visibleTop).toBeGreaterThanOrEqual(0);
      expect(visibleTop + last.offsetHeight).toBeLessThanOrEqual(
        list.clientHeight,
      );
    });
    fireEvent.keyDown(search, { key: "Home" });
    await waitFor(() => {
      expect(
        screen.getByRole("option", { name: "Place 0", selected: true }),
      ).toBeTruthy();
      expect(list.scrollTop).toBe(0);
    });
  });

  it("does not select a result while composing text or when nothing matches", () => {
    const onSelect = vi.fn();
    render(
      <VirtualizedCombobox
        options={options}
        onSelect={onSelect}
        searchPlaceholder="Pick"
      />,
    );
    fireEvent.click(screen.getByRole("combobox"));
    const search = screen.getByPlaceholderText("Pick");
    fireEvent.keyDown(search, { key: "Enter", isComposing: true });
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.change(search, { target: { value: "no matching place" } });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByText("No item found.")).toBeTruthy();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("supports multiple keyboard selections and clearing them", () => {
    const onSelect = vi.fn();
    render(
      <VirtualizedCombobox
        options={options}
        onSelect={onSelect}
        isMulti
        searchPlaceholder="Pick"
      />,
    );
    fireEvent.click(screen.getByRole("combobox"));
    const search = screen.getByPlaceholderText("Pick");
    fireEvent.keyDown(search, { key: "End" });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onSelect).toHaveBeenLastCalledWith(["c"]);
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onSelect).toHaveBeenLastCalledWith(["c", "a"]);
    const clear = screen.getByRole("button", { name: "Clear" });
    onSelect.mockClear();
    fireEvent.keyDown(clear, { key: "Enter" });
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(clear);
    expect(onSelect).toHaveBeenLastCalledWith([]);
    expect(screen.getByRole("combobox").textContent).toBe("Pick");
  });

  it("skips disabled choices at both ends of the list", async () => {
    render(
      <VirtualizedCombobox
        options={[
          { value: "a", label: "Alpha", disabled: true },
          { value: "b", label: "Bravo" },
          { value: "c", label: "Charlie" },
          { value: "d", label: "Delta", disabled: true },
        ]}
        searchPlaceholder="Pick"
      />,
    );
    fireEvent.click(screen.getByRole("combobox"));
    const search = screen.getByPlaceholderText("Pick");
    fireEvent.keyDown(search, { key: "End" });
    await waitFor(() =>
      expect(
        screen.getByRole("option", { name: "Charlie", selected: true }),
      ).toBeTruthy(),
    );
    fireEvent.keyDown(search, { key: "Home" });
    expect(
      screen.getByRole("option", { name: "Bravo", selected: true }),
    ).toBeTruthy();
  });

  it("navigates beyond the rendered window and skips disabled options", async () => {
    const onSelect = vi.fn();
    render(
      <VirtualizedCombobox
        options={Array.from({ length: 100 }, (_, index) => ({
          value: String(index),
          label: `Place ${index}`,
          disabled: index === 98,
        }))}
        onSelect={onSelect}
        searchPlaceholder="Pick"
      />,
    );
    fireEvent.click(screen.getByRole("combobox"));
    const search = screen.getByPlaceholderText("Pick");
    fireEvent.keyDown(search, { key: "End" });
    await waitFor(() =>
      expect(
        screen.getByRole("option", { name: "Place 99", selected: true }),
      ).toBeTruthy(),
    );
    fireEvent.keyDown(search, { key: "ArrowUp" });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("97");
    expect(screen.getByRole("combobox").textContent).toContain("Place 97");
  });

  it("selects a searched option using the keyboard", async () => {
    const onSelect = vi.fn();
    render(
      <VirtualizedCombobox
        options={options}
        onSelect={onSelect}
        searchPlaceholder="Pick"
      />,
    );
    fireEvent.click(screen.getByRole("combobox"));
    const search = screen.getByPlaceholderText("Pick");
    fireEvent.change(search, { target: { value: "Bravo" } });
    await waitFor(() =>
      expect(screen.getByRole("option", { name: "Bravo" })).toBeTruthy(),
    );
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("b");
    expect(screen.getByRole("combobox").textContent).toContain("Bravo");
  });

  it("shows the placeholder when nothing is selected", () => {
    render(<VirtualizedCombobox options={options} searchPlaceholder="Pick" />);
    expect(
      screen.getByRole("combobox", { name: "Pick" }).textContent,
    ).toContain("Pick");
  });

  it("follows the `value` prop when it changes (string and array)", () => {
    const { rerender } = render(
      <VirtualizedCombobox options={options} value="a" />,
    );
    expect(screen.getByRole("combobox").textContent).toContain("Alpha");

    rerender(<VirtualizedCombobox options={options} value="b" />);
    expect(screen.getByRole("combobox").textContent).toContain("Bravo");

    rerender(
      <VirtualizedCombobox options={options} value={["c", "a"]} isMulti />,
    );
    expect(screen.getByRole("combobox").textContent).toContain("Charlie");
    expect(screen.getByRole("combobox").textContent).toContain("+1");

    rerender(
      <VirtualizedCombobox
        options={options}
        value={[]}
        isMulti
        searchPlaceholder="Pick"
      />,
    );
    expect(screen.getByRole("combobox").textContent).toContain("Pick");
  });
});
