import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Dialog, DialogContent, DialogTitle } from "@acme/ui/dialog";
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
  it("keeps the active descendant aligned with keyboard, pointer, and filtered choices", async () => {
    render(
      <VirtualizedCombobox
        options={Array.from({ length: 100 }, (_, i) => ({
          value: String(i),
          label: `Place ${i}`,
          disabled: i === 98,
        }))}
        searchPlaceholder="Pick"
      />,
    );
    fireEvent.click(screen.getByRole("combobox"));
    const search = screen.getByPlaceholderText("Pick");
    const list = screen.getByRole("listbox");
    const activeIs = async (name: string) =>
      waitFor(() => {
        const active = screen.getByRole("option", { name, selected: true });
        expect(active.id).not.toBe("");
        expect(search.getAttribute("aria-activedescendant")).toBe(active.id);
        expect(list.getAttribute("aria-activedescendant")).toBe(active.id);
      });
    await activeIs("Place 0");
    fireEvent.keyDown(list, { key: "End" });
    await activeIs("Place 99");
    fireEvent.keyDown(list, { key: "Home" });
    await activeIs("Place 0");
    fireEvent.keyDown(search, { key: "ArrowDown", metaKey: true });
    await activeIs("Place 99");
    fireEvent.keyDown(search, { key: "ArrowUp" });
    await activeIs("Place 97");
    fireEvent.keyDown(search, { key: "ArrowUp", metaKey: true });
    await activeIs("Place 0");
    fireEvent.change(search, { target: { value: "Place 1" } });
    await activeIs("Place 1");
    fireEvent.pointerMove(screen.getByRole("option", { name: "Place 12" }));
    await activeIs("Place 12");
    fireEvent.change(search, { target: { value: "no match" } });
    await waitFor(() => {
      expect(screen.queryAllByRole("option")).toHaveLength(0);
      expect(search.getAttribute("aria-activedescendant")).toBeNull();
      expect(list.getAttribute("aria-activedescendant")).toBeNull();
    });
  });

  it("exposes empty, single, multiple, changed, and cleared values to assistive technology", () => {
    const { rerender } = render(
      <VirtualizedCombobox
        options={options}
        label="Locations"
        searchPlaceholder="Pick"
      />,
    );
    expect(
      screen.getByRole("combobox", {
        name: "Locations",
        description: "Pick",
      }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(screen.getByRole("option", { name: "Bravo" }));
    expect(
      screen.getByRole("combobox", { name: "Locations", description: "Bravo" }),
    ).toBeTruthy();
    rerender(
      <VirtualizedCombobox
        options={options}
        label="Locations"
        value={["a", "c"]}
        isMulti
        searchPlaceholder="Pick"
      />,
    );
    expect(
      screen.getByRole("combobox", {
        name: "Locations",
        description: "Alpha, Charlie",
      }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(
      screen.getByRole("combobox", {
        name: "Locations",
        description: "Pick",
      }),
    ).toBeTruthy();
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])(
    "leaves composing navigation to the input method: %j",
    (composition) => {
      render(
        <VirtualizedCombobox options={options} searchPlaceholder="Pick" />,
      );
      fireEvent.click(screen.getByRole("combobox"));
      const search = screen.getByPlaceholderText("Pick");
      const first = screen.getByRole("option", {
        name: "Alpha",
        selected: true,
      });
      fireEvent.keyDown(search, { key: "ArrowDown", ...composition });
      expect(
        screen.getByRole("option", { name: "Alpha", selected: true }),
      ).toBe(first);
      fireEvent.keyDown(search, { key: "ArrowDown" });
      expect(
        screen.getByRole("option", { name: "Bravo", selected: true }),
      ).toBeTruthy();
    },
  );

  it("preserves native Home and End editing in the search input", () => {
    render(<VirtualizedCombobox options={options} searchPlaceholder="Pick" />);
    fireEvent.click(screen.getByRole("combobox"));
    const search = screen.getByPlaceholderText<HTMLInputElement>("Pick");
    fireEvent.change(search, { target: { value: "a" } });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    const active = screen.getByRole("option", { selected: true });
    search.setSelectionRange(1, 1);
    for (const key of ["Home", "End"]) {
      expect(fireEvent.keyDown(search, { key })).toBe(true);
      expect(screen.getByRole("option", { selected: true })).toBe(active);
    }
  });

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
    // Model wrapper padding so clipped rows fail the visibility assertions.
    const groupPadding = 4;
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(88);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(
      4400 + groupPadding * 2,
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
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    await waitFor(() => {
      const active = screen.getByRole("option", {
        name: "Place 2",
        selected: true,
      });
      const contentTop = Number(
        /translateY\((.+)px\)/.exec(active.style.transform)?.[1],
      );
      const visibleBottom =
        groupPadding + contentTop + active.offsetHeight - list.scrollTop;
      expect(list.scrollTop).toBeGreaterThan(0);
      expect(visibleBottom).toBeLessThanOrEqual(
        list.clientHeight - groupPadding,
      );
    });
    fireEvent.keyDown(search, { key: "ArrowDown", metaKey: true });
    await waitFor(() => {
      const last = screen.getByRole("option", {
        name: "Place 99",
        selected: true,
      });
      const contentTop = Number(
        /translateY\((.+)px\)/.exec(last.style.transform)?.[1],
      );
      const visibleTop = groupPadding + contentTop - list.scrollTop;
      expect(list.scrollTop).toBeGreaterThan(0);
      expect(visibleTop).toBeGreaterThanOrEqual(0);
      expect(visibleTop + last.offsetHeight).toBeLessThanOrEqual(
        list.clientHeight,
      );
    });
    fireEvent.keyDown(search, { key: "ArrowUp", metaKey: true });
    await waitFor(() => {
      expect(
        screen.getByRole("option", { name: "Place 0", selected: true }),
      ).toBeTruthy();
      expect(list.scrollTop).toBe(0);
    });
    fireEvent.keyDown(search, { key: "ArrowDown", metaKey: true });
    await waitFor(() => expect(list.scrollTop).toBeGreaterThan(0));
    fireEvent.change(search, { target: { value: "Place 1" } });
    await waitFor(() => expect(list.scrollTop).toBe(0));
    expect(
      screen.getByRole("option", { name: "Place 1", selected: true }),
    ).toBeTruthy();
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
    fireEvent.keyDown(search, { key: "ArrowDown", metaKey: true });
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
    expect(
      screen.getByRole("combobox", {
        name: "Pick",
        description: "Pick",
      }),
    ).toBeTruthy();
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
    fireEvent.keyDown(search, { key: "ArrowDown", metaKey: true });
    await waitFor(() =>
      expect(
        screen.getByRole("option", { name: "Charlie", selected: true }),
      ).toBeTruthy(),
    );
    fireEvent.keyDown(search, { key: "ArrowUp", metaKey: true });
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
    fireEvent.keyDown(search, { key: "ArrowDown", metaKey: true });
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

  it("cuts a long selected label short and shows it in full on hover", () => {
    render(
      <VirtualizedCombobox
        options={options}
        value="a"
        searchPlaceholder="Pick"
      />,
    );
    const trigger = screen.getByRole("combobox");
    expect(trigger.title).toBe("Alpha");
    const value = within(trigger).getByText("Alpha");
    expect([...value.classList]).toEqual(
      expect.arrayContaining(["min-w-0", "overflow-hidden", "text-ellipsis"]),
    );
    // A line shorter than the text would crop the tails of letters like "g".
    expect([...value.classList]).toContain("leading-5");
    // A caller's `whitespace-normal` on the trigger must still wrap the label.
    expect([...value.classList]).not.toContain("truncate");
    expect([...value.classList]).not.toContain("whitespace-nowrap");
  });

  it("cuts only the first of several labels short, never the count", () => {
    render(
      <VirtualizedCombobox
        options={options}
        value={["a", "c"]}
        isMulti
        searchPlaceholder="Pick"
      />,
    );
    const trigger = screen.getByRole("combobox");
    expect(trigger.title).toBe("Alpha, Charlie");
    expect([...within(trigger).getByText("Alpha").classList]).toEqual(
      expect.arrayContaining(["min-w-0", "overflow-hidden", "text-ellipsis"]),
    );
    const count = within(trigger).getByText("+1");
    expect([...count.classList]).toContain("shrink-0");
    // `shrink-0` has no effect unless the parent is a flex row.
    expect([...(count.parentElement?.classList ?? [])]).toContain("flex");
  });

  it("lets the trigger shrink beside other controls in a row", () => {
    render(<VirtualizedCombobox options={options} value="a" />);
    expect([...screen.getByRole("combobox").classList]).toContain("min-w-0");
  });

  it("leaves selected values that have no option out of the spoken and hover text", () => {
    const { rerender } = render(
      <VirtualizedCombobox options={options} value={["a", "gone"]} isMulti />,
    );
    const trigger = screen.getByRole("combobox", { description: "Alpha" });
    expect(trigger.title).toBe("Alpha");
    rerender(<VirtualizedCombobox options={[]} value={["a", "b"]} isMulti />);
    expect(screen.getByRole("combobox").hasAttribute("title")).toBe(false);
  });

  it("sits in a dialog column that cannot grow past the dialog", () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Pick</DialogTitle>
          <VirtualizedCombobox options={options} value="a" />
        </DialogContent>
      </Dialog>,
    );
    expect([...screen.getByRole("dialog").classList]).toContain("grid-cols-1");
  });

  it("adds no hover text when nothing is selected", () => {
    render(<VirtualizedCombobox options={options} searchPlaceholder="Pick" />);
    expect(screen.getByRole("combobox").hasAttribute("title")).toBe(false);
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

  it("shows loading status instead of empty message while options are loading", () => {
    const { rerender } = render(
      <VirtualizedCombobox
        options={[]}
        isLoading
        loadingMessage="Loading organizations…"
        searchPlaceholder="Select an organization..."
      />,
    );

    fireEvent.click(screen.getByRole("combobox"));
    expect(screen.getByRole("status").textContent).toContain(
      "Loading organizations…",
    );
    expect(screen.queryByText("No item found.")).toBeNull();

    rerender(
      <VirtualizedCombobox
        options={options}
        isLoading={false}
        loadingMessage="Loading organizations…"
        searchPlaceholder="Select an organization..."
      />,
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("option", { name: "Alpha" })).toBeDefined();

    fireEvent.change(screen.getByPlaceholderText("Select an organization..."), {
      target: { value: "no-match" },
    });
    expect(screen.getByText("No item found.")).toBeDefined();
  });

  it("shows an error alert instead of empty message when loading fails", () => {
    render(
      <VirtualizedCombobox
        options={[]}
        isError
        errorMessage="Failed to load organizations."
        searchPlaceholder="Select an organization..."
      />,
    );

    fireEvent.click(screen.getByRole("combobox"));
    expect(screen.getByRole("alert").textContent).toContain(
      "Failed to load organizations.",
    );
    expect(screen.queryByText("No item found.")).toBeNull();
  });

  it("shows the empty message, not the error, when loaded options don't match the search", () => {
    render(
      <VirtualizedCombobox
        options={options}
        isError
        errorMessage="Failed to load organizations."
        searchPlaceholder="Select an organization..."
      />,
    );

    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.change(screen.getByPlaceholderText("Select an organization..."), {
      target: { value: "no-match" },
    });

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("No item found.")).toBeDefined();
  });

  it("shows a custom emptyMessage instead of the default when no options match", () => {
    render(
      <VirtualizedCombobox
        options={options}
        emptyMessage="No organizations match."
        searchPlaceholder="Select an organization..."
      />,
    );

    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.change(screen.getByPlaceholderText("Select an organization..."), {
      target: { value: "no-match" },
    });

    expect(screen.getByText("No organizations match.")).toBeDefined();
    expect(screen.queryByText("No item found.")).toBeNull();
  });
});
