"use client";

import { useRouter } from "next/navigation";
import { BREAKDOWN_FIRST_YEAR } from "@/lib/breakdown/story";

export function BreakdownYearSelect({
  year,
  currentYear,
}: {
  year: number;
  currentYear: number;
}) {
  const router = useRouter();

  const years = Array.from(
    { length: currentYear - BREAKDOWN_FIRST_YEAR + 1 },
    (_, index) => currentYear - index,
  );

  return (
    <label className="pointer-events-auto inline-flex shrink-0 items-center gap-2 text-sm font-semibold text-[#f8f4ea]">
      <span>Year</span>
      <select
        className="rounded-md border border-white/20 bg-[hsl(var(--f3-charcoal))] px-2 py-1.5 text-[#f8f4ea] focus-visible:ring-2 focus-visible:ring-amber-400"
        value={year}
        onChange={(event) => {
          router.push(`/${event.target.value}`);
        }}
      >
        {years.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </label>
  );
}
