# Changelog

## [0.12.0](https://github.com/F3-Nation/f3-nation/compare/pkg-shared@0.11.1...pkg-shared@0.12.0) (2027-01-02)


### Features

* **admin,api:** remove the OAuth Clients screen and its API routes ([#2600](https://github.com/F3-Nation/f3-nation/issues/2600)) ([e5b15c0](https://github.com/F3-Nation/f3-nation/commit/e5b15c0670bd1c05d342ae09b5bafa19a464f1bd))
* **api:** let a job read automatic achievement rules and save awards in bulk ([#2579](https://github.com/F3-Nation/f3-nation/issues/2579)) ([122f810](https://github.com/F3-Nation/f3-nation/commit/122f810d80d245850e6e8177d3278d7a0b34e0b7))
* **db,api,shared,slackbot:** tables for account merge requests, and a block on retired emails ([#2465](https://github.com/F3-Nation/f3-nation/issues/2465)) ([db28a27](https://github.com/F3-Nation/f3-nation/commit/db28a274dbb78d25ecd4630b9172685919e66a9b))

## [0.11.1](https://github.com/F3-Nation/f3-nation/compare/pkg-shared@0.11.0...pkg-shared@0.11.1) (2026-12-28)


### Bug Fixes

* **map,api:** require a subject and description on the Help form ([#2397](https://github.com/F3-Nation/f3-nation/issues/2397)) ([3045434](https://github.com/F3-Nation/f3-nation/commit/30454346cf99f305183916e41b2eef5bcfc2c17f))
* **map,api:** show the next date for non-weekly workouts ([#2416](https://github.com/F3-Nation/f3-nation/issues/2416)) ([923847e](https://github.com/F3-Nation/f3-nation/commit/923847e730b98448a72cec839f446e9cdf517569))
* **map,shared:** ignore a damaged saved map position ([#2324](https://github.com/F3-Nation/f3-nation/issues/2324)) ([1519b2c](https://github.com/F3-Nation/f3-nation/commit/1519b2cb3fa4f0b9cd08a637d9ace87ae7a4c0d3))
* **region-pages,api:** show how often non-weekly workouts run ([#2360](https://github.com/F3-Nation/f3-nation/issues/2360)) ([038eb49](https://github.com/F3-Nation/f3-nation/commit/038eb492638151f732e251a586421123d3a7ee88))

## [0.11.0](https://github.com/F3-Nation/f3-nation/compare/pkg-shared@0.10.0...pkg-shared@0.11.0) (2026-12-21)


### Features

* **homepage,api,db:** show annual review progress and maintenance activity ([#2228](https://github.com/F3-Nation/f3-nation/issues/2228)) ([8000fed](https://github.com/F3-Nation/f3-nation/commit/8000fedf39bec60fa8b3f09032dc5a22ad02e089))

## [0.10.0](https://github.com/F3-Nation/f3-nation/compare/pkg-shared@0.9.0...pkg-shared@0.10.0) (2026-12-12)


### Features

* **api,shared:** list rows due for annual review at /v1/last-reviewed ([#2062](https://github.com/F3-Nation/f3-nation/issues/2062)) ([b2b3984](https://github.com/F3-Nation/f3-nation/commit/b2b39840e18fb0627d631a39b4a0557721ff0a9a))
* **api,slackbot,db:** store Strava connections through the API ([#2077](https://github.com/F3-Nation/f3-nation/issues/2077)) ([347a36e](https://github.com/F3-Nation/f3-nation/commit/347a36e8a0614ee591d2cb82d908a4030525902a))
* **map:** dark panel redesign — details in the left panel, one Filters button, day labels by zoom ([#1721](https://github.com/F3-Nation/f3-nation/issues/1721)) ([4a71066](https://github.com/F3-Nation/f3-nation/commit/4a710665211445dc2cf63085eabfcdce6cff6e5b))

## [0.9.0](https://github.com/F3-Nation/f3-nation/compare/pkg-shared@0.8.0...pkg-shared@0.9.0) (2026-11-29)


### Features

* **api,slackbot,db,shared,admin:** accept API calls made on behalf of an F3 user ([#1868](https://github.com/F3-Nation/f3-nation/issues/1868)) ([9091836](https://github.com/F3-Nation/f3-nation/commit/90918367665228f4cc8130f9a8a4f2da35429bd8))

## [0.8.0](https://github.com/F3-Nation/f3-nation/compare/pkg-shared@0.7.0...pkg-shared@0.8.0) (2026-11-24)


### Features

* **admin,api,shared:** let region editors opt in to the password vault ([#1750](https://github.com/F3-Nation/f3-nation/issues/1750)) ([811efa7](https://github.com/F3-Nation/f3-nation/commit/811efa70c4ef0af27e48f4c185bb05e513b83210))
* **api,admin,shared,validators,db:** several roles per org, password roles in admin ([#1749](https://github.com/F3-Nation/f3-nation/issues/1749)) ([f2b061c](https://github.com/F3-Nation/f3-nation/commit/f2b061cc90a27db8a66448a8fda5c4d1cf29a965))
* **api,shared:** accept originating app claims before client rollout ([#1778](https://github.com/F3-Nation/f3-nation/issues/1778)) ([612b277](https://github.com/F3-Nation/f3-nation/commit/612b277ec1fcda8336803d3b0e5bee139051a5a6))
* **api,shared:** add ADR 0002 permission checks and use them for Slack messages ([#1682](https://github.com/F3-Nation/f3-nation/issues/1682)) ([ac9bfbc](https://github.com/F3-Nation/f3-nation/commit/ac9bfbcd24a56cc085ed0b986a3fc82021d939c2))
* **db:** add attendance.attendance_type with a sync trigger and batched backfill ([#1742](https://github.com/F3-Nation/f3-nation/issues/1742)) ([3818ab7](https://github.com/F3-Nation/f3-nation/commit/3818ab7cec908b09be90655519b880320f59b917))

## [0.7.0](https://github.com/F3-Nation/f3-nation/compare/pkg-shared@0.6.0...pkg-shared@0.7.0) (2026-11-17)


### Features

* **db:** attribute API writes to request actors ([#1493](https://github.com/F3-Nation/f3-nation/issues/1493)) ([a5aeed3](https://github.com/F3-Nation/f3-nation/commit/a5aeed3525167666f01b51d7c3cbb54b99dd9f95))
* **map:** default to dark theme and a wider first view ([#1583](https://github.com/F3-Nation/f3-nation/issues/1583)) ([33dc88f](https://github.com/F3-Nation/f3-nation/commit/33dc88f7389a0caabb5c7829468f8a2b334a68c3))


### Bug Fixes

* **api:** limit OAuth client scopes to the ones auth3 serves ([#1475](https://github.com/F3-Nation/f3-nation/issues/1475)) ([580fd27](https://github.com/F3-Nation/f3-nation/commit/580fd276880e859ce1092eae41dc0d8f494eb862))
* **slackbot:** omit empty calendar special-event sections ([#1477](https://github.com/F3-Nation/f3-nation/issues/1477)) ([f2a5f7f](https://github.com/F3-Nation/f3-nation/commit/f2a5f7f0c2a21b12420ea24079d1e1813e4adfe8))

## [0.6.0](https://github.com/F3-Nation/f3-nation/compare/pkg-shared@0.5.1...pkg-shared@0.6.0) (2026-10-29)


### Features

* **region-pages:** migrate region pages into the monorepo ([#1355](https://github.com/F3-Nation/f3-nation/issues/1355)) ([4ecc49c](https://github.com/F3-Nation/f3-nation/commit/4ecc49cc1cf622d1397df4251f57128c4fe8b097))


### Bug Fixes

* **api,auth,shared:** key rate limits on the Cloud Run-appended X-Forwarded-For hop ([#1340](https://github.com/F3-Nation/f3-nation/issues/1340)) ([ab85040](https://github.com/F3-Nation/f3-nation/commit/ab850404f1e78a5422173b53f0e2b35a857cb768))
* **me,map:** handle an unavailable API with an outage screen and banner ([#1343](https://github.com/F3-Nation/f3-nation/issues/1343)) ([1f1a1e3](https://github.com/F3-Nation/f3-nation/commit/1f1a1e3324194250a53c11cb64f48ee7603d843f))
* **me:** show a retrying outage screen when the API is down ([#1354](https://github.com/F3-Nation/f3-nation/issues/1354)) ([bf6343b](https://github.com/F3-Nation/f3-nation/commit/bf6343b4af94d8d82db6ba8dccb3f8c0f3fea140))

## [0.5.1](https://github.com/F3-Nation/f3-nation/compare/pkg-shared@0.5.0...pkg-shared@0.5.1) (2026-10-23)


### Bug Fixes

* **api,shared:** parse REST Boolean inputs explicitly ([#1252](https://github.com/F3-Nation/f3-nation/issues/1252)) ([5136da6](https://github.com/F3-Nation/f3-nation/commit/5136da69dc08445cea4d55abac5891f59a75c7bf))

## [0.5.0](https://github.com/F3-Nation/f3-nation/compare/pkg-shared@0.4.1...pkg-shared@0.5.0) (2026-10-14)


### Features

* **db,shared,admin:** add password_manager and password_reader roles ([#1180](https://github.com/F3-Nation/f3-nation/issues/1180)) ([e69f45d](https://github.com/F3-Nation/f3-nation/commit/e69f45d92f88ed1248a86cdce716e05a66389b85))


### Bug Fixes

* **api,map:** public read tier for the map API ([#378](https://github.com/F3-Nation/f3-nation/issues/378)), plus [#876](https://github.com/F3-Nation/f3-nation/issues/876) Phase 3 groundwork ([#1149](https://github.com/F3-Nation/f3-nation/issues/1149)) ([f65d3d9](https://github.com/F3-Nation/f3-nation/commit/f65d3d9120131c4cbff8bcdb019bcc546b8a6464))

## [0.4.1](https://github.com/F3-Nation/f3-nation/compare/pkg-shared@0.4.0...pkg-shared@0.4.1) (2026-10-06)


### Bug Fixes

* **map,repo:** show the Dev Mode sign-in button on branch previews ([#1111](https://github.com/F3-Nation/f3-nation/issues/1111)) ([dcbb924](https://github.com/F3-Nation/f3-nation/commit/dcbb924178e63e741610e26ab3ae46a183ab1ad1))

## [0.4.0](https://github.com/F3-Nation/f3-nation/compare/pkg-shared@0.3.1...pkg-shared@0.4.0) (2026-09-23)


### Features

* **admin,api,db,shared:** surface territory in the admin UI and count AOs at any depth ([#1043](https://github.com/F3-Nation/f3-nation/issues/1043)) ([f9932d2](https://github.com/F3-Nation/f3-nation/commit/f9932d26700c733fb69ee02b703aedab63053f4f))
* **api,admin:** sort areas by resolved sector and territory ([#1049](https://github.com/F3-Nation/f3-nation/issues/1049)) ([4e97ef7](https://github.com/F3-Nation/f3-nation/commit/4e97ef788e826c81d8b1975cf2b46b8d493393e8))
* **shared,db,db-python,admin:** add territory organization type ([#1025](https://github.com/F3-Nation/f3-nation/issues/1025)) ([75996ba](https://github.com/F3-Nation/f3-nation/commit/75996ba4e1020fc499bae19d21a7b9d5cc046f78))

## [0.3.1](https://github.com/F3-Nation/f3-nation/compare/pkg-shared@0.3.0...pkg-shared@0.3.1) (2026-09-16)


### Bug Fixes

* **homepage:** preserve org navigation across unknown tiers ([#1019](https://github.com/F3-Nation/f3-nation/issues/1019)) ([b616b6b](https://github.com/F3-Nation/f3-nation/commit/b616b6bc2ca0ba3f1ac97874300b1e7713ab2d64))

## [0.3.0](https://github.com/F3-Nation/f3-nation/compare/pkg-shared@0.2.0...pkg-shared@0.3.0) (2026-09-10)


### Features

* **api,admin,db,shared:** add OAuth client admin UI ([#957](https://github.com/F3-Nation/f3-nation/issues/957)) ([f09c9c5](https://github.com/F3-Nation/f3-nation/commit/f09c9c5a5d0921833eec876fbcee102999ceed37))


### Bug Fixes

* **shared:** remove debug console.log calls from parseSorting ([#970](https://github.com/F3-Nation/f3-nation/issues/970)) ([9342dae](https://github.com/F3-Nation/f3-nation/commit/9342dae75c66952407887f990639959c849dd267))

## [0.2.0](https://github.com/F3-Nation/f3-nation/compare/pkg-shared@0.1.3...pkg-shared@0.2.0) (2026-09-08)


### Features

* **admin:** add event tags and instances management modals ([#493](https://github.com/F3-Nation/f3-nation/issues/493)) ([f80ce91](https://github.com/F3-Nation/f3-nation/commit/f80ce91edc00de91d2f1c8c12a557d883fadfac8))

## [0.1.3](https://github.com/F3-Nation/f3-nation/compare/pkg-shared@0.1.2...pkg-shared@0.1.3) (2026-07-14)


### Bug Fixes

* **map,shared:** consolidate search trigger to 3 chars, label panel close button ([#607](https://github.com/F3-Nation/f3-nation/issues/607)) ([f1e7751](https://github.com/F3-Nation/f3-nation/commit/f1e7751cb45c8edf82d3a6673d1d02d0a704409e))

## [0.1.2](https://github.com/F3-Nation/f3-nation/compare/pkg-shared@0.1.1...pkg-shared@0.1.2) (2026-07-08)


### Bug Fixes

* **deps:** pin internal @acme/* refs to workspace:* to prevent release-please version drift ([#587](https://github.com/F3-Nation/f3-nation/issues/587)) ([21ded4b](https://github.com/F3-Nation/f3-nation/commit/21ded4bef25dbdd00b2e66e5d8abda516b7dd0b1))

## [0.1.1](https://github.com/F3-Nation/f3-nation/compare/pkg-shared@0.1.0...pkg-shared@0.1.1) (2026-07-05)


### Bug Fixes

* **map,admin:** regions in region picker were grayed out ([37cec72](https://github.com/F3-Nation/f3-nation/commit/37cec722b933f6a121283403b3a5eb9fd8900f5e))
