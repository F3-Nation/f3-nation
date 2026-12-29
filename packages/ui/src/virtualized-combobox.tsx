"use client";

import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { Check, ChevronDownIcon } from "lucide-react";
import { forwardRef, useId, useMemo, useRef, useState } from "react";

import { Z_INDEX } from "@acme/shared/app/constants";

import { cn } from ".";
import { Button } from "./button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "./command";
import { Label } from "./label";
import {
  Popover,
  PopoverContentWithoutPortal,
  PopoverTrigger,
} from "./popover";
import { Spinner } from "./spinner";

interface Option<T> {
  value: string;
  label: string;
  disabled?: boolean;
  labelComponent?: React.ReactNode;
  data?: T;
  pinned?: boolean;
}

interface VirtualizedCommandProps<T> {
  options: Option<T>[];
  label?: string;
  placeholder: string;
  selectedOptions: string[];
  onSelectOption?: (option: string) => void;
  onClear?: () => void;
  hideClearButton?: boolean;
  isLoading?: boolean;
  loadingMessage?: string;
  isError?: boolean;
  errorMessage?: string;
  emptyMessage?: string;
}

const VirtualizedCommandElement = forwardRef<
  HTMLDivElement,
  React.ComponentPropsWithoutRef<"div">
>((props, ref) => <div {...props} ref={ref} />);
VirtualizedCommandElement.displayName = "VirtualizedCommandElement";

const VirtualizedCommand = <T,>({
  options,
  label,
  placeholder,
  selectedOptions,
  onSelectOption,
  onClear,
  hideClearButton,
  isLoading,
  loadingMessage = "Loading...",
  isError,
  errorMessage = "Failed to load items.",
  emptyMessage = "No item found.",
}: VirtualizedCommandProps<T>) => {
  "use no memo";

  const [searchTerm, setSearchTerm] = useState("");
  const [activeValue, setActiveValue] = useState("");
  const parentRef = useRef(null);
  const optionIdPrefix = useId();
  const optionId = (value: string) =>
    `${optionIdPrefix}-${encodeURIComponent(value)}`;

  // Compute filtered + sorted options from the latest `options` prop so that
  // data which arrives after mount (e.g. an in-flight query) is reflected
  // without needing to close/re-open the popover.
  const sortedFilteredOptions = useMemo(() => {
    const lowered = searchTerm.toLowerCase();
    const filtered = lowered
      ? options.filter((option) => option.label.toLowerCase().includes(lowered))
      : options;

    return [...filtered].sort((a, b) => {
      const aSelected = selectedOptions.includes(a.value);
      const bSelected = selectedOptions.includes(b.value);
      if (aSelected === bSelected) return 0;
      return aSelected ? -1 : 1;
    });
  }, [options, searchTerm, selectedOptions]);

  const activeOption =
    sortedFilteredOptions.find(
      (option) => option.value === activeValue && !option.disabled,
    ) ?? sortedFilteredOptions.find((option) => !option.disabled);
  const activeIndex = sortedFilteredOptions.findIndex(
    (option) => option === activeOption,
  );
  const activeDescendant = activeOption
    ? optionId(activeOption.value)
    : undefined;

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual
  const virtualizer = useVirtualizer({
    count: sortedFilteredOptions.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 44,
    // Keep the active row clear of the group's padding at the viewport edge.
    scrollPaddingEnd: 8,
    getItemKey: (index) => sortedFilteredOptions[index]!.value,
    overscan: 5,
    rangeExtractor: (range) => {
      const indices = defaultRangeExtractor(range);
      // Keep the active descendant mounted when keyboard navigation leaves the viewport.
      if (activeIndex >= 0 && !indices.includes(activeIndex)) {
        indices.push(activeIndex);
        indices.sort((a, b) => a - b);
      }
      return indices;
    },
  });

  const virtualOptions = virtualizer.getVirtualItems();

  const handleSearch = (search: string) => {
    setSearchTerm(search);
    setActiveValue("");
    virtualizer.scrollToOffset(0);
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari IME events may report only the legacy 229 code.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const backwards = event.key === "ArrowUp" || event.key === "Home";
    if (!backwards && event.key !== "ArrowDown" && event.key !== "End") return;
    event.preventDefault();
    const atStart = event.key === "Home" || (backwards && event.metaKey);
    const atEnd = event.key === "End" || (!backwards && event.metaKey);
    const step = atStart ? 1 : atEnd || backwards ? -1 : 1;
    let index = atStart
      ? 0
      : atEnd
        ? sortedFilteredOptions.length - 1
        : activeIndex + step;
    while (index >= 0 && index < sortedFilteredOptions.length) {
      const option = sortedFilteredOptions[index]!;
      if (!option.disabled) {
        setActiveValue(option.value);
        virtualizer.scrollToIndex(index, { align: "auto" });
        break;
      }
      index += step;
    }
  };

  return (
    <Command
      label={label ?? placeholder}
      className="h-auto max-h-[var(--radix-popover-content-available-height)] [&_[cmdk-input-wrapper]]:shrink-0"
      shouldFilter={false}
      value={activeOption?.value ?? ""}
      onValueChange={setActiveValue}
      onKeyDown={handleKeyDown}
    >
      {label ? <Label>{label}</Label> : null}
      {/* The virtualized active choice owns its ID, independently of cmdk's mounted-item state. */}
      <CommandInput
        onValueChange={handleSearch}
        placeholder={placeholder}
        asChild
      >
        <input
          aria-activedescendant={activeDescendant}
          onKeyDown={(event) => {
            // Keep text-editing keys out of both list-navigation handlers.
            if (event.key === "Home" || event.key === "End") {
              event.stopPropagation();
            }
          }}
        />
      </CommandInput>
      <CommandList
        asChild
        ref={parentRef}
        style={{
          height: 300,
          minHeight: 0,
          width: "100%",
          overflow: "auto",
        }}
      >
        <VirtualizedCommandElement aria-activedescendant={activeDescendant}>
          {sortedFilteredOptions.length === 0 ? (
            isLoading ? (
              <div
                role="status"
                className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground"
              >
                <span aria-hidden="true" className="inline-flex">
                  <Spinner className="size-4 border-2" />
                </span>
                <span>{loadingMessage}</span>
              </div>
            ) : isError && options.length === 0 ? (
              <div
                role="alert"
                className="py-6 text-center text-sm text-destructive"
              >
                {errorMessage}
              </div>
            ) : (
              <CommandEmpty>{emptyMessage}</CommandEmpty>
            )
          ) : null}
          <CommandGroup>
            <div
              style={{
                height: `${virtualizer.getTotalSize()}px`,
                width: "100%",
                position: "relative",
              }}
            >
              {/* forceMount prevents cmdk from resetting the active choice as virtual rows change. */}
              {virtualOptions.map((virtualOption) => (
                <CommandItem
                  asChild
                  forceMount
                  ref={virtualizer.measureElement}
                  data-index={virtualOption.index}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    minHeight: 44,
                    transform: `translateY(${virtualOption.start}px)`,
                  }}
                  key={sortedFilteredOptions[virtualOption.index]?.value}
                  value={sortedFilteredOptions[virtualOption.index]?.value}
                  disabled={
                    !!sortedFilteredOptions[virtualOption.index]?.disabled
                  }
                  onSelect={(selectedItem) => {
                    if (sortedFilteredOptions[virtualOption.index]?.disabled) {
                      return;
                    }
                    const item =
                      sortedFilteredOptions[virtualOption.index]?.value;
                    onSelectOption?.(item ?? selectedItem);
                  }}
                  className={cn(
                    "flex items-center justify-between",
                    sortedFilteredOptions[virtualOption.index]?.disabled &&
                      "pointer-events-none cursor-not-allowed opacity-50",
                  )}
                >
                  <VirtualizedCommandElement
                    id={optionId(
                      sortedFilteredOptions[virtualOption.index]!.value,
                    )}
                  >
                    <Check
                      className={cn("mr-2 h-4 w-4 shrink-0 opacity-0", {
                        "opacity-100": selectedOptions.includes(
                          sortedFilteredOptions[virtualOption.index]?.value ??
                            "",
                        ),
                      })}
                    />
                    <div className="flex min-w-0 flex-1 items-center justify-between gap-2 leading-4">
                      <div className="min-w-0 break-words whitespace-normal">
                        {sortedFilteredOptions[virtualOption.index]
                          ?.labelComponent ??
                          sortedFilteredOptions[virtualOption.index]?.label}
                      </div>
                      {sortedFilteredOptions[virtualOption.index]?.disabled && (
                        <span className="text-xs text-gray-500">
                          (Disabled)
                        </span>
                      )}
                    </div>
                  </VirtualizedCommandElement>
                </CommandItem>
              ))}
            </div>
          </CommandGroup>
        </VirtualizedCommandElement>
      </CommandList>
      <CommandSeparator />
      {hideClearButton ? null : (
        <div className="flex shrink-0 justify-end px-4 py-2">
          <Button
            type="button"
            onClick={onClear}
            onKeyDown={(event) => event.stopPropagation()}
            variant="ghost"
          >
            Clear
          </Button>
        </div>
      )}
    </Command>
  );
};

interface VirtualizedComboboxProps<T> {
  disabled?: boolean;
  value?: string | string[];
  options: Option<T>[];
  label?: string;
  searchPlaceholder?: string;
  onSelect?: (items: string | string[]) => void;
  required?: boolean;
  isMulti?: boolean;
  className?: string;
  popoverContentAlign?: "start" | "center" | "end";
  hideClearButton?: boolean;
  isLoading?: boolean;
  loadingMessage?: string;
  isError?: boolean;
  errorMessage?: string;
  emptyMessage?: string;
}

export function VirtualizedCombobox<T>({
  hideClearButton,
  value,
  options,
  label,
  searchPlaceholder,
  onSelect,
  required,
  isMulti,
  disabled,
  className,
  popoverContentAlign,
  isLoading,
  loadingMessage,
  isError,
  errorMessage,
  emptyMessage,
}: VirtualizedComboboxProps<T>) {
  const [open, setOpen] = useState<boolean>(false);
  const selectionDescriptionId = useId();
  const [selectedOptions, setSelectedOptions] = useState<string[]>(
    typeof value === "string" ? [value] : (value ?? []),
  );
  const valueToLabel = useMemo(() => {
    return options.reduce(
      (acc, option) => {
        acc[option.value] = option.label;
        return acc;
      },
      {} as Record<string, string>,
    );
  }, [options]);

  // Re-sync the selection when the `value` prop changes. Done during render
  // (not in an effect) so we don't paint a stale selection or cascade renders.
  const [prevValue, setPrevValue] = useState(value);
  if (value !== prevValue) {
    setPrevValue(value);
    setSelectedOptions(typeof value === "string" ? [value] : (value ?? []));
  }

  const handleSelect = (currentValue: string) => {
    let newOptions: string[] = [];
    if (isMulti) {
      newOptions = selectedOptions.includes(currentValue)
        ? selectedOptions.filter((option) => option !== currentValue)
        : [...selectedOptions, currentValue];
      onSelect?.(newOptions);
    } else {
      newOptions = [currentValue];
      onSelect?.(currentValue);
    }

    setSelectedOptions(newOptions);
    if (!isMulti) {
      setOpen(false);
    }
  };

  const selectedLabels = selectedOptions
    .map((value) => valueToLabel[value])
    .filter(Boolean)
    .join(", ");

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {selectedOptions.length > 1 ? (
        <span id={selectionDescriptionId} className="sr-only">
          {selectedLabels}
        </span>
      ) : null}
      <PopoverTrigger asChild className="group relative w-full">
        <Button
          variant="outline"
          disabled={disabled}
          role="combobox"
          aria-label={label ?? searchPlaceholder ?? "Select an option"}
          aria-describedby={selectionDescriptionId}
          title={selectedLabels || undefined}
          className={cn(
            "relative flex w-full min-w-0 items-center rounded-md border px-3 py-1 pr-8 text-left ring-offset-white placeholder:text-slate-500",
            "dark:border-slate-800 dark:bg-slate-950 dark:ring-offset-slate-950 dark:placeholder:text-slate-400 dark:focus-visible:ring-slate-300",
            "focus-visible:ring-2 focus-visible:ring-slate-700 focus-visible:outline-hidden disabled:cursor-not-allowed disabled:opacity-50",
            "file:border-0 file:bg-transparent file:text-sm file:font-medium",
            className,
          )}
        >
          <label
            className={cn(
              "absolute top-0 left-0 px-3 font-semibold tracking-wide text-primary",
            )}
          >
            {label}
            {required ? <span className="text-red-500">*</span> : null}
          </label>
          {/* The label inherits nowrap from the button, so a caller can wrap a
              long label by passing whitespace-normal with h-auto. */}
          <div
            id={selectedOptions.length > 1 ? undefined : selectionDescriptionId}
            className="w-full min-w-0 overflow-hidden text-left text-sm leading-5 font-normal text-ellipsis"
          >
            {!selectedOptions.length ? (
              searchPlaceholder
            ) : selectedOptions.length === 1 ? (
              valueToLabel[selectedOptions[0]!]
            ) : selectedOptions.length > 1 ? (
              <div className="flex gap-1">
                <span className="min-w-0 overflow-hidden text-ellipsis">
                  {valueToLabel[selectedOptions[0]!]}
                </span>
                <span className="shrink-0">+{selectedOptions.length - 1}</span>
              </div>
            ) : null}
          </div>
          <div className="absolute top-0 right-3 flex h-full items-center">
            <ChevronDownIcon className="h-4 w-4 transition duration-200 group-data-[state=open]:rotate-180" />
          </div>
        </Button>
      </PopoverTrigger>
      <PopoverContentWithoutPortal
        collisionPadding={8}
        side="bottom"
        className={cn("p-0")}
        style={{
          width: "var(--radix-popover-trigger-width)",
          minWidth: "min(300px, var(--radix-popover-content-available-width))",
          maxWidth: "var(--radix-popover-content-available-width)",
          zIndex: Z_INDEX.POPOVER_CONTENT,
        }}
        align={popoverContentAlign ?? "start"}
      >
        <VirtualizedCommand
          options={options}
          placeholder={searchPlaceholder ?? "Search"}
          selectedOptions={selectedOptions}
          onSelectOption={handleSelect}
          hideClearButton={hideClearButton}
          isLoading={isLoading}
          loadingMessage={loadingMessage}
          isError={isError}
          errorMessage={errorMessage}
          emptyMessage={emptyMessage}
          onClear={() => {
            setSelectedOptions([]);
            setOpen(false);
            onSelect?.([]);
          }}
        />
      </PopoverContentWithoutPortal>
    </Popover>
  );
}
