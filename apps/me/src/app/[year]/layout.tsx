import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { breakdownYearFromPath } from "@/lib/breakdown/story";

/**
 * Turns away an address that names no year before anything is sent. A layout
 * sits outside its segment's loading screen, so the not-found page goes out
 * with a 404; from the page, the loading screen would already have answered
 * 200.
 */
export default async function BreakdownYearLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ year: string }>;
}) {
  if (breakdownYearFromPath((await params).year, new Date()) === null) {
    notFound();
  }
  return children;
}
