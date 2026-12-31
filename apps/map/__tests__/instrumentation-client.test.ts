/**
 * `instrumentation-client.ts` runs its work at module scope, so each case here
 * re-imports it under `vi.resetModules()` with the env/hostname it wants.
 *
 * Two things are pinned: the privacy posture (session recording off unless
 * explicitly enabled; masking on in both autocapture and replay), and the
 * `environment` super-property — without it, prod and staging browser events
 * are byte-identical in PostHog, since one build is promoted unchanged across
 * environments and a build-time channel var therefore can't tell them apart.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { init, register } = vi.hoisted(() => ({
  init: vi.fn(),
  register: vi.fn(),
}));

vi.mock("posthog-js", () => ({ default: { init, register } }));

async function loadWith(
  env: Record<string, string | undefined>,
  hostname = "map.f3nation.com",
) {
  vi.resetModules();
  vi.doMock("~/env", () => ({ env }));
  Object.defineProperty(window, "location", {
    value: { hostname },
    writable: true,
  });
  await import("~/instrumentation-client");
}

describe("instrumentation-client", () => {
  beforeEach(() => {
    init.mockClear();
    register.mockClear();
  });

  it("does nothing at all when no PostHog key is configured", async () => {
    await loadWith({ NEXT_PUBLIC_POSTHOG_KEY: undefined });

    expect(init).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
  });

  it("initializes with masking on and session recording off by default", async () => {
    await loadWith({ NEXT_PUBLIC_POSTHOG_KEY: "phc_test" });

    expect(init).toHaveBeenCalledTimes(1);
    const [key, options] = init.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(key).toBe("phc_test");
    expect(options).toMatchObject({
      api_host: "https://paduebce.f3nation.com",
      ui_host: "https://us.posthog.com",
      disable_beacon: true,
      internal_or_test_user_hostname: null,
      defaults: "2026-08-30",
      capture_exceptions: true,
      mask_all_text: true,
      disable_session_recording: true,
      session_recording: { maskAllInputs: true, maskTextSelector: "*" },
    });
  });

  it.each(["$autocapture", "$dead_click"])(
    "removes hover text from %s events",
    async (name) => {
      await loadWith({ NEXT_PUBLIC_POSTHOG_KEY: "phc_test" });

      const [, options] = init.mock.calls[0] as [
        string,
        { before_send: (event: unknown) => unknown },
      ];
      const sent = options.before_send({
        event: name,
        properties: {
          $elements: [
            { tag_name: "div", attr__title: "12 Main St" },
            {
              tag_name: "button",
              attr__role: "combobox",
              attr__title: 'The "Tower", 12 Main St',
            },
          ],
          $elements_chain:
            'div:attr__title="12 Main St"nth-child="1";button:attr__role="combobox"attr__title="The \\"Tower\\", 12 Main St"nth-child="2"',
        },
      });
      expect(sent).toEqual({
        event: name,
        properties: {
          $elements: [
            { tag_name: "div" },
            { tag_name: "button", attr__role: "combobox" },
          ],
          $elements_chain:
            'div:nth-child="1";button:attr__role="combobox"nth-child="2"',
        },
      });
    },
  );

  it.each([
    ["a quote", 'The "Tower", 12 Main St'],
    ["backslashes before a quote", String.raw`The \\"Tower", 12 Main St`],
    ["a line break", "The Tower\n12 Main St"],
  ])("removes a whole title containing %s", async (_, title) => {
    await loadWith({ NEXT_PUBLIC_POSTHOG_KEY: "phc_test" });

    const [, options] = init.mock.calls[0] as [
      string,
      {
        before_send: (event: unknown) => {
          properties: { $elements_chain: string };
        };
      },
    ];
    // PostHog escapes quotes this way and leaves other backslashes alone.
    const escaped = title.replace(/"|\\"/g, '\\"');
    const sent = options.before_send({
      event: "$autocapture",
      properties: {
        $elements_chain: `button:attr__role="combobox"attr__title="${escaped}"nth-child="2"`,
      },
    });
    expect(sent.properties.$elements_chain).toBe(
      'button:attr__role="combobox"nth-child="2"',
    );
  });

  it("masks hover text, and no other attribute, in recordings", async () => {
    await loadWith({ NEXT_PUBLIC_POSTHOG_KEY: "phc_test" });

    const [, options] = init.mock.calls[0] as [
      string,
      {
        session_recording: {
          maskAttributeFn: (name: string, value: string) => string;
        };
      },
    ];
    const { maskAttributeFn } = options.session_recording;
    expect(maskAttributeFn("title", "12 Main St")).toBe("*");
    expect(maskAttributeFn("class", "flex")).toBe("flex");
  });

  it("throttles API-unavailable exceptions before they are sent", async () => {
    await loadWith({ NEXT_PUBLIC_POSTHOG_KEY: "phc_test" });

    const [, options] = init.mock.calls[0] as [
      string,
      { before_send: (event: unknown) => unknown },
    ];
    const event = {
      event: "$exception",
      properties: {
        $exception_list: [
          { type: "Error", value: "Could not reach the F3 Nation API" },
        ],
      },
    };
    expect(options.before_send(event)).toBe(event);
    expect(options.before_send(event)).toBeNull();
  });

  it("enables session recording only on an explicit 'true' flag", async () => {
    await loadWith({
      NEXT_PUBLIC_POSTHOG_KEY: "phc_test",
      NEXT_PUBLIC_POSTHOG_SESSION_RECORDING: "true",
    });

    const [, options] = init.mock.calls[0] as [string, Record<string, unknown>];
    expect(options.disable_session_recording).toBe(false);
    // Masking must survive the opt-in — the update-request form carries names
    // and emails.
    expect(options.session_recording).toEqual({
      maskAllInputs: true,
      maskTextSelector: "*",
      maskAttributeFn: expect.any(Function) as unknown,
    });
  });

  it("leaves recording disabled for any value other than 'true'", async () => {
    await loadWith({
      NEXT_PUBLIC_POSTHOG_KEY: "phc_test",
      NEXT_PUBLIC_POSTHOG_SESSION_RECORDING: "1",
    });

    const [, options] = init.mock.calls[0] as [string, Record<string, unknown>];
    expect(options.disable_session_recording).toBe(true);
  });

  it.each([
    ["map.f3nation.com", "prod"],
    ["staging.map.f3nation.com", "staging"],
    ["localhost", "local"],
    ["127.0.0.1", "local"],
    ["f3-map-pr-123-abc.a.run.app", "dev"],
  ])("tags %s as environment=%s", async (hostname, expected) => {
    await loadWith({ NEXT_PUBLIC_POSTHOG_KEY: "phc_test" }, hostname);

    expect(register).toHaveBeenCalledWith({
      app: "map",
      environment: expected,
    });
  });
});
