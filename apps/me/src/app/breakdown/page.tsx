import { redirect } from "next/navigation";
import { defaultBreakdownYear } from "@/lib/breakdown/story";

// The year depends on today's date, so never prerender the redirect
export const dynamic = "force-dynamic";

/**
 * `/breakdown` is the address that never changes: it sends a man on to the
 * year worth looking at today.
 */
export default function BreakdownIndexPage() {
  redirect(`/${defaultBreakdownYear(new Date())}`);
}
