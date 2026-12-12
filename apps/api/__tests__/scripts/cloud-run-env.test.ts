// @vitest-environment node

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(
  new URL("../../scripts/cloud-run-env.sh", import.meta.url),
);

function shellQuote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

const PROXY_SECRET = "synthetic-proxy-secret-".padEnd(32, "x");

function runWithFailingEnvRead() {
  const root = mkdtempSync(join(tmpdir(), "api-cloud-run-env-"));
  try {
    const app = join(root, "apps", "api");
    const script = join(app, "scripts", "cloud-run-env.sh");
    const bin = join(root, "bin");
    const callsFile = join(root, "gcloud-calls.jsonl");
    const recorder = join(root, "record-gcloud.mjs");
    mkdirSync(join(app, "scripts"), { recursive: true });
    mkdirSync(bin);
    copyFileSync(SCRIPT, script);
    writeFileSync(
      join(app, ".env.cloud-run.staging"),
      [
        `API_KEY=${shellQuote("synthetic-api-key")}`,
        `PROXY_CLIENT_IP_SECRET=${shellQuote(PROXY_SECRET)}`,
        "AUTH_TRUSTED_ISSUERS=https://auth.example.invalid",
        "AUTH_TRUSTED_CLIENT_IDS=synthetic-client",
        "",
      ].join("\n"),
    );
    // Record arguments only. A json env describe fails; every other call
    // succeeds, so a describe that runs after a secret push is visible here.
    writeFileSync(
      recorder,
      `import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(args) + "\\n");
const formatFlag = args.find((arg) => arg === "--format" || arg.startsWith("--format="));
const format = formatFlag === "--format"
  ? (args[args.indexOf("--format") + 1] ?? "")
  : (formatFlag ?? "").slice("--format=".length);
if (
  args.slice(0, 3).join(" ") === "run services describe" &&
  format.startsWith("json(")
) {
  process.exit(1);
}
`,
    );
    writeFileSync(
      join(bin, "gcloud"),
      `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(recorder)} "$@"\n`,
      { mode: 0o755 },
    );

    const result = spawnSync("bash", [script, "--env", "staging"], {
      cwd: root,
      env: {
        NODE_ENV: "test",
        HOME: root,
        PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        LC_ALL: "C",
      },
      encoding: "utf8",
      timeout: 10_000,
    });
    const calls = existsSync(callsFile)
      ? readFileSync(callsFile, "utf8")
          .trim()
          .split("\n")
          .filter((line) => line.length > 0)
          .map((line) => JSON.parse(line) as string[])
      : [];
    return { ...result, calls };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("cloud-run-env reads the service before pushing secrets", () => {
  beforeAll(() => {
    const probe = spawnSync("bash", ["-c", "echo ${BASH_VERSINFO[0]}"], {
      encoding: "utf8",
      timeout: 5_000,
    });
    const major = Number(probe.stdout.trim());
    if (probe.status !== 0 || !Number.isInteger(major) || major < 4) {
      throw new Error(
        `cloud-run-env tests need Bash 4+ first on PATH (found ${probe.stdout.trim() || "none"})`,
      );
    }
  });

  it("stops before any secret version is added when the env read fails", () => {
    const result = runWithFailingEnvRead();
    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    const added = result.calls.filter(
      (args) => args.slice(0, 3).join(" ") === "secrets versions add",
    );
    expect(added).toEqual([]);
    expect(result.stderr).toContain("Could not read env vars");
  });
});
