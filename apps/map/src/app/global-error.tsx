"use client";

import { useEffect } from "react";
import { GeistMono } from "geist/font/mono";

import { cn } from "@acme/ui";
import { ErrorScreen } from "@acme/ui/status-screen";

import "~/app/globals.css";

import { handleBoundaryError } from "~/lib/handle-boundary-error";
import { montserrat } from "./fonts";

// Replaces the root layout when it throws, so it renders its own document
// and imports the global styles itself.
export default function GlobalError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    return handleBoundaryError(error);
  }, [error]);

  return (
    <html lang="en">
      <body
        className={cn(
          "bg-background font-sans text-foreground antialiased",
          montserrat.variable,
          GeistMono.variable,
        )}
      >
        <ErrorScreen error={error} onRetry={retry} className="h-dvh" />
      </body>
    </html>
  );
}
