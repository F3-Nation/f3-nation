import type { Metadata } from "next";
import Image from "next/image";

import { LastReviewedPage } from "./_components/last-reviewed-page";

export const metadata: Metadata = {
  title: "Annual data review | F3 Nation",
  description:
    "Track annual review progress, recent edits and records due for review across F3 Nation.",
};

export default function LastReviewedRoute() {
  return (
    <div className="min-h-screen bg-[#f5f6f8] text-[#171d29] [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-offset-2 [&_:focus-visible]:outline-blue-700">
      <header className="border-b bg-white">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3 sm:py-4">
          <Image src="/f3_logo.png" width={36} height={36} alt="" />
          <span className="font-extrabold tracking-tight sm:text-lg">
            F3 Nation
          </span>
          <span className="hidden border-l pl-4 text-sm text-slate-600 sm:block">
            Last Reviewed
          </span>
          <a
            className="ml-auto text-sm font-semibold text-red-700 hover:underline"
            href="https://help.f3nation.com/admin/annual-review/"
          >
            Review guide <span aria-hidden="true">↗</span>
          </a>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6 sm:py-8">
        <LastReviewedPage />
      </main>
    </div>
  );
}
