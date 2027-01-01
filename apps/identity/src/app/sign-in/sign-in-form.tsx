"use client";

import { useState } from "react";

import {
  AuthCard,
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from "~/app/components/auth-card";
import { authClient } from "~/lib/auth-client";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const CODE_PATTERN = /^\d{6}$/;

/**
 * Email step, then code step. Inside an authorization request the page URL
 * carries the provider's signed query; authClient sends it with the sign-in,
 * and the provider answers with a redirect that resumes the request.
 */
export function SignInForm() {
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function sendCode() {
    const address = email.trim();
    if (!EMAIL_PATTERN.test(address)) {
      setError("Enter a valid email address.");
      return;
    }
    setPending(true);
    setError("");
    try {
      const { error: sendError } =
        await authClient.emailOtp.sendVerificationOtp({
          email: address,
          type: "sign-in",
        });
      if (sendError) {
        setError(sendError.message ?? "We couldn't send a code. Try again.");
        return;
      }
      setCode("");
      setStep("code");
    } catch {
      setError("Something went wrong. Try again.");
    } finally {
      setPending(false);
    }
  }

  async function signIn() {
    if (!CODE_PATTERN.test(code.trim())) {
      setError("Enter the 6-digit code from the email.");
      return;
    }
    setPending(true);
    setError("");
    let navigating = false;
    try {
      const { data, error: signInError } = await authClient.signIn.emailOtp({
        email: email.trim(),
        otp: code.trim(),
      });
      if (signInError) {
        setError(signInError.message ?? "That code didn't work.");
        return;
      }
      // Inside an authorization request the client follows the provider's
      // redirect itself; otherwise go to the signed-in page.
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

  if (step === "code") {
    return (
      <AuthCard
        title="Enter your code"
        subtitle={
          <>
            We sent a 6-digit code to <strong>{email.trim()}</strong>. It
            expires in 5 minutes.
          </>
        }
      >
        <form
          noValidate
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            void signIn();
          }}
        >
          <div>
            <label htmlFor="code" className="mb-2 block text-base font-medium">
              Code
            </label>
            <input
              id="code"
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className={inputClass}
            />
          </div>
          {error && (
            <p role="alert" className="text-base text-destructive">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={pending}
            className={primaryButtonClass}
          >
            {pending ? "Signing in..." : "Sign in"}
          </button>
          <button
            type="button"
            disabled={pending}
            className={secondaryButtonClass}
            onClick={() => {
              setError("");
              setStep("email");
            }}
          >
            Use a different email
          </button>
        </form>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Sign in to F3" subtitle="We'll email you a sign-in code.">
      <form
        noValidate
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          void sendCode();
        }}
      >
        <div>
          <label htmlFor="email" className="mb-2 block text-base font-medium">
            Email address
          </label>
          <input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className={inputClass}
          />
        </div>
        {error && (
          <p role="alert" className="text-base text-destructive">
            {error}
          </p>
        )}
        <button type="submit" disabled={pending} className={primaryButtonClass}>
          {pending ? "Sending..." : "Email me a code"}
        </button>
      </form>
    </AuthCard>
  );
}
