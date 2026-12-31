import type { Metadata } from "next";
import { Montserrat } from "next/font/google";
import Image from "next/image";

import { LastReviewedPage } from "./_components/last-reviewed-page";

const montserrat = Montserrat({ subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Annual Map Review | F3 Nation",
  description:
    "Track annual review progress, recent edits and records due for review across F3 Nation.",
};

export default function LastReviewedRoute() {
  return (
    <div
      className={`${montserrat.className} min-h-screen overflow-x-clip bg-stone-100 text-neutral-950 accent-[#c8102e] [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-offset-2 [&_:focus-visible]:outline-red-700 [&_button:enabled]:cursor-pointer [&_h2]:uppercase`}
    >
      <header className="bg-black text-white">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3">
          <Image src="/f3_logo.png" width={48} height={48} alt="" />
          <span className="text-lg font-extrabold tracking-wide uppercase">
            F3 Nation
          </span>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 pb-8">
        <LastReviewedPage />
      </main>
    </div>
  );
}
