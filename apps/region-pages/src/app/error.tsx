"use client";

import { useEffect } from "react";
import Link from "next/link";

import { captureException } from "@acme/observability/browser";

export default function RouteError({
  error,
  retry,
}: {
  error: unknown;
  // `retry` refetches the failed segment from the server; `reset` would only
  // re-render it and could show the same failed result after the API recovers.
  retry: () => void;
}) {
  useEffect(() => {
    // Server render errors carry a digest and were already reported
    // server-side by onRequestError in instrumentation.ts.
    if (error instanceof Error && "digest" in error) return;
    // Tagged so route-level reports can be told apart from global ones.
    captureException(error, { boundary: "route" });
  }, [error]);

  // Don't echo raw error messages to visitors.
  return (
    <div className="flex min-h-screen items-center justify-center p-8">
      <div className="text-center">
        <h1 className="mb-4 text-4xl font-bold">Something went wrong!</h1>
        <p className="mb-8 text-gray-600 dark:text-gray-400">
          An unexpected error occurred
        </p>
        <div className="flex justify-center gap-4">
          <button
            onClick={retry}
            className="rounded-lg bg-blue-500 px-4 py-2 text-white transition-colors hover:bg-blue-600"
          >
            Try again
          </button>
          <Link
            href="/"
            className="rounded-lg border border-gray-200 px-4 py-2 transition-colors hover:border-gray-300 dark:border-gray-700 dark:hover:border-gray-600"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}
