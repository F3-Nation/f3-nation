"use client";

import type { MouseEvent } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { Breakdown } from "@/lib/breakdown/story";
import { BREAKDOWN_FIRST_YEAR, breakdownScenes } from "@/lib/breakdown/story";
import { BreakdownScene } from "./breakdown-scenes";

/**
 * A man's year, one scene at a time. Tap or click the card, or use the arrow
 * keys or the buttons, to move through it.
 */
export function BreakdownStory({ breakdown }: { breakdown: Breakdown }) {
  const scenes = useMemo(() => breakdownScenes(breakdown), [breakdown]);
  const [index, setIndex] = useState(0);
  const last = scenes.length - 1;
  const at = Math.min(index, last);

  const next = useCallback(
    () => setIndex((i) => Math.min(i + 1, last)),
    [last],
  );
  const back = useCallback(() => setIndex((i) => Math.max(i - 1, 0)), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === "ArrowRight") next();
      else if (event.key === "ArrowLeft") back();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, back]);

  // A tap anywhere on the card moves on, except on something of its own
  const onCardClick = (event: MouseEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest("a, button")) return;
    next();
  };

  const scene = scenes[at];
  if (!scene) return null;
  const previousYear = breakdown.year - 1;

  return (
    <div className="flex min-h-[calc(100vh-3.5rem)] items-center justify-center bg-[hsl(var(--f3-black))] p-4 text-[#f8f4ea]">
      {/* The buttons and arrow keys do everything a tap on the card does */}
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions */}
      <section
        aria-label={`${breakdown.year} Beatdown Breakdown`}
        onClick={onCardClick}
        className="relative flex min-h-[38rem] w-full max-w-md cursor-pointer flex-col overflow-hidden rounded-2xl bg-gradient-to-b from-[hsl(var(--f3-charcoal))] to-[hsl(var(--f3-black))] p-6 shadow-2xl ring-1 ring-white/10 select-none"
      >
        <div
          role="progressbar"
          aria-label="Scene"
          aria-valuemin={1}
          aria-valuemax={scenes.length}
          aria-valuenow={at + 1}
          className="flex gap-1"
        >
          {scenes.map((id, i) => (
            <span
              key={id}
              className={`h-1 flex-1 rounded-full ${
                i <= at ? "bg-amber-400" : "bg-[#f8f4ea]/20"
              }`}
            />
          ))}
        </div>

        <div
          key={scene}
          aria-live="polite"
          className="flex-1 animate-in pt-10 duration-500 fade-in slide-in-from-bottom-3 motion-reduce:animate-none"
        >
          <BreakdownScene scene={scene} breakdown={breakdown} />
        </div>

        <div className="mt-8 flex items-center justify-between gap-3 text-sm">
          <button
            type="button"
            onClick={back}
            disabled={at === 0}
            className="rounded-md px-3 py-2 font-semibold text-[#f8f4ea]/75 hover:bg-white/10 disabled:invisible"
          >
            Back
          </button>
          {at < last ? (
            <button
              type="button"
              onClick={next}
              className="rounded-md bg-[#f8f4ea] px-4 py-2 font-bold text-[hsl(var(--f3-black))] hover:bg-white"
            >
              Next
            </button>
          ) : (
            <div className="flex items-center gap-2">
              {breakdown.previousYear.posts > 0 &&
              previousYear >= BREAKDOWN_FIRST_YEAR ? (
                <Link
                  href={`/${previousYear}`}
                  className="rounded-md px-3 py-2 font-semibold text-[#f8f4ea]/75 hover:bg-white/10"
                >
                  {`See ${previousYear}`}
                </Link>
              ) : null}
              <button
                type="button"
                onClick={() => setIndex(0)}
                className="rounded-md bg-[#f8f4ea] px-4 py-2 font-bold text-[hsl(var(--f3-black))] hover:bg-white"
              >
                Start over
              </button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
