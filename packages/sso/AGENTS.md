# packages/sso

Security rules for tokens, sessions, redirects and rate limits live in
[`apps/auth/AGENTS.md` § Security rules](../../apps/auth/AGENTS.md#security-rules).
Read them before changing this package.

- Write relative imports with the `.ts` extension. Apps' Next.js builds
  compile this package from source and can't resolve a `.js` import to its
  `.ts` file; `rewriteRelativeImportExtensions` turns them into `.js` in
  `dist`, which Node loads.
