import type { Metadata } from "next";
import { DeclineMerge } from "@/components/decline-merge";

export const metadata: Metadata = {
  title: "Decline an account merge — F3 Me",
  referrer: "no-referrer",
};

export default function DeclineMergePage() {
  return (
    <div className="flex min-h-[calc(100vh-4rem)] items-center justify-center p-4">
      <DeclineMerge />
    </div>
  );
}
