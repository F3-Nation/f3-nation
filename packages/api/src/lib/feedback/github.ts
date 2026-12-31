import type { KeyObject } from "node:crypto";
import { createPrivateKey } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { SignJWT } from "jose";
import { z } from "zod";

import type { FeedbackType } from "@acme/validators/feedback";

import { logError } from "../../logger";
import { getAdminUserUrl } from "../admin-url";
import type {
  Feedback,
  FeedbackDestination,
  FeedbackSubmitter,
  FeedbackTicket,
} from "./destination";
import { ticketNotCreated, ticketUnconfirmed } from "./destination";
import { removeContactDetails, toCodeBlock } from "./public-text";

const API_URL = "https://api.github.com";

// Covers both requests. A caller must wait longer than this for the API's
// answer, or it never hears whether the ticket was created.
const TIMEOUT_MS = 8_000;

const MAX_TITLE_TEXT = 80;

const TYPE_NAMES: Record<FeedbackType, string> = {
  bug: "Bug",
  idea: "Idea",
  question: "Question",
  other: "Other",
};

const APP_LABELS = new Map([
  ["map", "app: map"],
  ["admin", "app: admin"],
  ["me", "app: me"],
]);

const tokenSchema = z.object({ token: z.string().min(1) });
const issueSchema = z.object({ number: z.number().int(), html_url: z.url() });

export interface GitHubConfig {
  /** `owner/name` */
  repository: string;
  appId: string;
  installationId: string;
  /** PEM, as GitHub issues it. */
  privateKey: string;
}

const describeSubmitter = (submitter: FeedbackSubmitter): string => {
  if (submitter.kind === "apiKey") return `API key ${submitter.apiKeyId}`;
  const name = `F3 user ${submitter.userId}`;
  const url = getAdminUserUrl(submitter.userId);
  return url ? `[${name}](${url})` : name;
};

/** Says whose message was lost, without their name or email. */
const submitterIdOf = (submitter: FeedbackSubmitter) =>
  submitter.kind === "user"
    ? { userId: submitter.userId }
    : { apiKeyId: submitter.apiKeyId };

/** What tells a rate limit from a missing permission in a refusal. */
const refusalOf = ({ headers }: Response) => ({
  githubRequestId: headers.get("x-github-request-id"),
  rateLimitRemaining: headers.get("x-ratelimit-remaining"),
  retryAfter: headers.get("retry-after"),
});

const titleOf = ({ type, message }: Feedback): string => {
  const [firstLine = ""] = removeContactDetails(message).split(/[\r\n]/);
  // By code point, so the cut can't split a surrogate pair into a broken character.
  const characters = Array.from(firstLine);
  const text =
    characters.length > MAX_TITLE_TEXT
      ? `${characters.slice(0, MAX_TITLE_TEXT - 1).join("")}…`
      : firstLine;
  return `Feedback (${TYPE_NAMES[type]}): ${text}`;
};

const bodyOf = (feedback: Feedback): string => {
  const { type, app, appVersion, page, browser, screen } = feedback;
  const details = [
    `Type: ${TYPE_NAMES[type]}`,
    `App: ${appVersion ? `${app} ${appVersion}` : app}`,
    page && `Page: ${removeContactDetails(page)}`,
    browser && `Browser: ${removeContactDetails(browser)}`,
    screen && `Screen: ${screen}`,
  ].filter(Boolean);
  return [
    `**From:** ${describeSubmitter(feedback.submitter)}`,
    toCodeBlock(removeContactDetails(feedback.message)),
    toCodeBlock(details.join("\n")),
  ].join("\n\n");
};

/**
 * Creates an issue as a GitHub App. The issue may be public, so it identifies
 * the submitter by id and holds no name or contact detail from their account.
 */
export class GitHubDestination implements FeedbackDestination {
  private readonly key: KeyObject;

  constructor(private readonly config: GitHubConfig) {
    this.key = createPrivateKey(config.privateKey);
    // GitHub accepts only RS256 signatures.
    if (this.key.asymmetricKeyType !== "rsa") {
      throw new ORPCError("INTERNAL_SERVER_ERROR", {
        message: "The GitHub App's private key is not an RSA key",
      });
    }
  }

  async submit(feedback: Feedback): Promise<FeedbackTicket> {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const submitterId = submitterIdOf(feedback.submitter);
    const token = await this.signIn(submitterId, signal);
    return this.createIssue(feedback, submitterId, token, signal);
  }

  /** Nothing has been created yet, so every failure here is a definite one. */
  private async signIn(
    submitterId: ReturnType<typeof submitterIdOf>,
    signal: AbortSignal,
  ): Promise<string> {
    let status: number | undefined;
    try {
      const response = await this.post(
        `/app/installations/${this.config.installationId}/access_tokens`,
        await this.appJwt(),
        {
          repositories: [this.config.repository.split("/")[1]],
          permissions: { issues: "write" },
        },
        signal,
      );
      status = response.status;
      if (response.ok) return tokenSchema.parse(await response.json()).token;
      logError("api.feedback.github_failed", {
        step: "sign_in",
        status,
        ...refusalOf(response),
        ...submitterId,
      });
    } catch (error) {
      logError(
        "api.feedback.github_failed",
        { step: "sign_in", status, ...submitterId },
        error,
      );
    }
    throw ticketNotCreated();
  }

  private async createIssue(
    feedback: Feedback,
    submitterId: ReturnType<typeof submitterIdOf>,
    token: string,
    signal: AbortSignal,
  ): Promise<FeedbackTicket> {
    let status: number | undefined;
    try {
      const response = await this.post(
        `/repos/${this.config.repository}/issues`,
        token,
        {
          title: titleOf(feedback),
          body: bodyOf(feedback),
          labels: ["feedback", APP_LABELS.get(feedback.app)].filter(Boolean),
        },
        signal,
      );
      status = response.status;
      if (response.ok) {
        const issue = issueSchema.parse(await response.json());
        return { reference: `#${issue.number}`, url: issue.html_url };
      }
      // Never the response body: it can repeat what the person wrote.
      logError("api.feedback.github_failed", {
        step: "issue",
        status,
        ...refusalOf(response),
        ...submitterId,
      });
    } catch (error) {
      logError(
        "api.feedback.github_failed",
        { step: "issue", status, ...submitterId },
        error,
      );
    }
    // Only a redirect or a 4xx is a clear refusal. After a server error, a
    // timeout or an unreadable reply, the issue may exist.
    throw status !== undefined && status >= 300 && status < 500
      ? ticketNotCreated()
      : ticketUnconfirmed();
  }

  private async appJwt(): Promise<string> {
    // Issued a minute ago, as GitHub advises, in case its clock is behind.
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT()
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(this.config.appId)
      .setIssuedAt(now - 60)
      .setExpirationTime(now + 5 * 60)
      .sign(this.key);
  }

  private post(
    path: string,
    bearer: string,
    body: unknown,
    signal: AbortSignal,
  ): Promise<Response> {
    return fetch(`${API_URL}${path}`, {
      method: "POST",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json",
        "user-agent": "F3NationAPI",
        "x-github-api-version": "2022-11-28",
      },
      body: JSON.stringify(body),
      // GitHub redirects a renamed repository, and following a 301 or 302
      // turns this POST into a GET that creates nothing.
      redirect: "manual",
      signal,
    });
  }
}
