import Link from "next/link";
import { headers } from "next/headers";

import { AuthCard, primaryButtonClass } from "~/app/components/auth-card";
import SignOutButton from "~/app/components/SignOutButton";
import { auth } from "~/lib/auth";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const session = await auth.api.getSession({ headers: await headers() });

  if (!session) {
    return (
      <AuthCard title="F3 Nation sign-in">
        <Link
          href="/sign-in"
          className={`${primaryButtonClass} block text-center`}
        >
          Sign in
        </Link>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="F3 Nation sign-in">
      <div className="space-y-2 text-center">
        <p className="text-base text-muted-foreground">Signed in as</p>
        {session.user.name && (
          <p className="text-xl font-medium">{session.user.name}</p>
        )}
        <p className="text-base text-muted-foreground">{session.user.email}</p>
      </div>
      <SignOutButton />
    </AuthCard>
  );
}
