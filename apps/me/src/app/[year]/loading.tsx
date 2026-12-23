import { Skeleton } from "@acme/ui/skeleton";

export default function Loading() {
  return (
    <div className="flex min-h-[calc(100vh-3.5rem)] items-center justify-center bg-[hsl(var(--f3-black))] p-4">
      <div
        role="status"
        aria-label="Loading your Breakdown"
        className="flex min-h-[38rem] w-full max-w-md flex-col gap-6 rounded-2xl bg-[hsl(var(--f3-charcoal))] p-6 ring-1 ring-white/10"
      >
        <Skeleton className="h-1 w-full bg-white/10" />
        <Skeleton className="mt-8 h-4 w-32 bg-white/10" />
        <Skeleton className="h-10 w-56 bg-white/10" />
        <Skeleton className="h-24 w-40 bg-white/10" />
        <Skeleton className="h-5 w-full bg-white/10" />
      </div>
    </div>
  );
}
