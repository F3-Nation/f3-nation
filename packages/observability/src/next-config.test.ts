import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockWithPostHogConfig } = vi.hoisted(() => ({
  mockWithPostHogConfig: vi.fn(),
}));

vi.mock("@posthog/nextjs-config", () => ({
  withPostHogConfig: mockWithPostHogConfig,
}));

import { withPostHogSourceMaps } from "./next-config.js";

describe("withPostHogSourceMaps", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the original NextConfig untouched when both key and project ID are unset", () => {
    const baseConfig = { output: "standalone" };

    const result = withPostHogSourceMaps(baseConfig, {
      releaseName: "f3-map",
      env: {},
    });

    expect(result).toBe(baseConfig);
    expect(mockWithPostHogConfig).not.toHaveBeenCalled();
  });

  it("wraps NextConfig with withPostHogConfig when both key and project ID are set", () => {
    const baseConfig = { output: "standalone" };
    const wrappedConfig = { output: "standalone", wrapped: true };
    mockWithPostHogConfig.mockReturnValue(wrappedConfig);

    const result = withPostHogSourceMaps(baseConfig, {
      releaseName: "f3-map",
      env: {
        POSTHOG_PERSONAL_API_KEY: "phx_test_key",
        POSTHOG_PROJECT_ID: "499486",
        RELEASE_VERSION: "7.12.0",
      },
    });

    expect(result).toBe(wrappedConfig);
    expect(mockWithPostHogConfig).toHaveBeenCalledTimes(1);
    expect(mockWithPostHogConfig).toHaveBeenCalledWith(baseConfig, {
      personalApiKey: "phx_test_key",
      projectId: "499486",
      host: "https://us.posthog.com",
      sourcemaps: {
        enabled: true,
        releaseName: "f3-map",
        releaseVersion: "7.12.0",
        deleteAfterUpload: true,
        failOnError: true,
      },
    });
  });

  it("throws when POSTHOG_PERSONAL_API_KEY is set without POSTHOG_PROJECT_ID", () => {
    expect(() =>
      withPostHogSourceMaps(
        { output: "standalone" },
        {
          releaseName: "f3-map",
          env: { POSTHOG_PERSONAL_API_KEY: "phx_test_key" },
        },
      ),
    ).toThrow(/POSTHOG_PROJECT_ID/);
    expect(mockWithPostHogConfig).not.toHaveBeenCalled();
  });

  it("throws when POSTHOG_PROJECT_ID is set without POSTHOG_PERSONAL_API_KEY", () => {
    expect(() =>
      withPostHogSourceMaps(
        { output: "standalone" },
        {
          releaseName: "f3-map",
          env: { POSTHOG_PROJECT_ID: "499486" },
        },
      ),
    ).toThrow(/POSTHOG_PERSONAL_API_KEY/);
    expect(mockWithPostHogConfig).not.toHaveBeenCalled();
  });

  it("treats whitespace-only credentials as unset", () => {
    const baseConfig = { output: "standalone" };

    const result = withPostHogSourceMaps(baseConfig, {
      releaseName: "f3-map",
      env: {
        POSTHOG_PERSONAL_API_KEY: "   ",
        POSTHOG_PROJECT_ID: "\n\t",
      },
    });

    expect(result).toBe(baseConfig);
    expect(mockWithPostHogConfig).not.toHaveBeenCalled();
  });

  it("omits releaseVersion when RELEASE_VERSION is unset and supports a custom host", () => {
    const baseConfig = { output: "standalone" };
    mockWithPostHogConfig.mockReturnValue(baseConfig);

    withPostHogSourceMaps(baseConfig, {
      releaseName: "f3-map",
      host: "https://eu.posthog.com",
      env: {
        POSTHOG_PERSONAL_API_KEY: " phx_test_key ",
        POSTHOG_PROJECT_ID: " 499486 ",
        RELEASE_VERSION: "   ",
      },
    });

    expect(mockWithPostHogConfig).toHaveBeenCalledWith(baseConfig, {
      personalApiKey: "phx_test_key",
      projectId: "499486",
      host: "https://eu.posthog.com",
      sourcemaps: {
        enabled: true,
        releaseName: "f3-map",
        deleteAfterUpload: true,
        failOnError: true,
      },
    });
  });

  it("reads from process.env when env option is omitted", () => {
    vi.stubEnv("POSTHOG_PERSONAL_API_KEY", "phx_env_key");
    vi.stubEnv("POSTHOG_PROJECT_ID", "12345");
    vi.stubEnv("RELEASE_VERSION", "9.9.9");
    try {
      const baseConfig = { output: "standalone" };
      const wrappedConfig = { output: "standalone", wrapped: true };
      mockWithPostHogConfig.mockReturnValue(wrappedConfig);

      const result = withPostHogSourceMaps(baseConfig, {
        releaseName: "f3-map",
      });

      expect(result).toBe(wrappedConfig);
      expect(mockWithPostHogConfig).toHaveBeenCalledWith(baseConfig, {
        personalApiKey: "phx_env_key",
        projectId: "12345",
        host: "https://us.posthog.com",
        sourcemaps: {
          enabled: true,
          releaseName: "f3-map",
          releaseVersion: "9.9.9",
          deleteAfterUpload: true,
          failOnError: true,
        },
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
