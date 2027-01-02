# Changelog

## [1.6.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@1.5.0...pkg-api@1.6.0) (2027-01-02)


### Features

* **admin,api:** remove the OAuth Clients screen and its API routes ([#2600](https://github.com/F3-Nation/f3-nation/issues/2600)) ([e5b15c0](https://github.com/F3-Nation/f3-nation/commit/e5b15c0670bd1c05d342ae09b5bafa19a464f1bd))
* **api,db,slackbot:** save missing-backblast dismissals through the API ([#2618](https://github.com/F3-Nation/f3-nation/issues/2618)) ([ca3bbc3](https://github.com/F3-Nation/f3-nation/commit/ca3bbc336260a038f958a0d72d75723e01c93655))
* **api,db:** merge accounts through the API ([#2477](https://github.com/F3-Nation/f3-nation/issues/2477)) ([7e58b36](https://github.com/F3-Nation/f3-nation/commit/7e58b360076e68396bcc02114e79a86a23475651))
* **api,mail,validators:** email people a confirmation of their feedback ([#2652](https://github.com/F3-Nation/f3-nation/issues/2652)) ([544fb8c](https://github.com/F3-Nation/f3-nation/commit/544fb8c1038561229801a6cf114547f3f57995f1))
* **api,slackbot:** create F3 users through the API ([#2613](https://github.com/F3-Nation/f3-nation/issues/2613)) ([36c3dfb](https://github.com/F3-Nation/f3-nation/commit/36c3dfbcb930c56cf18c6c6a1c63e673d1140358))
* **api,slackbot:** save region details and admins through the API in one step ([#2611](https://github.com/F3-Nation/f3-nation/issues/2611)) ([66eda9d](https://github.com/F3-Nation/f3-nation/commit/66eda9d41acb34bc167caf985ff74007584f4ca6))
* **api:** add a feedback endpoint that creates a GitHub issue ([#2607](https://github.com/F3-Nation/f3-nation/issues/2607)) ([82e2391](https://github.com/F3-Nation/f3-nation/commit/82e2391fa03423e001a51e3473cf9755be81f9ed))
* **api:** let a job read automatic achievement rules and save awards in bulk ([#2579](https://github.com/F3-Nation/f3-nation/issues/2579)) ([122f810](https://github.com/F3-Nation/f3-nation/commit/122f810d80d245850e6e8177d3278d7a0b34e0b7))
* **db,api,shared,slackbot:** tables for account merge requests, and a block on retired emails ([#2465](https://github.com/F3-Nation/f3-nation/issues/2465)) ([db28a27](https://github.com/F3-Nation/f3-nation/commit/db28a274dbb78d25ecd4630b9172685919e66a9b))
* **slackbot,api:** base the Gloom Misery Index on the actual temperature ([#2539](https://github.com/F3-Nation/f3-nation/issues/2539)) ([1b644d9](https://github.com/F3-Nation/f3-nation/commit/1b644d939d4d487b78a3493696619bf2c46ac108))


### Bug Fixes

* **api:** parse unpadded 3-digit early-morning workout startTime accurately ([#2532](https://github.com/F3-Nation/f3-nation/issues/2532)) ([005182b](https://github.com/F3-Nation/f3-nation/commit/005182b497ff47eb323ac07260086467b919efd0))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.3.9
    * @acme/db bumped to 0.19.0
    * @acme/env bumped to 0.5.0
    * @acme/mail bumped to 0.2.0
    * @acme/shared bumped to 0.12.0
    * @acme/validators bumped to 0.9.0

## [1.5.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@1.4.0...pkg-api@1.5.0) (2026-12-29)


### Features

* **api,slackbot:** award achievements by hand through the API ([#2289](https://github.com/F3-Nation/f3-nation/issues/2289)) ([15cee00](https://github.com/F3-Nation/f3-nation/commit/15cee00ad84eca0971471c3aa77bd7a27313cd7a))
* **db:** add Better Auth's tables and make users its user table ([#2347](https://github.com/F3-Nation/f3-nation/issues/2347)) ([59562a3](https://github.com/F3-Nation/f3-nation/commit/59562a333afc84dd3c7027dad75a724392bf5f03))


### Bug Fixes

* **api,slackbot:** reject an unknown or unavailable event tag on an event instance ([#2488](https://github.com/F3-Nation/f3-nation/issues/2488)) ([6982317](https://github.com/F3-Nation/f3-nation/commit/6982317e0853e5bfe77f097e1d4c5c94cbde3fbf))
* **validators,map:** let a workout be edited when its stored address is too short ([#2473](https://github.com/F3-Nation/f3-nation/issues/2473)) ([7ddbea3](https://github.com/F3-Nation/f3-nation/commit/7ddbea352dc991d912a8caf54acd895b0e88bd56))


### Performance Improvements

* **api,db:** limit Map date lookups to non-weekly series ([#2511](https://github.com/F3-Nation/f3-nation/issues/2511)) ([680261d](https://github.com/F3-Nation/f3-nation/commit/680261d9347a2653bf185f1d7b36995e602a14e1))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.3.8
    * @acme/db bumped to 0.18.0
    * @acme/validators bumped to 0.8.0

## [1.4.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@1.3.0...pkg-api@1.4.0) (2026-12-28)


### Features

* **api,db:** tables and API endpoints for contact preferences and sent reminders ([#2405](https://github.com/F3-Nation/f3-nation/issues/2405)) ([56e686a](https://github.com/F3-Nation/f3-nation/commit/56e686a62ee582cc760263931c575b557d8e57c1))
* **api,slackbot:** backfill home regions through the API ([#2407](https://github.com/F3-Nation/f3-nation/issues/2407)) ([df8d090](https://github.com/F3-Nation/f3-nation/commit/df8d090928baae50d20ea06fc46a23c288c975b9))
* **api,slackbot:** reassign PAXminer events through the API ([#2272](https://github.com/F3-Nation/f3-nation/issues/2272)) ([b3b2a18](https://github.com/F3-Nation/f3-nation/commit/b3b2a18dc6c42fa2015756988d4dd7241714320e))
* **slackbot:** restrict manual awards to region admins ([#2383](https://github.com/F3-Nation/f3-nation/issues/2383)) ([667f365](https://github.com/F3-Nation/f3-nation/commit/667f3655b01210b072dd7392dadaf030d1f6a731))


### Bug Fixes

* **api,me,slackbot:** offer only eligible home regions ([#2415](https://github.com/F3-Nation/f3-nation/issues/2415)) ([bd876e3](https://github.com/F3-Nation/f3-nation/commit/bd876e3f27ca18e507a35c6007f55d6b84406d3f))
* **api:** ignore a start date still to come in me.breakdown and name its credentials ([#2323](https://github.com/F3-Nation/f3-nation/issues/2323)) ([822c680](https://github.com/F3-Nation/f3-nation/commit/822c6805874fc18ed69c0943ee4d2b8ccee78910))
* **api:** reject an invalid event instance date instead of returning a 500 ([#2413](https://github.com/F3-Nation/f3-nation/issues/2413)) ([a003eaf](https://github.com/F3-Nation/f3-nation/commit/a003eaf2e18ec1d936f70a7bf4efb10210a6ee40))
* **api:** reject an unknown event type on an event instance instead of returning a 500 ([#2440](https://github.com/F3-Nation/f3-nation/issues/2440)) ([02328fd](https://github.com/F3-Nation/f3-nation/commit/02328fdc6db961b69f2c81b4b764a7bf6b09bce2))
* **api:** reset a cleared event instance name to the default ([#2220](https://github.com/F3-Nation/f3-nation/issues/2220)) ([60257f4](https://github.com/F3-Nation/f3-nation/commit/60257f40eafbc23157b3a174708c5421639301ab))
* **api:** restrict Co-Q assignments to event leaders and org editors ([#2273](https://github.com/F3-Nation/f3-nation/issues/2273)) ([d65c5e9](https://github.com/F3-Nation/f3-nation/commit/d65c5e96662af06b5f45fe282a5f944f474cf2a2))
* **map,api:** require a subject and description on the Help form ([#2397](https://github.com/F3-Nation/f3-nation/issues/2397)) ([3045434](https://github.com/F3-Nation/f3-nation/commit/30454346cf99f305183916e41b2eef5bcfc2c17f))
* **map,api:** show the next date for non-weekly workouts ([#2416](https://github.com/F3-Nation/f3-nation/issues/2416)) ([923847e](https://github.com/F3-Nation/f3-nation/commit/923847e730b98448a72cec839f446e9cdf517569))
* **region-pages,api:** show how often non-weekly workouts run ([#2360](https://github.com/F3-Nation/f3-nation/issues/2360)) ([038eb49](https://github.com/F3-Nation/f3-nation/commit/038eb492638151f732e251a586421123d3a7ee88))
* **slackbot,api:** keep an AO's contact details when it is edited in Slack ([#2419](https://github.com/F3-Nation/f3-nation/issues/2419)) ([3ea08a4](https://github.com/F3-Nation/f3-nation/commit/3ea08a44c4f49eff8bf6f5ffb2f98d4630e7e4b4))
* **slackbot,api:** preserve the current AO and event types on backblast saves ([#2414](https://github.com/F3-Nation/f3-nation/issues/2414)) ([ca3cf82](https://github.com/F3-Nation/f3-nation/commit/ca3cf82911c7731b4e2075dd9e13d3d1454a806c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.3.7
    * @acme/db bumped to 0.17.0
    * @acme/shared bumped to 0.11.1
    * @acme/validators bumped to 0.7.4

## [1.3.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@1.2.0...pkg-api@1.3.0) (2026-12-23)


### Features

* **api:** add me.breakdown, a man's own year in review ([#2282](https://github.com/F3-Nation/f3-nation/issues/2282)) ([c275e3e](https://github.com/F3-Nation/f3-nation/commit/c275e3e9d14363eaaf2ed5a798d968fddc8b571c))
* **homepage,api:** restore an AO from a Table link that names only the AO ([#2143](https://github.com/F3-Nation/f3-nation/issues/2143)) ([538735c](https://github.com/F3-Nation/f3-nation/commit/538735c9b92034a0fca23e2aaf5c62446994f4da))


### Bug Fixes

* **admin,slackbot:** confirm recurring workout end dates ([#2210](https://github.com/F3-Nation/f3-nation/issues/2210)) ([524e536](https://github.com/F3-Nation/f3-nation/commit/524e53647184522baa979434bd1bc855af7952d5))
* **api,db:** preserve Q assignments when series end dates change ([#2213](https://github.com/F3-Nation/f3-nation/issues/2213)) ([46a0aae](https://github.com/F3-Nation/f3-nation/commit/46a0aae48854bcb28794531ae8140b4d57db45ca))
* **slackbot,api:** preserve concurrent event edits on backblast saves ([#2274](https://github.com/F3-Nation/f3-nation/issues/2274)) ([4169614](https://github.com/F3-Nation/f3-nation/commit/41696142598dc9f5d65f756bb2bd615079414292))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.3.6
    * @acme/db bumped to 0.16.1
    * @acme/validators bumped to 0.7.3

## [1.2.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@1.1.0...pkg-api@1.2.0) (2026-12-21)


### Features

* **admin,homepage,api,db:** simplify annual review ([#2219](https://github.com/F3-Nation/f3-nation/issues/2219)) ([3942ac8](https://github.com/F3-Nation/f3-nation/commit/3942ac84b34324577549f8d811922dd415168643))
* **homepage,api,db:** show annual review progress and maintenance activity ([#2228](https://github.com/F3-Nation/f3-nation/issues/2228)) ([8000fed](https://github.com/F3-Nation/f3-nation/commit/8000fedf39bec60fa8b3f09032dc5a22ad02e089))


### Bug Fixes

* **api:** reject future annual review dates ([#2205](https://github.com/F3-Nation/f3-nation/issues/2205)) ([10320fe](https://github.com/F3-Nation/f3-nation/commit/10320fe94f9280517aee1263a77b24b736430645))
* **slackbot:** retire superseded preblasts and check live attendance ([#2211](https://github.com/F3-Nation/f3-nation/issues/2211)) ([8112dfd](https://github.com/F3-Nation/f3-nation/commit/8112dfd08625b88a47bad982b877c6e82f5e4be2))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.3.5
    * @acme/db bumped to 0.16.0
    * @acme/shared bumped to 0.11.0
    * @acme/validators bumped to 0.7.2

## [1.1.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@1.0.0...pkg-api@1.1.0) (2026-12-17)


### Features

* **api:** add optional Slack IDs to user.byId ([#2162](https://github.com/F3-Nation/f3-nation/issues/2162)) ([e7ef86a](https://github.com/F3-Nation/f3-nation/commit/e7ef86a808215cad45b84cb0512835d884537966))
* **api:** log API key usage by procedure and parameter names ([#2159](https://github.com/F3-Nation/f3-nation/issues/2159)) ([8c41479](https://github.com/F3-Nation/f3-nation/commit/8c41479b98aa33f6aa7e293f5a110b83c98a904f))
* **api:** make the map region count public ([#2177](https://github.com/F3-Nation/f3-nation/issues/2177)) ([c059f69](https://github.com/F3-Nation/f3-nation/commit/c059f698b2f6e3fec942458df65c055f5a93094a))
* **db:** track codex schema in drizzle with primary keys ([#2049](https://github.com/F3-Nation/f3-nation/issues/2049)) ([21fc920](https://github.com/F3-Nation/f3-nation/commit/21fc920966a4de38220bbd8585090ef9eebca4fc))
* **homepage,api:** filter the /org Table by position and role, with AOs per region ([#2054](https://github.com/F3-Nation/f3-nation/issues/2054)) ([3272e04](https://github.com/F3-Nation/f3-nation/commit/3272e04c1b26eb7b6daf4763d52f1d221d20d28d))


### Bug Fixes

* **slackbot:** fit preblast dropdown labels within Slack limits ([#2104](https://github.com/F3-Nation/f3-nation/issues/2104)) ([01e3f6a](https://github.com/F3-Nation/f3-nation/commit/01e3f6a5677954fba46b32284d8d3ada3ec63375))
* **slackbot:** keep AO and F-indicator filter clauses when editing an achievement in Slack ([#2101](https://github.com/F3-Nation/f3-nation/issues/2101)) ([c3c21ea](https://github.com/F3-Nation/f3-nation/commit/c3c21eae4493edea7783a11427faff976c279875))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.3.4
    * @acme/db bumped to 0.15.0
    * @acme/validators bumped to 0.7.1

## [1.0.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.19.1...pkg-api@1.0.0) (2026-12-12)


### ⚠ BREAKING CHANGES

* **api:** `attendanceTypeIds` is rejected on POST /v1/attendance, POST /v1/attendance/actual and PATCH /v1/attendance/{attendanceId}/types; send `attendanceType` (`pax`, `q` or `co_q`). The attendance read no longer returns `attendanceTypes`; read `attendanceType`.

### Features

* **admin,api,validators:** edit last_annual_review on locations and events ([#2039](https://github.com/F3-Nation/f3-nation/issues/2039)) ([f538cf0](https://github.com/F3-Nation/f3-nation/commit/f538cf033af3506f75300a5da722ed5bdee86ee6))
* **admin:** let editors clear position org level ([#2009](https://github.com/F3-Nation/f3-nation/issues/2009)) ([8475998](https://github.com/F3-Nation/f3-nation/commit/84759986bedb152bef35f30e20326dab45a08da5))
* **api,shared:** list rows due for annual review at /v1/last-reviewed ([#2062](https://github.com/F3-Nation/f3-nation/issues/2062)) ([b2b3984](https://github.com/F3-Nation/f3-nation/commit/b2b39840e18fb0627d631a39b4a0557721ff0a9a))
* **api,slackbot,db:** manage achievement definitions through the API ([#2038](https://github.com/F3-Nation/f3-nation/issues/2038)) ([35a1952](https://github.com/F3-Nation/f3-nation/commit/35a1952b7f4b844030a1be27583b973e6fa4c73d))
* **api,slackbot,db:** store Strava connections through the API ([#2077](https://github.com/F3-Nation/f3-nation/issues/2077)) ([347a36e](https://github.com/F3-Nation/f3-nation/commit/347a36e8a0614ee591d2cb82d908a4030525902a))
* **api,slackbot:** save a backblast and capture its weather through the API ([#2091](https://github.com/F3-Nation/f3-nation/issues/2091)) ([ce3e4bc](https://github.com/F3-Nation/f3-nation/commit/ce3e4bc092500a97a5d03671cba702a992243ca6))
* **api,slackbot:** save Slack profile edits through the API as the member ([#1873](https://github.com/F3-Nation/f3-nation/issues/1873)) ([0755664](https://github.com/F3-Nation/f3-nation/commit/07556647a93e468b2277ae34aae0d4c2c05215be))
* **api:** remove numeric attendance type ids from the attendance endpoints ([#2013](https://github.com/F3-Nation/f3-nation/issues/2013)) ([75fa2ab](https://github.com/F3-Nation/f3-nation/commit/75fa2ab00d96134b71bf86cd556a0cd302b55437))
* **db:** add a CLI that repairs future dates that drifted from their series ([#1915](https://github.com/F3-Nation/f3-nation/issues/1915)) ([722e00f](https://github.com/F3-Nation/f3-nation/commit/722e00f3b138288f2aab70bf14f3d1575c6ecd7f))
* **db:** add last_annual_review to locations and events ([#2026](https://github.com/F3-Nation/f3-nation/issues/2026)) ([fbe8ed7](https://github.com/F3-Nation/f3-nation/commit/fbe8ed76fdeded441f8cc15c2c5ecfc19cf542b4))
* **map:** dark panel redesign — details in the left panel, one Filters button, day labels by zoom ([#1721](https://github.com/F3-Nation/f3-nation/issues/1721)) ([4a71066](https://github.com/F3-Nation/f3-nation/commit/4a710665211445dc2cf63085eabfcdce6cff6e5b))
* **slackbot:** optionally repost changed calendar images ([#2098](https://github.com/F3-Nation/f3-nation/issues/2098)) ([8c36482](https://github.com/F3-Nation/f3-nation/commit/8c3648275055494c81caaa3e9d6f82891adcea33))


### Bug Fixes

* **admin,ui:** distinguish event instance locations ([#1934](https://github.com/F3-Nation/f3-nation/issues/1934)) ([c67fa02](https://github.com/F3-Nation/f3-nation/commit/c67fa029e166daa2cbdb861cd9fc5f2ab8f2e891))
* **api,db:** reset the characterization suite's own test database ([#1977](https://github.com/F3-Nation/f3-nation/issues/1977)) ([b83801b](https://github.com/F3-Nation/f3-nation/commit/b83801b5ed25ecfa50b5ead3ef23763f38125919))
* **api,logger:** keep query values and profile data out of database error logs ([#1936](https://github.com/F3-Nation/f3-nation/issues/1936)) ([7a74117](https://github.com/F3-Nation/f3-nation/commit/7a74117c0d30bf4e5cedbbcd948ff4d029ebb5d6))
* **api:** document public reads as optional-auth in the API docs ([#1938](https://github.com/F3-Nation/f3-nation/issues/1938)) ([11a677c](https://github.com/F3-Nation/f3-nation/commit/11a677c2a49e92626682d1d67861921f3cf45dd7))
* **api:** keep exception dates' own event types in the series drift repair ([#1981](https://github.com/F3-Nation/f3-nation/issues/1981)) ([662d29e](https://github.com/F3-Nation/f3-nation/commit/662d29e3d96229324014d1d2fddedf9ef1897696))
* **api:** make planned sign-ups safe when the same request arrives twice ([#1949](https://github.com/F3-Nation/f3-nation/issues/1949)) ([87e87e4](https://github.com/F3-Nation/f3-nation/commit/87e87e481688bb52d64f774152b85e1238778c7b))
* **api:** move a series' future dates when its AO moves to another region ([#1919](https://github.com/F3-Nation/f3-nation/issues/1919)) ([5db4451](https://github.com/F3-Nation/f3-nation/commit/5db4451c288312969921efcd00921efb1a470d4e))
* **api:** point an AO's default location at its copy when the AO moves region ([#1937](https://github.com/F3-Nation/f3-nation/issues/1937)) ([53a5577](https://github.com/F3-Nation/f3-nation/commit/53a5577f99069f362b6fa0166ff53f64df904784))
* **api:** remove test:org-hierarchy script pointing at a missing file ([#1967](https://github.com/F3-Nation/f3-nation/issues/1967)) ([#1968](https://github.com/F3-Nation/f3-nation/issues/1968)) ([6cb4046](https://github.com/F3-Nation/f3-nation/commit/6cb40466224d0af1f340e6b23c56916e8cfccac7))
* **api:** serve the calendar home schedule without a credential ([#2052](https://github.com/F3-Nation/f3-nation/issues/2052)) ([73ff2d1](https://github.com/F3-Nation/f3-nation/commit/73ff2d176cf1f4cc0ea9eacde0bf21b259965246))
* **api:** stop preview E2E runs reporting failed-email errors to PostHog ([#1929](https://github.com/F3-Nation/f3-nation/issues/1929)) ([8b0c977](https://github.com/F3-Nation/f3-nation/commit/8b0c977e281d1226df585533d9c71f71d39b96b4))
* **api:** write only changed fields when a series is saved in place ([#1932](https://github.com/F3-Nation/f3-nation/issues/1932)) ([d36ed11](https://github.com/F3-Nation/f3-nation/commit/d36ed113a3dbcec5660e3203e58b28d0d2cd09c5))
* **db,api,slackbot,db-python:** allow one planned Q per event instance ([#1991](https://github.com/F3-Nation/f3-nation/issues/1991)) ([ee1ceb7](https://github.com/F3-Nation/f3-nation/commit/ee1ceb734015ca708ac75d2e7dffd56442042eb1))
* **slackbot:** clear explicitly emptied AO descriptions ([#1958](https://github.com/F3-Nation/f3-nation/issues/1958)) ([ee7aa87](https://github.com/F3-Nation/f3-nation/commit/ee7aa8771f78d5277bfd1e8662840453fd482275))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.3.3
    * @acme/db bumped to 0.14.0
    * @acme/env bumped to 0.4.0
    * @acme/logger bumped to 0.4.0
    * @acme/mail bumped to 0.1.8
    * @acme/shared bumped to 0.10.0
    * @acme/validators bumped to 0.7.0

## [0.19.1](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.19.0...pkg-api@0.19.1) (2026-12-01)


### Bug Fixes

* **api:** keep per-date changes when a series is edited ([#1753](https://github.com/F3-Nation/f3-nation/issues/1753)) ([9481ca1](https://github.com/F3-Nation/f3-nation/commit/9481ca18bad4971f956923e2be367e25887b0e68))
* **api:** keep series dates in sync when map update requests are applied ([#1916](https://github.com/F3-Nation/f3-nation/issues/1916)) ([a59fa45](https://github.com/F3-Nation/f3-nation/commit/a59fa45e1c20997ee9f2a954dc00fca1c1ed4b80))
* **map,api:** show a date's own note on the map ([#1751](https://github.com/F3-Nation/f3-nation/issues/1751)) ([669188a](https://github.com/F3-Nation/f3-nation/commit/669188a97600f187767f07119cf14a2d4eaf383c))

## [0.19.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.18.0...pkg-api@0.19.0) (2026-11-29)


### Features

* **api,map,admin:** preserve client names in audit history ([#1795](https://github.com/F3-Nation/f3-nation/issues/1795)) ([9e54526](https://github.com/F3-Nation/f3-nation/commit/9e545263bf4dad35c89e168b18d0eb9662877e0e))
* **api,slackbot,db,shared,admin:** accept API calls made on behalf of an F3 user ([#1868](https://github.com/F3-Nation/f3-nation/issues/1868)) ([9091836](https://github.com/F3-Nation/f3-nation/commit/90918367665228f4cc8130f9a8a4f2da35429bd8))


### Bug Fixes

* **api:** recover silent database connections ([#1804](https://github.com/F3-Nation/f3-nation/issues/1804)) ([a8bf075](https://github.com/F3-Nation/f3-nation/commit/a8bf075928fd61f26cae0193dece85e0372618ec))
* **api:** serve the event-instance list without a credential ([#1815](https://github.com/F3-Nation/f3-nation/issues/1815)) ([954f4a5](https://github.com/F3-Nation/f3-nation/commit/954f4a51b6072f3f802c3028cd0689b811c4009a))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.3.2
    * @acme/db bumped to 0.13.0
    * @acme/env bumped to 0.3.0
    * @acme/mail bumped to 0.1.7
    * @acme/shared bumped to 0.9.0
    * @acme/validators bumped to 0.6.1

## [0.18.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.17.0...pkg-api@0.18.0) (2026-11-24)


### Features

* **admin,api,shared:** let region editors opt in to the password vault ([#1750](https://github.com/F3-Nation/f3-nation/issues/1750)) ([811efa7](https://github.com/F3-Nation/f3-nation/commit/811efa70c4ef0af27e48f4c185bb05e513b83210))
* **api,admin,shared,validators,db:** several roles per org, password roles in admin ([#1749](https://github.com/F3-Nation/f3-nation/issues/1749)) ([f2b061c](https://github.com/F3-Nation/f3-nation/commit/f2b061cc90a27db8a66448a8fda5c4d1cf29a965))
* **api,shared:** accept originating app claims before client rollout ([#1778](https://github.com/F3-Nation/f3-nation/issues/1778)) ([612b277](https://github.com/F3-Nation/f3-nation/commit/612b277ec1fcda8336803d3b0e5bee139051a5a6))
* **api,shared:** add ADR 0002 permission checks and use them for Slack messages ([#1682](https://github.com/F3-Nation/f3-nation/issues/1682)) ([ac9bfbc](https://github.com/F3-Nation/f3-nation/commit/ac9bfbcd24a56cc085ed0b986a3fc82021d939c2))
* **api:** resolve Slack members to F3 user IDs ([#1758](https://github.com/F3-Nation/f3-nation/issues/1758)) ([963b8a0](https://github.com/F3-Nation/f3-nation/commit/963b8a0d84724839c7f72a6b8e58e4f7474a916d))
* **db:** add attendance.attendance_type with a sync trigger and batched backfill ([#1742](https://github.com/F3-Nation/f3-nation/issues/1742)) ([3818ab7](https://github.com/F3-Nation/f3-nation/commit/3818ab7cec908b09be90655519b880320f59b917))
* **homepage:** add Table view to /org directory ([#1705](https://github.com/F3-Nation/f3-nation/issues/1705)) ([845716a](https://github.com/F3-Nation/f3-nation/commit/845716a9e286bc5506ddea542ee280fc31cc9968))
* **slackbot,api,db:** read Slack bot tokens through one rotation-ready store ([#1619](https://github.com/F3-Nation/f3-nation/issues/1619)) ([646827b](https://github.com/F3-Nation/f3-nation/commit/646827b6f226035292fdb97331e5a9f9f8b37d16))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.3.1
    * @acme/db bumped to 0.12.0
    * @acme/shared bumped to 0.8.0
    * @acme/validators bumped to 0.6.0

## [0.17.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.16.0...pkg-api@0.17.0) (2026-11-17)


### Features

* **db:** attribute API writes to request actors ([#1493](https://github.com/F3-Nation/f3-nation/issues/1493)) ([a5aeed3](https://github.com/F3-Nation/f3-nation/commit/a5aeed3525167666f01b51d7c3cbb54b99dd9f95))


### Bug Fixes

* **api:** allow source admins to correct member home regions ([#1612](https://github.com/F3-Nation/f3-nation/issues/1612)) ([986faa5](https://github.com/F3-Nation/f3-nation/commit/986faa54a7490b8dc8412a4f76f3b4d83f52c0a2))
* **api:** invalidate map data for one-off event updates ([#1457](https://github.com/F3-Nation/f3-nation/issues/1457)) ([15c41c9](https://github.com/F3-Nation/f3-nation/commit/15c41c9e14507c5cbd016d72cec8434f94cf090f))
* **api:** limit OAuth client scopes to the ones auth3 serves ([#1475](https://github.com/F3-Nation/f3-nation/issues/1475)) ([580fd27](https://github.com/F3-Nation/f3-nation/commit/580fd276880e859ce1092eae41dc0d8f494eb862))
* **api:** make event deletion atomic with instance cleanup ([#1635](https://github.com/F3-Nation/f3-nation/issues/1635)) ([6d27238](https://github.com/F3-Nation/f3-nation/commit/6d27238f396a65ea730f49b64a012791c8802096))
* **api:** stop returning region emails from the public region list ([#1508](https://github.com/F3-Nation/f3-nation/issues/1508)) ([9184cdf](https://github.com/F3-Nation/f3-nation/commit/9184cdf5430d26fb7c804d23775207752e78c473))
* **auth:** consume email sign-in tokens atomically ([#1463](https://github.com/F3-Nation/f3-nation/issues/1463)) ([2d9695d](https://github.com/F3-Nation/f3-nation/commit/2d9695da355f8613045dae49cf72b73273af3b67))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.3.0
    * @acme/db bumped to 0.11.0
    * @acme/shared bumped to 0.7.0
    * @acme/validators bumped to 0.5.3

## [0.16.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.15.0...pkg-api@0.16.0) (2026-10-29)


### Features

* **api:** trust a list of auth issuers (AUTH_TRUSTED_ISSUERS) ([#1321](https://github.com/F3-Nation/f3-nation/issues/1321)) ([b88c157](https://github.com/F3-Nation/f3-nation/commit/b88c157a6b4d009e735f5e3e4407a898add1e725))
* **region-pages:** migrate region pages into the monorepo ([#1355](https://github.com/F3-Nation/f3-nation/issues/1355)) ([4ecc49c](https://github.com/F3-Nation/f3-nation/commit/4ecc49cc1cf622d1397df4251f57128c4fe8b097))


### Bug Fixes

* **api,auth,shared:** key rate limits on the Cloud Run-appended X-Forwarded-For hop ([#1340](https://github.com/F3-Nation/f3-nation/issues/1340)) ([ab85040](https://github.com/F3-Nation/f3-nation/commit/ab850404f1e78a5422173b53f0e2b35a857cb768))
* **api:** fixed instances not cascading from last of month series ([#1314](https://github.com/F3-Nation/f3-nation/issues/1314)) ([96cf1b4](https://github.com/F3-Nation/f3-nation/commit/96cf1b4d0a803d11309434cfddb81a7e094e5774))
* **api:** require local channel and explicit opt-in for the dev mock session ([#1335](https://github.com/F3-Nation/f3-nation/issues/1335)) ([3342afe](https://github.com/F3-Nation/f3-nation/commit/3342afe12d7dd48bffa548f10c08f57c15d001d1))


### Performance Improvements

* **api:** batch role-on-org checks into one hierarchy query ([#1342](https://github.com/F3-Nation/f3-nation/issues/1342)) ([ccc8e90](https://github.com/F3-Nation/f3-nation/commit/ccc8e9055cc1605728c9e22d27387b555ea51092))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.2.12
    * @acme/db bumped to 0.10.2
    * @acme/env bumped to 0.2.0
    * @acme/mail bumped to 0.1.6
    * @acme/shared bumped to 0.6.0
    * @acme/validators bumped to 0.5.2

## [0.15.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.14.0...pkg-api@0.15.0) (2026-10-23)


### Features

* **api:** expanding region in a box trigger to AO transfers ([#1245](https://github.com/F3-Nation/f3-nation/issues/1245)) ([e09d437](https://github.com/F3-Nation/f3-nation/commit/e09d43752a711a3edef9e4fe75a8da8ed54409d2))


### Bug Fixes

* **api,admin:** list existing API-key roles accurately ([#1260](https://github.com/F3-Nation/f3-nation/issues/1260)) ([2542caa](https://github.com/F3-Nation/f3-nation/commit/2542caa44a7974ca0f5de6447b9011eb966536bd))
* **api,shared:** parse REST Boolean inputs explicitly ([#1252](https://github.com/F3-Nation/f3-nation/issues/1252)) ([5136da6](https://github.com/F3-Nation/f3-nation/commit/5136da69dc08445cea4d55abac5891f59a75c7bf))
* **api:** deduplicate cross-region event lists ([#1263](https://github.com/F3-Nation/f3-nation/issues/1263)) ([9d5cd91](https://github.com/F3-Nation/f3-nation/commit/9d5cd9112ec651449a568ed93bfe18c364fcf1aa))
* **api:** hide retired org hierarchies from anonymous reads ([#1275](https://github.com/F3-Nation/f3-nation/issues/1275)) ([ac11ec7](https://github.com/F3-Nation/f3-nation/commit/ac11ec7815a2267fa07cb1d32e6bf76f3fa17c7e))
* **api:** validate region ID integer domain ([#1236](https://github.com/F3-Nation/f3-nation/issues/1236)) ([21c87c0](https://github.com/F3-Nation/f3-nation/commit/21c87c0451695a84e42523b79e775ec8b3396a69))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.2.11
    * @acme/db bumped to 0.10.1
    * @acme/shared bumped to 0.5.1
    * @acme/validators bumped to 0.5.1

## [0.14.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.13.0...pkg-api@0.14.0) (2026-10-14)


### Features

* **admin:** support territory parents and region ancestry filters ([#1175](https://github.com/F3-Nation/f3-nation/issues/1175)) ([eab0386](https://github.com/F3-Nation/f3-nation/commit/eab038617f1a1804ea622f56543a70e75c1d0d68))
* **api:** filling cascade gaps for ao/series deactivation and reactivation ([#1173](https://github.com/F3-Nation/f3-nation/issues/1173)) ([7eddfd6](https://github.com/F3-Nation/f3-nation/commit/7eddfd60c9d149ba997ca668016be2a444b2e051))
* **db,shared,admin:** add password_manager and password_reader roles ([#1180](https://github.com/F3-Nation/f3-nation/issues/1180)) ([e69f45d](https://github.com/F3-Nation/f3-nation/commit/e69f45d92f88ed1248a86cdce716e05a66389b85))


### Bug Fixes

* **api,map:** public read tier for the map API ([#378](https://github.com/F3-Nation/f3-nation/issues/378)), plus [#876](https://github.com/F3-Nation/f3-nation/issues/876) Phase 3 groundwork ([#1149](https://github.com/F3-Nation/f3-nation/issues/1149)) ([f65d3d9](https://github.com/F3-Nation/f3-nation/commit/f65d3d9120131c4cbff8bcdb019bcc546b8a6464))
* **api:** accept region IDs from REST query strings ([#1233](https://github.com/F3-Nation/f3-nation/issues/1233)) ([216dd99](https://github.com/F3-Nation/f3-nation/commit/216dd99cbb71fb740c6c3620f8e958045fd9fe1f))
* **api:** make API key creation atomic ([#1211](https://github.com/F3-Nation/f3-nation/issues/1211)) ([61326b4](https://github.com/F3-Nation/f3-nation/commit/61326b4d5c05701324b9ac7b7da423a18380b052))
* **api:** roll back user delete on FK conflict and return CONFLICT ([#1073](https://github.com/F3-Nation/f3-nation/issues/1073)) ([#1192](https://github.com/F3-Nation/f3-nation/issues/1192)) ([ba3d0c7](https://github.com/F3-Nation/f3-nation/commit/ba3d0c780b0f4c99bae9bcd8c6a96723525033be))
* **api:** sort user lists by full name ([#1229](https://github.com/F3-Nation/f3-nation/issues/1229)) ([5b16e01](https://github.com/F3-Nation/f3-nation/commit/5b16e01682d8e60f5f2d79ac56e7548e3e7d2664))
* **api:** stabilize event and event tag pagination ([#1240](https://github.com/F3-Nation/f3-nation/issues/1240)) ([dade0cf](https://github.com/F3-Nation/f3-nation/commit/dade0cf28b3161eca07f42c53ddef78ecff32117))
* **api:** stabilize location and request pagination ([#1234](https://github.com/F3-Nation/f3-nation/issues/1234)) ([6995e12](https://github.com/F3-Nation/f3-nation/commit/6995e126a42c25b96e5feafb7eca5053a7aaa126))
* **map,api:** use one-off organizations at shared locations ([#1243](https://github.com/F3-Nation/f3-nation/issues/1243)) ([381106a](https://github.com/F3-Nation/f3-nation/commit/381106a39f8f3f51f92916354fa8e81904cbfc21))
* **map:** open the detail panel for instance-only map pins ([#1216](https://github.com/F3-Nation/f3-nation/issues/1216)) ([af265ea](https://github.com/F3-Nation/f3-nation/commit/af265ea940b6e83982ce8028b2cbeda81e891f0f))


### Performance Improvements

* **api,map:** fix regionsWithLocation, cache the map datasets, gzip the map proxy ([#1197](https://github.com/F3-Nation/f3-nation/issues/1197)) ([1747ec4](https://github.com/F3-Nation/f3-nation/commit/1747ec49fffa898f5ee70714a1f22244f677746a))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.2.10
    * @acme/db bumped to 0.10.0
    * @acme/shared bumped to 0.5.0
    * @acme/validators bumped to 0.5.0

## [0.13.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.12.0...pkg-api@0.13.0) (2026-10-10)


### Features

* **db:** add public-table audit history ([#1060](https://github.com/F3-Nation/f3-nation/issues/1060)) ([10454d8](https://github.com/F3-Nation/f3-nation/commit/10454d8ab47795b984a76b01768642860b7718b6))


### Bug Fixes

* **api,admin:** let home-region editors and admins see and edit user PII ([#1150](https://github.com/F3-Nation/f3-nation/issues/1150)) ([35f5efa](https://github.com/F3-Nation/f3-nation/commit/35f5efa9dab0647a3ce98ae2b783d54f0e6b4d45))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.2.9
    * @acme/db bumped to 0.9.0
    * @acme/logger bumped to 0.3.0
    * @acme/validators bumped to 0.4.6

## [0.12.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.11.0...pkg-api@0.12.0) (2026-10-06)


### Features

* **api,admin,map,slackbot:** tighten pageSize cap to 100, migrate unpaginated consumers ([#912](https://github.com/F3-Nation/f3-nation/issues/912)) ([b616753](https://github.com/F3-Nation/f3-nation/commit/b61675315b75d02164a3c0c891b4abb4424b870b))
* **auth:** resolve [#876](https://github.com/F3-Nation/f3-nation/issues/876) Phase 3's OAuth client-secret-issuance gap ([#1046](https://github.com/F3-Nation/f3-nation/issues/1046)) ([0bf5b66](https://github.com/F3-Nation/f3-nation/commit/0bf5b66daf882e7199643eb9d43ab28c2795087f))
* **db:** connect over a Cloud SQL Unix socket named in DATABASE_URL ([#1118](https://github.com/F3-Nation/f3-nation/issues/1118)) ([d32a88d](https://github.com/F3-Nation/f3-nation/commit/d32a88d79ee19981c9bc901becdaf9cbab292d14))


### Bug Fixes

* **api,admin:** authorize destination orgs and scope user.crupdate profile writes ([#1168](https://github.com/F3-Nation/f3-nation/issues/1168)) ([cd21134](https://github.com/F3-Nation/f3-nation/commit/cd211340924669807c8d06620199ad635429e1c7))
* **api:** scope API-key reads, map-change requests and key management ([#1169](https://github.com/F3-Nation/f3-nation/issues/1169)) ([9a946e8](https://github.com/F3-Nation/f3-nation/commit/9a946e8fb493c5005f76ed94460625eb533614f1))
* **auth,db,api:** let Better Auth start and sign in against the Drizzle schema ([#1143](https://github.com/F3-Nation/f3-nation/issues/1143)) ([2a9026f](https://github.com/F3-Nation/f3-nation/commit/2a9026fe8f9124f68331bb024a160a27f1e26949))
* **observability,api:** report root causes, redact query params, stop reporting 4xx as exceptions ([#1112](https://github.com/F3-Nation/f3-nation/issues/1112)) ([2ddcb83](https://github.com/F3-Nation/f3-nation/commit/2ddcb831dec8e4a808bd1791fdb7d8767b314e3f))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.2.8
    * @acme/db bumped to 0.8.0
    * @acme/env bumped to 0.1.4
    * @acme/mail bumped to 0.1.5
    * @acme/shared bumped to 0.4.1
    * @acme/validators bumped to 0.4.5

## [0.11.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.10.0...pkg-api@0.11.0) (2026-09-23)


### Features

* **admin,api,db,shared:** surface territory in the admin UI and count AOs at any depth ([#1043](https://github.com/F3-Nation/f3-nation/issues/1043)) ([f9932d2](https://github.com/F3-Nation/f3-nation/commit/f9932d26700c733fb69ee02b703aedab63053f4f))
* **api,admin:** sort areas by resolved sector and territory ([#1049](https://github.com/F3-Nation/f3-nation/issues/1049)) ([4e97ef7](https://github.com/F3-Nation/f3-nation/commit/4e97ef788e826c81d8b1975cf2b46b8d493393e8))
* **api:** add territory to the map update-request escalation ladder ([#1055](https://github.com/F3-Nation/f3-nation/issues/1055)) ([d07c7d9](https://github.com/F3-Nation/f3-nation/commit/d07c7d9ca4450e68b8751a6f268577c8f5941e95))
* **shared,db,db-python,admin:** add territory organization type ([#1025](https://github.com/F3-Nation/f3-nation/issues/1025)) ([75996ba](https://github.com/F3-Nation/f3-nation/commit/75996ba4e1020fc499bae19d21a7b9d5cc046f78))


### Bug Fixes

* **auth,api:** pin better-auth packages to exact 1.7.4 ([#1023](https://github.com/F3-Nation/f3-nation/issues/1023)) ([7f2039d](https://github.com/F3-Nation/f3-nation/commit/7f2039d3ac6f5ad780c10b166e581759ad6ade74))
* **map,api,scripts:** escape OTP email HTML and fix change-request email link ([#1037](https://github.com/F3-Nation/f3-nation/issues/1037)) ([cc93d06](https://github.com/F3-Nation/f3-nation/commit/cc93d06abada6052778a1da178a62d2a05eb7989))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.2.7
    * @acme/db bumped to 0.7.0
    * @acme/env bumped to 0.1.3
    * @acme/logger bumped to 0.2.0
    * @acme/mail bumped to 0.1.4
    * @acme/shared bumped to 0.4.0
    * @acme/validators bumped to 0.4.4

## [0.10.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.9.1...pkg-api@0.10.0) (2026-09-16)


### Features

* **homepage:** aos on org chart ([#997](https://github.com/F3-Nation/f3-nation/issues/997)) ([e4b36ca](https://github.com/F3-Nation/f3-nation/commit/e4b36ca629e3c7c5366468e2eae3720ad5ff28ec))


### Bug Fixes

* **api:** ordinal server-side parent-type validation in org.crupdate ([#1002](https://github.com/F3-Nation/f3-nation/issues/1002)) ([d4a6317](https://github.com/F3-Nation/f3-nation/commit/d4a6317b03b49abbbd61f1cfec96060e6ace7324))
* **api:** parallelize profile relation queries ([#1016](https://github.com/F3-Nation/f3-nation/issues/1016)) ([24cbd11](https://github.com/F3-Nation/f3-nation/commit/24cbd11f5fc5403f2c3144a11b36cb50a16dd2e7))
* **slackbot, api:** persisting tags on series and allowing removal ([#979](https://github.com/F3-Nation/f3-nation/issues/979)) ([807630d](https://github.com/F3-Nation/f3-nation/commit/807630d961b09d9934b7deac33aafc927135173c))


### Performance Improvements

* **api:** project region map fields ([#1006](https://github.com/F3-Nation/f3-nation/issues/1006)) ([d52a642](https://github.com/F3-Nation/f3-nation/commit/d52a6425ab644b0ad6b3ce52dde49dad678f63d8))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.2.6
    * @acme/db bumped to 0.6.2
    * @acme/shared bumped to 0.3.1
    * @acme/validators bumped to 0.4.3

## [0.9.1](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.9.0...pkg-api@0.9.1) (2026-09-11)


### Bug Fixes

* **api:** return seriesException on calendar-home-schedule ([#942](https://github.com/F3-Nation/f3-nation/issues/942)) ([364edcd](https://github.com/F3-Nation/f3-nation/commit/364edcd15a62230c6a931cbb7c139b609e910055)), closes [#941](https://github.com/F3-Nation/f3-nation/issues/941)
* **db:** bound how long a query waits behind a saturated connection pool ([#911](https://github.com/F3-Nation/f3-nation/issues/911)) ([d26f4cb](https://github.com/F3-Nation/f3-nation/commit/d26f4cbd2f57fba6ddcf6f5f6d7c66c5ece8abbe))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.2.5
    * @acme/db bumped to 0.6.1
    * @acme/mail bumped to 0.1.3
    * @acme/validators bumped to 0.4.2

## [0.9.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.8.0...pkg-api@0.9.0) (2026-09-10)


### Features

* **api,admin,db,shared:** add OAuth client admin UI ([#957](https://github.com/F3-Nation/f3-nation/issues/957)) ([f09c9c5](https://github.com/F3-Nation/f3-nation/commit/f09c9c5a5d0921833eec876fbcee102999ceed37))


### Bug Fixes

* **api:** replace fixed-depth ancestor-active check with recursive CTE ([#967](https://github.com/F3-Nation/f3-nation/issues/967)) ([cd6e1fe](https://github.com/F3-Nation/f3-nation/commit/cd6e1fe29dd270b19cbe7f463fb58cfac5f3aa58))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.2.4
    * @acme/db bumped to 0.6.0
    * @acme/shared bumped to 0.3.0
    * @acme/validators bumped to 0.4.1

## [0.8.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.7.0...pkg-api@0.8.0) (2026-09-08)


### Features

* **admin:** add event tags and instances management modals ([#493](https://github.com/F3-Nation/f3-nation/issues/493)) ([f80ce91](https://github.com/F3-Nation/f3-nation/commit/f80ce91edc00de91d2f1c8c12a557d883fadfac8))


### Bug Fixes

* **api:** add .output() schemas to event-tag router ([#902](https://github.com/F3-Nation/f3-nation/issues/902)) ([6aa08ca](https://github.com/F3-Nation/f3-nation/commit/6aa08caf611d8731483916561a27a728975b1ec8))
* **api:** stop crupdate resetting isActive/highlight/isPrivate on partial updates ([#900](https://github.com/F3-Nation/f3-nation/issues/900)) ([f89b7f7](https://github.com/F3-Nation/f3-nation/commit/f89b7f7e8c0ccb3341ee98c644d7d98836180a4a))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.2.3
    * @acme/db bumped to 0.5.0
    * @acme/shared bumped to 0.2.0
    * @acme/validators bumped to 0.4.0

## [0.7.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.6.0...pkg-api@0.7.0) (2026-08-18)


### Features

* **auth:** issue an id_token on the authorization_code and refresh_token grants ([#749](https://github.com/F3-Nation/f3-nation/issues/749)) ([0a8a25d](https://github.com/F3-Nation/f3-nation/commit/0a8a25d635d618383d57669eff4415b32b6e3fef))


### Bug Fixes

* **api:** raise per-IP rate limit to 500 ([#850](https://github.com/F3-Nation/f3-nation/issues/850)) ([b8e320a](https://github.com/F3-Nation/f3-nation/commit/b8e320a30a6be2f8f79c912a6ae3cf3dedf86c91))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.2.2
    * @acme/db bumped to 0.4.1
    * @acme/validators bumped to 0.3.1

## [0.6.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.5.0...pkg-api@0.6.0) (2026-08-12)


### Features

* **health:** add /status to homepage and introduce shared package for reporting ([#657](https://github.com/F3-Nation/f3-nation/issues/657)) ([88e7547](https://github.com/F3-Nation/f3-nation/commit/88e754751e25461e25c7361c878c78e3902daad4))
* **map:** add start date column to workouts table ([#807](https://github.com/F3-Nation/f3-nation/issues/807)) ([c49b48d](https://github.com/F3-Nation/f3-nation/commit/c49b48d6131e13454425d3ce0660e02093bba175))


### Bug Fixes

* **api:** require editor on current org when editing a position ([#814](https://github.com/F3-Nation/f3-nation/issues/814)) ([af7719a](https://github.com/F3-Nation/f3-nation/commit/af7719adac2934f20eee01b36bbd3d572f2d26a6))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.2.1
    * @acme/db bumped to 0.4.0
    * @acme/validators bumped to 0.3.0
    * @f3nation/health bumped to 1.1.0

## [0.5.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.4.1...pkg-api@0.5.0) (2026-08-05)


### Features

* **api:** adding routes for slack settings and channels ([#693](https://github.com/F3-Nation/f3-nation/issues/693)) ([d6d43e4](https://github.com/F3-Nation/f3-nation/commit/d6d43e47503cf7d65cfcae4b5c6877d5f1a994a8))
* **api:** allow non-editor api users to query attendance on events ([#801](https://github.com/F3-Nation/f3-nation/issues/801)) ([dc5f8ad](https://github.com/F3-Nation/f3-nation/commit/dc5f8ad2979a6e15af3f02948ddf8e7f8e7597e2))
* **api:** implement structured error handling with ORPCError ([#702](https://github.com/F3-Nation/f3-nation/issues/702)) ([ff9beea](https://github.com/F3-Nation/f3-nation/commit/ff9beea4931152001d21bc7dbf7c835f75d4a123))


### Bug Fixes

* **api:** hasPreblast on calendar-home-schedule checks the wrong column ([#695](https://github.com/F3-Nation/f3-nation/issues/695)) ([68a485c](https://github.com/F3-Nation/f3-nation/commit/68a485c2cdcfc82e2fb2dcab0b9029d99bf44517))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.2.0
    * @acme/db bumped to 0.3.0
    * @acme/validators bumped to 0.2.1

## [0.4.1](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.4.0...pkg-api@0.4.1) (2026-07-26)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.1.5
    * @acme/db bumped to 0.2.0
    * @acme/validators bumped to 0.2.0

## [0.4.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.3.1...pkg-api@0.4.0) (2026-07-23)


### Features

* **slackbot, api:** preblast feature refactor + some extras ([#599](https://github.com/F3-Nation/f3-nation/issues/599)) ([f5766df](https://github.com/F3-Nation/f3-nation/commit/f5766dfc3972759a3641221d8cadaca916a911b4))

## [0.3.1](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.3.0...pkg-api@0.3.1) (2026-07-14)


### Bug Fixes

* **api,me:** require filters and cap results on me.users ([#662](https://github.com/F3-Nation/f3-nation/issues/662)) ([70375fc](https://github.com/F3-Nation/f3-nation/commit/70375fc0b396b9f8f0aefd74b407a4ba9aae3b7f))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.1.4
    * @acme/db bumped to 0.1.3
    * @acme/shared bumped to 0.1.3
    * @acme/validators bumped to 0.1.3

## [0.3.0](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.2.1...pkg-api@0.3.0) (2026-07-08)


### Features

* **api:** adding slack messaging API routes ([#542](https://github.com/F3-Nation/f3-nation/issues/542)) ([951e126](https://github.com/F3-Nation/f3-nation/commit/951e12600a4a49d6c0cc87e30c9648a227f777f1))


### Bug Fixes

* **deps:** pin internal @acme/* refs to workspace:* to prevent release-please version drift ([#587](https://github.com/F3-Nation/f3-nation/issues/587)) ([21ded4b](https://github.com/F3-Nation/f3-nation/commit/21ded4bef25dbdd00b2e66e5d8abda516b7dd0b1))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.1.3
    * @acme/db bumped to 0.1.2
    * @acme/env bumped to 0.1.2
    * @acme/mail bumped to 0.1.2
    * @acme/shared bumped to 0.1.2
    * @acme/storage bumped to 0.2.2
    * @acme/validators bumped to 0.1.2

## [0.2.1](https://github.com/F3-Nation/f3-nation/compare/pkg-api@0.2.0...pkg-api@0.2.1) (2026-07-05)


### Bug Fixes

* **map,admin:** regions in region picker were grayed out ([37cec72](https://github.com/F3-Nation/f3-nation/commit/37cec722b933f6a121283403b3a5eb9fd8900f5e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/auth bumped to 0.1.2
    * @acme/db bumped to 0.1.1
    * @acme/env bumped to 0.1.1
    * @acme/logger bumped to 0.1.1
    * @acme/mail bumped to 0.1.1
    * @acme/shared bumped to 0.1.1
    * @acme/storage bumped to 0.2.1
    * @acme/validators bumped to 0.1.1
