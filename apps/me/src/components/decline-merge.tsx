"use client";

import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@acme/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@acme/ui/card";

type View =
  | { step: "loading" | "invalid" | "failed" | "declined" }
  | { step: "open"; keptEmail: string; keptF3Name: string | null }
  | { step: "closed"; merged: boolean };

const post = (path: string, token: string) =>
  fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  });

const loadView = async (token: string): Promise<View> => {
  if (!token) return { step: "invalid" };
  try {
    const response = await post("/api/account-merge/decline/view", token);
    if (response.status === 404) return { step: "invalid" };
    if (!response.ok) return { step: "failed" };
    const data = (await response.json()) as {
      status: string;
      keptEmail: string | null;
      keptF3Name: string | null;
    };
    if (data.status === "declined") return { step: "declined" };
    if (data.status !== "open" || data.keptEmail === null)
      return { step: "closed", merged: data.status === "completed" };
    return {
      step: "open",
      keptEmail: data.keptEmail,
      keptF3Name: data.keptF3Name,
    };
  } catch {
    return { step: "failed" };
  }
};

const declineView = async (token: string): Promise<View> => {
  const response = await post("/api/account-merge/decline", token).catch(
    () => null,
  );
  if (response?.ok) return { step: "declined" };
  // It closed since the page loaded, or this decline was saved and the answer
  // got lost. The request itself says which.
  const now = await loadView(token);
  return now.step === "open" ? { step: "failed" } : now;
};

export function DeclineMerge() {
  const [view, setView] = useState<View>({ step: "loading" });
  const token = useRef("");

  const run = useCallback(async (ask: (token: string) => Promise<View>) => {
    const asked = token.current;
    const answer = await ask(asked);
    // Another link may have been opened in this tab meanwhile.
    if (token.current === asked) setView(answer);
  }, []);

  useEffect(() => {
    const readToken = () => {
      const found = new URLSearchParams(window.location.hash.slice(1)).get(
        "token",
      );
      if (!found) return false;
      token.current = found;
      // Keep the token out of the address bar and browser history.
      window.history.replaceState(null, "", window.location.pathname);
      return true;
    };
    // A link opened in a tab already on this page changes only the fragment,
    // so the browser doesn't load the page again.
    const onHashChange = () => {
      if (!readToken()) return;
      setView({ step: "loading" });
      void run(loadView);
    };
    readToken();
    void run(loadView);
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [run]);

  const start = (ask: (token: string) => Promise<View>) => {
    setView({ step: "loading" });
    void run(ask);
  };

  const screens: Record<View["step"], () => [string, ReactNode]> = {
    loading: () => ["One moment…", null],
    invalid: () => [
      "This link doesn't work",
      <p key="text">Open the link from the email again.</p>,
    ],
    failed: () => [
      "Something went wrong",
      <div key="text" className="flex flex-col gap-4">
        <p>We couldn&apos;t reach F3 Nation. Try again in a moment.</p>
        <Button onClick={() => start(loadView)}>Try again</Button>
      </div>,
    ],
    declined: () => [
      "The merge is declined",
      <p key="text">
        Your account was not changed. We told the person who asked, and F3
        Nation IT. You can close this page.
      </p>,
    ],
    closed: () => [
      "This request is closed",
      <p key="text">
        {view.step === "closed" && view.merged
          ? "The accounts were already merged. If that wasn't you, contact F3 Nation support."
          : "The request was cancelled or has expired. Your account was not changed."}
      </p>,
    ],
    open: () => [
      "Stop this account merge?",
      view.step === "open" && (
        <div key="text" className="flex flex-col gap-4">
          <p className="[overflow-wrap:anywhere]">
            <strong>{view.keptF3Name ?? view.keptEmail}</strong>
            {view.keptF3Name && ` (${view.keptEmail})`} asked to merge your F3
            account into theirs, which deletes yours.
          </p>
          <p>If that wasn&apos;t you, decline it.</p>
          <Button variant="destructive" onClick={() => start(declineView)}>
            This wasn&apos;t me. Decline the merge
          </Button>
        </div>
      ),
    ],
  };
  const [title, content] = screens[view.step]();

  return (
    <Card className="w-full max-w-md" aria-live="polite">
      <CardHeader>
        <CardTitle className="text-2xl">{title}</CardTitle>
      </CardHeader>
      {content && <CardContent>{content}</CardContent>}
    </Card>
  );
}
