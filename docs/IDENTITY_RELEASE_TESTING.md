# Identity release testing

How to check a release of the sign-in provider (the `identity` Cloud Run
service, published at `staging.auth3.f3nation.com` and `auth3.f3nation.com`)
in staging and then prod. The files it uses are in
[`scripts/identity-release/`](../scripts/identity-release/):

| File                                                                               | What it does                                                                    |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| [`jwks-check.sql`](../scripts/identity-release/jwks-check.sql)                     | Read-only row count of `identity.jwks`                                          |
| [`test-clients.sql`](../scripts/identity-release/test-clients.sql)                 | Creates two public PKCE test clients and their API resource link, per env       |
| [`test-clients-cleanup.sql`](../scripts/identity-release/test-clients-cleanup.sql) | Deletes the test clients (their tokens, consents and resource links cascade)    |
| [`validate.sh`](../scripts/identity-release/validate.sh)                           | HTTPS checks: health, discovery, JWKS, switched-off routes, then a browser flow |

Staging first. Prod only once staging is signed off.

## Signing keys, before the first deploy

The provider makes its first signing key on the first `/jwks` or
`/api/health` request, encrypted with that environment's
`BETTER_AUTH_SECRET`. A key written under another secret can't be decrypted,
so check the table before the first `identity` deploy reaches an
environment:

- Before the first deploy, expect `0`.
- After the first deploy, `1` is normal: the health check made it.
- If it isn't `0` before the deploy, stop and find out what wrote it.

Connect through the Cloud SQL Auth Proxy ([`CLOUD_SQL_PROXY.md`](CLOUD_SQL_PROXY.md)),
then:

```sh
psql -h 127.0.0.1 -p <proxy port> -U <your login> -d <f3_staging or f3_prod> -X \
  -f scripts/identity-release/jwks-check.sql
```

Read `identity_jwks_rows`. If your login gets `permission denied` on that
line, the stats line above it still answers: `n_tup_ins` 0 means no row was
ever inserted.

For the same reason, a prod-to-staging refresh must never copy
`identity.jwks`: staging would get a key its secret can't decrypt.

## Test clients

Run once the identity schema migrations are in that database. It can run
before the deploy; the provider accepts the resource row already being there.

```sh
psql <f3_staging connection> -X -v env=staging -f scripts/identity-release/test-clients.sql
psql <f3_prod connection>    -X -v env=prod    -f scripts/identity-release/test-clients.sql
```

The login needs INSERT on `identity.oauth_resource`, `identity.oauth_client`
and `identity.oauth_client_resource`. The file refuses to write if the
database name doesn't match the env (`f3_staging` / `f3_prod`), and it is
safe to re-run.

|                                  | `f3-release-test`                                               | `f3-release-test-web` |
| -------------------------------- | --------------------------------------------------------------- | --------------------- |
| Type                             | native, public (no secret), PKCE                                | web, public, PKCE     |
| Scopes                           | openid profile email offline_access                             | openid profile email  |
| Grants                           | authorization_code, refresh_token                               | authorization_code    |
| Redirect URI                     | `<auth3 origin>/release-test/callback`                          | same                  |
| Post-logout URI                  | `<auth3 origin>/`                                               | same                  |
| Linked resource                  | `https://staging.api.f3nation.com` / `https://api.f3nation.com` | same                  |
| skip_consent, enable_end_session | true                                                            | true                  |

There are no secrets to fill in. The redirect goes to a path on the
provider's own domain that answers 404, so the code only shows up in the
tester's own address bar. The web client exists for one check: asking it for
`offline_access` must fail with `invalid_scope`.

Once that environment is signed off, remove them:

```sh
psql <connection> -X -v env=staging -f scripts/identity-release/test-clients-cleanup.sql
```

Deleting the clients cascades to their resource links, consents, access and
refresh tokens. It leaves `oauth_resource` (real clients link to it),
testers' `session` rows (they expire) and `jwks` (never delete it).

## Validation script

Needs bash (macOS's bash 3.2 works), curl, jq and openssl.

```sh
bash scripts/identity-release/validate.sh --env staging --base-url https://<identity run.app URL>
bash scripts/identity-release/validate.sh --env staging
bash scripts/identity-release/validate.sh --env prod
```

- With `--base-url` (before the domain points at the service) it runs only
  the no-browser part. The issuer is still checked against the auth3 URL,
  because the provider names itself by `BETTER_AUTH_URL`.
- Without it, it also prints authorize URLs. Open each in a browser, sign in
  with the emailed code, and paste back the URL you land on. Press Enter to
  skip a step.
- Exit code 0 means no FAIL. One WARN is expected: signatures aren't verified
  locally. Userinfo accepting the token shows the provider can verify it, and
  the API checks signatures itself.

It checks health (db and jwks ok); discovery (issuer, endpoints under the
issuer, exactly the four scopes, no client_credentials, no registration
endpoint, RS256, S256); JWKS (RS256 keys); that the switched-off routes
(`/update-user`, the password and email-change code routes, `/token`) answer
404, dynamic registration 403, create-client 401 and client_credentials 400;
that the older provider's `/api/oauth/*` and `/api/register` routes are not
served; then sign-in with state, iss and code, the token exchange, access
token claims (iss, aud includes the API audience, azp/client_id, exp, one hour
lifetime, kid in JWKS), id_token claims (iss, aud, nonce, exp, sid), userinfo,
refresh with rotation, revoke, the web client refused `offline_access`, an
unknown resource refused (`invalid_target`), sign-out back to the registered
URI, `prompt=none` after sign-out giving `login_required`, and no redirect to
an unregistered post-logout URI.

With `openid` in the scope, the access token's `aud` is an array: the API
audience plus `<issuer>/oauth2/userinfo`. Anything that checks the audience
must accept "aud includes", not "aud equals".

## Checklist, per environment

### Before the domain move (service on its run.app URL)

- [ ] `identity.jwks` was 0 before the first deploy
- [ ] `validate.sh --base-url <run.app URL>`: no FAIL

### After the domain move

- [ ] Certificate issued: `https://<auth3 host>/api/health` loads with no TLS warning
- [ ] Test clients inserted
- [ ] Full `validate.sh` run: no FAIL
- [ ] New user: the code email arrives from the right sender, onboarding asks only first and last name (the rest optional), and lands back on the app
- [ ] Existing user who finished onboarding (`users.meta.onboarding_completed`): no onboarding, straight back. A user who never onboarded, such as a Map-only account, may see onboarding once; that is expected.
- [ ] Wrong code three times: the right code is refused after that, and a new code works
- [ ] Sign-in pages look right on a phone browser
- [ ] Cloud Run logs for `identity`: no errors during the run
- [ ] Database connections stay within the service's budget (max instances x pool size)

### Apps that don't sign in through it yet

Apps still on the older provider (`AUTH_PROVIDER_URL`) and Map (its own
email code) must be unchanged. In each one, sign out first, then:

- [ ] Admin: sign in, a page that loads API data works, sign out, sign back in
- [ ] Me: sign in, edit one profile field and save, sign out
- [ ] Map: sign in with an email code, a signed-in action works, sign out
- [ ] Sessions that were already signed in keep working (nobody got signed out)

### After sign-off

- [ ] `test-clients-cleanup.sql` run, all counts 0
- [ ] Results posted to the release owner: pass or fail per section, with the script output
