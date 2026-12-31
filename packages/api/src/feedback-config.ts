import { env } from "@acme/env";

import type { FeedbackDestination } from "./lib/feedback/destination";
import { GitHubDestination } from "./lib/feedback/github";
import { LocalDestination } from "./lib/feedback/local";

type FeedbackEnv = Partial<
  Record<
    | "FEEDBACK_DESTINATION"
    | "FEEDBACK_GITHUB_REPOSITORY"
    | "FEEDBACK_GITHUB_APP_ID"
    | "FEEDBACK_GITHUB_INSTALLATION_ID"
    | "FEEDBACK_GITHUB_PRIVATE_KEY"
    | "NEXT_PUBLIC_CHANNEL",
    string
  >
>;

const createGitHubDestination = (values: FeedbackEnv): FeedbackDestination => {
  const required = (name: keyof FeedbackEnv): string => {
    const value = values[name]?.trim();
    if (!value) {
      throw new Error(
        `${name} is required when FEEDBACK_DESTINATION is github`,
      );
    }
    return value;
  };
  const repository = required("FEEDBACK_GITHUB_REPOSITORY");
  // A segment of only `.` or `..` would change the path of GitHub's URL.
  if (!/^(?!\.{1,2}\/)[\w.-]+\/(?!\.{1,2}$)[\w.-]+$/.test(repository)) {
    throw new Error("FEEDBACK_GITHUB_REPOSITORY must be owner/name");
  }
  const appId = required("FEEDBACK_GITHUB_APP_ID");
  // GitHub also accepts the App's client ID, which has letters and dots.
  if (!/^[\w.]+$/.test(appId)) {
    throw new Error("FEEDBACK_GITHUB_APP_ID must be an App ID or client ID");
  }
  const installationId = required("FEEDBACK_GITHUB_INSTALLATION_ID");
  if (!/^\d+$/.test(installationId)) {
    throw new Error("FEEDBACK_GITHUB_INSTALLATION_ID must be a number");
  }
  const config = {
    repository,
    appId,
    installationId,
    privateKey: required("FEEDBACK_GITHUB_PRIVATE_KEY"),
  };
  try {
    return new GitHubDestination(config);
  } catch {
    throw new Error(
      "FEEDBACK_GITHUB_PRIVATE_KEY is not an RSA private key in PEM",
    );
  }
};

/**
 * Where feedback goes, or null when FEEDBACK_DESTINATION is unset and feedback
 * is off. Bad settings throw, so they fail the deploy at startup instead of
 * losing people's feedback later.
 */
export const createFeedbackDestination = (
  values: FeedbackEnv,
): FeedbackDestination | null => {
  const name = values.FEEDBACK_DESTINATION?.trim();
  if (!name) return null;
  if (name === "github") return createGitHubDestination(values);
  if (name !== "local") {
    throw new Error("FEEDBACK_DESTINATION must be github or local");
  }
  // The stand-in reports success and creates nothing. An unset channel is
  // treated as production.
  if (!values.NEXT_PUBLIC_CHANNEL || values.NEXT_PUBLIC_CHANNEL === "prod") {
    throw new Error("FEEDBACK_DESTINATION can't be local in production");
  }
  return new LocalDestination();
};

const destination = createFeedbackDestination(env);

export const getFeedbackDestination = (): FeedbackDestination | null =>
  destination;
