# Changelog

## [2.13.0](https://github.com/F3-Nation/f3-nation/compare/auth@2.12.0...auth@2.13.0) (2027-01-02)


### Features

* **admin,api:** remove the OAuth Clients screen and its API routes ([#2600](https://github.com/F3-Nation/f3-nation/issues/2600)) ([e5b15c0](https://github.com/F3-Nation/f3-nation/commit/e5b15c0670bd1c05d342ae09b5bafa19a464f1bd))
* **slackbot,db:** skip terminal Slack renewals until reinstall ([#2678](https://github.com/F3-Nation/f3-nation/issues/2678)) ([64c1b56](https://github.com/F3-Nation/f3-nation/commit/64c1b5622a5e87abea5842590b41ee7911161ba0))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.6.0
    * @acme/db bumped to 0.19.0
    * @acme/shared bumped to 0.12.0
    * @acme/ui bumped to 0.3.8

## [2.12.0](https://github.com/F3-Nation/f3-nation/compare/auth@2.11.0...auth@2.12.0) (2026-12-29)


### Features

* **db:** add Better Auth's tables and make users its user table ([#2347](https://github.com/F3-Nation/f3-nation/issues/2347)) ([59562a3](https://github.com/F3-Nation/f3-nation/commit/59562a333afc84dd3c7027dad75a724392bf5f03))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.5.0
    * @acme/db bumped to 0.18.0

## [2.11.0](https://github.com/F3-Nation/f3-nation/compare/auth@2.10.3...auth@2.11.0) (2026-12-28)


### Features

* **ci,infra,release:** require a team approval before each Staging deploy ([#2336](https://github.com/F3-Nation/f3-nation/issues/2336)) ([7e95913](https://github.com/F3-Nation/f3-nation/commit/7e95913edec0ab7178c78fb069eceb8d787a5fd0))


### Bug Fixes

* **api:** restrict Co-Q assignments to event leaders and org editors ([#2273](https://github.com/F3-Nation/f3-nation/issues/2273)) ([d65c5e9](https://github.com/F3-Nation/f3-nation/commit/d65c5e96662af06b5f45fe282a5f944f474cf2a2))
* **auth,me,region-pages:** align app viewport colors and enable React strict mode ([#2247](https://github.com/F3-Nation/f3-nation/issues/2247)) ([5c9b483](https://github.com/F3-Nation/f3-nation/commit/5c9b483df0ee0603b41fd498307551eff05f1d24))
* **auth:** read authorization code expiry as UTC ([#2286](https://github.com/F3-Nation/f3-nation/issues/2286)) ([4984814](https://github.com/F3-Nation/f3-nation/commit/49848146d703c1358461f13bb2bf50adca5632b6))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.4.0
    * @acme/db bumped to 0.17.0
    * @acme/shared bumped to 0.11.1
    * @acme/ui bumped to 0.3.7

## [2.10.3](https://github.com/F3-Nation/f3-nation/compare/auth@2.10.2...auth@2.10.3) (2026-12-23)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.3.0
    * @acme/db bumped to 0.16.1
    * @acme/ui bumped to 0.3.6

## [2.10.2](https://github.com/F3-Nation/f3-nation/compare/auth@2.10.1...auth@2.10.2) (2026-12-21)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.2.0
    * @acme/db bumped to 0.16.0
    * @acme/shared bumped to 0.11.0
    * @acme/ui bumped to 0.3.5

## [2.10.1](https://github.com/F3-Nation/f3-nation/compare/auth@2.10.0...auth@2.10.1) (2026-12-17)


### Bug Fixes

* **auth,homepage,region-pages:** rename next/image priority to preload ([#2134](https://github.com/F3-Nation/f3-nation/issues/2134)) ([63a32ca](https://github.com/F3-Nation/f3-nation/commit/63a32ca1c2c3911b391544ec0acc0011e684ddc9))
* **auth:** use a full-page redirect after account creation to avoid an RSC CORS error ([#2094](https://github.com/F3-Nation/f3-nation/issues/2094)) ([8e89c5a](https://github.com/F3-Nation/f3-nation/commit/8e89c5a0d540fb94bc0d8ae59aad04adf44b085a))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.1.0
    * @acme/db bumped to 0.15.0

## [2.10.0](https://github.com/F3-Nation/f3-nation/compare/auth@2.9.1...auth@2.10.0) (2026-12-12)


### Features

* **admin,auth,me:** report server errors to PostHog ([#1880](https://github.com/F3-Nation/f3-nation/issues/1880)) ([54421c8](https://github.com/F3-Nation/f3-nation/commit/54421c82892fd7ad86309d5ac2dc063daa1616f5))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.0.0
    * @acme/db bumped to 0.14.0
    * @acme/logger bumped to 0.4.0
    * @acme/shared bumped to 0.10.0
    * @acme/ui bumped to 0.3.4

## [2.9.1](https://github.com/F3-Nation/f3-nation/compare/auth@2.9.0...auth@2.9.1) (2026-12-01)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.19.1

## [2.9.0](https://github.com/F3-Nation/f3-nation/compare/auth@2.8.1...auth@2.9.0) (2026-11-29)


### Features

* **api,slackbot,db,shared,admin:** accept API calls made on behalf of an F3 user ([#1868](https://github.com/F3-Nation/f3-nation/issues/1868)) ([9091836](https://github.com/F3-Nation/f3-nation/commit/90918367665228f4cc8130f9a8a4f2da35429bd8))
* **auth,admin,me:** add robots.ts that keeps sign-in apps out of search ([#1794](https://github.com/F3-Nation/f3-nation/issues/1794)) ([a76548d](https://github.com/F3-Nation/f3-nation/commit/a76548d8ed3b065d4b2711c813f08e3d980d4e9c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.19.0
    * @acme/db bumped to 0.13.0
    * @acme/shared bumped to 0.9.0
    * @acme/ui bumped to 0.3.3

## [2.8.1](https://github.com/F3-Nation/f3-nation/compare/auth@2.8.0...auth@2.8.1) (2026-11-24)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.18.0
    * @acme/db bumped to 0.12.0
    * @acme/shared bumped to 0.8.0
    * @acme/ui bumped to 0.3.2

## [2.8.0](https://github.com/F3-Nation/f3-nation/compare/auth@2.7.0...auth@2.8.0) (2026-11-17)


### Features

* **auth:** require the openid scope on auth3 authorize requests ([#1474](https://github.com/F3-Nation/f3-nation/issues/1474)) ([db21b29](https://github.com/F3-Nation/f3-nation/commit/db21b297ebfa2543d8eddc4c0873a37ff681b08a))


### Bug Fixes

* **api:** allow source admins to correct member home regions ([#1612](https://github.com/F3-Nation/f3-nation/issues/1612)) ([986faa5](https://github.com/F3-Nation/f3-nation/commit/986faa54a7490b8dc8412a4f76f3b4d83f52c0a2))
* **api:** limit OAuth client scopes to the ones auth3 serves ([#1475](https://github.com/F3-Nation/f3-nation/issues/1475)) ([580fd27](https://github.com/F3-Nation/f3-nation/commit/580fd276880e859ce1092eae41dc0d8f494eb862))
* **auth:** keep completed registration non-submittable ([#1452](https://github.com/F3-Nation/f3-nation/issues/1452)) ([a997416](https://github.com/F3-Nation/f3-nation/commit/a9974162ddf6725f8e903a9076c864c5330c9995))
* **auth:** key Better Auth's rate limiter on the real client IP ([#1405](https://github.com/F3-Nation/f3-nation/issues/1405)) ([05b2997](https://github.com/F3-Nation/f3-nation/commit/05b29970fa43f783c6dfa652e0465e188098ee84))
* **slackbot:** preserve punctuation in welcome email subjects ([#1438](https://github.com/F3-Nation/f3-nation/issues/1438)) ([56c9f2b](https://github.com/F3-Nation/f3-nation/commit/56c9f2b0ac47ce182f01cd5a604db1e6c4f72e06))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.17.0
    * @acme/db bumped to 0.11.0
    * @acme/shared bumped to 0.7.0
    * @acme/ui bumped to 0.3.1

## [2.7.0](https://github.com/F3-Nation/f3-nation/compare/auth@2.6.0...auth@2.7.0) (2026-10-29)


### Features

* **admin,auth,me,homepage,observability:** report browser errors to PostHog ([#1313](https://github.com/F3-Nation/f3-nation/issues/1313)) ([502abd8](https://github.com/F3-Nation/f3-nation/commit/502abd8dcab6322eb849bf6879987e45d324fed0))
* **ui,admin,map,me,auth,homepage:** add route error, not-found and loading boundaries ([#1316](https://github.com/F3-Nation/f3-nation/issues/1316)) ([9ecfb43](https://github.com/F3-Nation/f3-nation/commit/9ecfb43efbdbdb403aa3cf94dad261cb686d5996))


### Bug Fixes

* **admin,auth,map,me,api:** add baseline HTTP security headers ([#1339](https://github.com/F3-Nation/f3-nation/issues/1339)) ([2dd1548](https://github.com/F3-Nation/f3-nation/commit/2dd15485bf5c4174d913e5ed2905082a35e0ea39))
* **api,auth,shared:** key rate limits on the Cloud Run-appended X-Forwarded-For hop ([#1340](https://github.com/F3-Nation/f3-nation/issues/1340)) ([ab85040](https://github.com/F3-Nation/f3-nation/commit/ab850404f1e78a5422173b53f0e2b35a857cb768))
* **api:** require local channel and explicit opt-in for the dev mock session ([#1335](https://github.com/F3-Nation/f3-nation/issues/1335)) ([3342afe](https://github.com/F3-Nation/f3-nation/commit/3342afe12d7dd48bffa548f10c08f57c15d001d1))
* **auth,me:** stop staging from linking to the production apps directory ([#1322](https://github.com/F3-Nation/f3-nation/issues/1322)) ([28bbe4f](https://github.com/F3-Nation/f3-nation/commit/28bbe4fdda91fdf178382a945d4ed0dcb8b448b3))
* **auth:** let relying parties verify auth3's Better Auth tokens ([#1320](https://github.com/F3-Nation/f3-nation/issues/1320)) ([954b662](https://github.com/F3-Nation/f3-nation/commit/954b662dd0a792bb79aec87c672817d816538ac4))
* **map,eslint:** enable React Compiler lint rules and stop marker moves leaking into the query cache ([#1295](https://github.com/F3-Nation/f3-nation/issues/1295)) ([f049283](https://github.com/F3-Nation/f3-nation/commit/f049283bf9d3c83a005475fac8f55a4e75cc4050))
* **repo:** bump zod to 4.6.7 for GHSA-mrhx-c7xc-m3w5 ([#1373](https://github.com/F3-Nation/f3-nation/issues/1373)) ([4e680ab](https://github.com/F3-Nation/f3-nation/commit/4e680ab0d831a324f10645a8e7beb765b225dc79))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/db bumped to 0.10.2
    * @acme/shared bumped to 0.6.0
    * @acme/ui bumped to 0.3.0

## [2.6.0](https://github.com/F3-Nation/f3-nation/compare/auth@2.5.0...auth@2.6.0) (2026-10-23)


### Features

* **auth,sso:** accept offline_access on legacy authorize and authenticate revoke ([#1327](https://github.com/F3-Nation/f3-nation/issues/1327)) ([8f1ac19](https://github.com/F3-Nation/f3-nation/commit/8f1ac19a5df001bf94bec6a87a70f1b0784929c8))
* **auth:** ask for home region on first login and stamp when it was confirmed ([#1267](https://github.com/F3-Nation/f3-nation/issues/1267)) ([f26bb92](https://github.com/F3-Nation/f3-nation/commit/f26bb92fd74a79f811828c35500882a465b8e07c))


### Bug Fixes

* **auth:** include 999999 in email sign-in code range ([#1307](https://github.com/F3-Nation/f3-nation/issues/1307)) ([da54c16](https://github.com/F3-Nation/f3-nation/commit/da54c16df4b338b88a4027e7592725f92b0fac84))
* **auth:** recover from sign-in failure after registration ([#1256](https://github.com/F3-Nation/f3-nation/issues/1256)) ([2a5560f](https://github.com/F3-Nation/f3-nation/commit/2a5560f89feab8be5ea869d113e94daf92344594))
* **auth:** require the emailed code before /api/register creates a user ([#1238](https://github.com/F3-Nation/f3-nation/issues/1238)) ([5acafe8](https://github.com/F3-Nation/f3-nation/commit/5acafe8adf04f925cfea5f711f72e63f7d4bbdda))
* **auth:** share one OTP guess budget between registration and Better Auth sign-in ([#1315](https://github.com/F3-Nation/f3-nation/issues/1315)) ([3a337f0](https://github.com/F3-Nation/f3-nation/commit/3a337f0b50c3861c8c648e87860c477710d84dec))
* **auth:** stamp the nation owner on migrated oauth clients ([#1268](https://github.com/F3-Nation/f3-nation/issues/1268)) ([5a0e7bf](https://github.com/F3-Nation/f3-nation/commit/5a0e7bfae4c18b5a1995713c7ef046a73112c1a6))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/db bumped to 0.10.1
    * @acme/shared bumped to 0.5.1
  * devDependencies
    * @f3nation/sso bumped to 0.5.0

## [2.5.0](https://github.com/F3-Nation/f3-nation/compare/auth@2.4.1...auth@2.5.0) (2026-10-14)


### Features

* **repo,db:** run several checkouts side by side with local:setup --slot ([#1246](https://github.com/F3-Nation/f3-nation/issues/1246)) ([7a1377f](https://github.com/F3-Nation/f3-nation/commit/7a1377f3ba83dd5eccae3b322947994f3379205e))


### Bug Fixes

* **api,map:** public read tier for the map API ([#378](https://github.com/F3-Nation/f3-nation/issues/378)), plus [#876](https://github.com/F3-Nation/f3-nation/issues/876) Phase 3 groundwork ([#1149](https://github.com/F3-Nation/f3-nation/issues/1149)) ([f65d3d9](https://github.com/F3-Nation/f3-nation/commit/f65d3d9120131c4cbff8bcdb019bcc546b8a6464))
* **auth,ci:** keep commas in Cloud Run env values and serialize deploys per service ([#1237](https://github.com/F3-Nation/f3-nation/issues/1237)) ([a8e8a46](https://github.com/F3-Nation/f3-nation/commit/a8e8a46a0e215a0e913eac641755b9524feb99f7))
* **auth:** safely resume sign-in after onboarding ([#1215](https://github.com/F3-Nation/f3-nation/issues/1215)) ([90a6ed5](https://github.com/F3-Nation/f3-nation/commit/90a6ed59228bed4912d8e4dd8f583629c5b7ad25))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/db bumped to 0.10.0
    * @acme/shared bumped to 0.5.0

## [2.4.1](https://github.com/F3-Nation/f3-nation/compare/auth@2.4.0...auth@2.4.1) (2026-10-10)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/db bumped to 0.9.0
    * @acme/logger bumped to 0.3.0

## [2.4.0](https://github.com/F3-Nation/f3-nation/compare/auth@2.3.5...auth@2.4.0) (2026-10-06)


### Features

* **auth:** new-user registration hand-off for the Better Auth flow ([#1035](https://github.com/F3-Nation/f3-nation/issues/1035)) ([d888d2d](https://github.com/F3-Nation/f3-nation/commit/d888d2dd4e029885a17c4784df384f1c7dcd8e4f))
* **auth:** resolve [#876](https://github.com/F3-Nation/f3-nation/issues/876) Phase 3's OAuth client-secret-issuance gap ([#1046](https://github.com/F3-Nation/f3-nation/issues/1046)) ([0bf5b66](https://github.com/F3-Nation/f3-nation/commit/0bf5b66daf882e7199643eb9d43ab28c2795087f))


### Bug Fixes

* **auth,db,api:** let Better Auth start and sign in against the Drizzle schema ([#1143](https://github.com/F3-Nation/f3-nation/issues/1143)) ([2a9026f](https://github.com/F3-Nation/f3-nation/commit/2a9026fe8f9124f68331bb024a160a27f1e26949))
* **auth:** resolve apps/auth/.env relative to the script, not the cwd ([#1115](https://github.com/F3-Nation/f3-nation/issues/1115)) ([4996abd](https://github.com/F3-Nation/f3-nation/commit/4996abd65a70280381ce79af7e03f8a182dc1f71))
* **auth:** stop greeting a user with no F3 name as "null" ([#1145](https://github.com/F3-Nation/f3-nation/issues/1145)) ([eb98b5d](https://github.com/F3-Nation/f3-nation/commit/eb98b5ddd6fb2595801d8b44a1023f466aa70da8))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/db bumped to 0.8.0
    * @acme/shared bumped to 0.4.1

## [2.3.5](https://github.com/F3-Nation/f3-nation/compare/auth@2.3.4...auth@2.3.5) (2026-09-27)


### Bug Fixes

* **auth,map:** disable SendGrid click and open tracking on sign-in code emails ([#1077](https://github.com/F3-Nation/f3-nation/issues/1077)) ([1dfeea6](https://github.com/F3-Nation/f3-nation/commit/1dfeea6f2294d78261f58e8c9116327bd02af231))

## [2.3.4](https://github.com/F3-Nation/f3-nation/compare/auth@2.3.3...auth@2.3.4) (2026-09-23)


### Bug Fixes

* **auth,api:** pin better-auth packages to exact 1.7.4 ([#1023](https://github.com/F3-Nation/f3-nation/issues/1023)) ([7f2039d](https://github.com/F3-Nation/f3-nation/commit/7f2039d3ac6f5ad780c10b166e581759ad6ade74))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/db bumped to 0.7.0
    * @acme/logger bumped to 0.2.0
    * @acme/shared bumped to 0.4.0

## [2.3.3](https://github.com/F3-Nation/f3-nation/compare/auth@2.3.2...auth@2.3.3) (2026-09-16)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/db bumped to 0.6.2
    * @acme/shared bumped to 0.3.1

## [2.3.2](https://github.com/F3-Nation/f3-nation/compare/auth@2.3.1...auth@2.3.2) (2026-09-11)


### Bug Fixes

* **db,ci:** tune Postgres client pool/timeouts and fix stale auth staging_url ([#901](https://github.com/F3-Nation/f3-nation/issues/901)) ([59ead05](https://github.com/F3-Nation/f3-nation/commit/59ead059226ecffaa3b928b67aa64753170fb613))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/db bumped to 0.6.1

## [2.3.1](https://github.com/F3-Nation/f3-nation/compare/auth@2.3.0...auth@2.3.1) (2026-09-10)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/db bumped to 0.6.0
    * @acme/shared bumped to 0.3.0

## [2.3.0](https://github.com/F3-Nation/f3-nation/compare/auth@2.2.0...auth@2.3.0) (2026-09-08)


### Features

* **auth,db,admin,api:** better auth config for [#876](https://github.com/F3-Nation/f3-nation/issues/876) phase 3 ([#914](https://github.com/F3-Nation/f3-nation/issues/914)) ([4c77b90](https://github.com/F3-Nation/f3-nation/commit/4c77b904dab9a9864d1c9d98f6356e6f211bb086))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/db bumped to 0.5.0
    * @acme/shared bumped to 0.2.0

## [2.2.0](https://github.com/F3-Nation/f3-nation/compare/auth@2.1.0...auth@2.2.0) (2026-08-18)


### Features

* **auth:** issue an id_token on the authorization_code and refresh_token grants ([#749](https://github.com/F3-Nation/f3-nation/issues/749)) ([0a8a25d](https://github.com/F3-Nation/f3-nation/commit/0a8a25d635d618383d57669eff4415b32b6e3fef))


### Bug Fixes

* **auth:** persist nonce, auth_time, and refresh-token scopes on OAuth id_tokens ([#845](https://github.com/F3-Nation/f3-nation/issues/845)) ([4703c9b](https://github.com/F3-Nation/f3-nation/commit/4703c9baa135b043f94e2c4d4752d76966fd3f09))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/db bumped to 0.4.1

## [2.1.0](https://github.com/F3-Nation/f3-nation/compare/auth@2.0.9...auth@2.1.0) (2026-08-12)


### Features

* **auth:** support public OAuth clients (PKCE-only, RFC 8252) for native apps ([#692](https://github.com/F3-Nation/f3-nation/issues/692)) ([a19a9df](https://github.com/F3-Nation/f3-nation/commit/a19a9df5ce8ec14732825d4aaf84ce8c81292722))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/db bumped to 0.4.0

## [2.0.9](https://github.com/F3-Nation/f3-nation/compare/auth@2.0.8...auth@2.0.9) (2026-08-05)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/db bumped to 0.3.0

## [2.0.8](https://github.com/F3-Nation/f3-nation/compare/auth@2.0.7...auth@2.0.8) (2026-07-26)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/db bumped to 0.2.0

## [2.0.7](https://github.com/F3-Nation/f3-nation/compare/auth@2.0.6...auth@2.0.7) (2026-07-14)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/db bumped to 0.1.3
    * @acme/shared bumped to 0.1.3
  * devDependencies
    * @acme/tailwind-config bumped to 0.1.3

## [2.0.6](https://github.com/F3-Nation/f3-nation/compare/auth@2.0.5...auth@2.0.6) (2026-07-08)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/db bumped to 0.1.2
    * @acme/shared bumped to 0.1.2
  * devDependencies
    * @acme/tailwind-config bumped to 0.1.2

## [2.0.5](https://github.com/F3-Nation/f3-nation/compare/auth@2.0.4...auth@2.0.5) (2026-07-05)


### Bug Fixes

* **map,admin:** regions in region picker were grayed out ([37cec72](https://github.com/F3-Nation/f3-nation/commit/37cec722b933f6a121283403b3a5eb9fd8900f5e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/db bumped to 0.1.1
    * @acme/logger bumped to 0.1.1
    * @acme/shared bumped to 0.1.1
  * devDependencies
    * @acme/tailwind-config bumped to 0.1.1

## [2.0.4](https://github.com/F3-Nation/f3-nation/compare/auth@2.0.3...auth@2.0.4) (2026-07-03)


### Bug Fixes

* **repo:** trace libvips into standalone output instead of reinstalling sharp ([#560](https://github.com/F3-Nation/f3-nation/issues/560)) ([fe1dca6](https://github.com/F3-Nation/f3-nation/commit/fe1dca66dbf5f00758b4fef04522ec946d38115d))

## [2.0.3](https://github.com/F3-Nation/f3-nation/compare/auth@2.0.2...auth@2.0.3) (2026-07-03)


### Bug Fixes

* **repo:** repoint Turbopack hashed sharp symlink after runner reinstall ([#558](https://github.com/F3-Nation/f3-nation/issues/558)) ([c8bec3a](https://github.com/F3-Nation/f3-nation/commit/c8bec3a9067d4620b4f64b25391cce0406e0e4a9))

## [2.0.2](https://github.com/F3-Nation/f3-nation/compare/auth@2.0.1...auth@2.0.2) (2026-07-03)


### Bug Fixes

* **repo:** purge pnpm-store sharp shadow so runner reinstall loads libvips ([#556](https://github.com/F3-Nation/f3-nation/issues/556)) ([1f6874c](https://github.com/F3-Nation/f3-nation/commit/1f6874c2ad54f3ba464416b28dffbf0a54e79eac))

## [2.0.1](https://github.com/F3-Nation/f3-nation/compare/auth@2.0.0...auth@2.0.1) (2026-07-02)


### Bug Fixes

* **repo:** reinstall sharp in runner stage to fix ERR_DLOPEN_FAILED ([#550](https://github.com/F3-Nation/f3-nation/issues/550)) ([faf1f68](https://github.com/F3-Nation/f3-nation/commit/faf1f68c4b3930a6db67f8cd09cd57c21a446bbc))

## [2.0.0](https://github.com/F3-Nation/f3-nation/compare/auth@1.3.2...auth@2.0.0) (2026-07-02)


### ⚠ BREAKING CHANGES

* **slackbot:** slackbot monorepo integration ([#425](https://github.com/F3-Nation/f3-nation/issues/425))

### Features

* **slackbot:** slackbot monorepo integration ([#425](https://github.com/F3-Nation/f3-nation/issues/425)) ([6f8f8ad](https://github.com/F3-Nation/f3-nation/commit/6f8f8ad0bb0bf308016d7303346124f0410e8295))

## [1.3.2](https://github.com/F3-Nation/f3-nation/compare/auth@1.3.1...auth@1.3.2) (2026-07-01)


### Bug Fixes

* **repo:** bump node to 24.18.0 to fix GCS upload premature-close regression ([#543](https://github.com/F3-Nation/f3-nation/issues/543)) ([e96348a](https://github.com/F3-Nation/f3-nation/commit/e96348ad6252fb7e9220819d02d5a7114422e5ba))

## [1.3.1](https://github.com/F3-Nation/f3-nation/compare/auth@1.3.0...auth@1.3.1) (2026-06-18)


### Bug Fixes

* **repo:** updated to code were blocking deployment ([3b0e947](https://github.com/F3-Nation/f3-nation/commit/3b0e947cb9d3a2de2566058d8921ce058499acc7))

## [1.3.0](https://github.com/F3-Nation/f3-nation/compare/auth@1.2.1...auth@1.3.0) (2026-06-17)


### Features

* **repo:** triggering release ([b5e1415](https://github.com/F3-Nation/f3-nation/commit/b5e1415682df6abc3cdfa8653bc3658954fa7d0c))

## [1.2.1](https://github.com/F3-Nation/f3-nation/compare/auth@1.2.0...auth@1.2.1) (2026-06-11)


### Bug Fixes

* **auth:** pin max-instances, enforce S256 PKCE, rate-limit userinfo/revoke ([#399](https://github.com/F3-Nation/f3-nation/issues/399)) ([0a7c904](https://github.com/F3-Nation/f3-nation/commit/0a7c904c6c21a3b99342b448f764614e3f87bde5))

## [1.2.0](https://github.com/F3-Nation/f3-nation/compare/auth@1.1.5...auth@1.2.0) (2026-05-31)


### Features

* **storage,db,auth,admin:** fixed turbo install, enhanced storage and local seed data ([#334](https://github.com/F3-Nation/f3-nation/issues/334)) ([249039b](https://github.com/F3-Nation/f3-nation/commit/249039b241142bb2a956b23c4f647db561810bba))


### Bug Fixes

* **auth:** register skips onboarding, validates phone, magic link respects callbackUrl ([#257](https://github.com/F3-Nation/f3-nation/issues/257), [#258](https://github.com/F3-Nation/f3-nation/issues/258), [#281](https://github.com/F3-Nation/f3-nation/issues/281)) ([#336](https://github.com/F3-Nation/f3-nation/issues/336)) ([4c59132](https://github.com/F3-Nation/f3-nation/commit/4c591329d8b57c6f4b812941dda770c75eed872b))

## [1.1.5](https://github.com/F3-Nation/f3-nation/compare/auth@1.1.4...auth@1.1.5) (2026-05-29)


### Bug Fixes

* **admin,api,auth,map,me:** updated turbo to v2 in docker files ([a033988](https://github.com/F3-Nation/f3-nation/commit/a0339888231ecb5a923feb37574b004da223c022))
