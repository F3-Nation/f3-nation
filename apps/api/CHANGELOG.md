# Changelog

## [7.6.0](https://github.com/F3-Nation/f3-nation/compare/api@7.5.0...api@7.6.0) (2027-01-02)


### Features

* **admin,api:** remove the OAuth Clients screen and its API routes ([#2600](https://github.com/F3-Nation/f3-nation/issues/2600)) ([e5b15c0](https://github.com/F3-Nation/f3-nation/commit/e5b15c0670bd1c05d342ae09b5bafa19a464f1bd))
* **api,db,slackbot:** save missing-backblast dismissals through the API ([#2618](https://github.com/F3-Nation/f3-nation/issues/2618)) ([ca3bbc3](https://github.com/F3-Nation/f3-nation/commit/ca3bbc336260a038f958a0d72d75723e01c93655))
* **api,db:** merge accounts through the API ([#2477](https://github.com/F3-Nation/f3-nation/issues/2477)) ([7e58b36](https://github.com/F3-Nation/f3-nation/commit/7e58b360076e68396bcc02114e79a86a23475651))
* **api,mail,validators:** email people a confirmation of their feedback ([#2652](https://github.com/F3-Nation/f3-nation/issues/2652)) ([544fb8c](https://github.com/F3-Nation/f3-nation/commit/544fb8c1038561229801a6cf114547f3f57995f1))
* **api,slackbot:** create F3 users through the API ([#2613](https://github.com/F3-Nation/f3-nation/issues/2613)) ([36c3dfb](https://github.com/F3-Nation/f3-nation/commit/36c3dfbcb930c56cf18c6c6a1c63e673d1140358))
* **api,slackbot:** save region details and admins through the API in one step ([#2611](https://github.com/F3-Nation/f3-nation/issues/2611)) ([66eda9d](https://github.com/F3-Nation/f3-nation/commit/66eda9d41acb34bc167caf985ff74007584f4ca6))
* **api:** add a feedback endpoint that creates a GitHub issue ([#2607](https://github.com/F3-Nation/f3-nation/issues/2607)) ([82e2391](https://github.com/F3-Nation/f3-nation/commit/82e2391fa03423e001a51e3473cf9755be81f9ed))
* **api:** create the feedback endpoint's GitHub key secrets ([#2653](https://github.com/F3-Nation/f3-nation/issues/2653)) ([0b71615](https://github.com/F3-Nation/f3-nation/commit/0b71615245dfbc23191d937ecb6a01e06ae4e50b))
* **api:** let a job read automatic achievement rules and save awards in bulk ([#2579](https://github.com/F3-Nation/f3-nation/issues/2579)) ([122f810](https://github.com/F3-Nation/f3-nation/commit/122f810d80d245850e6e8177d3278d7a0b34e0b7))
* **slackbot,api:** base the Gloom Misery Index on the actual temperature ([#2539](https://github.com/F3-Nation/f3-nation/issues/2539)) ([1b644d9](https://github.com/F3-Nation/f3-nation/commit/1b644d939d4d487b78a3493696619bf2c46ac108))


### Bug Fixes

* **map:** let a workout move to a different ao despite a short stored address ([#2558](https://github.com/F3-Nation/f3-nation/issues/2558)) ([80b82fc](https://github.com/F3-Nation/f3-nation/commit/80b82fcb020386e22a5913066f4f81a6696a2f5f))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.6.0
    * @acme/db bumped to 0.19.0
    * @acme/shared bumped to 0.12.0

## [7.5.0](https://github.com/F3-Nation/f3-nation/compare/api@7.4.0...api@7.5.0) (2026-12-29)


### Features

* **api,slackbot:** award achievements by hand through the API ([#2289](https://github.com/F3-Nation/f3-nation/issues/2289)) ([15cee00](https://github.com/F3-Nation/f3-nation/commit/15cee00ad84eca0971471c3aa77bd7a27313cd7a))


### Bug Fixes

* **api,slackbot:** reject an unknown or unavailable event tag on an event instance ([#2488](https://github.com/F3-Nation/f3-nation/issues/2488)) ([6982317](https://github.com/F3-Nation/f3-nation/commit/6982317e0853e5bfe77f097e1d4c5c94cbde3fbf))
* **validators,map:** let a workout be edited when its stored address is too short ([#2473](https://github.com/F3-Nation/f3-nation/issues/2473)) ([7ddbea3](https://github.com/F3-Nation/f3-nation/commit/7ddbea352dc991d912a8caf54acd895b0e88bd56))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.5.0
    * @acme/db bumped to 0.18.0

## [7.4.0](https://github.com/F3-Nation/f3-nation/compare/api@7.3.0...api@7.4.0) (2026-12-28)


### Features

* **api,db:** tables and API endpoints for contact preferences and sent reminders ([#2405](https://github.com/F3-Nation/f3-nation/issues/2405)) ([56e686a](https://github.com/F3-Nation/f3-nation/commit/56e686a62ee582cc760263931c575b557d8e57c1))
* **api,slackbot:** backfill home regions through the API ([#2407](https://github.com/F3-Nation/f3-nation/issues/2407)) ([df8d090](https://github.com/F3-Nation/f3-nation/commit/df8d090928baae50d20ea06fc46a23c288c975b9))
* **api,slackbot:** reassign PAXminer events through the API ([#2272](https://github.com/F3-Nation/f3-nation/issues/2272)) ([b3b2a18](https://github.com/F3-Nation/f3-nation/commit/b3b2a18dc6c42fa2015756988d4dd7241714320e))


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
    * @acme/api bumped to 1.4.0
    * @acme/db bumped to 0.17.0
    * @acme/shared bumped to 0.11.1

## [7.3.0](https://github.com/F3-Nation/f3-nation/compare/api@7.2.0...api@7.3.0) (2026-12-23)


### Features

* **api,infra,ci:** manage the API's GCP projects with OpenTofu ([#2280](https://github.com/F3-Nation/f3-nation/issues/2280)) ([31f7d10](https://github.com/F3-Nation/f3-nation/commit/31f7d101a3c295b9b6f564e8fd995ae849954b82))
* **api:** add me.breakdown, a man's own year in review ([#2282](https://github.com/F3-Nation/f3-nation/issues/2282)) ([c275e3e](https://github.com/F3-Nation/f3-nation/commit/c275e3e9d14363eaaf2ed5a798d968fddc8b571c))
* **homepage,api:** restore an AO from a Table link that names only the AO ([#2143](https://github.com/F3-Nation/f3-nation/issues/2143)) ([538735c](https://github.com/F3-Nation/f3-nation/commit/538735c9b92034a0fca23e2aaf5c62446994f4da))


### Bug Fixes

* **admin,slackbot:** confirm recurring workout end dates ([#2210](https://github.com/F3-Nation/f3-nation/issues/2210)) ([524e536](https://github.com/F3-Nation/f3-nation/commit/524e53647184522baa979434bd1bc855af7952d5))
* **api,db:** preserve Q assignments when series end dates change ([#2213](https://github.com/F3-Nation/f3-nation/issues/2213)) ([46a0aae](https://github.com/F3-Nation/f3-nation/commit/46a0aae48854bcb28794531ae8140b4d57db45ca))
* **slackbot,api:** preserve concurrent event edits on backblast saves ([#2274](https://github.com/F3-Nation/f3-nation/issues/2274)) ([4169614](https://github.com/F3-Nation/f3-nation/commit/41696142598dc9f5d65f756bb2bd615079414292))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.3.0
    * @acme/db bumped to 0.16.1

## [7.2.0](https://github.com/F3-Nation/f3-nation/compare/api@7.1.0...api@7.2.0) (2026-12-21)


### Features

* **admin,homepage,api,db:** simplify annual review ([#2219](https://github.com/F3-Nation/f3-nation/issues/2219)) ([3942ac8](https://github.com/F3-Nation/f3-nation/commit/3942ac84b34324577549f8d811922dd415168643))
* **homepage,api,db:** show annual review progress and maintenance activity ([#2228](https://github.com/F3-Nation/f3-nation/issues/2228)) ([8000fed](https://github.com/F3-Nation/f3-nation/commit/8000fedf39bec60fa8b3f09032dc5a22ad02e089))


### Bug Fixes

* **api:** reject future annual review dates ([#2205](https://github.com/F3-Nation/f3-nation/issues/2205)) ([10320fe](https://github.com/F3-Nation/f3-nation/commit/10320fe94f9280517aee1263a77b24b736430645))
* **repo:** upgrade Node.js to 26.15.1 across development and container builds ([#2234](https://github.com/F3-Nation/f3-nation/issues/2234)) ([61160fe](https://github.com/F3-Nation/f3-nation/commit/61160fe7e696e7a43cdbfca3a524f3c490088655))
* **slackbot:** retire superseded preblasts and check live attendance ([#2211](https://github.com/F3-Nation/f3-nation/issues/2211)) ([8112dfd](https://github.com/F3-Nation/f3-nation/commit/8112dfd08625b88a47bad982b877c6e82f5e4be2))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.2.0
    * @acme/db bumped to 0.16.0
    * @acme/shared bumped to 0.11.0

## [7.1.0](https://github.com/F3-Nation/f3-nation/compare/api@7.0.0...api@7.1.0) (2026-12-17)


### Features

* **api:** add optional Slack IDs to user.byId ([#2162](https://github.com/F3-Nation/f3-nation/issues/2162)) ([e7ef86a](https://github.com/F3-Nation/f3-nation/commit/e7ef86a808215cad45b84cb0512835d884537966))
* **api:** make the map region count public ([#2177](https://github.com/F3-Nation/f3-nation/issues/2177)) ([c059f69](https://github.com/F3-Nation/f3-nation/commit/c059f698b2f6e3fec942458df65c055f5a93094a))
* **homepage,api:** filter the /org Table by position and role, with AOs per region ([#2054](https://github.com/F3-Nation/f3-nation/issues/2054)) ([3272e04](https://github.com/F3-Nation/f3-nation/commit/3272e04c1b26eb7b6daf4763d52f1d221d20d28d))


### Bug Fixes

* **slackbot:** fit preblast dropdown labels within Slack limits ([#2104](https://github.com/F3-Nation/f3-nation/issues/2104)) ([01e3f6a](https://github.com/F3-Nation/f3-nation/commit/01e3f6a5677954fba46b32284d8d3ada3ec63375))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.1.0
    * @acme/db bumped to 0.15.0

## [7.0.0](https://github.com/F3-Nation/f3-nation/compare/api@6.15.1...api@7.0.0) (2026-12-12)


### ⚠ BREAKING CHANGES

* **api:** `attendanceTypeIds` is rejected on POST /v1/attendance, POST /v1/attendance/actual and PATCH /v1/attendance/{attendanceId}/types; send `attendanceType` (`pax`, `q` or `co_q`). The attendance read no longer returns `attendanceTypes`; read `attendanceType`.

### Features

* **admin,api,validators:** edit last_annual_review on locations and events ([#2039](https://github.com/F3-Nation/f3-nation/issues/2039)) ([f538cf0](https://github.com/F3-Nation/f3-nation/commit/f538cf033af3506f75300a5da722ed5bdee86ee6))
* **api,shared:** list rows due for annual review at /v1/last-reviewed ([#2062](https://github.com/F3-Nation/f3-nation/issues/2062)) ([b2b3984](https://github.com/F3-Nation/f3-nation/commit/b2b39840e18fb0627d631a39b4a0557721ff0a9a))
* **api,slackbot,db:** manage achievement definitions through the API ([#2038](https://github.com/F3-Nation/f3-nation/issues/2038)) ([35a1952](https://github.com/F3-Nation/f3-nation/commit/35a1952b7f4b844030a1be27583b973e6fa4c73d))
* **api,slackbot,db:** store Strava connections through the API ([#2077](https://github.com/F3-Nation/f3-nation/issues/2077)) ([347a36e](https://github.com/F3-Nation/f3-nation/commit/347a36e8a0614ee591d2cb82d908a4030525902a))
* **api,slackbot:** save a backblast and capture its weather through the API ([#2091](https://github.com/F3-Nation/f3-nation/issues/2091)) ([ce3e4bc](https://github.com/F3-Nation/f3-nation/commit/ce3e4bc092500a97a5d03671cba702a992243ca6))
* **api,slackbot:** save Slack profile edits through the API as the member ([#1873](https://github.com/F3-Nation/f3-nation/issues/1873)) ([0755664](https://github.com/F3-Nation/f3-nation/commit/07556647a93e468b2277ae34aae0d4c2c05215be))
* **api:** remove numeric attendance type ids from the attendance endpoints ([#2013](https://github.com/F3-Nation/f3-nation/issues/2013)) ([75fa2ab](https://github.com/F3-Nation/f3-nation/commit/75fa2ab00d96134b71bf86cd556a0cd302b55437))
* **db:** add last_annual_review to locations and events ([#2026](https://github.com/F3-Nation/f3-nation/issues/2026)) ([fbe8ed7](https://github.com/F3-Nation/f3-nation/commit/fbe8ed76fdeded441f8cc15c2c5ecfc19cf542b4))
* **map:** dark panel redesign — details in the left panel, one Filters button, day labels by zoom ([#1721](https://github.com/F3-Nation/f3-nation/issues/1721)) ([4a71066](https://github.com/F3-Nation/f3-nation/commit/4a710665211445dc2cf63085eabfcdce6cff6e5b))


### Bug Fixes

* **api,db:** reset the characterization suite's own test database ([#1977](https://github.com/F3-Nation/f3-nation/issues/1977)) ([b83801b](https://github.com/F3-Nation/f3-nation/commit/b83801b5ed25ecfa50b5ead3ef23763f38125919))
* **api:** document public reads as optional-auth in the API docs ([#1938](https://github.com/F3-Nation/f3-nation/issues/1938)) ([11a677c](https://github.com/F3-Nation/f3-nation/commit/11a677c2a49e92626682d1d67861921f3cf45dd7))
* **api:** serve the calendar home schedule without a credential ([#2052](https://github.com/F3-Nation/f3-nation/issues/2052)) ([73ff2d1](https://github.com/F3-Nation/f3-nation/commit/73ff2d176cf1f4cc0ea9eacde0bf21b259965246))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.0.0
    * @acme/db bumped to 0.14.0
    * @acme/logger bumped to 0.4.0
    * @acme/shared bumped to 0.10.0

## [6.15.1](https://github.com/F3-Nation/f3-nation/compare/api@6.15.0...api@6.15.1) (2026-12-01)


### Bug Fixes

* **map,api:** show a date's own note on the map ([#1751](https://github.com/F3-Nation/f3-nation/issues/1751)) ([669188a](https://github.com/F3-Nation/f3-nation/commit/669188a97600f187767f07119cf14a2d4eaf383c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.19.1

## [6.15.0](https://github.com/F3-Nation/f3-nation/compare/api@6.14.0...api@6.15.0) (2026-11-29)


### Features

* **api,slackbot,db,shared,admin:** accept API calls made on behalf of an F3 user ([#1868](https://github.com/F3-Nation/f3-nation/issues/1868)) ([9091836](https://github.com/F3-Nation/f3-nation/commit/90918367665228f4cc8130f9a8a4f2da35429bd8))
* **storage,admin,me:** upload public images as the Cloud Run service identity ([#1818](https://github.com/F3-Nation/f3-nation/issues/1818)) ([86c6d6e](https://github.com/F3-Nation/f3-nation/commit/86c6d6e71d81447560535ba3867aabe155c56f8c))


### Bug Fixes

* **api:** recover silent database connections ([#1804](https://github.com/F3-Nation/f3-nation/issues/1804)) ([a8bf075](https://github.com/F3-Nation/f3-nation/commit/a8bf075928fd61f26cae0193dece85e0372618ec))
* **api:** serve the event-instance list without a credential ([#1815](https://github.com/F3-Nation/f3-nation/issues/1815)) ([954f4a5](https://github.com/F3-Nation/f3-nation/commit/954f4a51b6072f3f802c3028cd0689b811c4009a))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.19.0
    * @acme/db bumped to 0.13.0
    * @acme/shared bumped to 0.9.0

## [6.14.0](https://github.com/F3-Nation/f3-nation/compare/api@6.13.1...api@6.14.0) (2026-11-24)


### Features

* **api,admin,shared,validators,db:** several roles per org, password roles in admin ([#1749](https://github.com/F3-Nation/f3-nation/issues/1749)) ([f2b061c](https://github.com/F3-Nation/f3-nation/commit/f2b061cc90a27db8a66448a8fda5c4d1cf29a965))
* **api,shared:** accept originating app claims before client rollout ([#1778](https://github.com/F3-Nation/f3-nation/issues/1778)) ([612b277](https://github.com/F3-Nation/f3-nation/commit/612b277ec1fcda8336803d3b0e5bee139051a5a6))
* **api,shared:** add ADR 0002 permission checks and use them for Slack messages ([#1682](https://github.com/F3-Nation/f3-nation/issues/1682)) ([ac9bfbc](https://github.com/F3-Nation/f3-nation/commit/ac9bfbcd24a56cc085ed0b986a3fc82021d939c2))
* **api:** resolve Slack members to F3 user IDs ([#1758](https://github.com/F3-Nation/f3-nation/issues/1758)) ([963b8a0](https://github.com/F3-Nation/f3-nation/commit/963b8a0d84724839c7f72a6b8e58e4f7474a916d))
* **homepage:** add Table view to /org directory ([#1705](https://github.com/F3-Nation/f3-nation/issues/1705)) ([845716a](https://github.com/F3-Nation/f3-nation/commit/845716a9e286bc5506ddea542ee280fc31cc9968))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.18.0
    * @acme/shared bumped to 0.8.0
  * devDependencies
    * @acme/db bumped to 0.12.0

## [6.13.1](https://github.com/F3-Nation/f3-nation/compare/api@6.13.0...api@6.13.1) (2026-11-17)


### Bug Fixes

* **api:** allow source admins to correct member home regions ([#1612](https://github.com/F3-Nation/f3-nation/issues/1612)) ([986faa5](https://github.com/F3-Nation/f3-nation/commit/986faa54a7490b8dc8412a4f76f3b4d83f52c0a2))
* **api:** limit OAuth client scopes to the ones auth3 serves ([#1475](https://github.com/F3-Nation/f3-nation/issues/1475)) ([580fd27](https://github.com/F3-Nation/f3-nation/commit/580fd276880e859ce1092eae41dc0d8f494eb862))
* **api:** stop returning region emails from the public region list ([#1508](https://github.com/F3-Nation/f3-nation/issues/1508)) ([9184cdf](https://github.com/F3-Nation/f3-nation/commit/9184cdf5430d26fb7c804d23775207752e78c473))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.17.0
    * @acme/shared bumped to 0.7.0
  * devDependencies
    * @acme/db bumped to 0.11.0

## [6.13.0](https://github.com/F3-Nation/f3-nation/compare/api@6.12.1...api@6.13.0) (2026-10-29)


### Features

* **api:** trust a list of auth issuers (AUTH_TRUSTED_ISSUERS) ([#1321](https://github.com/F3-Nation/f3-nation/issues/1321)) ([b88c157](https://github.com/F3-Nation/f3-nation/commit/b88c157a6b4d009e735f5e3e4407a898add1e725))
* **region-pages:** migrate region pages into the monorepo ([#1355](https://github.com/F3-Nation/f3-nation/issues/1355)) ([4ecc49c](https://github.com/F3-Nation/f3-nation/commit/4ecc49cc1cf622d1397df4251f57128c4fe8b097))


### Bug Fixes

* **admin,auth,map,me,api:** add baseline HTTP security headers ([#1339](https://github.com/F3-Nation/f3-nation/issues/1339)) ([2dd1548](https://github.com/F3-Nation/f3-nation/commit/2dd15485bf5c4174d913e5ed2905082a35e0ea39))
* **api,auth,shared:** key rate limits on the Cloud Run-appended X-Forwarded-For hop ([#1340](https://github.com/F3-Nation/f3-nation/issues/1340)) ([ab85040](https://github.com/F3-Nation/f3-nation/commit/ab850404f1e78a5422173b53f0e2b35a857cb768))
* **api:** default every API response to Cache-Control: private, no-store ([#1404](https://github.com/F3-Nation/f3-nation/issues/1404)) ([9159129](https://github.com/F3-Nation/f3-nation/commit/91591290595527fd5a7631c3a6ecdad73dd47ea9))
* **api:** require local channel and explicit opt-in for the dev mock session ([#1335](https://github.com/F3-Nation/f3-nation/issues/1335)) ([3342afe](https://github.com/F3-Nation/f3-nation/commit/3342afe12d7dd48bffa548f10c08f57c15d001d1))
* **api:** stop echoing the request origin with credentials in CORS ([#1336](https://github.com/F3-Nation/f3-nation/issues/1336)) ([2e21214](https://github.com/F3-Nation/f3-nation/commit/2e21214c91f5ec7a157d4d1b0e1e1538a55079a1))
* **map,eslint:** enable React Compiler lint rules and stop marker moves leaking into the query cache ([#1295](https://github.com/F3-Nation/f3-nation/issues/1295)) ([f049283](https://github.com/F3-Nation/f3-nation/commit/f049283bf9d3c83a005475fac8f55a4e75cc4050))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.16.0
    * @acme/shared bumped to 0.6.0
  * devDependencies
    * @acme/db bumped to 0.10.2

## [6.12.1](https://github.com/F3-Nation/f3-nation/compare/api@6.12.0...api@6.12.1) (2026-10-23)


### Bug Fixes

* **api,admin:** list existing API-key roles accurately ([#1260](https://github.com/F3-Nation/f3-nation/issues/1260)) ([2542caa](https://github.com/F3-Nation/f3-nation/commit/2542caa44a7974ca0f5de6447b9011eb966536bd))
* **api,shared:** parse REST Boolean inputs explicitly ([#1252](https://github.com/F3-Nation/f3-nation/issues/1252)) ([5136da6](https://github.com/F3-Nation/f3-nation/commit/5136da69dc08445cea4d55abac5891f59a75c7bf))
* **api:** hide retired org hierarchies from anonymous reads ([#1275](https://github.com/F3-Nation/f3-nation/issues/1275)) ([ac11ec7](https://github.com/F3-Nation/f3-nation/commit/ac11ec7815a2267fa07cb1d32e6bf76f3fa17c7e))
* **api:** validate region ID integer domain ([#1236](https://github.com/F3-Nation/f3-nation/issues/1236)) ([21c87c0](https://github.com/F3-Nation/f3-nation/commit/21c87c0451695a84e42523b79e775ec8b3396a69))
* **auth,map:** stop trusting client-supplied roles on JWT update ([#1341](https://github.com/F3-Nation/f3-nation/issues/1341)) ([f27c924](https://github.com/F3-Nation/f3-nation/commit/f27c9241d062ed417cd8701198cdc0583c7c4558))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.15.0
    * @acme/shared bumped to 0.5.1
  * devDependencies
    * @acme/db bumped to 0.10.1
    * @f3nation/sso bumped to 0.5.0

## [6.12.0](https://github.com/F3-Nation/f3-nation/compare/api@6.11.0...api@6.12.0) (2026-10-14)


### Features

* **api:** filling cascade gaps for ao/series deactivation and reactivation ([#1173](https://github.com/F3-Nation/f3-nation/issues/1173)) ([7eddfd6](https://github.com/F3-Nation/f3-nation/commit/7eddfd60c9d149ba997ca668016be2a444b2e051))
* **db,shared,admin:** add password_manager and password_reader roles ([#1180](https://github.com/F3-Nation/f3-nation/issues/1180)) ([e69f45d](https://github.com/F3-Nation/f3-nation/commit/e69f45d92f88ed1248a86cdce716e05a66389b85))


### Bug Fixes

* **api,map:** public read tier for the map API ([#378](https://github.com/F3-Nation/f3-nation/issues/378)), plus [#876](https://github.com/F3-Nation/f3-nation/issues/876) Phase 3 groundwork ([#1149](https://github.com/F3-Nation/f3-nation/issues/1149)) ([f65d3d9](https://github.com/F3-Nation/f3-nation/commit/f65d3d9120131c4cbff8bcdb019bcc546b8a6464))
* **api:** accept region IDs from REST query strings ([#1233](https://github.com/F3-Nation/f3-nation/issues/1233)) ([216dd99](https://github.com/F3-Nation/f3-nation/commit/216dd99cbb71fb740c6c3620f8e958045fd9fe1f))
* **map,api:** use one-off organizations at shared locations ([#1243](https://github.com/F3-Nation/f3-nation/issues/1243)) ([381106a](https://github.com/F3-Nation/f3-nation/commit/381106a39f8f3f51f92916354fa8e81904cbfc21))
* **map:** open the detail panel for instance-only map pins ([#1216](https://github.com/F3-Nation/f3-nation/issues/1216)) ([af265ea](https://github.com/F3-Nation/f3-nation/commit/af265ea940b6e83982ce8028b2cbeda81e891f0f))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.14.0
    * @acme/shared bumped to 0.5.0
  * devDependencies
    * @acme/db bumped to 0.10.0

## [6.11.0](https://github.com/F3-Nation/f3-nation/compare/api@6.10.0...api@6.11.0) (2026-10-10)


### Features

* **db:** add public-table audit history ([#1060](https://github.com/F3-Nation/f3-nation/issues/1060)) ([10454d8](https://github.com/F3-Nation/f3-nation/commit/10454d8ab47795b984a76b01768642860b7718b6))


### Bug Fixes

* **api,admin:** let home-region editors and admins see and edit user PII ([#1150](https://github.com/F3-Nation/f3-nation/issues/1150)) ([35f5efa](https://github.com/F3-Nation/f3-nation/commit/35f5efa9dab0647a3ce98ae2b783d54f0e6b4d45))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.13.0
    * @acme/logger bumped to 0.3.0
  * devDependencies
    * @acme/db bumped to 0.9.0

## [6.10.0](https://github.com/F3-Nation/f3-nation/compare/api@6.9.0...api@6.10.0) (2026-10-06)


### Features

* **api,admin,map,slackbot:** tighten pageSize cap to 100, migrate unpaginated consumers ([#912](https://github.com/F3-Nation/f3-nation/issues/912)) ([b616753](https://github.com/F3-Nation/f3-nation/commit/b61675315b75d02164a3c0c891b4abb4424b870b))


### Bug Fixes

* **api:** scope API-key reads, map-change requests and key management ([#1169](https://github.com/F3-Nation/f3-nation/issues/1169)) ([9a946e8](https://github.com/F3-Nation/f3-nation/commit/9a946e8fb493c5005f76ed94460625eb533614f1))
* **db:** clarify local and test database env usage ([#1148](https://github.com/F3-Nation/f3-nation/issues/1148)) ([b11dfe7](https://github.com/F3-Nation/f3-nation/commit/b11dfe79c1a28a90432fd343e3956c6c596425ad))
* **observability,api:** report root causes, redact query params, stop reporting 4xx as exceptions ([#1112](https://github.com/F3-Nation/f3-nation/issues/1112)) ([2ddcb83](https://github.com/F3-Nation/f3-nation/commit/2ddcb831dec8e4a808bd1791fdb7d8767b314e3f))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.12.0
    * @acme/shared bumped to 0.4.1
  * devDependencies
    * @acme/db bumped to 0.8.0

## [6.9.0](https://github.com/F3-Nation/f3-nation/compare/api@6.8.0...api@6.9.0) (2026-09-27)


### Features

* **api,map,ci,repo:** serve the API image from the Hono bundle ([#1082](https://github.com/F3-Nation/f3-nation/issues/1082)) ([a485dec](https://github.com/F3-Nation/f3-nation/commit/a485dec238bf7e1dd5edfd28b887a25857351304))

## [6.8.0](https://github.com/F3-Nation/f3-nation/compare/api@6.7.0...api@6.8.0) (2026-09-23)


### Features

* **api,admin:** sort areas by resolved sector and territory ([#1049](https://github.com/F3-Nation/f3-nation/issues/1049)) ([4e97ef7](https://github.com/F3-Nation/f3-nation/commit/4e97ef788e826c81d8b1975cf2b46b8d493393e8))
* **map,api:** route error tracking through OpenTelemetry with PostHog adapter ([#767](https://github.com/F3-Nation/f3-nation/issues/767)) ([b0da6ee](https://github.com/F3-Nation/f3-nation/commit/b0da6eed52fdb5ee6d12de4c9af7f4f111ad63d4))
* **shared,db,db-python,admin:** add territory organization type ([#1025](https://github.com/F3-Nation/f3-nation/issues/1025)) ([75996ba](https://github.com/F3-Nation/f3-nation/commit/75996ba4e1020fc499bae19d21a7b9d5cc046f78))


### Bug Fixes

* **map,api,scripts:** escape OTP email HTML and fix change-request email link ([#1037](https://github.com/F3-Nation/f3-nation/issues/1037)) ([cc93d06](https://github.com/F3-Nation/f3-nation/commit/cc93d06abada6052778a1da178a62d2a05eb7989))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.11.0
    * @acme/logger bumped to 0.2.0
    * @acme/shared bumped to 0.4.0
  * devDependencies
    * @acme/auth bumped to 0.2.7
    * @acme/db bumped to 0.7.0

## [6.7.0](https://github.com/F3-Nation/f3-nation/compare/api@6.6.2...api@6.7.0) (2026-09-16)


### Features

* **homepage:** aos on org chart ([#997](https://github.com/F3-Nation/f3-nation/issues/997)) ([e4b36ca](https://github.com/F3-Nation/f3-nation/commit/e4b36ca629e3c7c5366468e2eae3720ad5ff28ec))


### Bug Fixes

* **api:** ordinal server-side parent-type validation in org.crupdate ([#1002](https://github.com/F3-Nation/f3-nation/issues/1002)) ([d4a6317](https://github.com/F3-Nation/f3-nation/commit/d4a6317b03b49abbbd61f1cfec96060e6ace7324))
* **slackbot, api:** persisting tags on series and allowing removal ([#979](https://github.com/F3-Nation/f3-nation/issues/979)) ([807630d](https://github.com/F3-Nation/f3-nation/commit/807630d961b09d9934b7deac33aafc927135173c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.10.0
    * @acme/shared bumped to 0.3.1
  * devDependencies
    * @acme/auth bumped to 0.2.6
    * @acme/db bumped to 0.6.2

## [6.6.2](https://github.com/F3-Nation/f3-nation/compare/api@6.6.1...api@6.6.2) (2026-09-12)


### Bug Fixes

* **api:** hardening and hono ([#996](https://github.com/F3-Nation/f3-nation/issues/996)) ([cee88ea](https://github.com/F3-Nation/f3-nation/commit/cee88ead78f9075b0a7318ce73476d526d848968))

## [6.6.1](https://github.com/F3-Nation/f3-nation/compare/api@6.6.0...api@6.6.1) (2026-09-11)


### Bug Fixes

* **db,ci:** tune Postgres client pool/timeouts and fix stale auth staging_url ([#901](https://github.com/F3-Nation/f3-nation/issues/901)) ([59ead05](https://github.com/F3-Nation/f3-nation/commit/59ead059226ecffaa3b928b67aa64753170fb613))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.9.1
  * devDependencies
    * @acme/auth bumped to 0.2.5
    * @acme/db bumped to 0.6.1

## [6.6.0](https://github.com/F3-Nation/f3-nation/compare/api@6.5.0...api@6.6.0) (2026-09-10)


### Features

* **api,admin,db,shared:** add OAuth client admin UI ([#957](https://github.com/F3-Nation/f3-nation/issues/957)) ([f09c9c5](https://github.com/F3-Nation/f3-nation/commit/f09c9c5a5d0921833eec876fbcee102999ceed37))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.9.0
    * @acme/shared bumped to 0.3.0
  * devDependencies
    * @acme/auth bumped to 0.2.4
    * @acme/db bumped to 0.6.0

## [6.5.0](https://github.com/F3-Nation/f3-nation/compare/api@6.4.0...api@6.5.0) (2026-09-08)


### Features

* **admin:** add event tags and instances management modals ([#493](https://github.com/F3-Nation/f3-nation/issues/493)) ([f80ce91](https://github.com/F3-Nation/f3-nation/commit/f80ce91edc00de91d2f1c8c12a557d883fadfac8))
* **api,ci:** add Hono server entry hosting the existing oRPC handlers ([#890](https://github.com/F3-Nation/f3-nation/issues/890)) ([636aaaa](https://github.com/F3-Nation/f3-nation/commit/636aaaa5ce05f9b7def89719d1cb26202c9a5517))


### Bug Fixes

* **api:** add .output() schemas to event-tag router ([#902](https://github.com/F3-Nation/f3-nation/issues/902)) ([6aa08ca](https://github.com/F3-Nation/f3-nation/commit/6aa08caf611d8731483916561a27a728975b1ec8))
* **api:** stop crupdate resetting isActive/highlight/isPrivate on partial updates ([#900](https://github.com/F3-Nation/f3-nation/issues/900)) ([f89b7f7](https://github.com/F3-Nation/f3-nation/commit/f89b7f7e8c0ccb3341ee98c644d7d98836180a4a))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.8.0
    * @acme/shared bumped to 0.2.0
  * devDependencies
    * @acme/auth bumped to 0.2.3
    * @acme/db bumped to 0.5.0

## [6.4.0](https://github.com/F3-Nation/f3-nation/compare/api@6.3.0...api@6.4.0) (2026-08-18)


### Features

* **auth:** issue an id_token on the authorization_code and refresh_token grants ([#749](https://github.com/F3-Nation/f3-nation/issues/749)) ([0a8a25d](https://github.com/F3-Nation/f3-nation/commit/0a8a25d635d618383d57669eff4415b32b6e3fef))


### Bug Fixes

* **api:** raise per-IP rate limit to 500 ([#850](https://github.com/F3-Nation/f3-nation/issues/850)) ([b8e320a](https://github.com/F3-Nation/f3-nation/commit/b8e320a30a6be2f8f79c912a6ae3cf3dedf86c91))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.7.0
  * devDependencies
    * @acme/auth bumped to 0.2.2
    * @acme/db bumped to 0.4.1

## [6.3.0](https://github.com/F3-Nation/f3-nation/compare/api@6.2.0...api@6.3.0) (2026-08-12)


### Features

* **health:** add /status to homepage and introduce shared package for reporting ([#657](https://github.com/F3-Nation/f3-nation/issues/657)) ([88e7547](https://github.com/F3-Nation/f3-nation/commit/88e754751e25461e25c7361c878c78e3902daad4))
* **map:** add start date column to workouts table ([#807](https://github.com/F3-Nation/f3-nation/issues/807)) ([c49b48d](https://github.com/F3-Nation/f3-nation/commit/c49b48d6131e13454425d3ce0660e02093bba175))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.6.0
  * devDependencies
    * @acme/db bumped to 0.4.0

## [6.2.0](https://github.com/F3-Nation/f3-nation/compare/api@6.1.3...api@6.2.0) (2026-08-05)


### Features

* **api:** adding routes for slack settings and channels ([#693](https://github.com/F3-Nation/f3-nation/issues/693)) ([d6d43e4](https://github.com/F3-Nation/f3-nation/commit/d6d43e47503cf7d65cfcae4b5c6877d5f1a994a8))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.5.0
  * devDependencies
    * @acme/db bumped to 0.3.0

## [6.1.3](https://github.com/F3-Nation/f3-nation/compare/api@6.1.2...api@6.1.3) (2026-07-26)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.4.1
  * devDependencies
    * @acme/db bumped to 0.2.0

## [6.1.2](https://github.com/F3-Nation/f3-nation/compare/api@6.1.1...api@6.1.2) (2026-07-23)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.4.0

## [6.1.1](https://github.com/F3-Nation/f3-nation/compare/api@6.1.0...api@6.1.1) (2026-07-14)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.3.1
    * @acme/shared bumped to 0.1.3

## [6.1.0](https://github.com/F3-Nation/f3-nation/compare/api@6.0.5...api@6.1.0) (2026-07-08)


### Features

* **api:** adding slack messaging API routes ([#542](https://github.com/F3-Nation/f3-nation/issues/542)) ([951e126](https://github.com/F3-Nation/f3-nation/commit/951e12600a4a49d6c0cc87e30c9648a227f777f1))


### Bug Fixes

* **deps:** pin internal @acme/* refs to workspace:* to prevent release-please version drift ([#587](https://github.com/F3-Nation/f3-nation/issues/587)) ([21ded4b](https://github.com/F3-Nation/f3-nation/commit/21ded4bef25dbdd00b2e66e5d8abda516b7dd0b1))
* **map:** mask session replay text and media ([#593](https://github.com/F3-Nation/f3-nation/issues/593)) ([a705d76](https://github.com/F3-Nation/f3-nation/commit/a705d767d4091566f8ed8224f968bc997694205e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.3.0
    * @acme/auth bumped to 0.1.3
    * @acme/db bumped to 0.1.2
    * @acme/shared bumped to 0.1.2
    * @acme/ui bumped to 0.1.2
    * @acme/validators bumped to 0.1.2

## [6.0.5](https://github.com/F3-Nation/f3-nation/compare/api@6.0.4...api@6.0.5) (2026-07-05)


### Bug Fixes

* **map,admin:** regions in region picker were grayed out ([37cec72](https://github.com/F3-Nation/f3-nation/commit/37cec722b933f6a121283403b3a5eb9fd8900f5e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.2.1
    * @acme/auth bumped to 0.1.2
    * @acme/db bumped to 0.1.1
    * @acme/logger bumped to 0.1.1
    * @acme/shared bumped to 0.1.1
    * @acme/ui bumped to 0.1.1
    * @acme/validators bumped to 0.1.1

## [6.0.4](https://github.com/F3-Nation/f3-nation/compare/api@6.0.3...api@6.0.4) (2026-07-03)


### Bug Fixes

* **repo:** trace libvips into standalone output instead of reinstalling sharp ([#560](https://github.com/F3-Nation/f3-nation/issues/560)) ([fe1dca6](https://github.com/F3-Nation/f3-nation/commit/fe1dca66dbf5f00758b4fef04522ec946d38115d))

## [6.0.3](https://github.com/F3-Nation/f3-nation/compare/api@6.0.2...api@6.0.3) (2026-07-03)


### Bug Fixes

* **repo:** repoint Turbopack hashed sharp symlink after runner reinstall ([#558](https://github.com/F3-Nation/f3-nation/issues/558)) ([c8bec3a](https://github.com/F3-Nation/f3-nation/commit/c8bec3a9067d4620b4f64b25391cce0406e0e4a9))

## [6.0.2](https://github.com/F3-Nation/f3-nation/compare/api@6.0.1...api@6.0.2) (2026-07-03)


### Bug Fixes

* **repo:** purge pnpm-store sharp shadow so runner reinstall loads libvips ([#556](https://github.com/F3-Nation/f3-nation/issues/556)) ([1f6874c](https://github.com/F3-Nation/f3-nation/commit/1f6874c2ad54f3ba464416b28dffbf0a54e79eac))

## [6.0.1](https://github.com/F3-Nation/f3-nation/compare/api@6.0.0...api@6.0.1) (2026-07-02)


### Bug Fixes

* **repo:** reinstall sharp in runner stage to fix ERR_DLOPEN_FAILED ([#550](https://github.com/F3-Nation/f3-nation/issues/550)) ([faf1f68](https://github.com/F3-Nation/f3-nation/commit/faf1f68c4b3930a6db67f8cd09cd57c21a446bbc))

## [6.0.0](https://github.com/F3-Nation/f3-nation/compare/api@5.2.1...api@6.0.0) (2026-07-02)


### ⚠ BREAKING CHANGES

* **slackbot:** slackbot monorepo integration ([#425](https://github.com/F3-Nation/f3-nation/issues/425))

### Features

* **slackbot:** slackbot monorepo integration ([#425](https://github.com/F3-Nation/f3-nation/issues/425)) ([6f8f8ad](https://github.com/F3-Nation/f3-nation/commit/6f8f8ad0bb0bf308016d7303346124f0410e8295))

## [5.2.1](https://github.com/F3-Nation/f3-nation/compare/api@5.2.0...api@5.2.1) (2026-07-01)


### Bug Fixes

* **repo:** bump node to 24.18.0 to fix GCS upload premature-close regression ([#543](https://github.com/F3-Nation/f3-nation/issues/543)) ([e96348a](https://github.com/F3-Nation/f3-nation/commit/e96348ad6252fb7e9220819d02d5a7114422e5ba))

## [5.2.0](https://github.com/F3-Nation/f3-nation/compare/api@5.1.1...api@5.2.0) (2026-07-01)


### Features

* **storage:** consolidate GCS uploads into @acme/storage package ([#469](https://github.com/F3-Nation/f3-nation/issues/469)) ([92a712f](https://github.com/F3-Nation/f3-nation/commit/92a712f897ba1a787e81f2bfc6a5878541bddd3c))

## [5.1.1](https://github.com/F3-Nation/f3-nation/compare/api@5.1.0...api@5.1.1) (2026-06-18)


### Bug Fixes

* **repo:** updated to code were blocking deployment ([3b0e947](https://github.com/F3-Nation/f3-nation/commit/3b0e947cb9d3a2de2566058d8921ce058499acc7))

## [5.1.0](https://github.com/F3-Nation/f3-nation/compare/api@5.0.0...api@5.1.0) (2026-06-17)


### Features

* **repo:** triggering release ([b5e1415](https://github.com/F3-Nation/f3-nation/commit/b5e1415682df6abc3cdfa8653bc3658954fa7d0c))

## [5.0.0](https://github.com/F3-Nation/f3-nation/compare/api@4.3.2...api@5.0.0) (2026-06-11)


### ⚠ BREAKING CHANGES

* **ci:** add GitHub Actions workflows for API and MAP deployment ([#396](https://github.com/F3-Nation/f3-nation/issues/396))

### Features

* **api:** adding "region in a box" support ([#288](https://github.com/F3-Nation/f3-nation/issues/288)) ([1758acf](https://github.com/F3-Nation/f3-nation/commit/1758acfc46ed6bb411984410ebc305a22b27ead2))
* **ci:** add GitHub Actions workflows for API and MAP deployment ([#396](https://github.com/F3-Nation/f3-nation/issues/396)) ([87babd4](https://github.com/F3-Nation/f3-nation/commit/87babd47949661b6f140dcd924980d7f153faec9))
* **me:** initial release of F3 Me ([a76aa31](https://github.com/F3-Nation/f3-nation/commit/a76aa315e944f61b6b5a6d5bb35ce141a3e90469))
* upgrade TypeScript to 6.0.2 and ESLint to 10.2.0 ([#233](https://github.com/F3-Nation/f3-nation/issues/233)) ([0eae1e7](https://github.com/F3-Nation/f3-nation/commit/0eae1e7cfdfdc80fc1dc359c24de46c53e989554))


### Bug Fixes

* **admin,api,auth,map,me:** updated turbo to v2 in docker files ([a033988](https://github.com/F3-Nation/f3-nation/commit/a0339888231ecb5a923feb37574b004da223c022))
* **api:** add NEXT_PUBLIC_AUTH_URL to local dev env template ([7991a48](https://github.com/F3-Nation/f3-nation/commit/7991a48e0c330581e692502b80ea8893666cd7e2))
* **deps:** resolve 18 high-severity CVEs in prod dependencies ([#383](https://github.com/F3-Nation/f3-nation/issues/383)) ([31f0d50](https://github.com/F3-Nation/f3-nation/commit/31f0d50ac4aaa348c2223b9d3892398c527284e2))
* **me,api:** removed pii from api ([#279](https://github.com/F3-Nation/f3-nation/issues/279)) ([f491290](https://github.com/F3-Nation/f3-nation/commit/f49129095147a248d64134b3007f607c559ba7d5))
* **repo:** address PR [#282](https://github.com/F3-Nation/f3-nation/issues/282) review comments ([4d4fdab](https://github.com/F3-Nation/f3-nation/commit/4d4fdabee80cf895f53c6e2ebed0b562e1636b2d))
* **repo:** enforce NODE_ENV=test and serialize packages/api test files ([015c8b2](https://github.com/F3-Nation/f3-nation/commit/015c8b253733f350193c29df0f70e9faa3e6599d))
* **shared:** update node version ([d048840](https://github.com/F3-Nation/f3-nation/commit/d048840651f7d83d06f20e472089bfcfb5b9fbb7))

## Changelog
