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

const SCRIPTS = [
  {
    name: "cloud-run-env.sh",
    scriptPath: fileURLToPath(
      new URL("../../scripts/cloud-run-env.sh", import.meta.url),
    ),
    serviceName: "identity",
    envFileName: (target: "prod" | "staging") => `.env.cloud-run.${target}`,
  },
] as const;

const GCLOUD_ENV_VARS_LIB = fileURLToPath(
  new URL("../../scripts/lib/gcloud-env-vars.sh", import.meta.url),
);

function shellQuote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function runScript(
  config: (typeof SCRIPTS)[number],
  target: "prod" | "staging",
  fileChannel: string | undefined,
  parentEnv: Record<string, string> = {},
  omit: string[] = [],
  extra: string[] = [],
) {
  const root = mkdtempSync(join(tmpdir(), "auth-cloud-run-env-"));
  try {
    const app = join(root, "apps", "auth");
    const script = join(app, "scripts", config.name);
    const libDir = join(app, "scripts", "lib");
    const bin = join(root, "bin");
    const callsFile = join(root, "gcloud-calls.jsonl");
    const recorder = join(root, "record-gcloud.mjs");
    mkdirSync(libDir, { recursive: true });
    mkdirSync(bin);
    copyFileSync(config.scriptPath, script);
    copyFileSync(GCLOUD_ENV_VARS_LIB, join(libDir, "gcloud-env-vars.sh"));

    const envLines = [
      ...(fileChannel === undefined
        ? []
        : [`F3_CHANNEL=${shellQuote(fileChannel)}`]),
      "BETTER_AUTH_URL='https://auth.example.invalid'",
      "BETTER_AUTH_SECRET='test-better-auth-secret-at-least-32-chars'",
      "F3_API_AUDIENCE='https://api.example.invalid'",
      "EMAIL_FROM='F3 Nation <noreply@example.invalid>'",
      "DATABASE_PASSWORD='must-not-be-pushed'",
    ]
      .filter((line) => !omit.some((name) => line.startsWith(`${name}=`)))
      .concat(extra, "");
    writeFileSync(join(app, config.envFileName(target)), envLines.join("\n"));

    writeFileSync(
      recorder,
      `import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(args) + "\\n");
const command = args.slice(0, 3).join(" ");
if (command === "run services describe") {
  if (process.env.FAKE_SERVICE_MISSING) {
    process.stderr.write("ERROR: Cannot find service [identity]: not found\\n");
    process.exit(1);
  }
  const project = args[args.indexOf("--project") + 1];
  process.stdout.write(
    (process.env.FAKE_SERVICE_ACCOUNT ??
      "cloudrun-identity@" + project + ".iam.gserviceaccount.com") + "\\n",
  );
}
if (command === "secrets describe better-auth-secret") {
  if (process.env.FAKE_SECRET_MISSING) {
    process.stderr.write("ERROR: NOT_FOUND: Secret [better-auth-secret] not found\\n");
    process.exit(1);
  }
  if (process.env.FAKE_DESCRIBE_FAILS) {
    process.stderr.write("ERROR: UNAVAILABLE: The service is currently unavailable\\n");
    process.exit(1);
  }
}
if (command === "secrets create better-auth-secret" && process.env.FAKE_CREATE_CONFLICT) {
  process.stderr.write("ERROR: ALREADY_EXISTS: Secret [better-auth-secret] already exists\\n");
  process.exit(1);
}
if (command === "secrets versions list" && process.env.FAKE_STORED_SECRET) {
  process.stdout.write("1\\n");
}
if (command === "secrets versions access" && process.env.FAKE_STORED_SECRET) {
  if (process.env.FAKE_SECRET_READ_FAILS) {
    process.stderr.write("ERROR: Permission denied\\n");
    process.exit(1);
  }
  process.stdout.write(process.env.FAKE_STORED_SECRET);
}
`,
    );
    writeFileSync(
      join(bin, "gcloud"),
      `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(recorder)} "$@"\n`,
      { mode: 0o755 },
    );

    const result = spawnSync("bash", [script, "--env", target], {
      cwd: root,
      env: {
        NODE_ENV: "test",
        HOME: root,
        PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        LC_ALL: "C",
        ...parentEnv,
      },
      encoding: "utf8",
      timeout: 10_000,
    });
    const calls = existsSync(callsFile)
      ? readFileSync(callsFile, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as string[])
      : [];
    return { ...result, calls };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe.each(SCRIPTS)("$name channel guards", (config) => {
  beforeAll(() => {
    const probe = spawnSync("bash", ["-c", "echo ${BASH_VERSINFO[0]}"], {
      encoding: "utf8",
      timeout: 5_000,
    });
    const version = probe.error ? "" : probe.stdout.trim();
    const major = Number(version);
    if (
      probe.error ||
      probe.status !== 0 ||
      probe.signal !== null ||
      !Number.isInteger(major) ||
      major < 4
    ) {
      const found = Number.isInteger(major) && major > 0 ? major : "none";
      throw new Error(
        `cloud-run-env tests need Bash 4+ first on PATH (found ${found}); see docs/LOCAL_DEV_DOCKER.md#bash-for-deployment-helper-tests`,
      );
    }
  });

  it.each(["prod", "staging"] as const)(
    "allows matching %s configuration to update the intended service",
    (target) => {
      const result = runScript(config, target, target);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      const update = result.calls.find(
        (args) => args.slice(0, 3).join(" ") === "run services update",
      );
      expect(update).toBeDefined();
      expect(update).toContain(config.serviceName);
      expect(update?.[update.indexOf("--project") + 1]).toBe(
        target === "prod" ? "f3nation-identity" : "f3nation-identity-staging",
      );
      expect(update?.[update.indexOf("--update-env-vars") + 1]).toContain(
        `F3_CHANNEL=${target}`,
      );
    },
    // Above runScript's own limit, so a slow runner gets all of it and a hung
    // script fails on result.error.
    15_000,
  );

  it.each([
    ["prod", "staging"],
    ["staging", "prod"],
    ["prod", undefined],
    ["staging", undefined],
    ["prod", ""],
    ["staging", ""],
    ["prod", "development"],
  ] as const)(
    "exits non-zero for --env %s when file F3_CHANNEL is %j without calling gcloud",
    (target, fileChannel) => {
      const result = runScript(config, target, fileChannel);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`must be '${target}'`);
      expect(result.calls).toEqual([]);
    },
  );

  it("ignores an inherited shell F3_CHANNEL when the env file omits it", () => {
    const result = runScript(config, "prod", undefined, {
      F3_CHANNEL: "prod",
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("must be 'prod'");
    expect(result.calls).toEqual([]);
  });

  it.each([
    "BETTER_AUTH_URL",
    "BETTER_AUTH_SECRET",
    "F3_API_AUDIENCE",
    "EMAIL_FROM",
  ])("exits non-zero without calling gcloud when %s is missing", (name) => {
    const result = runScript(config, "staging", "staging", {}, [name]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${name} is not set`);
    expect(result.calls).toEqual([]);
  });

  it("exits non-zero without calling gcloud when BETTER_AUTH_SECRET is short", () => {
    const result = runScript(
      config,
      "staging",
      "staging",
      {},
      ["BETTER_AUTH_SECRET"],
      ["BETTER_AUTH_SECRET='only-31-characters-long-secret!'"],
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("at least 32 characters");
    expect(result.calls).toEqual([]);
  });

  it("stops before granting anything when the service doesn't exist", () => {
    const result = runScript(config, "staging", "staging", {
      FAKE_SERVICE_MISSING: "1",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("does not exist");
    const writes = result.calls.filter(
      (args) =>
        args[0] === "secrets" ||
        args.slice(0, 3).join(" ") === "run services update",
    );
    expect(writes).toEqual([]);
  });

  it.each([
    ["another account", "other@example.invalid", "runs as other@"],
    ["no account of its own", "", "the default Compute Engine account"],
  ])(
    "stops before changing anything when the service has %s",
    (_case, account, message) => {
      const result = runScript(config, "staging", "staging", {
        FAKE_SERVICE_ACCOUNT: account,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(message);
      expect(result.stderr).toContain(
        "--service-account=cloudrun-identity@f3nation-identity-staging.iam.gserviceaccount.com",
      );
      expect(result.calls.map((args) => args.slice(0, 3).join(" "))).toEqual([
        "run services describe",
      ]);
    },
  );

  it("refuses to replace a stored BETTER_AUTH_SECRET and destroys no version", () => {
    const result = runScript(config, "staging", "staging", {
      FAKE_STORED_SECRET: "a-different-secret-already-in-secret-manager",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("ROTATE_BETTER_AUTH_SECRET=1");
    const changes = result.calls.filter((args) =>
      ["secrets versions add", "secrets versions destroy"].includes(
        args.slice(0, 3).join(" "),
      ),
    );
    expect(changes).toEqual([]);
    expect(
      result.calls.some(
        (args) => args.slice(0, 3).join(" ") === "run services update",
      ),
    ).toBe(false);
  });

  it("stops when the stored BETTER_AUTH_SECRET can't be read", () => {
    const result = runScript(config, "staging", "staging", {
      FAKE_STORED_SECRET: "a-different-secret-already-in-secret-manager",
      FAKE_SECRET_READ_FAILS: "1",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Could not read better-auth-secret");
    const commands = result.calls.map((args) => args.slice(0, 3).join(" "));
    expect(commands).not.toContain("secrets versions add");
    expect(commands).not.toContain("run services update");
  });

  it.each([
    ["the lookup fails", { FAKE_DESCRIBE_FAILS: "1" }, "Could not look up"],
    [
      "someone else creates the secret first",
      { FAKE_SECRET_MISSING: "1", FAKE_CREATE_CONFLICT: "1" },
      "Could not create",
    ],
  ])(
    "stops without adding a version when %s",
    (_case, env: Record<string, string>, message) => {
      const result = runScript(config, "staging", "staging", env);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(message);
      const commands = result.calls.map((args) => args.slice(0, 3).join(" "));
      expect(commands).not.toContain("secrets versions add");
      expect(commands).not.toContain("run services update");
    },
  );

  it("creates a missing secret with its first version", () => {
    const result = runScript(config, "staging", "staging", {
      FAKE_SECRET_MISSING: "1",
    });
    expect(result.status).toBe(0);
    const commands = result.calls.map((args) => args.slice(0, 3).join(" "));
    expect(commands).toContain("secrets create better-auth-secret");
    expect(commands).toContain("secrets versions add");
    expect(commands).toContain("run services update");
  });

  it("adds a new version for a planned rotation and keeps the old ones", () => {
    const result = runScript(config, "staging", "staging", {
      FAKE_STORED_SECRET: "a-different-secret-already-in-secret-manager",
      ROTATE_BETTER_AUTH_SECRET: "1",
    });
    expect(result.status).toBe(0);
    const commands = result.calls.map((args) => args.slice(0, 3).join(" "));
    expect(commands).toContain("secrets versions add");
    expect(commands).not.toContain("secrets versions destroy");
  });

  it("pushes only its own secret and removes variables it no longer reads", () => {
    const result = runScript(config, "staging", "staging");
    expect(result.status).toBe(0);
    const pushed = result.calls
      .filter((args) => args.slice(0, 3).join(" ") === "secrets versions add")
      .map((args) => args[3]);
    expect(pushed).toEqual(["better-auth-secret"]);

    const update = result.calls.find(
      (args) => args.slice(0, 3).join(" ") === "run services update",
    )!;
    const flag = (name: string) => update[update.indexOf(name) + 1];
    expect(flag("--update-env-vars")).toContain(
      "BETTER_AUTH_URL=https://auth.example.invalid",
    );
    expect(flag("--update-env-vars")).toContain(
      "F3_API_AUDIENCE=https://api.example.invalid",
    );
    expect(flag("--update-secrets")?.split(",").sort()).toEqual([
      "BETTER_AUTH_SECRET=better-auth-secret:latest",
      "DATABASE_HOST=database-host:latest",
      "DATABASE_NAME=database-name:latest",
      "DATABASE_PASSWORD=database-password:latest",
      "DATABASE_USER=database-user:latest",
      "EMAIL_SERVER=email-server:latest",
    ]);
    expect(flag("--remove-env-vars")?.split(",")).toEqual([
      "AUTH_USE_BETTER_AUTH",
      "NEXTAUTH_URL",
      "NEXT_PUBLIC_AUTH_URL",
      "NEXT_PUBLIC_API_URL",
      "APPS_DIRECTORY_ENABLED",
      "APPS_DIRECTORY_URL",
    ]);
    expect(flag("--remove-secrets")?.split(",")).toEqual([
      "AUTH_SECRET",
      "AUTH_JWT_PRIVATE_KEY",
      "API_KEY",
    ]);
  });
});
