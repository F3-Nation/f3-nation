# Changelog

## [2.17.0](https://github.com/F3-Nation/f3-nation/compare/admin@2.16.0...admin@2.17.0) (2027-01-02)


### Features

* **admin,api:** remove the OAuth Clients screen and its API routes ([#2600](https://github.com/F3-Nation/f3-nation/issues/2600)) ([e5b15c0](https://github.com/F3-Nation/f3-nation/commit/e5b15c0670bd1c05d342ae09b5bafa19a464f1bd))
* **admin:** add Default Location picker to the AO edit form ([#2502](https://github.com/F3-Nation/f3-nation/issues/2502)) ([0dcf263](https://github.com/F3-Nation/f3-nation/commit/0dcf263ac1c2a0c9e170a7fbccccc829cc5300b9))
* **api:** add a feedback endpoint that creates a GitHub issue ([#2607](https://github.com/F3-Nation/f3-nation/issues/2607)) ([82e2391](https://github.com/F3-Nation/f3-nation/commit/82e2391fa03423e001a51e3473cf9755be81f9ed))
* **api:** let a job read automatic achievement rules and save awards in bulk ([#2579](https://github.com/F3-Nation/f3-nation/issues/2579)) ([122f810](https://github.com/F3-Nation/f3-nation/commit/122f810d80d245850e6e8177d3278d7a0b34e0b7))


### Bug Fixes

* **validators:** show Required for an empty event category ([#2570](https://github.com/F3-Nation/f3-nation/issues/2570)) ([d66ab1b](https://github.com/F3-Nation/f3-nation/commit/d66ab1b3de3cfb772eac5aebe91ca54ce77f05af))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.6.0
    * @acme/mail bumped to 0.2.0
    * @acme/shared bumped to 0.12.0
    * @acme/ui bumped to 0.3.8
    * @acme/validators bumped to 0.9.0

## [2.16.0](https://github.com/F3-Nation/f3-nation/compare/admin@2.15.2...admin@2.16.0) (2026-12-29)


### Features

* **db:** add Better Auth's tables and make users its user table ([#2347](https://github.com/F3-Nation/f3-nation/issues/2347)) ([59562a3](https://github.com/F3-Nation/f3-nation/commit/59562a333afc84dd3c7027dad75a724392bf5f03))


### Performance Improvements

* **api,db:** limit Map date lookups to non-weekly series ([#2511](https://github.com/F3-Nation/f3-nation/issues/2511)) ([680261d](https://github.com/F3-Nation/f3-nation/commit/680261d9347a2653bf185f1d7b36995e602a14e1))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.5.0
    * @acme/validators bumped to 0.8.0

## [2.15.2](https://github.com/F3-Nation/f3-nation/compare/admin@2.15.1...admin@2.15.2) (2026-12-28)


### Bug Fixes

* **admin:** keep unsaved position edits across background reloads ([#2057](https://github.com/F3-Nation/f3-nation/issues/2057)) ([1135d08](https://github.com/F3-Nation/f3-nation/commit/1135d08c5dddcf4e21f341c6c935a4b18e26e591))
* **api:** reject an invalid event instance date instead of returning a 500 ([#2413](https://github.com/F3-Nation/f3-nation/issues/2413)) ([a003eaf](https://github.com/F3-Nation/f3-nation/commit/a003eaf2e18ec1d936f70a7bf4efb10210a6ee40))
* **api:** reset a cleared event instance name to the default ([#2220](https://github.com/F3-Nation/f3-nation/issues/2220)) ([60257f4](https://github.com/F3-Nation/f3-nation/commit/60257f40eafbc23157b3a174708c5421639301ab))
* **api:** restrict Co-Q assignments to event leaders and org editors ([#2273](https://github.com/F3-Nation/f3-nation/issues/2273)) ([d65c5e9](https://github.com/F3-Nation/f3-nation/commit/d65c5e96662af06b5f45fe282a5f944f474cf2a2))
* **ui,map:** keep long dropdown names inside their box ([#2398](https://github.com/F3-Nation/f3-nation/issues/2398)) ([92fc1ad](https://github.com/F3-Nation/f3-nation/commit/92fc1adbe3ebeabb2422a9481eecab115fb4bfcc))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.4.0
    * @acme/shared bumped to 0.11.1
    * @acme/ui bumped to 0.3.7
    * @acme/validators bumped to 0.7.4

## [2.15.1](https://github.com/F3-Nation/f3-nation/compare/admin@2.15.0...admin@2.15.1) (2026-12-23)


### Bug Fixes

* **admin,slackbot:** confirm recurring workout end dates ([#2210](https://github.com/F3-Nation/f3-nation/issues/2210)) ([524e536](https://github.com/F3-Nation/f3-nation/commit/524e53647184522baa979434bd1bc855af7952d5))
* **api,db:** preserve Q assignments when series end dates change ([#2213](https://github.com/F3-Nation/f3-nation/issues/2213)) ([46a0aae](https://github.com/F3-Nation/f3-nation/commit/46a0aae48854bcb28794531ae8140b4d57db45ca))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.3.0
    * @acme/ui bumped to 0.3.6
    * @acme/validators bumped to 0.7.3

## [2.15.0](https://github.com/F3-Nation/f3-nation/compare/admin@2.14.1...admin@2.15.0) (2026-12-21)


### Features

* **admin,homepage,api,db:** simplify annual review ([#2219](https://github.com/F3-Nation/f3-nation/issues/2219)) ([3942ac8](https://github.com/F3-Nation/f3-nation/commit/3942ac84b34324577549f8d811922dd415168643))
* **homepage,admin:** open the reviewed item from last-reviewed links ([#2215](https://github.com/F3-Nation/f3-nation/issues/2215)) ([9b8f058](https://github.com/F3-Nation/f3-nation/commit/9b8f058ffe63b33d8e0efe793c0dfecfc197cd9e))


### Bug Fixes

* **admin:** keep unsaved edits in location and event modals on refetch ([#2046](https://github.com/F3-Nation/f3-nation/issues/2046)) ([664463c](https://github.com/F3-Nation/f3-nation/commit/664463cec6e200283b5d624fc4b9a96a44eac306))
* **api:** reject future annual review dates ([#2205](https://github.com/F3-Nation/f3-nation/issues/2205)) ([10320fe](https://github.com/F3-Nation/f3-nation/commit/10320fe94f9280517aee1263a77b24b736430645))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.2.0
    * @acme/shared bumped to 0.11.0
    * @acme/ui bumped to 0.3.5
    * @acme/validators bumped to 0.7.2

## [2.14.1](https://github.com/F3-Nation/f3-nation/compare/admin@2.14.0...admin@2.14.1) (2026-12-17)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.1.0
    * @acme/validators bumped to 0.7.1

## [2.14.0](https://github.com/F3-Nation/f3-nation/compare/admin@2.13.1...admin@2.14.0) (2026-12-12)


### Features

* **admin,api,validators:** edit last_annual_review on locations and events ([#2039](https://github.com/F3-Nation/f3-nation/issues/2039)) ([f538cf0](https://github.com/F3-Nation/f3-nation/commit/f538cf033af3506f75300a5da722ed5bdee86ee6))
* **admin,auth,me:** report server errors to PostHog ([#1880](https://github.com/F3-Nation/f3-nation/issues/1880)) ([54421c8](https://github.com/F3-Nation/f3-nation/commit/54421c82892fd7ad86309d5ac2dc063daa1616f5))
* **admin:** explain why a profile is read-only ([#2048](https://github.com/F3-Nation/f3-nation/issues/2048)) ([5a3009d](https://github.com/F3-Nation/f3-nation/commit/5a3009d3e7e90dc1b474dcc27d13ac2446834b78))
* **admin:** let editors clear position org level ([#2009](https://github.com/F3-Nation/f3-nation/issues/2009)) ([8475998](https://github.com/F3-Nation/f3-nation/commit/84759986bedb152bef35f30e20326dab45a08da5))
* **admin:** show the API's reason in the user modal's not-authorized toast ([#1997](https://github.com/F3-Nation/f3-nation/issues/1997)) ([ecbe8ab](https://github.com/F3-Nation/f3-nation/commit/ecbe8abf94dcc1d745276fdd8cb1da108910d9c9))
* **api,slackbot,db:** store Strava connections through the API ([#2077](https://github.com/F3-Nation/f3-nation/issues/2077)) ([347a36e](https://github.com/F3-Nation/f3-nation/commit/347a36e8a0614ee591d2cb82d908a4030525902a))
* **slackbot:** optionally repost changed calendar images ([#2098](https://github.com/F3-Nation/f3-nation/issues/2098)) ([8c36482](https://github.com/F3-Nation/f3-nation/commit/8c3648275055494c81caaa3e9d6f82891adcea33))


### Bug Fixes

* **admin,ui:** distinguish event instance locations ([#1934](https://github.com/F3-Nation/f3-nation/issues/1934)) ([c67fa02](https://github.com/F3-Nation/f3-nation/commit/c67fa029e166daa2cbdb861cd9fc5f2ab8f2e891))
* **admin:** block saving until an existing org record loads ([#1999](https://github.com/F3-Nation/f3-nation/issues/1999)) ([a97e514](https://github.com/F3-Nation/f3-nation/commit/a97e514a8a678824b6a3ad765ee5c878215fbcd3))
* **admin:** make locked user profile fields copyable ([#2063](https://github.com/F3-Nation/f3-nation/issues/2063)) ([afbaba8](https://github.com/F3-Nation/f3-nation/commit/afbaba898baee5f42c5dc9be324f6136cabffab3))
* **admin:** preserve organization drafts across background reloads ([#1975](https://github.com/F3-Nation/f3-nation/issues/1975)) ([8800098](https://github.com/F3-Nation/f3-nation/commit/88000988c725a901fd45784439567c70665658ef))
* **admin:** preserve workout metadata when editing events ([#2050](https://github.com/F3-Nation/f3-nation/issues/2050)) ([110e32e](https://github.com/F3-Nation/f3-nation/commit/110e32e24555e7ff0260a6571b6bcb5b14f19337))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.0.0
    * @acme/logger bumped to 0.4.0
    * @acme/mail bumped to 0.1.8
    * @acme/shared bumped to 0.10.0
    * @acme/ui bumped to 0.3.4
    * @acme/validators bumped to 0.7.0

## [2.13.1](https://github.com/F3-Nation/f3-nation/compare/admin@2.13.0...admin@2.13.1) (2026-12-01)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.19.1

## [2.13.0](https://github.com/F3-Nation/f3-nation/compare/admin@2.12.0...admin@2.13.0) (2026-11-29)


### Features

* **api,map,admin:** preserve client names in audit history ([#1795](https://github.com/F3-Nation/f3-nation/issues/1795)) ([9e54526](https://github.com/F3-Nation/f3-nation/commit/9e545263bf4dad35c89e168b18d0eb9662877e0e))
* **api,slackbot,db,shared,admin:** accept API calls made on behalf of an F3 user ([#1868](https://github.com/F3-Nation/f3-nation/issues/1868)) ([9091836](https://github.com/F3-Nation/f3-nation/commit/90918367665228f4cc8130f9a8a4f2da35429bd8))
* **auth,admin,me:** add robots.ts that keeps sign-in apps out of search ([#1794](https://github.com/F3-Nation/f3-nation/issues/1794)) ([a76548d](https://github.com/F3-Nation/f3-nation/commit/a76548d8ed3b065d4b2711c813f08e3d980d4e9c))
* **storage,admin,me:** upload public images as the Cloud Run service identity ([#1818](https://github.com/F3-Nation/f3-nation/issues/1818)) ([86c6d6e](https://github.com/F3-Nation/f3-nation/commit/86c6d6e71d81447560535ba3867aabe155c56f8c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.19.0
    * @acme/mail bumped to 0.1.7
    * @acme/shared bumped to 0.9.0
    * @acme/storage bumped to 0.3.0
    * @acme/ui bumped to 0.3.3
    * @acme/validators bumped to 0.6.1

## [2.12.0](https://github.com/F3-Nation/f3-nation/compare/admin@2.11.0...admin@2.12.0) (2026-11-24)


### Features

* **admin,api,shared:** let region editors opt in to the password vault ([#1750](https://github.com/F3-Nation/f3-nation/issues/1750)) ([811efa7](https://github.com/F3-Nation/f3-nation/commit/811efa70c4ef0af27e48f4c185bb05e513b83210))
* **api,admin,shared,validators,db:** several roles per org, password roles in admin ([#1749](https://github.com/F3-Nation/f3-nation/issues/1749)) ([f2b061c](https://github.com/F3-Nation/f3-nation/commit/f2b061cc90a27db8a66448a8fda5c4d1cf29a965))
* **api,shared:** accept originating app claims before client rollout ([#1778](https://github.com/F3-Nation/f3-nation/issues/1778)) ([612b277](https://github.com/F3-Nation/f3-nation/commit/612b277ec1fcda8336803d3b0e5bee139051a5a6))


### Bug Fixes

* **admin:** fix suppressed react-hooks lint violations ([#1454](https://github.com/F3-Nation/f3-nation/issues/1454)) ([a018ec8](https://github.com/F3-Nation/f3-nation/commit/a018ec8b5805e97be10dd918154a72cd0b84e049))
* **admin:** skip the closeModal click restore once the document is gone ([#1730](https://github.com/F3-Nation/f3-nation/issues/1730)) ([27db41a](https://github.com/F3-Nation/f3-nation/commit/27db41a8ca596fb87425f39fcf8961a9b7ad695c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.18.0
    * @acme/shared bumped to 0.8.0
    * @acme/ui bumped to 0.3.2
    * @acme/validators bumped to 0.6.0

## [2.11.0](https://github.com/F3-Nation/f3-nation/compare/admin@2.10.0...admin@2.11.0) (2026-11-17)


### Features

* **admin:** turn on typedRoutes ([#1579](https://github.com/F3-Nation/f3-nation/issues/1579)) ([6826a21](https://github.com/F3-Nation/f3-nation/commit/6826a21ec868a9f6e1837ad400abec44beeabc6e))


### Bug Fixes

* **admin:** show region context in the Events AO filter ([#1578](https://github.com/F3-Nation/f3-nation/issues/1578)) ([864014b](https://github.com/F3-Nation/f3-nation/commit/864014b91d0c1d6066e6cbab290158e80feae92a))
* **admin:** show weekday and time in the Add Event Instance Series dropdown ([#1661](https://github.com/F3-Nation/f3-nation/issues/1661)) ([c6d0738](https://github.com/F3-Nation/f3-nation/commit/c6d07380e96961e1dd860dcba3a6bc6c0cbf9f3f))
* **api:** allow source admins to correct member home regions ([#1612](https://github.com/F3-Nation/f3-nation/issues/1612)) ([986faa5](https://github.com/F3-Nation/f3-nation/commit/986faa54a7490b8dc8412a4f76f3b4d83f52c0a2))
* **api:** limit OAuth client scopes to the ones auth3 serves ([#1475](https://github.com/F3-Nation/f3-nation/issues/1475)) ([580fd27](https://github.com/F3-Nation/f3-nation/commit/580fd276880e859ce1092eae41dc0d8f494eb862))
* **ui,admin:** keep ControlledSelect controlled before form reset ([#1451](https://github.com/F3-Nation/f3-nation/issues/1451)) ([c3ee39a](https://github.com/F3-Nation/f3-nation/commit/c3ee39a1c8b8ece167baf90c8a3b1f4a4e2bbebd))
* **ui:** resolve react-hooks lint violations in packages/ui ([#1378](https://github.com/F3-Nation/f3-nation/issues/1378)) ([c0a1f85](https://github.com/F3-Nation/f3-nation/commit/c0a1f852c43e51368bafffdbac6f43999f6d64e9))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.17.0
    * @acme/shared bumped to 0.7.0
    * @acme/ui bumped to 0.3.1
    * @acme/validators bumped to 0.5.3

## [2.10.0](https://github.com/F3-Nation/f3-nation/compare/admin@2.9.1...admin@2.10.0) (2026-10-29)


### Features

* **admin,auth,me,homepage,observability:** report browser errors to PostHog ([#1313](https://github.com/F3-Nation/f3-nation/issues/1313)) ([502abd8](https://github.com/F3-Nation/f3-nation/commit/502abd8dcab6322eb849bf6879987e45d324fed0))
* **ui,admin,map,me,auth,homepage:** add route error, not-found and loading boundaries ([#1316](https://github.com/F3-Nation/f3-nation/issues/1316)) ([9ecfb43](https://github.com/F3-Nation/f3-nation/commit/9ecfb43efbdbdb403aa3cf94dad261cb686d5996))


### Bug Fixes

* **admin,auth,map,me,api:** add baseline HTTP security headers ([#1339](https://github.com/F3-Nation/f3-nation/issues/1339)) ([2dd1548](https://github.com/F3-Nation/f3-nation/commit/2dd15485bf5c4174d913e5ed2905082a35e0ea39))
* **admin:** keep ID inputs controlled in location, event and position dialogs ([#1369](https://github.com/F3-Nation/f3-nation/issues/1369)) ([e84826f](https://github.com/F3-Nation/f3-nation/commit/e84826fb90a2bf92f3446ea7f25be7e5abe63280)), closes [#1285](https://github.com/F3-Nation/f3-nation/issues/1285)
* **admin:** set event instances date filter to today on the client ([#1368](https://github.com/F3-Nation/f3-nation/issues/1368)) ([1b3815f](https://github.com/F3-Nation/f3-nation/commit/1b3815f83ffaaaf9c1b9a1cc8814610c2a6a708f))
* **api,auth,shared:** key rate limits on the Cloud Run-appended X-Forwarded-For hop ([#1340](https://github.com/F3-Nation/f3-nation/issues/1340)) ([ab85040](https://github.com/F3-Nation/f3-nation/commit/ab850404f1e78a5422173b53f0e2b35a857cb768))
* **map,eslint:** enable React Compiler lint rules and stop marker moves leaking into the query cache ([#1295](https://github.com/F3-Nation/f3-nation/issues/1295)) ([f049283](https://github.com/F3-Nation/f3-nation/commit/f049283bf9d3c83a005475fac8f55a4e75cc4050))
* **me,map:** handle an unavailable API with an outage screen and banner ([#1343](https://github.com/F3-Nation/f3-nation/issues/1343)) ([1f1a1e3](https://github.com/F3-Nation/f3-nation/commit/1f1a1e3324194250a53c11cb64f48ee7603d843f))
* **me:** show a retrying outage screen when the API is down ([#1354](https://github.com/F3-Nation/f3-nation/issues/1354)) ([bf6343b](https://github.com/F3-Nation/f3-nation/commit/bf6343b4af94d8d82db6ba8dccb3f8c0f3fea140))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.16.0
    * @acme/mail bumped to 0.1.6
    * @acme/shared bumped to 0.6.0
    * @acme/ui bumped to 0.3.0
    * @acme/validators bumped to 0.5.2

## [2.9.1](https://github.com/F3-Nation/f3-nation/compare/admin@2.9.0...admin@2.9.1) (2026-10-23)


### Bug Fixes

* **admin:** link time input labels to their inputs ([#1284](https://github.com/F3-Nation/f3-nation/issues/1284)) ([22f78fc](https://github.com/F3-Nation/f3-nation/commit/22f78fc0d7f55b977e1825c98685b437e362aaaa))
* **admin:** retain organization IDs after partial saves ([#1259](https://github.com/F3-Nation/f3-nation/issues/1259)) ([cb94e6f](https://github.com/F3-Nation/f3-nation/commit/cb94e6f74bd172e1a261c114d5588aea2bec5e04))
* **admin:** show an outage screen when the API is unavailable ([#1305](https://github.com/F3-Nation/f3-nation/issues/1305)) ([6acdd77](https://github.com/F3-Nation/f3-nation/commit/6acdd775a10f9e3260001b062f0735533f9425d5))
* **api,admin:** list existing API-key roles accurately ([#1260](https://github.com/F3-Nation/f3-nation/issues/1260)) ([2542caa](https://github.com/F3-Nation/f3-nation/commit/2542caa44a7974ca0f5de6447b9011eb966536bd))
* **api:** deduplicate cross-region event lists ([#1263](https://github.com/F3-Nation/f3-nation/issues/1263)) ([9d5cd91](https://github.com/F3-Nation/f3-nation/commit/9d5cd9112ec651449a568ed93bfe18c364fcf1aa))
* **db-python:** include formatting in workspace checks ([#1300](https://github.com/F3-Nation/f3-nation/issues/1300)) ([2c54ed4](https://github.com/F3-Nation/f3-nation/commit/2c54ed453300e44720aa77e610156350717e8329))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.15.0
    * @acme/shared bumped to 0.5.1
    * @acme/ui bumped to 0.2.3
    * @acme/validators bumped to 0.5.1
    * @f3nation/sso-next bumped to 0.2.2
  * devDependencies
    * @f3nation/sso bumped to 0.5.0

## [2.9.0](https://github.com/F3-Nation/f3-nation/compare/admin@2.8.0...admin@2.9.0) (2026-10-14)


### Features

* **admin:** support territory parents and region ancestry filters ([#1175](https://github.com/F3-Nation/f3-nation/issues/1175)) ([eab0386](https://github.com/F3-Nation/f3-nation/commit/eab038617f1a1804ea622f56543a70e75c1d0d68))
* **db,shared,admin:** add password_manager and password_reader roles ([#1180](https://github.com/F3-Nation/f3-nation/issues/1180)) ([e69f45d](https://github.com/F3-Nation/f3-nation/commit/e69f45d92f88ed1248a86cdce716e05a66389b85))
* **repo,db:** run several checkouts side by side with local:setup --slot ([#1246](https://github.com/F3-Nation/f3-nation/issues/1246)) ([7a1377f](https://github.com/F3-Nation/f3-nation/commit/7a1377f3ba83dd5eccae3b322947994f3379205e))


### Bug Fixes

* **admin:** keep org ID input controlled ([#1186](https://github.com/F3-Nation/f3-nation/issues/1186)) ([29b88ea](https://github.com/F3-Nation/f3-nation/commit/29b88ea0a48e094877f5c886bd907c72f3ad87e7))
* **admin:** keep user dialog ID input controlled ([#1198](https://github.com/F3-Nation/f3-nation/issues/1198)) ([944e519](https://github.com/F3-Nation/f3-nation/commit/944e519353cb07b2a3750905fd3f36904001467d))
* **admin:** let region admins assign roles when creating an API key ([#1141](https://github.com/F3-Nation/f3-nation/issues/1141)) ([1c4b461](https://github.com/F3-Nation/f3-nation/commit/1c4b461d4b8c01a590b540795684e370a335ae91))
* **admin:** restrict API key management to admins ([#1210](https://github.com/F3-Nation/f3-nation/issues/1210)) ([dd646fc](https://github.com/F3-Nation/f3-nation/commit/dd646fc61f6f5e8d79c407004c42189daff99d60))
* **admin:** retain inactive organization parents ([#1241](https://github.com/F3-Nation/f3-nation/issues/1241)) ([262d23b](https://github.com/F3-Nation/f3-nation/commit/262d23b2cc3d5f01dc04e285715352a55b1d1c35))
* **scripts:** inherit series privacy when dropping private-only locations ([#1212](https://github.com/F3-Nation/f3-nation/issues/1212)) ([b105bed](https://github.com/F3-Nation/f3-nation/commit/b105bed35d23a38121bb84a0e0776c7ff34eec86))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.14.0
    * @acme/shared bumped to 0.5.0
    * @acme/ui bumped to 0.2.2
    * @acme/validators bumped to 0.5.0

## [2.8.0](https://github.com/F3-Nation/f3-nation/compare/admin@2.7.0...admin@2.8.0) (2026-10-10)


### Features

* **scripts:** add PII obfuscation script for staging refresh (F3-65) ([#768](https://github.com/F3-Nation/f3-nation/issues/768)) ([870d24a](https://github.com/F3-Nation/f3-nation/commit/870d24a966afd089687eb6967a05f2be16d61226))


### Bug Fixes

* **api,admin:** let home-region editors and admins see and edit user PII ([#1150](https://github.com/F3-Nation/f3-nation/issues/1150)) ([35f5efa](https://github.com/F3-Nation/f3-nation/commit/35f5efa9dab0647a3ce98ae2b783d54f0e6b4d45))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.13.0
    * @acme/logger bumped to 0.3.0
    * @acme/validators bumped to 0.4.6

## [2.7.0](https://github.com/F3-Nation/f3-nation/compare/admin@2.6.1...admin@2.7.0) (2026-10-06)


### Features

* **api,admin,map,slackbot:** tighten pageSize cap to 100, migrate unpaginated consumers ([#912](https://github.com/F3-Nation/f3-nation/issues/912)) ([b616753](https://github.com/F3-Nation/f3-nation/commit/b61675315b75d02164a3c0c891b4abb4424b870b))


### Bug Fixes

* **admin,repo:** load admin .env and remove unused dev-setup command ([#1108](https://github.com/F3-Nation/f3-nation/issues/1108)) ([1a2c394](https://github.com/F3-Nation/f3-nation/commit/1a2c3948d1ba8c6a3399deb0870dfb49ebe69b44))
* **api,admin:** authorize destination orgs and scope user.crupdate profile writes ([#1168](https://github.com/F3-Nation/f3-nation/issues/1168)) ([cd21134](https://github.com/F3-Nation/f3-nation/commit/cd211340924669807c8d06620199ad635429e1c7))
* **api:** scope API-key reads, map-change requests and key management ([#1169](https://github.com/F3-Nation/f3-nation/issues/1169)) ([9a946e8](https://github.com/F3-Nation/f3-nation/commit/9a946e8fb493c5005f76ed94460625eb533614f1))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.12.0
    * @acme/mail bumped to 0.1.5
    * @acme/shared bumped to 0.4.1
    * @acme/ui bumped to 0.2.1
    * @acme/validators bumped to 0.4.5

## [2.6.1](https://github.com/F3-Nation/f3-nation/compare/admin@2.6.0...admin@2.6.1) (2026-09-27)


### Bug Fixes

* **admin:** stop logging user PII to the browser console ([#1047](https://github.com/F3-Nation/f3-nation/issues/1047)) ([d2f90f2](https://github.com/F3-Nation/f3-nation/commit/d2f90f280803dd3ac8e11cbfb431bd8fb4ab6366))

## [2.6.0](https://github.com/F3-Nation/f3-nation/compare/admin@2.5.3...admin@2.6.0) (2026-09-23)


### Features

* **admin,api,db,shared:** surface territory in the admin UI and count AOs at any depth ([#1043](https://github.com/F3-Nation/f3-nation/issues/1043)) ([f9932d2](https://github.com/F3-Nation/f3-nation/commit/f9932d26700c733fb69ee02b703aedab63053f4f))
* **api,admin:** sort areas by resolved sector and territory ([#1049](https://github.com/F3-Nation/f3-nation/issues/1049)) ([4e97ef7](https://github.com/F3-Nation/f3-nation/commit/4e97ef788e826c81d8b1975cf2b46b8d493393e8))
* **shared,db,db-python,admin:** add territory organization type ([#1025](https://github.com/F3-Nation/f3-nation/issues/1025)) ([75996ba](https://github.com/F3-Nation/f3-nation/commit/75996ba4e1020fc499bae19d21a7b9d5cc046f78))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.11.0
    * @acme/logger bumped to 0.2.0
    * @acme/mail bumped to 0.1.4
    * @acme/shared bumped to 0.4.0
    * @acme/ui bumped to 0.2.0
    * @acme/validators bumped to 0.4.4

## [2.5.3](https://github.com/F3-Nation/f3-nation/compare/admin@2.5.2...admin@2.5.3) (2026-09-16)


### Bug Fixes

* **homepage:** preserve org navigation across unknown tiers ([#1019](https://github.com/F3-Nation/f3-nation/issues/1019)) ([b616b6b](https://github.com/F3-Nation/f3-nation/commit/b616b6bc2ca0ba3f1ac97874300b1e7713ab2d64))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.10.0
    * @acme/shared bumped to 0.3.1
    * @acme/ui bumped to 0.1.6
    * @acme/validators bumped to 0.4.3

## [2.5.2](https://github.com/F3-Nation/f3-nation/compare/admin@2.5.1...admin@2.5.2) (2026-09-12)


### Bug Fixes

* **api:** hardening and hono ([#996](https://github.com/F3-Nation/f3-nation/issues/996)) ([cee88ea](https://github.com/F3-Nation/f3-nation/commit/cee88ead78f9075b0a7318ce73476d526d848968))

## [2.5.1](https://github.com/F3-Nation/f3-nation/compare/admin@2.5.0...admin@2.5.1) (2026-09-11)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.9.1
    * @acme/mail bumped to 0.1.3
    * @acme/validators bumped to 0.4.2

## [2.5.0](https://github.com/F3-Nation/f3-nation/compare/admin@2.4.0...admin@2.5.0) (2026-09-10)


### Features

* **api,admin,db,shared:** add OAuth client admin UI ([#957](https://github.com/F3-Nation/f3-nation/issues/957)) ([f09c9c5](https://github.com/F3-Nation/f3-nation/commit/f09c9c5a5d0921833eec876fbcee102999ceed37))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.9.0
    * @acme/shared bumped to 0.3.0
    * @acme/ui bumped to 0.1.5
    * @acme/validators bumped to 0.4.1

## [2.4.0](https://github.com/F3-Nation/f3-nation/compare/admin@2.3.1...admin@2.4.0) (2026-09-08)


### Features

* **admin:** add event tags and instances management modals ([#493](https://github.com/F3-Nation/f3-nation/issues/493)) ([f80ce91](https://github.com/F3-Nation/f3-nation/commit/f80ce91edc00de91d2f1c8c12a557d883fadfac8))
* **auth,db,admin,api:** better auth config for [#876](https://github.com/F3-Nation/f3-nation/issues/876) phase 3 ([#914](https://github.com/F3-Nation/f3-nation/issues/914)) ([4c77b90](https://github.com/F3-Nation/f3-nation/commit/4c77b904dab9a9864d1c9d98f6356e6f211bb086))


### Bug Fixes

* **admin:** make region filters depth-agnostic ([#951](https://github.com/F3-Nation/f3-nation/issues/951)) ([c61e4ca](https://github.com/F3-Nation/f3-nation/commit/c61e4cae21fa27cb43dd256763ce694f063fe9fe))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.8.0
    * @acme/shared bumped to 0.2.0
    * @acme/ui bumped to 0.1.4
    * @acme/validators bumped to 0.4.0

## [2.3.1](https://github.com/F3-Nation/f3-nation/compare/admin@2.3.0...admin@2.3.1) (2026-08-18)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.7.0
    * @acme/validators bumped to 0.3.1
    * @f3nation/sso-next bumped to 0.2.1
  * devDependencies
    * @f3nation/sso bumped to 0.4.0

## [2.3.0](https://github.com/F3-Nation/f3-nation/compare/admin@2.2.0...admin@2.3.0) (2026-08-12)


### Features

* **map:** add start date column to workouts table ([#807](https://github.com/F3-Nation/f3-nation/issues/807)) ([c49b48d](https://github.com/F3-Nation/f3-nation/commit/c49b48d6131e13454425d3ce0660e02093bba175))
* **sso:** new next wrapper for sso, partially completed ([#688](https://github.com/F3-Nation/f3-nation/issues/688)) ([8555b36](https://github.com/F3-Nation/f3-nation/commit/8555b3687808c26713f9b7b524e65296756d4504))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.6.0
    * @acme/validators bumped to 0.3.0
    * @f3nation/sso-next bumped to 0.2.0
  * devDependencies
    * @f3nation/sso bumped to 0.3.0

## [2.2.0](https://github.com/F3-Nation/f3-nation/compare/admin@2.1.3...admin@2.2.0) (2026-08-05)


### Features

* **admin,map:** enhance invalidateQueries to match nested router paths by segment name ([#701](https://github.com/F3-Nation/f3-nation/issues/701)) ([b5600ed](https://github.com/F3-Nation/f3-nation/commit/b5600edd2228a11dcf80988c46d9be935731606c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.5.0
    * @acme/validators bumped to 0.2.1

## [2.1.3](https://github.com/F3-Nation/f3-nation/compare/admin@2.1.2...admin@2.1.3) (2026-07-26)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.4.1
    * @acme/validators bumped to 0.2.0

## [2.1.2](https://github.com/F3-Nation/f3-nation/compare/admin@2.1.1...admin@2.1.2) (2026-07-23)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.4.0

## [2.1.1](https://github.com/F3-Nation/f3-nation/compare/admin@2.1.0...admin@2.1.1) (2026-07-14)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.3.1
    * @acme/shared bumped to 0.1.3
    * @acme/sso bumped to 0.2.1
    * @acme/tailwind-config bumped to 0.1.3
    * @acme/ui bumped to 0.1.3
    * @acme/validators bumped to 0.1.3

## [2.1.0](https://github.com/F3-Nation/f3-nation/compare/admin@2.0.5...admin@2.1.0) (2026-07-08)


### Features

* **sso,me,admin:** consolidating auth code ([#579](https://github.com/F3-Nation/f3-nation/issues/579)) ([bfae7a9](https://github.com/F3-Nation/f3-nation/commit/bfae7a9ed5e9ea06516edb996dd625252659d1b1))


### Bug Fixes

* **deps:** pin internal @acme/* refs to workspace:* to prevent release-please version drift ([#587](https://github.com/F3-Nation/f3-nation/issues/587)) ([21ded4b](https://github.com/F3-Nation/f3-nation/commit/21ded4bef25dbdd00b2e66e5d8abda516b7dd0b1))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.3.0
    * @acme/mail bumped to 0.1.2
    * @acme/shared bumped to 0.1.2
    * @acme/sso bumped to 0.2.0
    * @acme/storage bumped to 0.2.2
    * @acme/tailwind-config bumped to 0.1.2
    * @acme/ui bumped to 0.1.2
    * @acme/validators bumped to 0.1.2

## [2.0.5](https://github.com/F3-Nation/f3-nation/compare/admin@2.0.4...admin@2.0.5) (2026-07-05)


### Bug Fixes

* **map,admin:** regions in region picker were grayed out ([37cec72](https://github.com/F3-Nation/f3-nation/commit/37cec722b933f6a121283403b3a5eb9fd8900f5e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.2.1
    * @acme/logger bumped to 0.1.1
    * @acme/mail bumped to 0.1.1
    * @acme/shared bumped to 0.1.1
    * @acme/sso bumped to 0.1.1
    * @acme/storage bumped to 0.2.1
    * @acme/tailwind-config bumped to 0.1.1
    * @acme/ui bumped to 0.1.1
    * @acme/validators bumped to 0.1.1

## [2.0.4](https://github.com/F3-Nation/f3-nation/compare/admin@2.0.3...admin@2.0.4) (2026-07-03)


### Bug Fixes

* **repo:** trace libvips into standalone output instead of reinstalling sharp ([#560](https://github.com/F3-Nation/f3-nation/issues/560)) ([fe1dca6](https://github.com/F3-Nation/f3-nation/commit/fe1dca66dbf5f00758b4fef04522ec946d38115d))

## [2.0.3](https://github.com/F3-Nation/f3-nation/compare/admin@2.0.2...admin@2.0.3) (2026-07-03)


### Bug Fixes

* **repo:** repoint Turbopack hashed sharp symlink after runner reinstall ([#558](https://github.com/F3-Nation/f3-nation/issues/558)) ([c8bec3a](https://github.com/F3-Nation/f3-nation/commit/c8bec3a9067d4620b4f64b25391cce0406e0e4a9))

## [2.0.2](https://github.com/F3-Nation/f3-nation/compare/admin@2.0.1...admin@2.0.2) (2026-07-03)


### Bug Fixes

* **repo:** purge pnpm-store sharp shadow so runner reinstall loads libvips ([#556](https://github.com/F3-Nation/f3-nation/issues/556)) ([1f6874c](https://github.com/F3-Nation/f3-nation/commit/1f6874c2ad54f3ba464416b28dffbf0a54e79eac))

## [2.0.1](https://github.com/F3-Nation/f3-nation/compare/admin@2.0.0...admin@2.0.1) (2026-07-02)


### Bug Fixes

* **repo:** reinstall sharp in runner stage to fix ERR_DLOPEN_FAILED ([#550](https://github.com/F3-Nation/f3-nation/issues/550)) ([faf1f68](https://github.com/F3-Nation/f3-nation/commit/faf1f68c4b3930a6db67f8cd09cd57c21a446bbc))

## [2.0.0](https://github.com/F3-Nation/f3-nation/compare/admin@1.4.1...admin@2.0.0) (2026-07-02)


### ⚠ BREAKING CHANGES

* **slackbot:** slackbot monorepo integration ([#425](https://github.com/F3-Nation/f3-nation/issues/425))

### Features

* **slackbot:** slackbot monorepo integration ([#425](https://github.com/F3-Nation/f3-nation/issues/425)) ([6f8f8ad](https://github.com/F3-Nation/f3-nation/commit/6f8f8ad0bb0bf308016d7303346124f0410e8295))

## [1.4.1](https://github.com/F3-Nation/f3-nation/compare/admin@1.4.0...admin@1.4.1) (2026-07-01)


### Bug Fixes

* **repo:** bump node to 24.18.0 to fix GCS upload premature-close regression ([#543](https://github.com/F3-Nation/f3-nation/issues/543)) ([e96348a](https://github.com/F3-Nation/f3-nation/commit/e96348ad6252fb7e9220819d02d5a7114422e5ba))

## [1.4.0](https://github.com/F3-Nation/f3-nation/compare/admin@1.3.1...admin@1.4.0) (2026-07-01)


### Features

* **admin:** add Short Location Description field to Region editor ([#470](https://github.com/F3-Nation/f3-nation/issues/470)) ([a90514d](https://github.com/F3-Nation/f3-nation/commit/a90514d02d270885905e3dede5d46869fb442c3b)), closes [#84](https://github.com/F3-Nation/f3-nation/issues/84)
* **storage:** consolidate GCS uploads into @acme/storage package ([#469](https://github.com/F3-Nation/f3-nation/issues/469)) ([92a712f](https://github.com/F3-Nation/f3-nation/commit/92a712f897ba1a787e81f2bfc6a5878541bddd3c))

## [1.3.1](https://github.com/F3-Nation/f3-nation/compare/admin@1.3.0...admin@1.3.1) (2026-06-18)


### Bug Fixes

* **repo:** updated to code were blocking deployment ([3b0e947](https://github.com/F3-Nation/f3-nation/commit/3b0e947cb9d3a2de2566058d8921ce058499acc7))

## [1.3.0](https://github.com/F3-Nation/f3-nation/compare/admin@1.2.2...admin@1.3.0) (2026-06-17)


### Features

* **db:** add phone field to orgs table ([#414](https://github.com/F3-Nation/f3-nation/issues/414)) ([28890b6](https://github.com/F3-Nation/f3-nation/commit/28890b6d306589d34b8570b75108b5b21bbe13b8))
* **repo:** triggering release ([b5e1415](https://github.com/F3-Nation/f3-nation/commit/b5e1415682df6abc3cdfa8653bc3658954fa7d0c))

## [1.2.2](https://github.com/F3-Nation/f3-nation/compare/admin@1.2.1...admin@1.2.2) (2026-06-11)


### Bug Fixes

* **me:** verify JWT signature at handler layer and fix refresh-rotation race ([#400](https://github.com/F3-Nation/f3-nation/issues/400)) ([853eed5](https://github.com/F3-Nation/f3-nation/commit/853eed58d3d1596a3f03b613b517436af871822f))

## [1.2.1](https://github.com/F3-Nation/f3-nation/compare/admin@1.2.0...admin@1.2.1) (2026-06-03)


### Bug Fixes

* **admin:** admin portal minor issues ([#386](https://github.com/F3-Nation/f3-nation/issues/386)) ([ef28ce5](https://github.com/F3-Nation/f3-nation/commit/ef28ce50441138c8ba443a82d9b1a00a84e51005))

## [1.2.0](https://github.com/F3-Nation/f3-nation/compare/admin@1.1.1...admin@1.2.0) (2026-05-31)


### Features

* **storage,db,auth,admin:** fixed turbo install, enhanced storage and local seed data ([#334](https://github.com/F3-Nation/f3-nation/issues/334)) ([249039b](https://github.com/F3-Nation/f3-nation/commit/249039b241142bb2a956b23c4f647db561810bba))

## [1.1.1](https://github.com/F3-Nation/f3-nation/compare/admin@1.1.0...admin@1.1.1) (2026-05-29)


### Bug Fixes

* **admin,api,auth,map,me:** updated turbo to v2 in docker files ([a033988](https://github.com/F3-Nation/f3-nation/commit/a0339888231ecb5a923feb37574b004da223c022))
* **admin,api:** add pagination to user search and postition assignment ([#332](https://github.com/F3-Nation/f3-nation/issues/332)) ([97fb544](https://github.com/F3-Nation/f3-nation/commit/97fb54437aff05b80bfaecd3518abcb14d92fbc6))

## [1.1.0](https://github.com/F3-Nation/f3-nation/compare/admin@1.0.3...admin@1.1.0) (2026-05-29)


### Features

* **api:** adding "region in a box" support ([#288](https://github.com/F3-Nation/f3-nation/issues/288)) ([1758acf](https://github.com/F3-Nation/f3-nation/commit/1758acfc46ed6bb411984410ebc305a22b27ead2))
* **me,storage:** move storage interaction to shared package, add emulator to storage ([74fa3d5](https://github.com/F3-Nation/f3-nation/commit/74fa3d5321c4b5e8c6c95fdf645d464ba244d353))
