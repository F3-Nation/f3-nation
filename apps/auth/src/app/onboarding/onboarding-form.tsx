"use client";

import { useState } from "react";

import {
  AuthCard,
  inputClass,
  primaryButtonClass,
} from "~/app/components/auth-card";
import { RegionPicker } from "~/app/components/region-picker";
import type { Region } from "~/app/components/region-picker";
import { authClient } from "~/lib/auth-client";
import type { OnboardingProfile } from "~/lib/onboarding";
import { saveOnboardingAction } from "./actions";

const EMPTY: OnboardingProfile = {
  f3Name: "",
  firstName: "",
  lastName: "",
  phone: "",
  emergencyContact: "",
  emergencyPhone: "",
  emergencyNotes: "",
  homeRegionId: null,
};

type TextField = Exclude<keyof OnboardingProfile, "homeRegionId">;

const EXPIRED_MESSAGE =
  "This sign-in took too long and expired. Go back to the F3 app you came from and sign in again. Your details are saved.";

export function OnboardingForm({
  accountId,
  initial,
  regions,
}: {
  /** The signed-in user the page was rendered for. */
  accountId: string;
  initial: OnboardingProfile | null;
  regions: Region[];
}) {
  const start = initial ?? EMPTY;
  const [values, setValues] = useState(start);
  const startRegion = regions.find((r) => r.id === start.homeRegionId);
  const [regionId, setRegionId] = useState<number | "">(startRegion?.id ?? "");
  const [regionSearch, setRegionSearch] = useState(startRegion?.name ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  function field(name: TextField) {
    return {
      id: name,
      name,
      value: values[name],
      onChange: (
        e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
      ) => setValues((v) => ({ ...v, [name]: e.target.value })),
      className: inputClass,
    };
  }

  async function submit() {
    if (!values.firstName.trim() || !values.lastName.trim()) {
      setError("Enter your first and last name.");
      return;
    }
    setPending(true);
    setError("");
    let navigating = false;
    try {
      const saved = await saveOnboardingAction(accountId, {
        ...values,
        homeRegionId: regionId === "" ? null : regionId,
      });
      if (!saved.ok) {
        if (saved.field === "homeRegionId") {
          setRegionId("");
          setRegionSearch("");
        }
        setError(saved.error);
        return;
      }
      // Finishes the authorization request that sent the user here. The
      // signed request expires with the authorization code lifetime.
      const { data, error: continueError } = await authClient.oauth2.continue({
        created: true,
      });
      if (continueError) {
        setError(EXPIRED_MESSAGE);
        return;
      }
      navigating = true;
      // The client's redirect plugin follows `{ redirect: true, url }`; the
      // generated types don't describe that response.
      if ((data as { redirect?: unknown } | null)?.redirect !== true) {
        window.location.assign("/");
      }
    } catch {
      setError("Something went wrong. Try again.");
    } finally {
      if (!navigating) setPending(false);
    }
  }

  return (
    <AuthCard
      title="Welcome to F3"
      subtitle="Tell us who you are. Only your first and last name are required."
    >
      <form
        noValidate
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="grid gap-5 sm:grid-cols-2">
          <div>
            <label
              htmlFor="firstName"
              className="mb-2 block text-base font-medium"
            >
              First name
            </label>
            <input {...field("firstName")} autoComplete="given-name" required />
          </div>
          <div>
            <label
              htmlFor="lastName"
              className="mb-2 block text-base font-medium"
            >
              Last name
            </label>
            <input {...field("lastName")} autoComplete="family-name" required />
          </div>
        </div>
        <div>
          <label htmlFor="f3Name" className="mb-2 block text-base font-medium">
            F3 name <span className="text-muted-foreground">(optional)</span>
          </label>
          <input
            {...field("f3Name")}
            placeholder="Given at your first workout"
          />
        </div>
        {regions.length > 0 && (
          <RegionPicker
            regions={regions}
            value={regionId}
            onChange={setRegionId}
            search={regionSearch}
            onSearchChange={setRegionSearch}
            inputClass={inputClass}
            placeholder="Search for your home region (optional)"
          />
        )}
        <div>
          <label htmlFor="phone" className="mb-2 block text-base font-medium">
            Phone <span className="text-muted-foreground">(optional)</span>
          </label>
          <input {...field("phone")} type="tel" autoComplete="tel" />
        </div>
        <div>
          <label
            htmlFor="emergencyContact"
            className="mb-2 block text-base font-medium"
          >
            Emergency contact{" "}
            <span className="text-muted-foreground">(optional)</span>
          </label>
          <input {...field("emergencyContact")} />
        </div>
        <div>
          <label
            htmlFor="emergencyPhone"
            className="mb-2 block text-base font-medium"
          >
            Emergency phone{" "}
            <span className="text-muted-foreground">(optional)</span>
          </label>
          <input {...field("emergencyPhone")} type="tel" />
        </div>
        <div>
          <label
            htmlFor="emergencyNotes"
            className="mb-2 block text-base font-medium"
          >
            Emergency notes{" "}
            <span className="text-muted-foreground">(optional)</span>
          </label>
          <textarea {...field("emergencyNotes")} rows={3} />
          <p className="mt-2 text-sm text-muted-foreground">
            Who can see your emergency details is set in Me.
          </p>
        </div>
        {error && (
          <p role="alert" className="text-base text-destructive">
            {error}
          </p>
        )}
        <button type="submit" disabled={pending} className={primaryButtonClass}>
          {pending ? "Saving..." : "Continue"}
        </button>
      </form>
    </AuthCard>
  );
}
