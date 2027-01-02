import type { Metadata } from "next";

import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in | F3 Nation" };

export default function SignInPage() {
  return <SignInForm />;
}
