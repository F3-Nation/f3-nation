"use client";

import { useState } from "react";

import { Button } from "@acme/ui/button";
import { Input } from "@acme/ui/input";
import { Label } from "@acme/ui/label";
import { Spinner } from "@acme/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@acme/ui/tabs";

import { useAuth } from "~/utils/hooks/use-auth";
import { MergeRequests } from "./merge-requests";
import { RetiredEmails } from "./retired-emails";

const VIEWS = [
  { value: "open", label: "Open" },
  { value: "declined", label: "Declined" },
  { value: "expired", label: "Expired" },
  { value: "retired", label: "Merged-away emails" },
] as const;
type View = (typeof VIEWS)[number]["value"];

export const AccountMergesContent = () => {
  const { isNationAdmin, status } = useAuth();
  const [view, setView] = useState<View>("open");
  const [search, setSearch] = useState("");

  if (status === "loading") return <Spinner text="Loading session" />;
  if (status !== "authenticated" || !isNationAdmin)
    return (
      <p className="text-sm text-muted-foreground">
        Only F3 Nation admins can manage account merges.
      </p>
    );

  // Starts each view and search on its first page.
  const key = `${view}:${search}`;
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="hidden text-2xl font-semibold lg:block">
          Account Merges
        </h1>
        <p className="text-sm text-muted-foreground">
          Help PAX who are merging their F3 accounts and can&apos;t do it alone.
        </p>
      </div>
      <Tabs value={view} onValueChange={(value) => setView(value as View)}>
        <TabsList className="h-auto flex-wrap justify-start">
          {VIEWS.map(({ value, label }) => (
            <TabsTrigger key={value} value={value}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <form
        className="flex flex-col gap-2 sm:max-w-md"
        onSubmit={(event) => {
          event.preventDefault();
          const text = new FormData(event.currentTarget).get("search");
          setSearch(typeof text === "string" ? text.trim() : "");
        }}
      >
        <Label htmlFor="merge-search">Email</Label>
        <div className="flex gap-2">
          <Input
            id="merge-search"
            name="search"
            type="search"
            maxLength={320}
            placeholder="All or part of an email"
          />
          <Button type="submit" variant="outline">
            Search
          </Button>
        </div>
      </form>
      {view === "retired" ? (
        <RetiredEmails key={key} search={search} />
      ) : (
        <MergeRequests key={key} status={view} search={search} />
      )}
    </div>
  );
};
