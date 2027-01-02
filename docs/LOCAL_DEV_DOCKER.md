# Local Docker Development Setup

This guide walks through setting up a **fully local** F3 Nation development environment using Docker. You do **not** need any Google Cloud credentials to follow this guide.

---

## What you're setting up

Four Docker containers replace the cloud services you'd otherwise need access to:

| Container        | What it is                                       | Local URL               |
| ---------------- | ------------------------------------------------ | ----------------------- |
| **Postgres**     | The app's database, pre-loaded with seed data    | `localhost:5433`        |
| **Adminer**      | A web UI to browse and query the database        | <http://localhost:8080> |
| **GCS Emulator** | Emulates Google Cloud Storage for image uploads  | <http://localhost:9023> |
| **Mailpit**      | Catches all outbound emails so you can read them | <http://localhost:8025> |

Your app servers (Map, API, Auth) still run natively on your machine with `pnpm dev`. Docker only manages the stateful infrastructure.

The containers and the app servers accept connections from your own computer only. The local database has a published password and Mailpit has none, so another device on the same Wi-Fi must not reach them. This needs Docker Engine 28 or newer (`docker version` shows it under **Server**): older versions let other computers on the same network segment reach these ports. To check a page at phone size, use your browser's device toolbar rather than a real phone.

## Prerequisites

Install these before starting; `uv` is required only for Python work:

| Tool                        | Install                                                                                                   | Check            |
| --------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------- |
| **Docker Desktop**          | [docker.com/products/docker-desktop](https://www.docker.com/products/docker-desktop/)                     | `docker version` |
| **Node.js** (see `.nvmrc`)  | `nvm install`                                                                                             | `node -v`        |
| **pnpm** (`packageManager`) | `npm install -g corepack && corepack enable`                                                              | `pnpm -v`        |
| **uv**                      | [docs.astral.sh/uv/getting-started/installation](https://docs.astral.sh/uv/getting-started/installation/) | `uv --version`   |
| **Git**                     | [git-scm.com](https://git-scm.com)                                                                        | `git --version`  |

Make sure Docker Desktop is **running** before you continue.

### Bash for deployment-helper tests

Deployment helpers and their unit tests require **Bash 4 or newer**, selected by
`bash` on `PATH`. The Bash 3.2 bundled with macOS does not support their associative
arrays. On macOS, install [Homebrew's Bash](https://formulae.brew.sh/formula/bash)
and put it first on `PATH` before running `pnpm`:

```bash
brew install bash
export PATH="$(brew --prefix bash)/bin:$PATH"
```

Keep that `export` in your shell startup file (for example, `~/.zshrc` for zsh),
and reopen your terminal or IDE terminal so it uses the updated `PATH`. On Linux
or WSL 2, use your distribution's `bash` package and check that its version is at
least 4. On either platform, verify the executable selected in the terminal where
you will run tests:

```bash
command -v bash
bash --version
```

## Detailed Prerequites Install Instructions

<details>
<summary>WSL: Coding on a Windows machine</summary>

In order to properly develop for the repo, you'll need to develop against Linux, not Windows. You can do this by installing Windows Subsystem for Linux (WSL). Think of it as a virtual Linux server on your Windows machine. You can connect to it and from there use git to interact with GitHub and your favorite IDE to develop.

1. Open PowerShell as an admin and run the following command to enable the WSL features and download an Ubuntu (a version of Linux) 'distro' (your virtual Linux environment). It will ask you for a default username and password. Don't forget those.

```bash
wsl --install
```

<img width="713" height="225" alt="image" src="https://github.com/user-attachments/assets/7597a8aa-214e-4b8d-b701-cdf8b0a5be2c" />

2. Run the command below to check that it's installed correctly. You should see Name = `Ubuntu` and Version = `2`. Version 2 means you have WSL2. This is important you're on WSL2.

```bash
wsl.exe --list --verbose
```

<img width="464" height="56" alt="image" src="https://github.com/user-attachments/assets/ef199882-f2ec-4596-ad0f-e025cf847b41" />

3. Open Linux. Go to your start menu and search for 'Ubuntu'. Select it. This will open a command prompt.

<img width="797" height="798" alt="image" src="https://github.com/user-attachments/assets/49976145-4994-42ba-99c2-ebc4b04d1ebf" />

<img width="784" height="484" alt="image" src="https://github.com/user-attachments/assets/8b0254ee-abbc-4802-b930-ea4c2aebfc55" />

You can interact with files in WSL via File Explorer. It should show up near where you see This PC. You'll go to Linux, then select the distro 'Ubuntu', then drill down to `home` > your username. This folder will be your base of operations. When you open Ubuntu from the Start menu, it defaults you to here.

<img width="847" height="462" alt="image" src="https://github.com/user-attachments/assets/784a79d5-85ea-44e3-925f-b0c295e76b7c" />

_You'll need git. Based on testing, git comes pre-installed with Ubuntu. If not, please update these instructions with how you installed it._

</details>

<details>
<summary>Docker for WSL: Skip the need for Docker Desktop </summary>

Running Docker Engine natively in WSL is lighter and often more reliable than Docker Desktop's WSL integration. These steps assume Ubuntu — adjust package commands for other distros.

### 1. Add Docker's apt repository

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu \
  $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}") stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
```

### 2. Install Docker Engine

```bash
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

### 3. Add your user to the `docker` group

```bash
sudo usermod -aG docker $USER
# if the group doesn't exist yet: sudo addgroup docker
```

### 4. Test

Close and re-open your terminal, then:

```bash
docker run hello-world
```

</details>

<details>
<summary>git: Saving and submitting code; working with GitHub</summary>
git is how you interact with GitHub from your instance of the code. You often already have git. If not, here's a link.

1. Go to <https://git-scm.com/install/> and download the correct version. During install, if you don't know what anything means, just leave defaults and keep hitting Next.

</details>

<details>
<summary>VS Code: User interface work coding</summary>
You will need a code editor in order to edit code! The instructions assume you will be using VS Code. If you have a different IDE, you'll have to adjust accordingly.

1. Go to <https://code.visualstudio.com/download> and download the correct version.

</details>

<a id="uv-python-package-manager-for-slackbot"></a>

<details>
<summary>uv: Python workspace dependencies and checks</summary>

The Python workspace members are defined in the root [`pyproject.toml`](../pyproject.toml). During `pnpm install`, the root `postinstall` script runs `uv sync --all-packages` when `uv` is available. Without `uv`, installation continues with a warning and skips syncing Python dependencies.

On macOS or Linux/WSL:

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh
```

Close and reopen your terminal, then verify:

```bash
uv --version
```

After installing `uv`, run `pnpm python:install` from the repository root to sync
all Python workspace dependencies.

`uv` is optional for contributors who do not touch Python: without it, the
Python checks reached by the root pnpm commands print a skip message locally
and the other workspaces are still checked. A skipped check did not run. See
[How Python is checked](../apps/slackbot/AGENTS.md#how-python-is-checked) for
CI behavior and task wiring.

Python workspaces share Ruff settings from the root [`pyproject.toml`](../pyproject.toml).
Each member explicitly extends that file in its own `pyproject.toml`, which also
holds any package-specific overrides, including Analytics' existing relative-import
ordering. Each member's `dev` dependency group pins the exact Ruff version, with
the resolved version recorded in [`uv.lock`](../uv.lock). Renovate manages these
pins alongside the other Python dependencies.

</details>

<details>
<summary>NVM: Node Version Manager</Summary>
The monorepo is based on Node.js. NVM allows you to install and manage versions of Node on your machine. You will need it installed in order to run the apps.

```bash
curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.7/install.sh | bash
```

After install, close and reopen your terminal.

</details>

## Set Up

### 1. Clone and install dependencies

> If you are on Windows, it is recommended you use WSL (Windows Subsystem for Linux) to run local development.

The following commands will set up the base environment. If any commands fail, look above for more detailed setup.

```bash
git clone https://github.com/F3-Nation/f3-nation.git
cd f3-nation
nvm install        # installs the Node version in .nvmrc
uv --version       # optional unless working on Python
pnpm install
```

For Python dependency setup and checks, see [uv installation](#uv-python-package-manager-for-slackbot).

### 2. Run the one-time setup script

```bash
pnpm local:setup
```

This script does everything automatically:

- Regenerates each directory's `.env` from `.env.example`, backing up existing
  files as `.env.bak.<timestamp>` before applying the configured slot. See
  [the setup script](../scripts/local-setup.sh) for the directories it prepares.
- Starts the four Docker containers
- Waits for Postgres to be ready
- Creates the GCS emulator buckets (`f3-public-images`, `f3-public-images-staging`)
- Runs all database migrations
- Seeds the database with sample F3 org data

You should see output ending with:

```text
  ✓ Setup complete!

  Services running:
    Postgres  → localhost:5433
    Adminer   → http://localhost:8080  (user: f3local / pass: f3local)
    GCS       → http://localhost:9023
    Mailpit   → http://localhost:8025  (all outbound emails land here)
```

### 3. (Optional) Add a Google Maps API key

You don't need a real key to build, run the tests, or pass `pnpm ci:local` — only to see the map itself. `pnpm local:setup` copies `.env.example`, whose placeholder value (`F3_GOOGLE_API_KEY=your-google-maps-api-key-here`) is enough to satisfy env validation; the apps start, but Google rejects the key, so the map app shows a "Google Maps isn't available" message instead of the map. Don't blank the variable out — the map and admin env schemas require it to be non-empty, so an empty value fails `pnpm dev` and `pnpm build`. To get a real key:

1. Go to [console.cloud.google.com/google/maps-apis](https://console.cloud.google.com/google/maps-apis/)
2. Create a project and enable **Maps JavaScript API** and **Places API (New)**
3. Create an API key
4. Set the key in `apps/map/.env` (and in `apps/admin/.env` if you want map tiles in the admin UI):
   `F3_GOOGLE_API_KEY=your-key-here`

> **Troubleshooting AuthFailure:** If the map shows an "AuthFailure" error after adding your key, the API key likely has HTTP referrer restrictions that block `localhost`. In the Google Cloud Console, set **Application restrictions** to **None** (or add `http://localhost:3000/*` as an allowed HTTP referrer) for local development.

### 4. (Optional) Open Code in VSCode or other IDE

Instead of interating with code via terminal, you can use an IDE like Visual Studio Code.

```bash
code .
```

The above command will install code if you don't have it already and then open you workspace in it.

### 5. Start the app servers

```bash
pnpm dev
```

| App          | URL                                                                                                 |
| ------------ | --------------------------------------------------------------------------------------------------- |
| Map          | <http://localhost:3000>                                                                             |
| API          | <http://localhost:3001>                                                                             |
| Admin        | <http://localhost:3002>                                                                             |
| Me           | <http://localhost:3003>                                                                             |
| Auth2        | <http://localhost:3004> (the frozen auth2 release in Docker; Admin, Me and the API sign in here)    |
| Homepage     | <http://localhost:3005>                                                                             |
| Region pages | <http://localhost:3006>                                                                             |
| Slackbot     | <http://localhost:3007> (health check; only with `pnpm dev --include-py` or `--filter f3-slackbot`) |
| Auth         | <http://localhost:3008> (`apps/identity`, the new provider; no app uses it yet)                     |

Auth2 runs in Docker, built from its frozen release on the first `pnpm docker:up` (a few minutes).
Signing in needs only Postgres and Mailpit. Creating a new account there also calls the API, which
the container can't reach on Linux or WSL (the API listens on 127.0.0.1 only), so on those use a
seeded user or insert the user into `users` first.

---

## Set Up

### 1. Clone and install dependencies

> If you are on Windows, it is recommended you use WSL (Windows Subsystem for Linux) to run local development.

The following commands will set up the base environment. If any commands fail, look below for more detailed setup.

```bash
git clone git@github.com:F3-Nation/f3-nation.git
cd f3-nation
nvm install        # installs the Node version in .nvmrc
uv --version       # optional unless working on Python
pnpm install
```

For Python dependency setup and checks, see [uv installation](#uv-python-package-manager-for-slackbot).

## Daily workflow

After the one-time setup is done, your daily commands are:

```bash
pnpm docker:up        # start Docker services in the background (detached)
pnpm docker:up:logs   # start Docker services and stream their logs to the terminal
pnpm docker:down      # stop Docker services
pnpm dev              # start app servers (in a separate terminal)
```

Use `docker:up` for normal day-to-day use — containers run in the background and you get your terminal back. Use `docker:up:logs` when you need to watch container output in real time, such as debugging a Postgres startup issue or monitoring GCS emulator traffic.

The Docker containers save their data in named volumes (`postgres_data`, `gcs_data`), so your data persists between restarts.

## Running several checkouts at once (git worktrees)

Every checkout normally uses the same ports (apps on 3000–3007, Postgres on 5433, …) and the same containers, so a second checkout, such as a `git worktree` for reviewing a PR, would collide with the first. Give the second checkout a **slot** from 1 to 9 instead. Put the worktree under `.claude/worktrees/`, not in a sibling folder ([why](../AGENTS.md#build-test-and-development-commands)):

```bash
git worktree add .claude/worktrees/review some-branch
cd .claude/worktrees/review
pnpm install
pnpm local:setup --slot 1
pnpm dev
```

A slot moves every port up by 100 × the slot number, and gives the checkout its own containers (`f3-wt1-postgres`, …) and its own database:

| Service    | Default (slot 0) | Slot 1    | Slot N         |
| ---------- | ---------------- | --------- | -------------- |
| Apps       | 3000–3007        | 3100–3107 | 3000 + 100N, … |
| Postgres   | 5433             | 5533      | 5433 + 100N    |
| Mailpit UI | 8025             | 8125      | 8025 + 100N    |
| SMTP       | 1025             | 1125      | 1025 + 100N    |
| GCS        | 9023             | 9123      | 9023 + 100N    |
| Adminer    | 8080             | 8180      | 8080 + 100N    |

The slot is saved in the root `.env` (gitignored), which `docker compose`, `pnpm docker:up`, `pnpm dev`, and later `pnpm local:setup` runs all read. `local:setup` also writes the matching URLs into the checkout's per-app `.env` files and seeds the sign-in clients for Admin and Me with the slot's ports.

- `pnpm dev` picks up the slot by itself, including ports added after the slot was saved. To start a single app, use `pnpm dev --filter <app>`, which loads the slot the same way.
- To put a checkout back on the defaults, run `pnpm local:setup --slot 0`.
- Homepage gets `NEXT_PUBLIC_API_URL` for the slot's API. Its landing-page app links and the status page's health targets still use the default ports. Its `start` script, which [previews the built site](../apps/homepage/README.md#building), requests port 3005 in every slot and uses another if that one is busy.
- `pnpm docker:down` in a slotted checkout stops only that checkout's containers. Remove a worktree's data for good with `docker compose down -v` from inside it before deleting the worktree.

---

## Understanding the .env files

Each app, and each package whose scripts load one through `with-env`, has its own `.env` file, copied from a `.env.example` template during `pnpm local:setup`. All template values work out-of-the-box with Docker — you don't need to edit anything to get started.

A command whose `.env` file is missing runs without those settings; the `@acme/api` tests, for example, stop with `DATABASE_URL is not defined`. To create a missing file, copy its template and give it this checkout's ports (the defaults, or its slot's when it has one):

```bash
cp packages/api/.env.example packages/api/.env
bash -c '. scripts/lib/local-ports.sh && load_local_ports && rewrite_env_ports packages/api/.env'
```

A plain `cp` keeps the default ports, so in a slotted checkout the file would point at the main checkout's Postgres. Re-running `pnpm local:setup` also creates it, but it replaces every `.env` file (it keeps the old ones as `.env.bak.*`).

| Directory            | Purpose                                                                                            |
| -------------------- | -------------------------------------------------------------------------------------------------- |
| `apps/api/.env`      | API app (Hono on port 3001)                                                                        |
| `apps/identity/.env` | Auth provider (Next.js on port 3008)                                                               |
| `apps/map/.env`      | Map app (Next.js on port 3000)                                                                     |
| `apps/admin/.env`    | Admin app (Next.js on port 3002)                                                                   |
| `apps/me/.env`       | Me app (Next.js on port 3003)                                                                      |
| `apps/slackbot/.env` | Slackbot app (Python Socket Mode app; health check on port 3007)                                   |
| `packages/db/.env`   | Credentials for the `@acme/db` CLI scripts (migrations, resets, seeds, drizzle-kit, reset-test-db) |
| `packages/api/.env`  | Settings for the `@acme/api` package's tests and scripts (`packages/api`)                          |

Here's what each variable means:

### Database

| Variable            | Value                                                       | Meaning                                 |
| ------------------- | ----------------------------------------------------------- | --------------------------------------- |
| `DATABASE_URL`      | `postgresql://f3local:f3local@localhost:5433/f3nation`      | Connection string for the main database |
| `TEST_DATABASE_URL` | `postgresql://f3local:f3local@localhost:5433/f3nation_test` | Connection string for the test database |

The `5433` port is where the Docker Postgres container is exposed on your machine. Inside Docker, Postgres uses its default port (`5432`), but it's mapped to `5433` to avoid conflicts with any Postgres you might have installed locally.

### Auth & API keys

| Variable                 | Value                   | Meaning                                                                                                                                           |
| ------------------------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AUTH_SECRET`            | (any long string)       | Signs authentication tokens. Any value works locally.                                                                                             |
| `API_KEY`                | `local-api-key`         | Identifies internal API-to-API requests.                                                                                                          |
| `SUPER_ADMIN_API_KEY`    | `local-super-admin-key` | Admin-level API access key.                                                                                                                       |
| `PROXY_CLIENT_IP_SECRET` | _(unset)_               | Optional. Lets the API trust the browser IP the map and admin proxies report, so rate limits apply per visitor. Same value in api, map and admin. |
| `STRAVA_CLIENT_ID`       | _(unset)_               | Optional. Strava OAuth client id for the API's Strava connection endpoints; unset, they fail closed. Same value as the bot's.                     |
| `STRAVA_CLIENT_SECRET`   | _(unset)_               | Optional. Strava OAuth client secret for those endpoints; unset, they fail closed. Tests mock Strava.                                             |
| `FEEDBACK_DESTINATION`   | `local`                 | Optional. Where feedback becomes a ticket. `local` returns a made-up reference and creates nothing; unset, the feedback endpoint is off.          |

### Email (Mailpit)

All outbound emails are captured by [Mailpit](https://mailpit.axllent.org/) — no emails actually leave your machine. Open <http://localhost:8025> to read any email the app sends (password resets, notifications, etc.).

| Variable                   | Value                    | Meaning                                                                 |
| -------------------------- | ------------------------ | ----------------------------------------------------------------------- |
| `EMAIL_SERVER`             | `smtp://localhost:1025`  | Points to Mailpit's SMTP port                                           |
| `EMAIL_FROM`               | `noreply@f3nation.local` | Sender address shown in Mailpit                                         |
| `EMAIL_ADMIN_DESTINATIONS` | `admin@f3nation.local`   | Admin notification recipients (visible in Mailpit)                      |
| `EMAIL_REGION_IN_A_BOX_CC` | _(unset)_                | Optional CC list (comma-separated) for "region in a box" welcome emails |

### Google Cloud Storage (GCS emulator)

| Variable            | Value            | Meaning                                                           |
| ------------------- | ---------------- | ----------------------------------------------------------------- |
| `GCS_EMULATOR_HOST` | `localhost:9023` | Tells the app to use the local emulator instead of real GCS       |
| `F3_CHANNEL`        | `local`          | Selects staging bucket (`f3-public-images-staging`) for local dev |

When `GCS_EMULATOR_HOST` is set, the upload route skips Google authentication entirely and sends files directly to the local fake-gcs-server. Uploaded logos are stored in a Docker volume at canonical paths such as `org-logos/{orgId}.jpg` and served at `http://localhost:9023/f3-public-images-staging/<path>`.

### Client-side URLs

These tell each Next.js app where to find the other apps. Don't change these unless you're running on non-default ports.

| Variable                | Value                   |
| ----------------------- | ----------------------- |
| `NEXT_PUBLIC_API_URL`   | `http://localhost:3001` |
| `NEXT_PUBLIC_MAP_URL`   | `http://localhost:3000` |
| `NEXT_PUBLIC_ADMIN_URL` | `http://localhost:3002` |
| `NEXT_PUBLIC_AUTH_URL`  | `http://localhost:3004` |
| `NEXT_PUBLIC_CHANNEL`   | `local`                 |

### Google Maps

| Variable            | Value      | Meaning                                                                                                                                                                                                                                    |
| ------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `F3_GOOGLE_API_KEY` | (your key) | Google Maps JavaScript API key, read by the map and admin apps. They start with the `.env.example` placeholder instead of a real key (the map app shows a "Google Maps isn't available" message), but an empty value fails env validation. |

---

## Database management

### Browse the database with Adminer

1. Open <http://localhost:8080>
2. Fill in the login form:
   - **System**: PostgreSQL
   - **Server**: `postgres`
   - **Username**: `f3local`
   - **Password**: `f3local`
   - **Database**: `f3nation`
3. Click **Login**

You can run SQL queries, browse tables, and edit data from here.

### Useful database commands

```bash
pnpm db:migrate:local # apply any pending migrations
pnpm db:studio        # open Drizzle Studio (interactive schema browser)
pnpm db:seed:local    # re-run the local seed (safe to run multiple times)
pnpm db:reset         # DANGER: wipe and recreate the database
pnpm db:load:snapshot # replace the seed data with the sanitized Prod snapshot
```

### Load the sanitized Prod snapshot

The default seed is a small fake dataset. If you want real-shaped data (Prod's
org hierarchy and events, plus event instances from about 6 months back to 90
days ahead with their attendance, and achievement awards), load the sanitized
Prod snapshot instead. Emails, phone numbers and Slack ids
are replaced with fakes, private events are dropped, and free-text fields such
as backblasts and user profiles are cleared. How it is produced and checked is
in [Developer snapshot](STAGING_REFRESH.md#developer-snapshot---snapshot-only).

```bash
pnpm db:load:snapshot                     # download the published snapshot, ask, then load it
pnpm db:load:snapshot --yes               # same, without the confirmation prompt
pnpm db:load:snapshot --file ./snap.tar   # load a snapshot you already have
```

- **It replaces data.** The kept tables are truncated (with `CASCADE`, so
  tables that reference them are emptied too) and restored in one
  transaction, so the seed data in them is gone. The dev logins, API keys and
  OAuth clients are re-created afterwards, so you can still sign in locally.
- **Run it on an up-to-date local database.** Docker must be running (`pnpm docker:up`) and
  migrations applied (`pnpm db:migrate:local`); the loader refuses a database
  whose migrations are older than the snapshot's.
- **It only runs against a disposable local database** (the one
  `pnpm local:setup` creates) and refuses when `CI` is set.
- **Age.** A snapshot is cut on demand, not on a schedule. The loader prints
  when it was exported.
- **Worktree slots.** In a `--slot N` checkout the load goes into that slot's
  own database container.
- **Not published?** A 404 means there is no snapshot at the published
  location right now; ask in the project's Slack where it went, and keep the
  seed data meanwhile.

To go back to the fake data, run `pnpm db:reset`, then `pnpm db:migrate:local`
and `pnpm db:seed:local`.

### Adding your own seed data

The seed script lives at [packages/db/src/local-seed.ts](../packages/db/src/local-seed.ts). It creates:

- An F3 Nation org hierarchy (nation → sectors → areas → regions → AOs)
- Locations with coordinates centered around Charlotte, NC and Boone, NC
- Three dev users: `dev-admin@f3local.dev`, `dev-editor@f3local.dev`, and `dev-user@f3local.dev`
- Standard event types (Bootcamp, Run, Ruck, etc.)
- OAuth clients for the Me app (`f3-me-local`) and the Admin app (`f3-admin-local`)

To add more data:

1. Open `packages/db/src/local-seed.ts`
2. Add entries to the `REGIONS`, `AOS`, or `DEV_USERS` arrays at the top of the file
3. Run `pnpm db:seed:local` to apply your additions

All inserts use `onConflictDoNothing()`, so re-running the seed won't duplicate existing data.

---

## GCS emulator

Logo uploads in the Admin app are handled by the GCS emulator (`fake-gcs-server`) running at `http://localhost:9023`. (Logo uploads have been removed from the Map app; AO logos are managed exclusively in Admin.)

### How it works

1. When you upload a logo, the Admin app sends the image to its `/api/upload-logo` route
2. The route detects `GCS_EMULATOR_HOST` in the env and calls the emulator instead of real GCS
3. The emulator stores the file in the `f3-public-images-staging` bucket (local `F3_CHANNEL`)
4. The returned public URL points to `http://localhost:9023/f3-public-images-staging/org-logos/<orgId>.jpg`

### Browsing stored files

To list all uploaded files in the emulator:

```bash
curl http://localhost:9023/storage/v1/b/f3-public-images-staging/o | jq '.items[].name'
```

Individual files are directly accessible at `http://localhost:9023/f3-public-images-staging/<filename>`.

### Slackbot

On Cloud Run the slackbot writes files under `/mnt`, where GCS buckets are mounted. When `GCS_EMULATOR_HOST` is set in `apps/slackbot/.env`, it stores them through the emulator's API instead:

| Files                                     | Emulator location                                                   |
| ----------------------------------------- | ------------------------------------------------------------------- |
| Backblast photos, user avatars, org logos | `FILE_BUCKET_PREFIX` bucket (`f3-public-images-staging`), by folder |
| Generated calendar images                 | `calendar-images/` folder of the `FILE_BUCKET_PREFIX` bucket        |

Calendar images follow `SLACKBOT_ENV`: Production keeps them in the root of the `f3nation-calendar-images` bucket, whose `<region>-<week>.png` files websites embed; every other environment uses the `calendar-images/` folder, so Staging can't overwrite or delete Production's images.

Slack's servers download message images themselves and can't reach `localhost`, so a block with an emulator image URL would be rejected. Locally, the slackbot posts a link to each emulator image instead of embedding it; open the link in your browser to see the stored file. Deployed, URLs point at `storage.googleapis.com` and images embed as usual.

### Resetting uploaded files

To delete all uploaded logos:

```bash
pnpm docker:down -v        # stop containers AND destroy volumes
pnpm local:setup           # restart and re-initialize
```

Or, to keep other data but clear just the GCS volume:

```bash
docker volume rm f3-local_gcs_data
pnpm docker:up
# then re-create the bucket the local apps write to:
curl -X POST http://localhost:9023/storage/v1/b \
  -H "Content-Type: application/json" \
  -d '{"name": "f3-public-images-staging"}'
```

---

## Stopping and resetting

### Stop services (keep data)

```bash
pnpm docker:down
```

This stops the containers but keeps the Docker volumes. Your database and uploaded files will still be there when you run `pnpm docker:up` again.

### Stop services and delete all data

```bash
docker compose -f docker-compose.yml down -v
```

The `-v` flag removes the named volumes (`postgres_data`, `gcs_data`). Next time you run `pnpm local:setup`, it will start fresh.

---

## Troubleshooting

### Python workspace dependencies were skipped because `uv` is missing

Install `uv`:

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh
```

Close and reopen your terminal so the installer's shell-profile changes take
effect, then return to the repository root. Verify `uv` is on `PATH` and sync all
Python workspace dependencies:

```bash
uv --version
pnpm python:install
```

A `Skipping …` message means the Python check did not run. After installing
`uv`, rerun the check: Python tasks using the shared wrapper do not reuse Turbo
results. This also means Python type checks run during each commit hook when
`uv` is installed. See [CI_PIPELINE.md § Gate-by-gate](CI_PIPELINE.md#gate-by-gate) for the cache policy.

### Port already in use

If you see an error like `port is already allocated`, another process is using that port.

```bash
# Find what's using port 5433:
lsof -ti:5433

# Kill it:
lsof -ti:5433 | xargs kill
```

If the port is taken again right after you kill the process, you probably have the legacy Cloud SQL Auth Proxy installed as an auto-restarting service (from the removed `db:proxy:install`, or from the old guide's manual steps). Disable and remove it rather than killing it:

```bash
# macOS (removes both the scripted and the manually installed agent):
launchctl bootout "gui/$(id -u)/com.f3nation.cloud-sql-proxy" 2>/dev/null || true
launchctl bootout "gui/$(id -u)/com.google.cloud-sql-proxy" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/com.f3nation.cloud-sql-proxy.plist" \
  "$HOME/Library/LaunchAgents/com.google.cloud-sql-proxy.plist"

# Linux / WSL:
systemctl --user disable --now cloud-sql-proxy 2>/dev/null || true
rm -f "$HOME/.config/systemd/user/cloud-sql-proxy.service"
systemctl --user daemon-reload
```

The same pattern works for ports 8080 and 9023.

### WSL - Ports in use or 'could not translate host name

If you're using WSL, know that different instances of WSL can affect each other. This pertains to docker, docker network, and ports. If you have docker running on one WSL distribution, it could prevent it working here. If you've already stood up the system and are in a weird state follow these steps.

1. Launch all other instances of WSL you have and shutdown docker with

```bash
sudo systemctl stop docker.socket docker.service
```

2. Restart docker in the Nation monorepo distro (this won't affect any existing data)

```bash
docker compose -f docker-compose.yml down --remove-orphans
sudo systemctl restart docker
pnpm local:setup
```

### `pnpm ci:local` freezes the machine or runs out of JavaScript heap

`pnpm ci:local` runs the same checks as CI, and Turbo runs each check's tasks across the workspaces in parallel. Several of them (`tsc`, `next build`, type-aware ESLint) each take gigabytes of memory, and Node sizes its default heap limit from the memory it can see. A laptop, or a WSL 2 VM that only gets part of the Windows host's memory, can run out under Turbo's default concurrency. The symptoms are the whole machine locking up, or a task dying with `JavaScript heap out of memory`.

These are per-machine settings, so keep them out of the repo:

1. **Run fewer tasks at once.** Turbo reads `TURBO_CONCURRENCY`. Set it on the command rather than in your shell profile, then start low and raise it until the machine stays responsive:

   ```bash
   TURBO_CONCURRENCY=4 pnpm ci:local
   ```

   `pnpm dev` starts the apps as long-running Turbo tasks, and Turbo refuses to start when its concurrency is lower than that number of tasks plus one. If you export `TURBO_CONCURRENCY` from your profile anyway, override it with `pnpm dev --concurrency=<n>`.

2. **Raise Node's heap limit** if a task still runs out of heap. First check the current limit in MB, then set a value above it:

   ```bash
   node -p 'require("v8").getHeapStatistics().heap_size_limit / 1048576'
   export NODE_OPTIONS="--max-old-space-size=6144"
   ```

   The limit caps the JavaScript heap of each Node process, not total memory. One task can start several Node processes (Vitest runs its test files in worker processes, for example), and each process also uses memory outside its heap, so the limit times `TURBO_CONCURRENCY` underestimates the real peak. Leave plenty of headroom below the memory you actually have, or the system swaps or kills processes instead. `NODE_OPTIONS` also applies to every other Node program you run from that shell.

3. **On WSL 2, give the VM more memory.** WSL 2 caps its VM at part of the Windows host's memory. First check the current cap: the `total` column of `free -h` inside your distro. Pick a value above it that still leaves a few GB for Windows itself; a fixed number can lower the cap on a host with more memory. Then create or edit `%UserProfile%\.wslconfig` on Windows. For example, on a 16 GB host:

   ```ini
   [wsl2]
   memory=12GB
   ```

   Then run `wsl --shutdown` from PowerShell and reopen your distro. Check the new total with `free -h`. With more memory you may not need the other two settings.

If one task runs out of heap even on its own, that task's memory use has grown, so open an issue that names it rather than only raising the limit. Run it alone with `pnpm --filter <package> <task>` (for example `pnpm --filter f3-map typecheck`); the root scripts such as `pnpm typecheck` run that task in every workspace through Turbo.

### Postgres won't start

Check the container logs:

```bash
docker compose logs postgres
```

If the logs show a data directory error, try removing the volume and starting fresh:

```bash
docker compose -f docker-compose.yml down -v
pnpm local:setup
```

### GCS bucket not found (404 on upload)

The bucket the local apps write to needs to be created after the emulator starts. Run:

```bash
curl -X POST http://localhost:9023/storage/v1/b \
  -H "Content-Type: application/json" \
  -d '{"name": "f3-public-images-staging"}'
```

### Migrations failing

Make sure Docker is running and Postgres is healthy:

```bash
docker ps                     # should show f3-postgres, f3-adminer, f3-gcs (f3-wtN-* in a slot)
docker compose exec postgres pg_isready -U f3local -d f3nation   # should print "accepting connections"
pnpm db:migrate:local
```

If migrations fail with a schema error, try resetting the database:

```bash
pnpm db:reset       # wipes and recreates tables
pnpm db:migrate:local # re-applies all migrations
pnpm db:seed:local  # re-seeds data
```

### `relation "..." does not exist`

You have pending migrations. Run:

```bash
pnpm db:migrate:local
```

### App fails to start with env validation errors

Make sure each app's `.env` file exists and has all required variables.
Re-run the setup script; it reuses the slot saved in the root `.env`. It
regenerates `.env` files from templates and backs up existing files as
`.env.bak.<timestamp>`; restore any needed custom values from those backups:

```bash
pnpm local:setup
```

Or manually re-copy an individual app:

```bash
cp apps/api/.env.example apps/api/.env
cp apps/map/.env.example apps/map/.env
# etc.
```

Then add `F3_GOOGLE_API_KEY` to `apps/map/.env` (and `apps/admin/.env`) if you have one.
