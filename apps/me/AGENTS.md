<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# F3 Me — Agent Guide

> This document provides context for AI coding agents working on the F3 Me app.

## Architecture Overview

F3 Me is a Next.js App Router application that provides self-service profile editing for F3 Nation users. It uses F3 SSO for authentication and proxies all data operations through the F3 Nation API.

### Key Architectural Decisions

1. **User-scoped OAuth tokens**: The app stores `access_token` and `refresh_token` in `httpOnly` cookies and calls the F3 API as the authenticated user. The account merge decline routes are the exception: they send no user token, because the email link's token is the credential.
2. **No direct database access**: All data operations go through the F3 Nation API (`api.f3nation.com`). There is no database in this app.
3. **Meta field merging**: The `meta` field in the user profile is a JSON string. When updating, parse existing meta, merge editable keys, preserve all unknown keys, and re-serialize.
4. **Position and role removal**: The app calls `client.me.deletePosition` / `client.me.deleteRole` with the org and the ID to remove; it never reads or writes an org's full position list.

## File Structure

```text
src/
├── app/
│   ├── layout.tsx          — Root layout (AuthProvider, Navbar, Toaster)
│   ├── page.tsx            — Landing page (redirects if authed)
│   ├── globals.css         — Tailwind CSS + CSS variables
│   ├── profile/page.tsx    — Profile editor (server component)
│   ├── [year]/page.tsx     — Beatdown Breakdown for a year, e.g. /2026 (server component)
│   ├── [year]/layout.tsx   — 404s an address that names no year, ahead of the loading screen
│   ├── account-merge/      — Merges the user's other accounts into this one (server component)
│   │   └── decline/        — Public "This wasn't me" page of an account merge email
│   ├── breakdown/page.tsx  — Forwards to the year worth showing today
│   └── api/
│       ├── account-merge/  — Runs a step of the user's merge; decline/ uses the email link's token
│       ├── auth/           — OAuth login/callback/me/logout routes
│       └── profile/        — Profile CRUD (GET/PATCH, avatar, roles, positions)
├── components/
│   ├── profile-form.tsx    — Main profile editing form (client component)
│   ├── avatar-upload.tsx   — Drag-and-drop avatar upload
│   ├── region-select.tsx   — Searchable region dropdown
│   ├── role-list.tsx       — Role badges with remove buttons
│   ├── position-list.tsx   — Position badges with remove buttons
│   ├── account-merge/      — The merge page: start form, email cards, preview
│   ├── breakdown/          — The Breakdown story: stage, shared motion helpers and
│   │                         one folder per animated scene under scenes/ (client)
│   ├── navbar.tsx          — Top navigation bar
│   └── auth-card.tsx       — Sign-in card for landing page
└── lib/
    ├── auth/
    │   ├── constants.ts    — Cookie names, TTLs
    │   ├── oauth.ts        — SSO adapter (createSsoAdapter from @f3nation/sso-next-old)
    │   ├── server.ts       — getSessionUser(), checkSession(), requireAuth() (re-verify the access token)
    │   └── AuthProvider.tsx — Client-side auth context
    ├── api/client.ts       — Server-side F3 API client
    ├── breakdown/story.ts  — Breakdown year parsing and defaults
    ├── breakdown/view.ts   — The API's year laid out for the Breakdown's scenes
    ├── breakdown/trophies.ts — The trophies a year earns, and how near the rest are
    ├── gcs.ts              — Google Cloud Storage upload helper
    └── types.ts            — TypeScript interfaces
```

## API Reference

- **Base URL**: `F3_API_BASE_URL` env var (must include `/v1`, e.g. `https://staging.api.f3nation.com/v1`)
- **Client**: typed oRPC client (`@orpc/client`) backed by `@acme/api` router — see `src/lib/api/client.ts`
- **Headers**: `Authorization: Bearer {access_token}` (not on the decline routes), `Client: f3-me` (set automatically by the client factory)

### Key Procedures

- `client.me.profile()` — Load authenticated user's profile (user fields + roles + positions)
- `client.me.regions()` — List every region; offer only those with `isHomeRegionEligible` as new choices
- `client.me.breakdown({ year })` — The user's own year in review ([spec](../../docs/specs/me-breakdown-page.md))
- `client.accountMerge.*` — The user's own account merge ([spec](../../docs/specs/account-merge.md))
- `client.me.updateProfile(payload)` — Update user profile fields
- `client.me.deleteRole({ orgId, roleId })` — Remove a role from the user
- `client.me.deletePosition({ orgId, positionId })` — Remove a position from the user

## Authentication Flow

OAuth 2.0 Authorization Code + PKCE via `https://auth.f3nation.com`:

1. `/api/auth/login` → Set CSRF + code_verifier cookies → Redirect to auth provider
2. Auth provider authenticates user (email → 6-digit code)
3. Redirect to `/api/auth/callback` → Validate CSRF → Exchange code for tokens → Fetch userinfo (to confirm email) → Store `access_token` + `refresh_token` cookies
4. The proxy (`src/proxy.ts`) performs full RS256 + JWKS verification and refreshes the access token when needed using the refresh token.
5. Server components verify the access token again with `verifyAccessToken` from `@f3nation/sso-next-old` (`getSessionUser()` / `requireAuth()` in `server.ts`, cached per request), so a request that bypasses the proxy still can't use a forged or expired token.

## Editable Fields

Profile form allows editing these fields only (whitelist):

- `f3Name`, `firstName`, `lastName`, `phone`, `homeRegionId`
- `avatarUrl` (via file upload)
- `emergencyContact`, `emergencyPhone`, `emergencyNotes`
- Meta sub-fields: `f3_name_origin`, `my_f3_why`, `user_emergency_info_dr_sharing`, `start_date_override`, `brought_by`

## Testing

Tests use Vitest and are in `__tests__/`. Run with `pnpm test`.

## Common Enhancement Tasks

### Adding a new editable field

1. Add to `ProfileUpdatePayload` in `src/lib/types.ts`
2. Add field name to `EDITABLE_FIELDS` set (or `META_FIELDS` if it's a meta field) in `src/app/api/profile/route.ts`
3. Add form state and input to `src/components/profile-form.tsx`
4. Add test case in `__tests__/api/profile.test.ts`

### Adding a new API endpoint

1. Add function to `src/lib/api/client.ts`
2. Create route handler in `src/app/api/`
3. Add tests in `__tests__/api/`

### Adding a shadcn/ui component

Shared primitives live in `packages/ui`. Add the component there (see `packages/ui/README.md`) and import it from `@acme/ui/<component>`.

### Avatar storage

Avatar uploads go through `@acme/storage` as the Cloud Run service's own
identity, never a stored key. The service account and its secret grants are
declared in [`infra/`](infra/); its grant on the shared avatar bucket belongs
to the bucket's project. The auth modes are in
[`packages/storage/README.md`](../../packages/storage/README.md).

### Cloud configuration and env vars

[`infra/staging`](infra/staging/main.tf) and
[`infra/production`](infra/production/main.tf) declare the whole Cloud Run
service: the image, env vars, secrets, scaling, accounts and IAM. Each
release deploys its image by applying them (see
[`infra/README.md`](../../infra/README.md#app-stacks-and-releases)), and
changes to them follow [`infra/AGENTS.md`](../../infra/AGENTS.md).

### Auth proxy and sessions

Auth proxy (`proxy.ts`) and session changes follow
[`apps/auth/AGENTS.md` § Security rules](../auth/AGENTS.md#security-rules).

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
