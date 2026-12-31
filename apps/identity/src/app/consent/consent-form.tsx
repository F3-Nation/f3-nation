"use client";

import { useState } from "react";

import {
  AuthCard,
  primaryButtonClass,
  secondaryButtonClass,
} from "~/app/components/auth-card";
import { authClient } from "~/lib/auth-client";

const SCOPE_LABELS: Record<string, string> = {
  openid: "Know who you are",
  profile: "See your F3 name and picture",
  email: "See your email address",
  offline_access: "Stay signed in when you're not using it",
};

/**
 * Shown when an app asks with `prompt=consent`, and the first time someone
 * signs in to a mobile app; web and browser apps skip consent otherwise. The
 * answer goes to the provider, which finishes the authorization request.
 */
export function ConsentForm({
  clientName,
  scopes,
}: {
  clientName: string | null;
  scopes: string[];
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function answer(accept: boolean) {
    setPending(true);
    setError("");
    let navigating = false;
    try {
      const { error: consentError } = await authClient.oauth2.consent({
        accept,
      });
      if (consentError) {
        setError(
          "This request expired. Go back to the app you came from and try again.",
        );
        return;
      }
      navigating = true;
    } catch {
      setError("Something went wrong. Try again.");
    } finally {
      if (!navigating) setPending(false);
    }
  }

  return (
    <AuthCard
      title="Allow access?"
      subtitle={
        <>
          <strong>{clientName ?? "An app"}</strong> wants to use your F3 account
          to:
        </>
      }
    >
      <ul className="list-disc space-y-1 pl-6 text-base">
        {scopes.map((scope) => (
          <li key={scope}>{SCOPE_LABELS[scope] ?? scope}</li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="text-base text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-3">
        <button
          type="button"
          disabled={pending}
          className={primaryButtonClass}
          onClick={() => void answer(true)}
        >
          Allow
        </button>
        <button
          type="button"
          disabled={pending}
          className={secondaryButtonClass}
          onClick={() => void answer(false)}
        >
          Deny
        </button>
      </div>
    </AuthCard>
  );
}
