# Homepage crawl metadata

The public homepage provides search engines with crawl rules and a sitemap.
Both are generated at build time for GitHub Pages; no server or account is
required to read them.

## Acceptance criteria

- The homepage build writes `robots.txt` and `sitemap.xml` into `out/`.
- `robots.txt` allows every crawler to access all paths and links to the sitemap.
- The sitemap lists the root and `/org/` pages with HTTPS URLs and trailing
  slashes, matching the site's static export configuration.
- The sitemap focuses on the landing page and public directory. It omits the
  review dashboard and service status pages, which serve operational workflows;
  crawl rules still allow access to them.
- Both files derive their origin from the deployment domain in
  [public/CNAME](../../apps/homepage/public/CNAME).

## Verification

[Metadata tests](../../apps/homepage/src/app/metadata.test.ts) check the crawl
rules, URLs and static route configuration. Build with
`pnpm -C apps/homepage build` and inspect both exported files to verify the
Next.js output.
