"use client";

import { useState } from "react";

import {
  primaryButtonClass,
  secondaryButtonClass,
} from "~/app/components/auth-card";
import { authClient } from "~/lib/auth-client";

export default function SignOutButton() {
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function signOut() {
    setPending(true);
    setError("");
    try {
      const { error: signOutError } = await authClient.signOut();
      if (signOutError) {
        setError("Couldn't sign out. Try again.");
        return;
      }
      window.location.assign("/");
    } catch {
      setError("Couldn't sign out. Try again.");
    } finally {
      setPending(false);
    }
  }

  if (!confirming) {
    return (
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className={primaryButtonClass}
      >
        Sign out
      </button>
    );
  }

  return (
    <div className="space-y-4 rounded-md border border-destructive/50 bg-destructive/5 p-5">
      <p className="text-base font-medium text-destructive">
        Web apps sign you out within an hour. Mobile apps stay signed in until
        you sign out in the app.
      </p>
      {error && (
        <p role="alert" className="text-base text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-3">
        <button
          type="button"
          disabled={pending}
          onClick={() => void signOut()}
          className={primaryButtonClass}
        >
          Sign out
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => setConfirming(false)}
          className={secondaryButtonClass}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
