"use client";

import { useEffect } from "react";

import { captureException } from "@acme/observability/browser";

import "./globals.css";

// Replaces the root layout when it throws, so it renders its own document
// and imports the global styles itself. Reports every error, server ones
// included: the root layout failing is worth a browser-side report even when
// onRequestError already logged it.
export default function GlobalError({
  error,
  retry,
}: {
  error: unknown;
  // `retry` refetches from the server; see error.tsx.
  retry: () => void;
}) {
  useEffect(() => {
    // The digest lets a browser report be grouped with the server report of
    // the same error.
    captureException(error, {
      digest:
        error instanceof Error && "digest" in error
          ? String(error.digest)
          : undefined,
      boundary: "global",
    });
  }, [error]);

  // Don't echo raw error messages to visitors.
  return (
    <html lang="en" className="min-h-full">
      <body className="min-h-full bg-white text-gray-900 antialiased dark:bg-gray-900 dark:text-gray-100">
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
              {/* A plain link, not next/link: the root layout is gone, so a
                  full page load is the safest way home. */}
              <a
                href="/"
                className="rounded-lg border border-gray-200 px-4 py-2 transition-colors hover:border-gray-300 dark:border-gray-700 dark:hover:border-gray-600"
              >
                Go home
              </a>
            </div>
          </div>
        </div>
      </body>
    </html>
  );
}
