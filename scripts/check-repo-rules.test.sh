#!/usr/bin/env bash
# Regression tests for scripts/check-repo-rules.mjs: each case builds a
# throwaway git repository holding a clean baseline plus one file, and asserts
# the checker's exit status and message.
# Run directly: bash scripts/check-repo-rules.test.sh
set -uo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
checker="${script_dir}/check-repo-rules.mjs"
failures=0

if ! command -v git >/dev/null 2>&1 || ! command -v node >/dev/null 2>&1; then
  echo "FAIL: check-repo-rules.test.sh needs git and node"
  exit 1
fi

tmp_dir=""
trap 'if [[ -n "$tmp_dir" ]]; then rm -rf "$tmp_dir"; fi' EXIT
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/check-repo-rules-test.XXXXXX")" || exit 1

# Writes a repository that passes every rule.
make_baseline() {
  local dir="$1"
  git -C "$dir" init -q
  # A developer's global excludes file must not hide the fixtures' files.
  git -C "$dir" config core.excludesFile /dev/null
  printf '26.13.1\n' >"$dir/.nvmrc"
  printf '{"engines":{"node":"^26.13.1"},"devDependencies":{"turbo":"catalog:"}}\n' >"$dir/package.json"
  mkdir -p "$dir/scripts" "$dir/apps/web/src/app" "$dir/packages/db/drizzle"
  printf '#!/usr/bin/env bash\nout=$(mktemp "${TMPDIR:-/tmp}/x.XXXXXX")\n' >"$dir/scripts/ok.sh"
  printf 'FROM node:26.13.1-alpine@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa AS base\nFROM base AS runner\n' >"$dir/apps/web/Dockerfile"
  printf 'export default function E({ error }) { return error.digest; }\n' >"$dir/apps/web/src/app/error.tsx"
  printf -- '-- concurrently committed rows\nCREATE INDEX "i" ON "t" ("c");\n' >"$dir/packages/db/drizzle/0001_x.sql"
  printf '.env\n' >"$dir/.gitignore"
  printf 'SECRET=1\n' >"$dir/.env"
}

# Usage: expect <description> <status> <path> <content> [text the output must contain]
# An empty path adds no file to the baseline.
expect() {
  local description="$1" expected_status="$2" path="$3" content="$4" pattern="${5:-}"
  local dir output status
  dir="$(mktemp -d "$tmp_dir/case.XXXXXX")" || exit 1
  make_baseline "$dir"
  if [[ -n "$path" ]]; then
    mkdir -p "$dir/$(dirname "$path")"
    printf '%s\n' "$content" >"$dir/$path"
  fi
  output="$(node "$checker" "$dir" 2>&1)"
  status=$?
  if [[ "$status" -ne "$expected_status" ]]; then
    echo "FAIL: $description (exit $status, expected $expected_status)"
    echo "$output"
    failures=$((failures + 1))
  elif [[ -n "$pattern" && "$output" != *"$pattern"* ]]; then
    echo "FAIL: $description (output lacks \"$pattern\")"
    echo "$output"
    failures=$((failures + 1))
  else
    echo "ok: $description"
  fi
}

expect "baseline passes, ignored .env skipped" 0 "" ""
expect "CLAUDE.md fails" 1 "apps/web/CLAUDE.md" "# notes" "skip AGENTS.md"
expect "committed .env.local fails" 1 "apps/web/.env.local" "X=1" "never commit .env"
expect ".env.example passes" 0 "apps/web/.env.example" "X="
expect "middleware.ts fails" 1 "apps/web/src/middleware.ts" "export {}" "proxy.ts"
expect "#!/bin/bash fails" 1 "scripts/a.sh" $'#!/bin/bash\necho hi' "#!/usr/bin/env bash"
expect "declare -A fails" 1 "scripts/a.sh" $'#!/usr/bin/env bash\ndeclare -A m' "bash 3.2"
expect "cloud-run-env may use bash 4" 0 "scripts/cloud-run-env.sh" $'#!/usr/bin/env bash\ndeclare -A m'
expect "fixed /tmp path fails" 1 "scripts/a.sh" $'#!/usr/bin/env bash\ncurl -o /tmp/out x' "mktemp"
expect "commented /tmp path passes" 0 "scripts/a.sh" $'#!/usr/bin/env bash\n# writes /tmp/out'
expect "hard-coded :5433 fails" 1 "scripts/a.sh" $'#!/usr/bin/env bash\npsql -p :5433' "local-ports.sh"
expect "local-ports.sh may name f3-postgres" 0 "scripts/lib/local-ports.sh" $'#!/usr/bin/env bash\nc=f3-postgres'
expect "FROM --platform fails" 1 "apps/x/Dockerfile" "FROM --platform=linux/amd64 node:26.13.1@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" "--platform"
expect "unpinned image fails" 1 "apps/x/Dockerfile" "FROM python:3.13-slim" "@sha256"
expect "abbreviated digest fails" 1 "apps/x/Dockerfile" "FROM python:3.13-slim@sha256:abc" "64 hex"
expect "node image off .nvmrc fails" 1 "apps/x/Dockerfile" "FROM node:24.1.0-alpine@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" "tag 24.1.0 differs"
expect "BUILDPLATFORM fails" 1 "apps/x/Dockerfile" $'FROM scratch\nARG X=${BUILDPLATFORM}' "BUILDPLATFORM"
expect "non-catalog dependency fails" 1 "packages/p/package.json" '{"dependencies":{"zod":"^4.0.0"}}' "catalog"
expect "workflow node-version fails" 1 ".github/workflows/ci.yml" "        node-version: 26" "node-version-file"
expect "node-version-file passes" 0 ".github/workflows/ci.yml" "        node-version-file: .nvmrc"
expect "CREATE INDEX CONCURRENTLY fails" 1 "packages/db/drizzle/0002_y.sql" 'CREATE INDEX CONCURRENTLY "i" ON "t" ("c");' "CONCURRENTLY"
expect "client module importing logger fails" 1 "apps/web/src/a.tsx" $'"use client";\nimport { logError } from "~/lib/logging";' "use client"
expect "server module importing logger passes" 0 "apps/web/src/a.ts" 'import { logError } from "~/lib/logging";'
expect "root lodash import fails" 1 "apps/web/src/a.ts" 'import { omit } from "lodash";' "lodash/omit"
expect "per-function lodash import passes" 0 "apps/web/src/a.ts" 'import omit from "lodash/omit";'
expect "error boundary error.message fails" 1 "apps/web/src/app/x/error.tsx" "return error.message;" "digest"
expect "region-pages dangerouslySetInnerHTML fails" 1 "apps/region-pages/src/a.tsx" "<div dangerouslySetInnerHTML={x} />" "useSanitizedHtml"
expect "Math.random in auth fails" 1 "apps/identity/src/code.ts" "const c = Math.random();" "randomInt"
expect "Math.random in auth tests passes" 0 "apps/identity/src/code.test.ts" "const c = Math.random();"
expect "z.coerce.boolean in packages/api fails" 1 "packages/api/src/r.ts" "z.coerce.boolean()" "queryBooleanSchema"
expect "CLAUDE.local.md fails" 1 "CLAUDE.local.md" "# notes" "skip AGENTS.md"
expect "engines.node off .nvmrc fails" 1 "package.json" '{"engines":{"node":"^24.0.0"}}' "engines.node"
expect "empty .nvmrc stops the check" 2 ".nvmrc" "" "run it from the repo root"
expect "hard-coded f3-postgres fails" 1 "scripts/a.sh" $'#!/usr/bin/env bash\ndocker exec f3-postgres true' "local-ports.sh"
expect "continued --name line fails" 1 "scripts/a.sh" $'#!/usr/bin/env bash\ndocker run \\\n  --name f3-postgres x' "scripts/a.sh:3"
expect "mapfile fails" 1 "scripts/a.sh" $'#!/usr/bin/env bash\nmapfile -t a' "bash 3.2"
expect "readarray fails" 1 "scripts/a.sh" $'#!/usr/bin/env bash\nreadarray -t a' "bash 3.2"
expect "readlink -f fails" 1 "scripts/a.sh" $'#!/usr/bin/env bash\nreadlink -f a' "bash 3.2"
expect "Dockerfile.name is checked" 1 "apps/Dockerfile.nextjs" "FROM python:3.13-slim" "@sha256"
expect "name.Dockerfile is checked" 1 "apps/x/web.Dockerfile" "FROM python:3.13-slim" "@sha256"
expect "image aliased to its own name still needs a digest" 1 "apps/x/Dockerfile" "FROM postgres AS postgres" "@sha256"
expect "stage names ignore case" 0 "apps/x/Dockerfile" $'FROM scratch AS Base\nFROM base AS mid\nFROM MID AS runner'
expect "client module importing @acme/logger fails" 1 "apps/web/src/a.tsx" $'"use client";\nimport { logError } from "@acme/logger";' "use client"
expect "require of root lodash fails" 1 "apps/web/src/a.ts" 'const _ = require("lodash");' "lodash/omit"
expect "Math.random in packages/auth fails" 1 "packages/auth/src/code.ts" "const c = Math.random();" "randomInt"
expect "Math.random in packages/sso fails" 1 "packages/sso/src/code.ts" "const c = Math.random();" "randomInt"
expect "Math.random in packages/sso-next fails" 1 "packages/sso-next/src/code.ts" "const c = Math.random();" "randomInt"
expect "Math.random in packages/sso-old fails" 1 "packages/sso-old/src/code.ts" "const c = Math.random();" "randomInt"
expect "Math.random in packages/sso-next-old fails" 1 "packages/sso-next-old/src/code.ts" "const c = Math.random();" "randomInt"
expect "global-error error.message fails" 1 "apps/web/src/app/global-error.tsx" "return error.message;" "digest"
expect "non-catalog devDependency fails" 1 "packages/p/package.json" '{"devDependencies":{"zod":"^4.0.0"}}' "devDependencies.zod"
expect "non-catalog optionalDependency fails" 1 "packages/p/package.json" '{"optionalDependencies":{"zod":"^4.0.0"}}' "optionalDependencies.zod"
expect "composite action node-version fails" 1 ".github/actions/setup/action.yml" "        node-version: 26" "node-version-file"

# Any read error other than a missing file fails the run.
loop_dir="$(mktemp -d "$tmp_dir/case.XXXXXX")" || exit 1
make_baseline "$loop_dir"
ln -s loop.sh "$loop_dir/scripts/loop.sh"
if output="$(node "$checker" "$loop_dir" 2>&1)" || [[ "$output" != *ELOOP* ]]; then
  echo "FAIL: unreadable file fails the run"
  echo "$output"
  failures=$((failures + 1))
else
  echo "ok: unreadable file fails the run"
fi

expect "mktemp template under /tmp passes" 0 "scripts/a.sh" $'#!/usr/bin/env bash\nout=$(mktemp /tmp/x.XXXXXX)'
expect "mktemp in a comment doesn't excuse a fixed /tmp path" 1 "scripts/a.sh" $'#!/usr/bin/env bash\ncurl -o /tmp/out x # TODO use mktemp' "mktemp"
expect "fixed /tmp path after a mktemp template fails" 1 "scripts/a.sh" $'#!/usr/bin/env bash\nout=$(mktemp /tmp/x.XXXXXX);cat</tmp/out' "mktemp"
expect "code after a block comment is still checked" 1 "packages/api/src/r.ts" '/* query flag */ const flag = z.coerce.boolean();' "queryBooleanSchema"
expect "indented FROM still needs a digest" 1 "apps/x/Dockerfile" "  FROM python:3.13-slim" "@sha256"
expect "comment before use client still checked" 1 "apps/web/src/a.tsx" $'// Client panel.\n"use client";\nimport { logError } from "~/lib/logging";' "use client"
expect "use client after another directive still checked" 1 "apps/web/src/a.tsx" $'"use strict";\n"use client";\nimport { logError } from "~/lib/logging";' "use client"
expect "use client after a statement is not a directive" 0 "apps/web/src/a.tsx" $'import { logError } from "~/lib/logging";\n"use client";'
expect "JSDoc line naming a banned API passes" 0 "apps/region-pages/src/a.tsx" $'/**\n * Never use dangerouslySetInnerHTML here.\n */\nexport {};'
expect "JSDoc comment at the end of a file passes" 0 "packages/api/src/r.ts" $'export const a = 1;\n/** z.coerce.boolean() is not used here */'

# A tracked symlink is not followed, so a file outside the checkout is never read.
link_dir="$(mktemp -d "$tmp_dir/case.XXXXXX")" || exit 1
make_baseline "$link_dir"
printf 'z.coerce.boolean()\n' >"$tmp_dir/outside.ts"
mkdir -p "$link_dir/packages/api/src"
ln -s "$tmp_dir/outside.ts" "$link_dir/packages/api/src/link.ts"
if output="$(node "$checker" "$link_dir" 2>&1)"; then
  echo "ok: symlinked file is not followed"
else
  echo "FAIL: symlinked file is not followed"
  echo "$output"
  failures=$((failures + 1))
fi

# Nor is a link to an ignored file inside the checkout, whose first line the
# shebang message would otherwise print.
ignored_dir="$(mktemp -d "$tmp_dir/case.XXXXXX")" || exit 1
make_baseline "$ignored_dir"
ln -s ../.env "$ignored_dir/scripts/link.sh"
if output="$(node "$checker" "$ignored_dir" 2>&1)" && [[ "$output" != *SECRET* ]]; then
  echo "ok: link to an ignored file is not followed"
else
  echo "FAIL: link to an ignored file is not followed"
  echo "$output"
  failures=$((failures + 1))
fi

# Nor is a tracked file under a symlinked directory that leads outside.
dirlink_dir="$(mktemp -d "$tmp_dir/case.XXXXXX")" || exit 1
make_baseline "$dirlink_dir"
mkdir -p "$dirlink_dir/packages/api/src" "$tmp_dir/outside-dir"
printf 'export {};\n' >"$dirlink_dir/packages/api/src/r.ts"
git -C "$dirlink_dir" add packages/api/src/r.ts
printf 'z.coerce.boolean()\n' >"$tmp_dir/outside-dir/r.ts"
rm -rf "$dirlink_dir/packages/api/src"
ln -s "$tmp_dir/outside-dir" "$dirlink_dir/packages/api/src"
if output="$(node "$checker" "$dirlink_dir" 2>&1)"; then
  echo "ok: file under a symlinked directory is not read"
else
  echo "FAIL: file under a symlinked directory is not read"
  echo "$output"
  failures=$((failures + 1))
fi

# A script still in the index but deleted from the working tree is skipped.
deleted_dir="$(mktemp -d "$tmp_dir/case.XXXXXX")" || exit 1
make_baseline "$deleted_dir"
printf '#!/usr/bin/env bash\n' >"$deleted_dir/scripts/gone.sh"
git -C "$deleted_dir" add scripts/gone.sh
rm "$deleted_dir/scripts/gone.sh"
if output="$(node "$checker" "$deleted_dir" 2>&1)"; then
  echo "ok: deleted indexed script is skipped"
else
  echo "FAIL: deleted indexed script is skipped"
  echo "$output"
  failures=$((failures + 1))
fi

# CI checkouts hold only tracked files, so a tracked violation must fail too.
tracked_dir="$(mktemp -d "$tmp_dir/case.XXXXXX")" || exit 1
make_baseline "$tracked_dir"
printf '# notes\n' >"$tracked_dir/CLAUDE.md"
git -C "$tracked_dir" add CLAUDE.md
if output="$(node "$checker" "$tracked_dir" 2>&1)" || [[ "$output" != *"skip AGENTS.md"* ]]; then
  echo "FAIL: tracked file is checked"
  echo "$output"
  failures=$((failures + 1))
else
  echo "ok: tracked file is checked"
fi

expect "empty shell script still fails" 1 "scripts/empty.sh" "" "(none)"
expect "CONCURRENTLY on the next line fails" 1 "packages/db/drizzle/0002_y.sql" $'CREATE INDEX\nCONCURRENTLY "i" ON "t" ("c");' "0002_y.sql:1"
expect "CONCURRENTLY in a SQL block comment passes" 0 "packages/db/drizzle/0002_y.sql" $'/* CREATE INDEX\nCONCURRENTLY */\nSELECT 1;'
expect "CONCURRENTLY in a nested SQL comment passes" 0 "packages/db/drizzle/0002_y.sql" $'/* a /* b */ INDEX CONCURRENTLY */\nSELECT 1;'
expect "block comment before CONCURRENTLY fails" 1 "packages/db/drizzle/0002_y.sql" $'SELECT 1; /* a\nb */\nCREATE INDEX /* note */ CONCURRENTLY "i" ON "t" ("c");' "0002_y.sql:3"
expect "line comment before CONCURRENTLY fails" 1 "packages/db/drizzle/0002_y.sql" $'CREATE INDEX -- note\nCONCURRENTLY "i" ON "t" ("c");' "0002_y.sql:1"
expect "comment marker in a SQL string hides nothing" 1 "packages/db/drizzle/0002_y.sql" $'SELECT \'/*\';\nCREATE INDEX CONCURRENTLY "i" ON "t" ("c");' "0002_y.sql:2"
expect "comment marker in a dollar quote hides nothing" 1 "packages/db/drizzle/0002_y.sql" 'SELECT $$/*$$; CREATE INDEX CONCURRENTLY i ON t (c);' "CONCURRENTLY"
expect "port published on every interface fails" 1 "docker-compose.yml" $'services:\n  db:\n    ports:\n      - "${DB_PORT:-5433}:5432"' "docker-compose.yml:4"
expect "port published on 0.0.0.0 fails" 1 "docker-compose.yml" $'services:\n  db:\n    ports:\n      - 0.0.0.0:5433:5432 # db' "docker-compose.yml:4"
expect "loopback port and volumes pass" 0 "docker-compose.yml" $'services:\n  db:\n    ports:\n      - "127.0.0.1:${DB_PORT:-5433}:5432"\n    volumes:\n      - data:/var/lib\n      - ./x.sql:/x.sql:ro'
expect "single port fails" 1 "docker-compose.yml" $'services:\n  db:\n    ports:\n      - "5432"' "docker-compose.yml:4"
expect "port after a loopback one fails" 1 "docker-compose.yml" $'services:\n  db:\n    ports:\n      - "127.0.0.1:5433:5432"\n\n      # web\n      - 8025:8025' "docker-compose.yml:7"
expect "long port syntax fails" 1 "docker-compose.yml" $'services:\n  db:\n    ports:\n      - target: 5432\n        published: 5433' "docker-compose.yml:4"
expect "inline port list fails" 1 "compose.dev.yaml" $'services:\n  db:\n    ports: ["5433:5432"]' "compose.dev.yaml:3"
expect "unindented port list is checked" 1 "docker-compose.yml" $'services:\n  db:\n    ports:\n    - 5433:5432\n    volumes:\n    - data:/var/lib' "docker-compose.yml:4"
expect "lists after ports aren't checked as ports" 0 "docker-compose.yml" $'services:\n  db:\n    ports:\n    - 127.0.0.1:5433:5432\n    command:\n    - "5432"\n  web:\n    expose:\n      - "80"'
expect "next dev without a host fails" 1 "apps/web/package.json" '{"scripts":{"dev":"next dev --port 3000"}}' "scripts.dev"
expect "next start on another host fails" 1 "apps/web/package.json" '{"scripts":{"start":"next start -H 0.0.0.0"}}' "scripts.start"
expect "host flag on another command fails" 1 "apps/web/package.json" '{"scripts":{"dev":"next dev && echo -H 127.0.0.1"}}' "scripts.dev"
expect "a later host flag that overrides loopback fails" 1 "apps/web/package.json" '{"scripts":{"dev":"next dev -H 127.0.0.1 --hostname=0.0.0.0"}}' "scripts.dev"
expect "every next command in a script is checked" 1 "apps/web/package.json" '{"scripts":{"dev":"next dev -H 127.0.0.1 & next start"}}' "scripts.dev"
expect "a next command inside a quoted setting fails" 1 "apps/web/package.json" '{"scripts":{"dev":"NOTE=\"; next dev -H 127.0.0.1 \" next dev"}}' "scripts.dev"
expect "a commented-out next host fails" 1 "apps/web/package.json" '{"scripts":{"dev":"next dev # -H 127.0.0.1"}}' "scripts.dev"
expect "a quoted setting before next passes" 0 "apps/web/package.json" '{"scripts":{"dev":"NODE_OPTIONS=\u0027--inspect\u0027 next dev -H 127.0.0.1"}}'
expect "next on loopback and next build pass" 0 "apps/web/package.json" '{"scripts":{"dev":"next dev -H 127.0.0.1 -p 3000","build":"next build"}}'
expect "API dev server without a host fails" 1 "apps/api/package.json" '{"scripts":{"dev":"TZ=UTC NODE_ENV=development ALLOW_DEV_MOCK_SESSION=${ALLOW_DEV_MOCK_SESSION:-true} pnpm with-env tsx watch --import ./src/instrument.ts src/server.ts"}}' "F3_API_HOST=127.0.0.1"
expect "API dev server on every interface fails" 1 "apps/api/package.json" '{"scripts":{"dev":"TZ=UTC NODE_ENV=development ALLOW_DEV_MOCK_SESSION=${ALLOW_DEV_MOCK_SESSION:-true} F3_API_HOST=0.0.0.0 pnpm with-env tsx watch --import ./src/instrument.ts src/server.ts"}}' "F3_API_HOST=127.0.0.1"
expect "API host set on another command fails" 1 "apps/api/package.json" '{"scripts":{"dev":"F3_API_HOST=127.0.0.1 true && pnpm with-env tsx watch --import ./src/instrument.ts src/server.ts"}}' "F3_API_HOST=127.0.0.1"
expect "a later API host that overrides loopback fails" 1 "apps/api/package.json" '{"scripts":{"dev":"F3_API_HOST=127.0.0.1 F3_API_HOST=0.0.0.0 pnpm with-env tsx watch --import ./src/instrument.ts src/server.ts"}}' "F3_API_HOST=127.0.0.1"
expect "an API host after a quoted setting fails" 1 "apps/api/package.json" '{"scripts":{"dev":"F3_API_HOST=127.0.0.1 NODE_OPTIONS=\"--enable-source-maps --trace-warnings\" F3_API_HOST=0.0.0.0 pnpm with-env tsx watch src/server.ts"}}' "F3_API_HOST=127.0.0.1"
expect "an API host inside another setting fails" 1 "apps/api/package.json" '{"scripts":{"dev":"NOTE=\"use F3_API_HOST=127.0.0.1 pnpm with-env tsx \" pnpm with-env tsx src/server.ts"}}' "F3_API_HOST=127.0.0.1"
expect "an API host inside a single-quoted setting fails" 1 "apps/api/package.json" '{"scripts":{"dev":"NOTE=\u0027use F3_API_HOST=127.0.0.1 pnpm with-env tsx \u0027 pnpm with-env tsx src/server.ts"}}' "F3_API_HOST=127.0.0.1"
expect "an API host after a quoted semicolon fails" 1 "apps/api/package.json" '{"scripts":{"dev":"NOTE=\"example; F3_API_HOST=127.0.0.1 pnpm with-env tsx \" F3_API_HOST=0.0.0.0 pnpm with-env tsx src/server.ts"}}' "F3_API_HOST=127.0.0.1"
expect "an API host after an escaped semicolon fails" 1 "apps/api/package.json" '{"scripts":{"dev":"NOTE=a\\; F3_API_HOST=127.0.0.1 pnpm with-env tsx src/server.ts"}}' "F3_API_HOST=127.0.0.1"
expect "an API server inside another command fails" 1 "apps/api/package.json" '{"scripts":{"dev":"F3_API_HOST=127.0.0.1 pnpm with-env tsx x.ts $(pnpm with-env tsx src/server.ts)"}}' "F3_API_HOST=127.0.0.1"
expect "an API server that is only in a comment fails" 1 "apps/api/package.json" '{"scripts":{"dev":"F3_API_HOST=127.0.0.1 pnpm with-env tsx other.ts # src/server.ts"}}' "F3_API_HOST=127.0.0.1"
expect "an API host after an escaped space fails" 1 "apps/api/package.json" '{"scripts":{"dev":"NOTE=use\\ F3_API_HOST=127.0.0.1 pnpm with-env tsx src/server.ts"}}' "F3_API_HOST=127.0.0.1"
expect "an API host removed before the server starts fails" 1 "apps/api/package.json" '{"scripts":{"dev":"F3_API_HOST=127.0.0.1 env -u F3_API_HOST pnpm with-env tsx watch src/server.ts"}}' "F3_API_HOST=127.0.0.1"
expect "an API host removed inside with-env fails" 1 "apps/api/package.json" '{"scripts":{"dev":"F3_API_HOST=127.0.0.1 pnpm with-env env -i tsx watch src/server.ts"}}' "F3_API_HOST=127.0.0.1"
expect "every API server in a script is checked" 1 "apps/api/package.json" '{"scripts":{"dev":"F3_API_HOST=127.0.0.1 pnpm with-env tsx src/server.ts & pnpm with-env tsx src/server.ts"}}' "F3_API_HOST=127.0.0.1"
expect "an API host passed as an argument fails" 1 "apps/api/package.json" '{"scripts":{"dev":"pnpm with-env tsx src/server.ts F3_API_HOST=127.0.0.1"}}' "F3_API_HOST=127.0.0.1"
expect "API dev script that names no server fails" 1 "apps/api/package.json" '{"scripts":{"dev":"pnpm with-env tsx watch src/main.ts"}}' "F3_API_HOST=127.0.0.1"
expect "API on loopback with a different entrypoint fails" 1 "apps/api/package.json" '{"scripts":{"dev":"F3_API_HOST=127.0.0.1 pnpm with-env tsx watch src/main.ts"}}' "F3_API_HOST=127.0.0.1"
expect "API on loopback passes, and its deployed start isn't checked" 0 "apps/api/package.json" '{"scripts":{"dev":"TZ=UTC NODE_ENV=development ALLOW_DEV_MOCK_SESSION=${ALLOW_DEV_MOCK_SESSION:-true} F3_API_HOST=127.0.0.1 pnpm with-env tsx watch --import ./src/instrument.ts src/server.ts","start":"node dist/server.js"}}'
expect "comment marker in a tagged dollar quote hides nothing" 1 "packages/db/drizzle/0002_y.sql" $'SELECT $a$/* $$ $a$;\nCREATE INDEX CONCURRENTLY i ON t (c);' "0002_y.sql:2"
expect "comment in a dollar-quoted body passes" 0 "packages/db/drizzle/0002_y.sql" $'DO $$ BEGIN\n-- no INDEX CONCURRENTLY here\nEND $$;'
expect "escaped quote in an E string hides nothing" 1 "packages/db/drizzle/0002_y.sql" "SELECT E'\\'/*'; CREATE INDEX CONCURRENTLY i ON t (c);" "CONCURRENTLY"
expect "CONCURRENTLY in an executed string fails" 1 "packages/db/drizzle/0002_y.sql" $'DO $$ BEGIN\nEXECUTE \'CREATE INDEX CONCURRENTLY i ON t (c)\';\nEND $$;' "0002_y.sql:2"
expect "block comment line without a star passes" 0 "apps/identity/src/code.ts" $'/*\nMath.random is not used here\n*/\nexport {};'
expect "multi-line JSX comment passes" 0 "apps/region-pages/src/a.tsx" $'<div>\n  {/* Never use\n  dangerouslySetInnerHTML here. */}\n</div>'
expect "code after a multi-line comment closes fails" 1 "apps/identity/src/code.ts" $'/* a\nb */ const c = Math.random();' "code.ts:2"
expect "code on the line after a block comment fails" 1 "apps/identity/src/code.ts" $'/* a\nb */\nconst c = Math.random();' "code.ts:3"
expect "code after a star line closes a comment fails" 1 "apps/identity/src/code.ts" $'const a = 1; /* a\n * b */ const c = Math.random();' "code.ts:2"
expect "comment marker in a template literal hides nothing" 1 "packages/api/src/r.ts" $'const text = `\n/*\n`;\nconst flag = z.coerce.boolean();' "r.ts:4"
expect "escaped backtick doesn't end a template literal" 1 "packages/api/src/r.ts" $'const text = `a \\` b\n/*\n`;\nconst flag = z.coerce.boolean();' "r.ts:4"
expect "comment after a template literal passes" 0 "packages/api/src/r.ts" $'const text = `\na\n`;\n/*\nz.coerce.boolean()\n*/'
expect "backtick in a string doesn't start a template literal" 1 "packages/api/src/r.ts" $'const tick = "`";\nconst text = `\n/*\n`;\nconst flag = z.coerce.boolean();' "r.ts:5"
expect "comment markers in a regular expression hide nothing" 1 "packages/api/src/r.ts" $'const re = /[`"/*]/;\nconst flag = z.coerce.boolean();' "r.ts:2"
expect "multi-line comment opened after code passes" 0 "packages/api/src/r.ts" $'const a = 1; /* never\nz.coerce.boolean() */'
expect "trailing line comment passes" 0 "packages/api/src/r.ts" 'const a = 1; // not z.coerce.boolean()'
expect "code in a template literal substitution fails" 1 "packages/api/src/r.ts" 'const a = `// ${z.coerce.boolean()}`;' "r.ts:1"
expect "code after JSX text with a comment marker fails" 1 "apps/region-pages/src/a.tsx" $'const a = <p>\n/*\n</p>;\nconst b = <div dangerouslySetInnerHTML={x} />;' "a.tsx:4"
expect "glob in a string hides nothing" 1 "apps/identity/src/code.ts" $'const g = "src/**/*.ts";\nconst c = Math.random();' "code.ts:2"
expect "short node tag fails" 1 "apps/x/Dockerfile" "FROM node:24-alpine@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" "tag 24 differs"
expect "untagged node image fails" 1 "apps/x/Dockerfile" "FROM node@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" "tag (none) differs"
expect "untagged image with a digest fails" 1 "apps/x/Dockerfile" "FROM python@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" "name:version"
expect "registry port is not a tag" 1 "apps/x/Dockerfile" "FROM localhost:5000/python@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" "name:version"
expect "tagged image from a registry passes" 0 "apps/x/Dockerfile" "FROM localhost:5000/python:3.13@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
expect "commented logger import in a client module passes" 0 "apps/web/src/a.tsx" $'"use client";\n// import { logError } from "~/lib/logging";\nexport {};'

if [[ "$failures" -gt 0 ]]; then
  echo "check-repo-rules.test.sh: $failures failure(s)"
  exit 1
fi
