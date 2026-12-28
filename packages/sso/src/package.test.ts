import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import * as sso from "./index.js";

const manifest = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as {
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

describe("@f3nation/sso package", () => {
  // Any server, framework or not, installs this package; the Next.js parts
  // live in a separate package so nothing here pulls in a framework.
  it("depends only on openid-client and jose", () => {
    expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual([
      "jose",
      "openid-client",
    ]);
    expect(manifest.peerDependencies).toBeUndefined();
  });

  it("exports the client, session sealing, verifier and helpers", () => {
    expect(Object.keys(sso).sort()).toEqual([
      "SsoError",
      "createAccessTokenVerifier",
      "createSsoClient",
      "isSafeReturnPath",
      "sealSession",
      "unsealSession",
    ]);
  });
});
