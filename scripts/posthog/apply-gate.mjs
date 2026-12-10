// Decides whether a posthog-alerts apply run may write. Skip only when
// main's tip has a different alerts.config.json or alerts.mjs than this
// run. An unrelated commit on main still applies. Run by the workflow:
//   node scripts/posthog/apply-gate.mjs
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const ALERT_PATHS = [
  "scripts/posthog/alerts.config.json",
  "scripts/posthog/alerts.mjs",
];

/**
 * @param {{ runSha: string, tipSha: string, blobsByPath: Record<string, { run?: string, tip?: string }> }} input
 * @returns {{ apply: boolean, changed: string[] }}
 */
export function decideApply({ runSha, tipSha, blobsByPath }) {
  if (runSha !== "" && runSha === tipSha) return { apply: true, changed: [] };
  const changed = ALERT_PATHS.filter((path) => {
    const blobs = blobsByPath[path];
    return (
      blobs?.run === undefined ||
      blobs.tip === undefined ||
      blobs.run !== blobs.tip
    );
  });
  return { apply: changed.length === 0, changed };
}

/**
 * @param {{ runSha: string, tipSha: string, changed: string[] }} input
 */
export function skipWarning({ runSha, tipSha, changed }) {
  return `Skipping apply: main is ${tipSha}, and ${changed.join(", ")} changed since ${runSha}. This run would write the older alert config.`;
}

function gh(args) {
  const result = spawnSync("gh", args, { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || "gh api failed").trim());
  }
  return result.stdout.trim();
}

function blobSha({ repo, path, ref }) {
  return gh([
    "api",
    `repos/${repo}/contents/${path}?ref=${ref}`,
    "--jq",
    ".sha",
  ]);
}

function writeOutput(line) {
  const file = process.env.GITHUB_OUTPUT;
  if (file) appendFileSync(file, `${line}\n`);
}

function writeSummary(line) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, `${line}\n`);
  console.log(line);
}

export function main() {
  const repo = process.env.GH_REPO;
  const runSha = process.env.RUN_SHA;
  if (!repo || !runSha) throw new Error("GH_REPO and RUN_SHA are required.");
  const tipSha = gh(["api", `repos/${repo}/commits/main`, "--jq", ".sha"]);
  const blobsByPath = {};
  if (runSha !== tipSha) {
    for (const path of ALERT_PATHS) {
      blobsByPath[path] = {
        run: blobSha({ repo, path, ref: runSha }),
        tip: blobSha({ repo, path, ref: tipSha }),
      };
    }
  }
  const decision = decideApply({ runSha, tipSha, blobsByPath });
  writeOutput(`apply=${decision.apply ? "true" : "false"}`);
  if (decision.apply) {
    const why =
      runSha === tipSha
        ? "This run is the tip of main. Applying."
        : `Main moved to ${tipSha} without changing the alert files. Applying this run's config.`;
    writeSummary(why);
    return;
  }
  const warning = skipWarning({
    runSha,
    tipSha,
    changed: decision.changed,
  });
  console.log(`::warning::${warning}`);
  writeSummary(warning);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
