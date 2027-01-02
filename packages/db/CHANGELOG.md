# Changelog

## [0.19.0](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.18.0...pkg-db@0.19.0) (2027-01-02)


### Features

* **api,db,slackbot:** save missing-backblast dismissals through the API ([#2618](https://github.com/F3-Nation/f3-nation/issues/2618)) ([ca3bbc3](https://github.com/F3-Nation/f3-nation/commit/ca3bbc336260a038f958a0d72d75723e01c93655))
* **api,db:** merge accounts through the API ([#2477](https://github.com/F3-Nation/f3-nation/issues/2477)) ([7e58b36](https://github.com/F3-Nation/f3-nation/commit/7e58b360076e68396bcc02114e79a86a23475651))
* **api:** let a job read automatic achievement rules and save awards in bulk ([#2579](https://github.com/F3-Nation/f3-nation/issues/2579)) ([122f810](https://github.com/F3-Nation/f3-nation/commit/122f810d80d245850e6e8177d3278d7a0b34e0b7))
* **db,api,shared,slackbot:** tables for account merge requests, and a block on retired emails ([#2465](https://github.com/F3-Nation/f3-nation/issues/2465)) ([db28a27](https://github.com/F3-Nation/f3-nation/commit/db28a274dbb78d25ecd4630b9172685919e66a9b))
* **slackbot,db:** skip terminal Slack renewals until reinstall ([#2678](https://github.com/F3-Nation/f3-nation/issues/2678)) ([64c1b56](https://github.com/F3-Nation/f3-nation/commit/64c1b5622a5e87abea5842590b41ee7911161ba0))
* **slackbot,db:** track cross-posted backblasts and Q lineups in bot tables ([#2610](https://github.com/F3-Nation/f3-nation/issues/2610)) ([2910db8](https://github.com/F3-Nation/f3-nation/commit/2910db8b95cc2258d594cefe1db40be05b747d98))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/env bumped to 0.5.0
    * @acme/shared bumped to 0.12.0

## [0.18.0](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.17.0...pkg-db@0.18.0) (2026-12-29)


### Features

* **api,slackbot:** award achievements by hand through the API ([#2289](https://github.com/F3-Nation/f3-nation/issues/2289)) ([15cee00](https://github.com/F3-Nation/f3-nation/commit/15cee00ad84eca0971471c3aa77bd7a27313cd7a))
* **db:** add Better Auth's tables and make users its user table ([#2347](https://github.com/F3-Nation/f3-nation/issues/2347)) ([59562a3](https://github.com/F3-Nation/f3-nation/commit/59562a333afc84dd3c7027dad75a724392bf5f03))


### Performance Improvements

* **api,db:** limit Map date lookups to non-weekly series ([#2511](https://github.com/F3-Nation/f3-nation/issues/2511)) ([680261d](https://github.com/F3-Nation/f3-nation/commit/680261d9347a2653bf185f1d7b36995e602a14e1))

## [0.17.0](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.16.1...pkg-db@0.17.0) (2026-12-28)


### Features

* **api,db:** tables and API endpoints for contact preferences and sent reminders ([#2405](https://github.com/F3-Nation/f3-nation/issues/2405)) ([56e686a](https://github.com/F3-Nation/f3-nation/commit/56e686a62ee582cc760263931c575b557d8e57c1))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.11.1

## [0.16.1](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.16.0...pkg-db@0.16.1) (2026-12-23)


### Bug Fixes

* **api,db:** preserve Q assignments when series end dates change ([#2213](https://github.com/F3-Nation/f3-nation/issues/2213)) ([46a0aae](https://github.com/F3-Nation/f3-nation/commit/46a0aae48854bcb28794531ae8140b4d57db45ca))

## [0.16.0](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.15.0...pkg-db@0.16.0) (2026-12-21)


### Features

* **admin,homepage,api,db:** simplify annual review ([#2219](https://github.com/F3-Nation/f3-nation/issues/2219)) ([3942ac8](https://github.com/F3-Nation/f3-nation/commit/3942ac84b34324577549f8d811922dd415168643))
* **homepage,api,db:** show annual review progress and maintenance activity ([#2228](https://github.com/F3-Nation/f3-nation/issues/2228)) ([8000fed](https://github.com/F3-Nation/f3-nation/commit/8000fedf39bec60fa8b3f09032dc5a22ad02e089))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.11.0

## [0.15.0](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.14.0...pkg-db@0.15.0) (2026-12-17)


### Features

* **db:** load the dev snapshot without a hash pin ([#2145](https://github.com/F3-Nation/f3-nation/issues/2145)) ([f2ad783](https://github.com/F3-Nation/f3-nation/commit/f2ad78332aa42c3221fd03b1b701e3847d290343))
* **db:** track codex schema in drizzle with primary keys ([#2049](https://github.com/F3-Nation/f3-nation/issues/2049)) ([21fc920](https://github.com/F3-Nation/f3-nation/commit/21fc920966a4de38220bbd8585090ef9eebca4fc))

## [0.14.0](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.13.0...pkg-db@0.14.0) (2026-12-12)


### Features

* **api,slackbot,db:** manage achievement definitions through the API ([#2038](https://github.com/F3-Nation/f3-nation/issues/2038)) ([35a1952](https://github.com/F3-Nation/f3-nation/commit/35a1952b7f4b844030a1be27583b973e6fa4c73d))
* **api,slackbot,db:** store Strava connections through the API ([#2077](https://github.com/F3-Nation/f3-nation/issues/2077)) ([347a36e](https://github.com/F3-Nation/f3-nation/commit/347a36e8a0614ee591d2cb82d908a4030525902a))
* **db:** add last_annual_review to locations and events ([#2026](https://github.com/F3-Nation/f3-nation/issues/2026)) ([fbe8ed7](https://github.com/F3-Nation/f3-nation/commit/fbe8ed76fdeded441f8cc15c2c5ecfc19cf542b4))


### Bug Fixes

* **api,db:** reset the characterization suite's own test database ([#1977](https://github.com/F3-Nation/f3-nation/issues/1977)) ([b83801b](https://github.com/F3-Nation/f3-nation/commit/b83801b5ed25ecfa50b5ead3ef23763f38125919))
* **db,api,slackbot,db-python:** allow one planned Q per event instance ([#1991](https://github.com/F3-Nation/f3-nation/issues/1991)) ([ee1ceb7](https://github.com/F3-Nation/f3-nation/commit/ee1ceb734015ca708ac75d2e7dffd56442042eb1))
* **db:** keep the local seed from deleting a region's own position th... ([#2090](https://github.com/F3-Nation/f3-nation/issues/2090)) ([fdb251f](https://github.com/F3-Nation/f3-nation/commit/fdb251fef41573ccae01e7aa747af9476de9ea02))
* **env:** stop reading --url from argv as DATABASE_URL ([#1976](https://github.com/F3-Nation/f3-nation/issues/1976)) ([e4d0a36](https://github.com/F3-Nation/f3-nation/commit/e4d0a36ce500b7a71fedb7280d2415d3d876520d))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/env bumped to 0.4.0
    * @acme/logger bumped to 0.4.0
    * @acme/shared bumped to 0.10.0

## [0.13.0](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.12.0...pkg-db@0.13.0) (2026-11-29)


### Features

* **api,slackbot,db,shared,admin:** accept API calls made on behalf of an F3 user ([#1868](https://github.com/F3-Nation/f3-nation/issues/1868)) ([9091836](https://github.com/F3-Nation/f3-nation/commit/90918367665228f4cc8130f9a8a4f2da35429bd8))


### Bug Fixes

* **api:** recover silent database connections ([#1804](https://github.com/F3-Nation/f3-nation/issues/1804)) ([a8bf075](https://github.com/F3-Nation/f3-nation/commit/a8bf075928fd61f26cae0193dece85e0372618ec))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/env bumped to 0.3.0
    * @acme/shared bumped to 0.9.0

## [0.12.0](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.11.0...pkg-db@0.12.0) (2026-11-24)


### Features

* **api,admin,shared,validators,db:** several roles per org, password roles in admin ([#1749](https://github.com/F3-Nation/f3-nation/issues/1749)) ([f2b061c](https://github.com/F3-Nation/f3-nation/commit/f2b061cc90a27db8a66448a8fda5c4d1cf29a965))
* **api,shared:** accept originating app claims before client rollout ([#1778](https://github.com/F3-Nation/f3-nation/issues/1778)) ([612b277](https://github.com/F3-Nation/f3-nation/commit/612b277ec1fcda8336803d3b0e5bee139051a5a6))
* **db:** add attendance.attendance_type with a sync trigger and batched backfill ([#1742](https://github.com/F3-Nation/f3-nation/issues/1742)) ([3818ab7](https://github.com/F3-Nation/f3-nation/commit/3818ab7cec908b09be90655519b880320f59b917))
* **release:** merge the release and test plan skills into one release skill ([#1736](https://github.com/F3-Nation/f3-nation/issues/1736)) ([5408353](https://github.com/F3-Nation/f3-nation/commit/540835395762ff5d92e2aa6106137f4215f95ffe))
* **slackbot,api,db:** read Slack bot tokens through one rotation-ready store ([#1619](https://github.com/F3-Nation/f3-nation/issues/1619)) ([646827b](https://github.com/F3-Nation/f3-nation/commit/646827b6f226035292fdb97331e5a9f9f8b37d16))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.8.0

## [0.11.0](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.10.2...pkg-db@0.11.0) (2026-11-17)


### Features

* **db:** attribute API writes to request actors ([#1493](https://github.com/F3-Nation/f3-nation/issues/1493)) ([a5aeed3](https://github.com/F3-Nation/f3-nation/commit/a5aeed3525167666f01b51d7c3cbb54b99dd9f95))
* **db:** start the Staging refresh image rebuild after a prod migration ([#1613](https://github.com/F3-Nation/f3-nation/issues/1613)) ([0c68dec](https://github.com/F3-Nation/f3-nation/commit/0c68dec3bd8b03584881da7a65f4d215cd87eca6))
* **scripts:** add attendance to the public dev snapshot ([#1586](https://github.com/F3-Nation/f3-nation/issues/1586)) ([a57fe93](https://github.com/F3-Nation/f3-nation/commit/a57fe9378766c1874970933e2b1881fe58cbd099))


### Bug Fixes

* **slackbot:** prevent duplicate Q messages with workspace identities ([#1505](https://github.com/F3-Nation/f3-nation/issues/1505)) ([2b0ceff](https://github.com/F3-Nation/f3-nation/commit/2b0ceff18aa832a34a77903a7dc173bff03d2168))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.7.0

## [0.10.2](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.10.1...pkg-db@0.10.2) (2026-10-29)


### Performance Improvements

* **db:** index roles_x_users_x_org and positions_x_orgs_x_users lookups ([#1338](https://github.com/F3-Nation/f3-nation/issues/1338)) ([9e3517f](https://github.com/F3-Nation/f3-nation/commit/9e3517f14cdb5300ccba746299d9779ded861d7b))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/env bumped to 0.2.0
    * @acme/shared bumped to 0.6.0

## [0.10.1](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.10.0...pkg-db@0.10.1) (2026-10-23)


### Bug Fixes

* **db:** say which proxy to start when db:migrate can't connect ([#1195](https://github.com/F3-Nation/f3-nation/issues/1195)) ([fa09a39](https://github.com/F3-Nation/f3-nation/commit/fa09a399ed3caa490f989d7305be387603aa82fa))
* **scripts:** add the org chart api key to the seed script ([#1330](https://github.com/F3-Nation/f3-nation/issues/1330)) ([96a5ef0](https://github.com/F3-Nation/f3-nation/commit/96a5ef049880f978fc988e46b6ae6dc802899919))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.5.1

## [0.10.0](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.9.0...pkg-db@0.10.0) (2026-10-14)


### Features

* **db,repo:** add db:load:snapshot to load the sanitized Prod snapshot ([#1231](https://github.com/F3-Nation/f3-nation/issues/1231)) ([95d89a8](https://github.com/F3-Nation/f3-nation/commit/95d89a8731ce52cee130ade667bc34a6cc33c770))
* **db,shared,admin:** add password_manager and password_reader roles ([#1180](https://github.com/F3-Nation/f3-nation/issues/1180)) ([e69f45d](https://github.com/F3-Nation/f3-nation/commit/e69f45d92f88ed1248a86cdce716e05a66389b85))
* **repo,db:** run several checkouts side by side with local:setup --slot ([#1246](https://github.com/F3-Nation/f3-nation/issues/1246)) ([7a1377f](https://github.com/F3-Nation/f3-nation/commit/7a1377f3ba83dd5eccae3b322947994f3379205e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.5.0

## [0.9.0](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.8.0...pkg-db@0.9.0) (2026-10-10)


### Features

* **db:** add public-table audit history ([#1060](https://github.com/F3-Nation/f3-nation/issues/1060)) ([10454d8](https://github.com/F3-Nation/f3-nation/commit/10454d8ab47795b984a76b01768642860b7718b6))
* **db:** drop hand-made event_instance_expanded and attendance_expanded views ([#1066](https://github.com/F3-Nation/f3-nation/issues/1066)) ([fd884ea](https://github.com/F3-Nation/f3-nation/commit/fd884ea1c9a5c5f8b8d73a3f02550b9e4eff3675))
* **db:** guarded db:migrate:local|staging|prod commands ([#1183](https://github.com/F3-Nation/f3-nation/issues/1183)) ([b7e5b66](https://github.com/F3-Nation/f3-nation/commit/b7e5b665b3d2193f607e24ca96698411463f5d23))


### Bug Fixes

* **db:** keep Cloud SQL socket connections open between bursts ([#1196](https://github.com/F3-Nation/f3-nation/issues/1196)) ([db73b1d](https://github.com/F3-Nation/f3-nation/commit/db73b1dadd0c4bf4baabb6ce0b60c644531b10bd))

## [0.8.0](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.7.0...pkg-db@0.8.0) (2026-10-06)


### Features

* **auth:** resolve [#876](https://github.com/F3-Nation/f3-nation/issues/876) Phase 3's OAuth client-secret-issuance gap ([#1046](https://github.com/F3-Nation/f3-nation/issues/1046)) ([0bf5b66](https://github.com/F3-Nation/f3-nation/commit/0bf5b66daf882e7199643eb9d43ab28c2795087f))
* **db:** connect over a Cloud SQL Unix socket named in DATABASE_URL ([#1118](https://github.com/F3-Nation/f3-nation/issues/1118)) ([d32a88d](https://github.com/F3-Nation/f3-nation/commit/d32a88d79ee19981c9bc901becdaf9cbab292d14))
* **slackbot:** add F3versary announcements ([#943](https://github.com/F3-Nation/f3-nation/issues/943)) ([65c080e](https://github.com/F3-Nation/f3-nation/commit/65c080e3f50114aaea520fca95c7a945938aa3a7))


### Bug Fixes

* **auth,db,api:** let Better Auth start and sign in against the Drizzle schema ([#1143](https://github.com/F3-Nation/f3-nation/issues/1143)) ([2a9026f](https://github.com/F3-Nation/f3-nation/commit/2a9026fe8f9124f68331bb024a160a27f1e26949))
* **db:** clarify local and test database env usage ([#1148](https://github.com/F3-Nation/f3-nation/issues/1148)) ([b11dfe7](https://github.com/F3-Nation/f3-nation/commit/b11dfe79c1a28a90432fd343e3956c6c596425ad))
* **db:** exit non-zero when a migration fails ([#1117](https://github.com/F3-Nation/f3-nation/issues/1117)) ([e636c7f](https://github.com/F3-Nation/f3-nation/commit/e636c7f6fe672510f315b9bad79c2c764c5f6cde))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/env bumped to 0.1.4
    * @acme/shared bumped to 0.4.1

## [0.7.0](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.6.2...pkg-db@0.7.0) (2026-09-23)


### Features

* **admin,api,db,shared:** surface territory in the admin UI and count AOs at any depth ([#1043](https://github.com/F3-Nation/f3-nation/issues/1043)) ([f9932d2](https://github.com/F3-Nation/f3-nation/commit/f9932d26700c733fb69ee02b703aedab63053f4f))
* **db:** add FK cascade and email-sync trigger for better_auth_user ([#1032](https://github.com/F3-Nation/f3-nation/issues/1032)) ([e95c218](https://github.com/F3-Nation/f3-nation/commit/e95c21840646e9096aa8ab49a19a0e891ca23c12))
* **shared,db,db-python,admin:** add territory organization type ([#1025](https://github.com/F3-Nation/f3-nation/issues/1025)) ([75996ba](https://github.com/F3-Nation/f3-nation/commit/75996ba4e1020fc499bae19d21a7b9d5cc046f78))


### Bug Fixes

* **db:** add territory with ADD VALUE so 0023 survives dependent views ([#1063](https://github.com/F3-Nation/f3-nation/issues/1063)) ([1600218](https://github.com/F3-Nation/f3-nation/commit/16002188f5248fa5e8c07156a2f3b6a288c09cb8))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/env bumped to 0.1.3
    * @acme/shared bumped to 0.4.0

## [0.6.2](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.6.1...pkg-db@0.6.2) (2026-09-16)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.3.1

## [0.6.1](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.6.0...pkg-db@0.6.1) (2026-09-11)


### Bug Fixes

* **db,ci:** tune Postgres client pool/timeouts and fix stale auth staging_url ([#901](https://github.com/F3-Nation/f3-nation/issues/901)) ([59ead05](https://github.com/F3-Nation/f3-nation/commit/59ead059226ecffaa3b928b67aa64753170fb613))
* **db:** bound how long a query waits behind a saturated connection pool ([#911](https://github.com/F3-Nation/f3-nation/issues/911)) ([d26f4cb](https://github.com/F3-Nation/f3-nation/commit/d26f4cbd2f57fba6ddcf6f5f6d7c66c5ece8abbe))

## [0.6.0](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.5.0...pkg-db@0.6.0) (2026-09-10)


### Features

* **api,admin,db,shared:** add OAuth client admin UI ([#957](https://github.com/F3-Nation/f3-nation/issues/957)) ([f09c9c5](https://github.com/F3-Nation/f3-nation/commit/f09c9c5a5d0921833eec876fbcee102999ceed37))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.3.0

## [0.5.0](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.4.1...pkg-db@0.5.0) (2026-09-08)


### Features

* **auth,db,admin,api:** better auth config for [#876](https://github.com/F3-Nation/f3-nation/issues/876) phase 3 ([#914](https://github.com/F3-Nation/f3-nation/issues/914)) ([4c77b90](https://github.com/F3-Nation/f3-nation/commit/4c77b904dab9a9864d1c9d98f6356e6f211bb086))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.2.0

## [0.4.1](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.4.0...pkg-db@0.4.1) (2026-08-18)


### Bug Fixes

* **auth:** persist nonce, auth_time, and refresh-token scopes on OAuth id_tokens ([#845](https://github.com/F3-Nation/f3-nation/issues/845)) ([4703c9b](https://github.com/F3-Nation/f3-nation/commit/4703c9baa135b043f94e2c4d4752d76966fd3f09))

## [0.4.0](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.3.0...pkg-db@0.4.0) (2026-08-12)


### Features

* **auth:** support public OAuth clients (PKCE-only, RFC 8252) for native apps ([#692](https://github.com/F3-Nation/f3-nation/issues/692)) ([a19a9df](https://github.com/F3-Nation/f3-nation/commit/a19a9df5ce8ec14732825d4aaf84ce8c81292722))

## [0.3.0](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.2.0...pkg-db@0.3.0) (2026-08-05)


### Features

* **repo:** ai-native sdlc — previews, e2e, ai review/triage ([#685](https://github.com/F3-Nation/f3-nation/issues/685)) ([1c66c22](https://github.com/F3-Nation/f3-nation/commit/1c66c228727c9fbc4c5575f42e41c5b2576267be))

## [0.2.0](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.1.3...pkg-db@0.2.0) (2026-07-26)


### Features

* **db:** integrate vitest for testing and coverage ([11033f8](https://github.com/F3-Nation/f3-nation/commit/11033f811c96e89df0a9f33103a0ffdfa9d2a263))

## [0.1.3](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.1.2...pkg-db@0.1.3) (2026-07-14)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.1.3

## [0.1.2](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.1.1...pkg-db@0.1.2) (2026-07-08)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/env bumped to 0.1.2
    * @acme/shared bumped to 0.1.2

## [0.1.1](https://github.com/F3-Nation/f3-nation/compare/pkg-db@0.1.0...pkg-db@0.1.1) (2026-07-05)


### Bug Fixes

* **map,admin:** regions in region picker were grayed out ([37cec72](https://github.com/F3-Nation/f3-nation/commit/37cec722b933f6a121283403b3a5eb9fd8900f5e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/env bumped to 0.1.1
    * @acme/shared bumped to 0.1.1
