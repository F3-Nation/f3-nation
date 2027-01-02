# Standing smoke checks

Copy the lines for each releasing app into its "Quick checks by app" section.
Keep this list to 2–3 checks per app; edit it here when an app changes.

## Admin

- [ ] Sign in with F3 SSO. The Workouts table loads with rows.
- [ ] Open a workout, make a small edit, and save. It saves with no error.

## Auth

The `identity` component. Sign in on its own page: an app that still uses auth2
would pass without touching this release.

- [ ] Open https://staging.auth3.f3nation.com in a private window and select **Sign in**. Enter your email, then the 6-digit code from the email. The page says **Signed in as** with your email.

## API

- [ ] https://staging.api.f3nation.com/v1/ping returns `200`.
- [ ] https://staging.api.f3nation.com/docs/openapi.json loads as JSON.

## Map

- [ ] Open the map logged out in a private window. Pins appear; the page is not blank.
- [ ] Search for a known AO, click its pin, and the workout details open.

## Me

- [ ] Sign in with F3 SSO. Your profile shows your name.
- [ ] Edit **My F3 Why** and click **Save Changes**. Reload to confirm the edit saved with no error.

## Region Pages

- [ ] https://staging.regions.f3nation.com shows **Available Regions**. Open a region that has workouts: its page lists them, with no error page.

## Slackbot

- [ ] In the Slack workspace connected to the Staging bot, run a slash command you know. The bot responds. If you don't have access to that workspace, leave this unchecked and say so in `#monorepo`.

## Homepage

Homepage has no Staging, so the Staging test plan leaves it out. The
Production release plan's test step runs these checks once its deploy is
approved.

- [ ] https://apps.f3nation.com/ loads, and the version shown at the bottom of the page matches the release.
- [ ] https://apps.f3nation.com/org loads and the org chart expands.
