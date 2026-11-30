# F3 Nation Map Application

This is the F3 Nation Map application, an interactive map for F3 Nation locations and events.

## Application Details

- **Port**: 3000
- **Framework**: Next.js
- **TypeScript**: Yes
- **Testing**: Playwright, Vitest

## Setup

1. **Navigate to the monorepo root**:

   ```bash
   cd f3-nation
   ```

2. **Install dependencies** (if not already installed):

   ```bash
   pnpm install
   ```

3. **Environment setup**:
   - Get env.zip from F3 Nation Slack
   - Unzip and rename to `.env`
   - Place the `.env` file in this directory (`apps/map/.env`)

4. **Database setup** - Add the service account API key:

   Insert a row into the `api_keys` table in your database:

   ```sql
   INSERT INTO api_keys (key, name, description, owner_id)
   VALUES ('f3_map_service_account', 'F3 Map Service Account', 'Provides Public Access', 1);
   ```

   This key enables unauthenticated access to the public map interface.

5. **Start development server**:

   ```bash
   # From the monorepo root, start only the map app
   pnpm dev --filter f3-map

   # Or navigate to the app directory and run directly
   cd apps/map
   pnpm dev
   ```

## Environment Variables

Environment variables are application-specific in this monorepo. The `.env` file should be placed in the application directory (`apps/map/`) rather than the monorepo root.

Required environment variables (typically provided in env.zip):

- Database connection strings
- Authentication secrets
- API keys
- Application configuration

## Development

### Running Tests

Deployment-helper unit tests require Bash 4 or newer first on `PATH`. Follow the
[Bash prerequisite setup](../../docs/LOCAL_DEV_DOCKER.md#bash-for-deployment-helper-tests)
before running the Map tests, including on macOS.

```bash
# Run all tests for the map app
pnpm test --filter f3-map

# Run specific test suites
cd apps/map
pnpm test    # Vitest unit tests
pnpm test:e2e # Playwright e2e (blocking tier)
```

### Building for Production

```bash
# Build the map application
pnpm build --filter f3-map
```

### Source maps

`next build` uploads client and server source maps to PostHog error tracking
when both of these build-time variables are set, then deletes the `.map` files
so they are never served:

- `POSTHOG_PERSONAL_API_KEY`: a PostHog personal API key scoped to
  error-tracking writes.
- `POSTHOG_PROJECT_ID`: the PostHog project that receives them.

`RELEASE_VERSION` (optional) tags the upload; the deploy sets it to the
release version. Leave both credentials unset for local and preview builds:
the build then skips source maps. Setting only one fails the build, and so
does a failed upload, so a keyed release never ships without its maps.

These are build-time only. In the deploy they come from a repository-level
GitHub variable and secret (see
[the release process](../../docs/RELEASE_PROCESS.md#5-deploy-workflow-fires)),
with the key passed to `docker build` as a BuildKit secret. Never set them in
the Cloud Run runtime env.

### Linting

```bash
# Run linting for the map app
pnpm lint --filter f3-map
```

## Features

- Interactive map interface
- Location management
- Event scheduling and display
- User authentication
- Responsive design

## Embedding the map

Sites embed the map in an iframe (see `iframe-test.html`). URL options:

- `lat`, `lon` (or `lng`): center there, at street level (`CLOSE_ZOOM`).
- `locationId`: open that workout's panel, at street level. Add `eventId` to
  select one of its events.
- `zoom`: starting zoom. With `lat`/`lon` or `locationId`, it replaces street
  level. Without them, it also sets the zoom of the first jump to the
  visitor's location.

With no options, the map centers on the visitor (if they allow location) at
`USER_LOCATION_ZOOM` (10, a regional view; how far it reaches depends on the screen or iframe size). The theme defaults to
dark; a visitor's choice in Settings overrides it.

## Email sign-in

Emailed sign-in codes and links are single-use, including simultaneous attempts:
the shared auth adapter deletes the token in the same statement that reads it.
Only the newest code or link sent to an address works, and one wrong guess
ends it, so each email allows a single attempt. An address is sent at most 5
codes or links an hour, and none within 30 seconds of the last. Each allowed
send is recorded in `auth_verification_sends`, which redeeming a code doesn't
touch, so redeemed codes still count. The `signIn` callback enforces the
limit before Auth.js sends anything, so a refused request sends no email and
leaves the address's live code working. Sends and redemptions for one address
run under a database lock, so these limits hold across instances and parallel
requests.

An incorrect, expired, superseded or already-used token shows the auth error
page's `Verification` message. A refused send redirects to its `AccessDenied`
message. A database failure shows its `Configuration` (server error) message,
because Auth.js treats adapter errors as server faults.

## Contributing Map Changes

Signed-in users can contribute changes to the map directly. Supported change
requests cover create, edit, move, and delete for AOs, locations, and workouts
(events) — for example creating a new AO with its location and first workout,
editing an AO's details (name, website, address, contact info) or a workout's
times, moving an AO to a different region or location, moving a workout to a
different AO, and deleting AOs or workouts.

How a submission is applied depends on the submitter's role for the affected
region(s):

- **Editors and admins** of every org affected by the change have their
  submission applied immediately — it appears on the live map right away and is
  recorded as approved.
- **Everyone else** has their submission queued as a pending change request.
  The admins/editors of the affected region review it (escalating up the org
  hierarchy if the region has none) before it appears on the live map.

**AO logos are not editable from the map.** The map shows an AO's current logo
as read-only. To add or change a logo, use Admin at
[admin.f3nation.com](https://admin.f3nation.com). Logo uploads have been removed
from the map entirely.

## Architecture

This application is built with:

- **Next.js 14** with App Router
- **React** with TypeScript
- **Tailwind CSS** for styling
- **oRPC** for type-safe API calls
- **Drizzle ORM** for database operations
- **Playwright** for end-to-end testing
- **Vitest** for unit testing

## Related Documentation

- [Main Monorepo README](../README.md) - Overview of the entire monorepo structure
- [API Package README](../../packages/api/README.md) - Backend API documentation
- [UI Package README](../../packages/ui/README.md) - Shared UI components
