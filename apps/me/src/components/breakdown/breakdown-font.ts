import { Barlow_Condensed } from "next/font/google";

/** The Breakdown's display face, as the CSS variable breakdown.css reads. */
export const breakdownDisplay = Barlow_Condensed({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-bb-display",
});
