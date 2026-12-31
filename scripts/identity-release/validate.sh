#!/usr/bin/env bash
# Validates the sign-in provider (the `identity` service) over HTTPS.
# Read-only toward the database: it only calls public endpoints.
#
#   bash scripts/identity-release/validate.sh --env staging
#   bash scripts/identity-release/validate.sh --env prod
#   bash scripts/identity-release/validate.sh --env staging --base-url https://identity-xxxx.a.run.app
#
# Needs: bash (macOS 3.2 is fine), curl, jq, openssl.
#
# Part 1, no browser: health, discovery, JWKS, switched-off routes.
# Part 2, browser (skipped with --no-browser, and always with --base-url):
#   the script prints authorize URLs; open each in a browser, sign in with an
#   emailed code, and paste back the full URL you land on (a 404 page on the
#   provider's own domain, with ?code=... in the address bar). Then it checks
#   the token exchange, the claims (iss, aud, azp, exp), userinfo, refresh,
#   revoke, the web client's refusal of offline_access, an unknown resource,
#   and sign-out.
# Part 2 needs the test clients from test-clients.sql.
#
# --base-url sends requests to another address (the run.app URL before the
# domain moves). The issuer is still checked against the env's real issuer,
# because the provider names itself by BETTER_AUTH_URL, not by the address
# it was reached at.
#
# Exit code: 0 if nothing FAILed (WARNs are allowed), 1 otherwise.

set -u

ENV=""
BASE_URL=""
CLIENT_ID="f3-release-test"
WEB_CLIENT_ID="f3-release-test-web"
BROWSER=1

usage() {
  sed -n '2,27p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
}

while [ $# -gt 0 ]; do
  case "$1" in
    --env) ENV="${2:-}"; shift 2 ;;
    --base-url) BASE_URL="${2:-}"; shift 2 ;;
    --client-id) CLIENT_ID="${2:-}"; shift 2 ;;
    --web-client-id) WEB_CLIENT_ID="${2:-}"; shift 2 ;;
    --no-browser) BROWSER=0; shift ;;
    -h|--help) usage ;;
    *) echo "Unknown option: $1"; usage ;;
  esac
done

case "$ENV" in
  staging)
    ORIGIN="https://staging.auth3.f3nation.com"
    AUDIENCE="https://staging.api.f3nation.com" ;;
  prod)
    ORIGIN="https://auth3.f3nation.com"
    AUDIENCE="https://api.f3nation.com" ;;
  local)
    # The provider running locally (F3_PROVIDER_PORT 3008), for trying the script itself.
    ORIGIN="http://localhost:3008"
    AUDIENCE="http://localhost:3001" ;;
  *) echo "Pass --env staging or --env prod"; exit 2 ;;
esac

for tool in curl jq openssl; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Missing $tool"; exit 2; }
done

ISSUER="$ORIGIN/api/auth"
REDIRECT_URI="$ORIGIN/release-test/callback"
POST_LOGOUT_URI="$ORIGIN/"
if [ -n "$BASE_URL" ]; then
  BASE_URL="${BASE_URL%/}"
  BROWSER=0
else
  BASE_URL="$ORIGIN"
fi
API="$BASE_URL/api/auth"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

PASS=0; FAIL=0; WARN=0; SKIP=0
pass() { PASS=$((PASS + 1)); printf '  PASS  %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  FAIL  %s\n' "$1"; }
warn() { WARN=$((WARN + 1)); printf '  WARN  %s\n' "$1"; }
skip() { SKIP=$((SKIP + 1)); printf '  SKIP  %s\n' "$1"; }
section() { printf '\n== %s\n' "$1"; }
check() { if [ "$2" = "true" ]; then pass "$1"; else fail "$1${3:+ ($3)}"; fi; }

# http METHOD URL [curl args...] -> body in $WORK/body, status in $STATUS
STATUS=""
http() {
  local method="$1" url="$2"; shift 2
  STATUS="$(curl -sS -o "$WORK/body" -w '%{http_code}' --max-time 20 \
    -X "$method" -H "Origin: $ORIGIN" "$@" "$url" 2>"$WORK/err")" || STATUS="000"
}
body() { cat "$WORK/body"; }
jbody() { jq -r "$1" "$WORK/body" 2>/dev/null; }

b64url() { openssl base64 -A | tr '/+' '_-' | tr -d '='; }
rand() { openssl rand 32 | b64url; }

# Decodes one JWT segment (1 = header, 2 = payload) to JSON.
jwt_part() {
  local seg pad
  seg="$(printf '%s' "$1" | cut -d. -f"$2" | tr '_-' '/+')"
  pad=$(( (4 - ${#seg} % 4) % 4 ))
  [ "$pad" -gt 0 ] && seg="$seg$(printf '%*s' "$pad" '' | tr ' ' '=')"
  printf '%s' "$seg" | openssl base64 -d -A 2>/dev/null
}

urlenc() { jq -rn --arg v "$1" '$v|@uri'; }

query_param() { # query_param URL NAME -> the decoded value, or empty
  local q="${1#*\?}" v
  [ "$q" = "$1" ] && return 0
  q="${q%%#*}"
  v="$(printf '%s' "$q" | tr '&' '\n' | sed -n "s/^$2=//p" | head -n1)"
  v="${v//+/ }"
  printf '%b' "$(printf '%s' "$v" | sed 's/%\([0-9A-Fa-f][0-9A-Fa-f]\)/\\x\1/g')"
}

authorize_url() { # authorize_url CLIENT SCOPE CHALLENGE STATE NONCE RESOURCE [PROMPT]
  local u="$ISSUER/oauth2/authorize?response_type=code"
  u="$u&client_id=$(urlenc "$1")&redirect_uri=$(urlenc "$REDIRECT_URI")"
  u="$u&scope=$(urlenc "$2")&code_challenge=$3&code_challenge_method=S256"
  u="$u&state=$4&nonce=$5&resource=$(urlenc "$6")"
  [ -n "${7:-}" ] && u="$u&prompt=$7"
  printf '%s' "$u"
}

ask_landing() { # ask_landing PROMPT -> $LANDED (empty = skipped)
  printf '\n%s\n' "$1"
  printf 'Paste the full URL you landed on (Enter to skip): '
  read -r LANDED || LANDED=""
}

printf 'Environment: %s\nIssuer:      %s\nRequests to: %s\nAudience:    %s\n' \
  "$ENV" "$ISSUER" "$BASE_URL" "$AUDIENCE"

# ---------------------------------------------------------------- part 1
section "Health"
http GET "$BASE_URL/api/health"
check "GET /api/health answers 200" "$([ "$STATUS" = 200 ] && echo true)" "got $STATUS"
check "health status ok" "$([ "$(jbody .status)" = ok ] && echo true)" "$(body | head -c 300)"
check "database check ok" "$([ "$(jbody .checks.database.status)" = ok ] && echo true)"
check "jwks check ok" "$([ "$(jbody .checks.jwks.status)" = ok ] && echo true)"

section "Discovery"
http GET "$API/.well-known/openid-configuration"
check "discovery answers 200" "$([ "$STATUS" = 200 ] && echo true)" "got $STATUS"
cp "$WORK/body" "$WORK/discovery"
d() { jq -r "$1" "$WORK/discovery" 2>/dev/null; }
check "issuer is $ISSUER" "$([ "$(d .issuer)" = "$ISSUER" ] && echo true)" "got $(d .issuer)"
for key in authorization_endpoint token_endpoint userinfo_endpoint jwks_uri end_session_endpoint; do
  v="$(d ".$key")"
  check "$key is under the issuer" "$(case "$v" in "$ISSUER"/*) echo true ;; esac)" "got $v"
done
check "scopes are exactly openid profile email offline_access" \
  "$([ "$(d '.scopes_supported | sort | join(" ")')" = "email offline_access openid profile" ] && echo true)" \
  "got $(d '.scopes_supported | join(" ")')"
check "grants include authorization_code and refresh_token" \
  "$(d '(.grant_types_supported // []) | (index("authorization_code") != null and index("refresh_token") != null)')"
check "no client_credentials grant" "$(d '(.grant_types_supported // []) | index("client_credentials") == null')"
check "no registration_endpoint" "$(d '.registration_endpoint == null')"
check "id_token signed with RS256" "$(d '(.id_token_signing_alg_values_supported // []) | index("RS256") != null')"
check "PKCE S256 offered" "$(d '(.code_challenge_methods_supported // []) | index("S256") != null')"

section "JWKS"
JWKS_PATH="$(d .jwks_uri)"; JWKS_PATH="${JWKS_PATH#"$ISSUER"}"
http GET "$API${JWKS_PATH:-/jwks}"
cp "$WORK/body" "$WORK/jwks"
check "JWKS answers 200" "$([ "$STATUS" = 200 ] && echo true)" "got $STATUS"
check "JWKS has at least one key" "$(jq '(.keys // []) | length > 0' "$WORK/jwks" 2>/dev/null)"
check "every key is RS256" "$(jq '(.keys // []) | all(.alg == "RS256")' "$WORK/jwks" 2>/dev/null)"
printf '        kids: %s\n' "$(jq -r '[.keys[].kid] | join(", ")' "$WORK/jwks" 2>/dev/null)"

section "Switched-off and missing routes"
for p in /update-user /email-otp/request-password-reset /forget-password/email-otp /email-otp/request-email-change; do
  http POST "$API$p" -H 'Content-Type: application/json' --data '{"email":"x@example.com","name":"Changed"}'
  check "POST /api/auth$p answers 404" "$([ "$STATUS" = 404 ] && echo true)" "got $STATUS"
done
http GET "$API/token"
check "GET /api/auth/token (session JWT) answers 404" "$([ "$STATUS" = 404 ] && echo true)" "got $STATUS"
http POST "$API/oauth2/register" -H 'Content-Type: application/json' \
  --data '{"redirect_uris":["https://evil.example/cb"],"token_endpoint_auth_method":"none"}'
check "dynamic client registration refused (403)" "$([ "$STATUS" = 403 ] && echo true)" "got $STATUS"
http POST "$API/oauth2/create-client" -H 'Content-Type: application/json' \
  --data '{"redirect_uris":["https://evil.example/cb"]}'
check "create-client refused without a session (401)" "$([ "$STATUS" = 401 ] && echo true)" "got $STATUS"
http POST "$API/oauth2/token" --data-urlencode grant_type=client_credentials --data-urlencode "client_id=$CLIENT_ID"
check "client_credentials grant refused (400)" "$([ "$STATUS" = 400 ] && echo true)" "got $STATUS $(body | head -c 200)"
for p in /api/oauth/authorize /api/oauth/token /api/register; do
  http GET "$BASE_URL$p"
  check "auth2 route $p is not on the new service (404)" "$([ "$STATUS" = 404 ] && echo true)" "got $STATUS"
done

# ---------------------------------------------------------------- part 2
if [ "$BROWSER" = 0 ]; then
  section "Browser flow"
  skip "browser flow (--no-browser or --base-url). It needs the real domain: cookies and redirects are on $ORIGIN."
else
  section "Sign-in, tokens and claims (client $CLIENT_ID)"
  VERIFIER="$(rand)"
  CHALLENGE="$(printf '%s' "$VERIFIER" | openssl dgst -sha256 -binary | b64url)"
  STATE="$(rand)"; NONCE="$(rand)"
  URL="$(authorize_url "$CLIENT_ID" "openid profile email offline_access" "$CHALLENGE" "$STATE" "$NONCE" "$AUDIENCE")"
  ask_landing "1) Open this in a browser and sign in (first time: onboarding asks for first and last name):
$URL"
  CODE=""
  if [ -z "$LANDED" ]; then
    skip "sign-in flow"
  else
    err="$(query_param "$LANDED" error)"
    [ -n "$err" ] && fail "authorize returned error=$err $(query_param "$LANDED" error_description)"
    CODE="$(query_param "$LANDED" code)"
    check "landed on the registered redirect URI" "$(case "$LANDED" in "$REDIRECT_URI"\?*) echo true ;; esac)" "got ${LANDED%%\?*}"
    check "state came back unchanged" "$([ "$(query_param "$LANDED" state)" = "$STATE" ] && echo true)"
    iss_param="$(query_param "$LANDED" iss)"
    if [ -n "$iss_param" ]; then check "iss on the redirect is the issuer" "$([ "$iss_param" = "$ISSUER" ] && echo true)" "got $iss_param"; fi
    check "got a code" "$([ -n "$CODE" ] && echo true)"
  fi

  if [ -n "$CODE" ]; then
    http POST "$API/oauth2/token" --data-urlencode grant_type=authorization_code \
      --data-urlencode "code=$CODE" --data-urlencode "redirect_uri=$REDIRECT_URI" \
      --data-urlencode "client_id=$CLIENT_ID" --data-urlencode "code_verifier=$VERIFIER" \
      --data-urlencode "resource=$AUDIENCE"
    check "code exchange answers 200" "$([ "$STATUS" = 200 ] && echo true)" "got $STATUS $(body | head -c 300)"
    cp "$WORK/body" "$WORK/tokens"
    AT="$(jq -r '.access_token // empty' "$WORK/tokens")"
    IDT="$(jq -r '.id_token // empty' "$WORK/tokens")"
    RT="$(jq -r '.refresh_token // empty' "$WORK/tokens")"
    check "access_token, id_token and refresh_token returned" "$([ -n "$AT" ] && [ -n "$IDT" ] && [ -n "$RT" ] && echo true)"

    NOW="$(date +%s)"
    if [ -n "$AT" ]; then
      jwt_part "$AT" 1 >"$WORK/ath"; jwt_part "$AT" 2 >"$WORK/atp"
      a() { jq -r "$1" "$WORK/atp" 2>/dev/null; }
      KID="$(jq -r .kid "$WORK/ath" 2>/dev/null)"
      check "access token is RS256" "$([ "$(jq -r .alg "$WORK/ath")" = RS256 ] && echo true)"
      check "access token kid is in the JWKS" "$(jq --arg k "$KID" '[.keys[].kid] | index($k) != null' "$WORK/jwks")"
      check "access iss = issuer" "$([ "$(a .iss)" = "$ISSUER" ] && echo true)" "got $(a .iss)"
      check "access aud includes $AUDIENCE" \
        "$(jq --arg aud "$AUDIENCE" '(.aud | if type == "array" then . else [.] end) | index($aud) != null' "$WORK/atp")" "got $(a -c .aud)"
      check "access azp and client_id = $CLIENT_ID" "$([ "$(a .azp)" = "$CLIENT_ID" ] && [ "$(a .client_id)" = "$CLIENT_ID" ] && echo true)"
      check "access exp in the future" "$([ "$(a '.exp // 0')" -gt "$NOW" ] && echo true)"
      check "access lifetime is 1 hour" "$([ "$(a '(.exp // 0) - (.iat // 0)')" = 3600 ] && echo true)" "got $(a '(.exp // 0) - (.iat // 0)')s"
      check "access scope has openid" "$(a '(.scope // "") | split(" ") | index("openid") != null')"
      printf '        access claims: %s\n' "$(jq -c '{iss,sub,aud,azp,scope,exp,iat}' "$WORK/atp")"
    fi
    if [ -n "$IDT" ]; then
      jwt_part "$IDT" 2 >"$WORK/idp"
      i() { jq -r "$1" "$WORK/idp" 2>/dev/null; }
      check "id_token iss = issuer" "$([ "$(i .iss)" = "$ISSUER" ] && echo true)" "got $(i .iss)"
      check "id_token aud = $CLIENT_ID" \
        "$(jq --arg c "$CLIENT_ID" '(.aud | if type == "array" then . else [.] end) | index($c) != null' "$WORK/idp")"
      check "id_token nonce matches" "$([ "$(i .nonce)" = "$NONCE" ] && echo true)"
      check "id_token exp in the future" "$([ "$(i '.exp // 0')" -gt "$NOW" ] && echo true)"
      [ -n "$AT" ] && check "id_token sub = access sub" "$([ "$(i .sub)" = "$(jq -r .sub "$WORK/atp")" ] && echo true)"
      check "id_token has sid (needed for sign-out)" "$([ -n "$(i '.sid // empty')" ] && echo true)"
    fi
    warn "signatures are not verified locally (no JOSE library in bash); userinfo below proves the provider accepts its own token, and the API checks signatures itself"

    if [ -n "$AT" ]; then
      http GET "$API/oauth2/userinfo" -H "Authorization: Bearer $AT"
      check "userinfo answers 200" "$([ "$STATUS" = 200 ] && echo true)" "got $STATUS"
      check "userinfo sub = token sub" "$([ "$(jbody .sub)" = "$(jq -r .sub "$WORK/atp")" ] && echo true)"
      check "userinfo has email and email_verified true" "$([ -n "$(jbody '.email // empty')" ] && [ "$(jbody .email_verified)" = true ] && echo true)"
      printf '        userinfo: %s\n' "$(jq -c '{sub,name,email,email_verified}' "$WORK/body" 2>/dev/null)"
    fi

    section "Refresh and revoke"
    if [ -n "$RT" ]; then
      http POST "$API/oauth2/token" --data-urlencode grant_type=refresh_token \
        --data-urlencode "refresh_token=$RT" --data-urlencode "client_id=$CLIENT_ID"
      check "refresh answers 200" "$([ "$STATUS" = 200 ] && echo true)" "got $STATUS $(body | head -c 300)"
      AT2="$(jbody '.access_token // empty')"; RT2="$(jbody '.refresh_token // empty')"
      check "refresh returned a new access token" "$([ -n "$AT2" ] && [ "$AT2" != "$AT" ] && echo true)"
      check "refresh token was rotated" "$([ -n "$RT2" ] && [ "$RT2" != "$RT" ] && echo true)"
      if [ -n "$AT2" ]; then
        jwt_part "$AT2" 2 >"$WORK/at2p"
        check "refreshed token iss = issuer" "$([ "$(jq -r .iss "$WORK/at2p")" = "$ISSUER" ] && echo true)"
        if jq -e --arg aud "$AUDIENCE" '(.aud | if type == "array" then . else [.] end) | index($aud) != null' "$WORK/at2p" >/dev/null 2>&1; then
          pass "refreshed token aud still includes $AUDIENCE"
        else
          warn "refreshed token aud is $(jq -c .aud "$WORK/at2p") (a native app may need to send resource= on refresh)"
        fi
      fi
      if [ -n "$RT2" ]; then
        http POST "$API/oauth2/revoke" --data-urlencode "token=$RT2" \
          --data-urlencode token_type_hint=refresh_token --data-urlencode "client_id=$CLIENT_ID"
        if [ "$STATUS" = 200 ]; then pass "revoke answers 200"; else warn "revoke answered $STATUS $(body | head -c 200)"; fi
        http POST "$API/oauth2/token" --data-urlencode grant_type=refresh_token \
          --data-urlencode "refresh_token=$RT2" --data-urlencode "client_id=$CLIENT_ID"
        if [ "$STATUS" = 400 ]; then pass "revoked refresh token refused (400 $(jbody .error))"; else warn "revoked refresh token answered $STATUS"; fi
      fi
    else
      skip "refresh (no refresh token)"
    fi
  fi

  section "Refusals (you are still signed in, so each should come straight back)"
  W_STATE="$(rand)"
  URL="$(authorize_url "$WEB_CLIENT_ID" "openid profile email offline_access" \
    "$(rand | openssl dgst -sha256 -binary | b64url)" "$W_STATE" "$(rand)" "$AUDIENCE")"
  ask_landing "2) Web client asking for offline_access. Open:
$URL"
  if [ -n "$LANDED" ]; then
    check "web client refused offline_access (error=invalid_scope, no code)" \
      "$([ "$(query_param "$LANDED" error)" = invalid_scope ] && [ -z "$(query_param "$LANDED" code)" ] && echo true)" \
      "got error=$(query_param "$LANDED" error)"
  else
    skip "web client offline_access refusal"
  fi

  URL="$(authorize_url "$CLIENT_ID" "openid profile email" \
    "$(rand | openssl dgst -sha256 -binary | b64url)" "$(rand)" "$(rand)" "https://other.example")"
  ask_landing "3) Unknown resource. Open:
$URL
(It may show an error page instead of redirecting: then paste that page's URL, or type the error you see.)"
  if [ -n "$LANDED" ]; then
    case "$LANDED" in
      *invalid_target*) pass "unknown resource refused (invalid_target)" ;;
      *code=*) fail "unknown resource got a code" ;;
      *) warn "unknown resource: no invalid_target seen in what you pasted, check by eye" ;;
    esac
  else
    skip "unknown resource refusal"
  fi

  section "Sign-out"
  if [ -n "${IDT:-}" ]; then
    URL="$ISSUER/oauth2/end-session?id_token_hint=$IDT&post_logout_redirect_uri=$(urlenc "$POST_LOGOUT_URI")&client_id=$CLIENT_ID&state=signed-out"
    ask_landing "4) Sign out. Open this in the SAME browser:
$URL"
    if [ -n "$LANDED" ]; then
      check "sign-out returned to the registered post-logout URI" "$(case "$LANDED" in "$POST_LOGOUT_URI"*) echo true ;; esac)" "got $LANDED"
    else
      skip "sign-out redirect"
    fi
    URL="$(authorize_url "$CLIENT_ID" "openid profile email" \
      "$(rand | openssl dgst -sha256 -binary | b64url)" "$(rand)" "$(rand)" "$AUDIENCE" none)"
    ask_landing "5) Now signed out, a silent sign-in must fail. Open:
$URL"
    if [ -n "$LANDED" ]; then
      check "prompt=none after sign-out answers login_required" \
        "$([ "$(query_param "$LANDED" error)" = login_required ] && echo true)" "got error=$(query_param "$LANDED" error)"
    else
      skip "prompt=none after sign-out"
    fi
    URL="$ISSUER/oauth2/end-session?id_token_hint=$IDT&post_logout_redirect_uri=$(urlenc "https://evil.example/")&client_id=$CLIENT_ID"
    printf '\n6) Unregistered post-logout URI. Open:\n%s\n' "$URL"
    printf 'Did the browser end up on evil.example? Expected: no, it stays on a "Logged out" page. [y/n, Enter to skip]: '
    read -r answer || answer=""
    case "$answer" in
      n|N|no) pass "never redirects to an unregistered post-logout URI" ;;
      y|Y|yes) fail "redirected to an unregistered post-logout URI" ;;
      *) skip "unregistered post-logout URI" ;;
    esac
  else
    skip "sign-out (no id_token)"
  fi
fi

printf '\n== Result: %d passed, %d failed, %d warnings, %d skipped (%s)\n' "$PASS" "$FAIL" "$WARN" "$SKIP" "$ENV"
[ "$FAIL" = 0 ]
