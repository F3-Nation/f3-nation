import { env } from "@acme/env";

const ME_URL_BY_CHANNEL: Partial<
  Record<typeof env.NEXT_PUBLIC_CHANNEL, string>
> = {
  prod: "https://me.f3nation.com",
  staging: "https://staging.me.f3nation.com",
};

/** Base URL of the Me app, for links in emails, without a trailing slash. */
const getMeUrl = () =>
  env.NEXT_PUBLIC_ME_URL?.replace(/\/+$/, "") ??
  ME_URL_BY_CHANNEL[env.NEXT_PUBLIC_CHANNEL] ??
  "http://localhost:3003";

/**
 * The "This wasn't me" page. The token is in the fragment, which browsers never
 * send, so it stays out of every server's request log.
 */
export const getDeclineUrl = (token: string) =>
  `${getMeUrl()}/account-merge/decline#token=${encodeURIComponent(token)}`;
