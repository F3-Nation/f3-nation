import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createFeedbackDestination } from "./feedback-config";
import { GitHubDestination } from "./lib/feedback/github";
import { LocalDestination } from "./lib/feedback/local";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const github = {
  FEEDBACK_DESTINATION: "github",
  FEEDBACK_GITHUB_REPOSITORY: "F3-Nation/feedback-test",
  FEEDBACK_GITHUB_APP_ID: "123",
  FEEDBACK_GITHUB_INSTALLATION_ID: "456",
  FEEDBACK_GITHUB_PRIVATE_KEY: privateKey
    .export({
      type: "pkcs1",
      format: "pem",
    })
    .toString(),
  NEXT_PUBLIC_CHANNEL: "prod",
};

describe("createFeedbackDestination", () => {
  it.each([undefined, "", " "])("has none when the setting is %j", (value) => {
    expect(
      createFeedbackDestination({
        FEEDBACK_DESTINATION: value,
        NEXT_PUBLIC_CHANNEL: "prod",
      }),
    ).toBeNull();
  });

  it("uses GitHub, in production too", () => {
    expect(createFeedbackDestination(github)).toBeInstanceOf(GitHubDestination);
  });

  it.each([
    "FEEDBACK_GITHUB_REPOSITORY",
    "FEEDBACK_GITHUB_APP_ID",
    "FEEDBACK_GITHUB_INSTALLATION_ID",
    "FEEDBACK_GITHUB_PRIVATE_KEY",
  ])("throws, naming it, when GitHub is chosen without %s", (name) => {
    expect(() =>
      createFeedbackDestination({ ...github, [name]: undefined }),
    ).toThrow(name);
  });

  it.each([
    "https://github.com/F3-Nation/x",
    "F3-Nation",
    "./x",
    "../x",
    "F3-Nation/.",
    "F3-Nation/..",
  ])("throws for the repository %j, which isn't owner/name", (repository) => {
    expect(() =>
      createFeedbackDestination({
        ...github,
        FEEDBACK_GITHUB_REPOSITORY: repository,
      }),
    ).toThrow("FEEDBACK_GITHUB_REPOSITORY");
  });

  it("accepts a repository name that holds periods", () => {
    expect(
      createFeedbackDestination({
        ...github,
        FEEDBACK_GITHUB_REPOSITORY: "F3-Nation/.github",
      }),
    ).toBeInstanceOf(GitHubDestination);
  });

  it.each([
    ["FEEDBACK_GITHUB_APP_ID", "not an id"],
    ["FEEDBACK_GITHUB_INSTALLATION_ID", "45x"],
    [
      "FEEDBACK_GITHUB_PRIVATE_KEY",
      generateKeyPairSync("ec", { namedCurve: "P-256" })
        .privateKey.export({ type: "pkcs8", format: "pem" })
        .toString(),
    ],
  ])("throws, naming it, for a malformed %s", (name, value) => {
    expect(() =>
      createFeedbackDestination({ ...github, [name]: value }),
    ).toThrow(name);
  });

  it("accepts the App's client ID", () => {
    expect(
      createFeedbackDestination({
        ...github,
        FEEDBACK_GITHUB_APP_ID: "Iv23liAbC123",
      }),
    ).toBeInstanceOf(GitHubDestination);
  });

  it("throws for a private key it can't read, without repeating it", () => {
    const create = () =>
      createFeedbackDestination({
        ...github,
        FEEDBACK_GITHUB_PRIVATE_KEY: "hunter2",
      });

    expect(create).toThrow("FEEDBACK_GITHUB_PRIVATE_KEY");
    expect(create).not.toThrow("hunter2");
  });

  it("throws for an unknown destination", () => {
    expect(() =>
      createFeedbackDestination({
        FEEDBACK_DESTINATION: "gihub",
        NEXT_PUBLIC_CHANNEL: "local",
      }),
    ).toThrow("FEEDBACK_DESTINATION");
  });

  it("uses the stand-in outside production, and it returns a reference", async () => {
    const destination = createFeedbackDestination({
      FEEDBACK_DESTINATION: "local",
      NEXT_PUBLIC_CHANNEL: "local",
    });

    expect(destination).toBeInstanceOf(LocalDestination);
    const ticket = await destination!.submit({
      type: "bug",
      message: "x",
      app: "map",
      submitter: { kind: "apiKey", apiKeyId: 1, email: "a@example.test" },
    });
    expect(ticket.reference).toMatch(/^LOCAL-[0-9a-f]{8}$/);
    expect(ticket.url).toBeUndefined();
  });

  it.each(["prod", undefined])(
    "throws for the stand-in on channel %j",
    (channel) => {
      expect(() =>
        createFeedbackDestination({
          FEEDBACK_DESTINATION: "local",
          NEXT_PUBLIC_CHANNEL: channel,
        }),
      ).toThrow("FEEDBACK_DESTINATION");
    },
  );
});

describe("getFeedbackDestination", () => {
  afterEach(() => {
    vi.doUnmock("@acme/env");
    vi.resetModules();
  });

  const load = async (env: Record<string, string>) => {
    vi.resetModules();
    vi.doMock("@acme/env", () => ({ env }));
    const { getFeedbackDestination } = await import("./feedback-config");
    return getFeedbackDestination();
  };

  it("returns the destination the environment names", async () => {
    const destination = await load({
      FEEDBACK_DESTINATION: "local",
      NEXT_PUBLIC_CHANNEL: "local",
    });

    expect(destination?.constructor.name).toBe("LocalDestination");
  });

  it("returns nothing when the environment names none", async () => {
    await expect(load({ NEXT_PUBLIC_CHANNEL: "prod" })).resolves.toBeNull();
  });

  it("fails as the API loads, not on the first submission", async () => {
    await expect(
      load({ FEEDBACK_DESTINATION: "local", NEXT_PUBLIC_CHANNEL: "prod" }),
    ).rejects.toThrow("FEEDBACK_DESTINATION");
  });
});
