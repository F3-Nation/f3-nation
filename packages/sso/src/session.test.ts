import { afterEach, describe, expect, it, vi } from "vitest";

import { sealSession, unsealSession } from "./session.js";

const SECRET = "a-session-secret-that-is-32-bytes!";
const OTHER = "another-session-secret-of-32-bytes";

afterEach(() => {
  vi.useRealTimers();
});

describe("sealSession / unsealSession", () => {
  it("round-trips the data", async () => {
    const data = { sub: "42", accessToken: "at", nested: { list: [1, 2] } };
    const sealed = await sealSession(data, SECRET, { maxAge: 60 });
    expect(sealed.split(".")).toHaveLength(5);
    expect(sealed).not.toContain("42");
    await expect(unsealSession(sealed, SECRET)).resolves.toEqual(data);
  });

  it("returns null for a tampered value", async () => {
    const sealed = await sealSession({ sub: "42" }, SECRET, { maxAge: 60 });
    const parts = sealed.split(".");
    const ciphertext = parts[3]!;
    parts[3] = `${ciphertext.startsWith("A") ? "B" : "A"}${ciphertext.slice(1)}`;
    await expect(unsealSession(parts.join("."), SECRET)).resolves.toBeNull();
  });

  it("returns null for a value sealed with another secret", async () => {
    const sealed = await sealSession({ sub: "42" }, OTHER, { maxAge: 60 });
    await expect(unsealSession(sealed, SECRET)).resolves.toBeNull();
  });

  it("returns null once maxAge has passed", async () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
    const sealed = await sealSession({ sub: "42" }, SECRET, { maxAge: 60 });
    vi.setSystemTime(new Date("2026-01-01T00:00:59Z"));
    await expect(unsealSession(sealed, SECRET)).resolves.toEqual({ sub: "42" });
    vi.setSystemTime(new Date("2026-01-01T00:01:01Z"));
    await expect(unsealSession(sealed, SECRET)).resolves.toBeNull();
  });

  it("returns null for something that isn't a sealed value", async () => {
    await expect(unsealSession("not-a-jwe", SECRET)).resolves.toBeNull();
  });

  it("refuses a secret shorter than 32 bytes", async () => {
    await expect(sealSession({}, "short", { maxAge: 60 })).rejects.toThrow(
      /32 bytes/,
    );
    await expect(unsealSession("x", "short")).rejects.toThrow(/32 bytes/);
  });

  it.each([0, -1, 1.5, Number.NaN])("refuses maxAge %s", async (maxAge) => {
    await expect(sealSession({}, SECRET, { maxAge })).rejects.toThrow(/maxAge/);
  });
});
