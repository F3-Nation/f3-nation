# Changelog

## [7.14.4](https://github.com/F3-Nation/f3-nation/compare/map@7.14.3...map@7.14.4) (2027-01-02)


### Bug Fixes

* **map:** keep schedule-changes notice inside side panel ([#2524](https://github.com/F3-Nation/f3-nation/issues/2524)) ([bbd27fc](https://github.com/F3-Nation/f3-nation/commit/bbd27fc51255d9e27d04ebe434cfded206f9b208))
* **map:** let a workout move to a different ao despite a short stored address ([#2558](https://github.com/F3-Nation/f3-nation/issues/2558)) ([80b82fc](https://github.com/F3-Nation/f3-nation/commit/80b82fcb020386e22a5913066f4f81a6696a2f5f))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.6.0
    * @acme/auth bumped to 0.3.9
    * @acme/shared bumped to 0.12.0
    * @acme/ui bumped to 0.3.8
    * @acme/validators bumped to 0.9.0

## [7.14.3](https://github.com/F3-Nation/f3-nation/compare/map@7.14.2...map@7.14.3) (2026-12-29)


### Bug Fixes

* **validators,map:** let a workout be edited when its stored address is too short ([#2473](https://github.com/F3-Nation/f3-nation/issues/2473)) ([7ddbea3](https://github.com/F3-Nation/f3-nation/commit/7ddbea352dc991d912a8caf54acd895b0e88bd56))


### Performance Improvements

* **api,db:** limit Map date lookups to non-weekly series ([#2511](https://github.com/F3-Nation/f3-nation/issues/2511)) ([680261d](https://github.com/F3-Nation/f3-nation/commit/680261d9347a2653bf185f1d7b36995e602a14e1))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.5.0
    * @acme/auth bumped to 0.3.8
    * @acme/validators bumped to 0.8.0

## [7.14.2](https://github.com/F3-Nation/f3-nation/compare/map@7.14.1...map@7.14.2) (2026-12-28)


### Bug Fixes

* **api:** restrict Co-Q assignments to event leaders and org editors ([#2273](https://github.com/F3-Nation/f3-nation/issues/2273)) ([d65c5e9](https://github.com/F3-Nation/f3-nation/commit/d65c5e96662af06b5f45fe282a5f944f474cf2a2))
* **map,api:** require a subject and description on the Help form ([#2397](https://github.com/F3-Nation/f3-nation/issues/2397)) ([3045434](https://github.com/F3-Nation/f3-nation/commit/30454346cf99f305183916e41b2eef5bcfc2c17f))
* **map,api:** show the next date for non-weekly workouts ([#2416](https://github.com/F3-Nation/f3-nation/issues/2416)) ([923847e](https://github.com/F3-Nation/f3-nation/commit/923847e730b98448a72cec839f446e9cdf517569))
* **map,observability,region-pages:** route browser PostHog events through the F3 domain ([#2244](https://github.com/F3-Nation/f3-nation/issues/2244)) ([4730cf6](https://github.com/F3-Nation/f3-nation/commit/4730cf61db871f05726121771004182e1c1cd240))
* **map,shared:** ignore a damaged saved map position ([#2324](https://github.com/F3-Nation/f3-nation/issues/2324)) ([1519b2c](https://github.com/F3-Nation/f3-nation/commit/1519b2cb3fa4f0b9cd08a637d9ace87ae7a4c0d3))
* **map:** connect the Help form's labels to their fields ([#2389](https://github.com/F3-Nation/f3-nation/issues/2389)) ([52dba49](https://github.com/F3-Nation/f3-nation/commit/52dba4927a84ae907443a77d8abaa81a08064ca5))
* **map:** reload once when a code chunk fails to load ([#2402](https://github.com/F3-Nation/f3-nation/issues/2402)) ([6076e89](https://github.com/F3-Nation/f3-nation/commit/6076e891450e4392c2850050983715a2b163767d))
* **map:** remove nested links from help video cards ([#2393](https://github.com/F3-Nation/f3-nation/issues/2393)) ([adef9f5](https://github.com/F3-Nation/f3-nation/commit/adef9f5d758bea4542dcc2e9fc90f46257372334))
* **map:** report a failing query once until it succeeds again ([#2015](https://github.com/F3-Nation/f3-nation/issues/2015)) ([2797c2c](https://github.com/F3-Nation/f3-nation/commit/2797c2c737e9cf6ef31ca1115ecaa8d0b4b9f5d8))
* **map:** report failed place lookups to PostHog ([#2349](https://github.com/F3-Nation/f3-nation/issues/2349)) ([945f18c](https://github.com/F3-Nation/f3-nation/commit/945f18c3c04cfc42ee6c46657bada524c0ac527c))
* **map:** skip the closeModal click restore once the document is gone ([#2330](https://github.com/F3-Nation/f3-nation/issues/2330)) ([dc456ce](https://github.com/F3-Nation/f3-nation/commit/dc456ce2a8f5fb63447ff001441f822c99e6d433))
* **map:** stop the endless requests when upcoming changes fail to load ([#2457](https://github.com/F3-Nation/f3-nation/issues/2457)) ([2d3de68](https://github.com/F3-Nation/f3-nation/commit/2d3de6807d4d09bebb95fcf37784eee58e81fc07))
* **map:** stop waiting for place lookups after 10 seconds ([#2325](https://github.com/F3-Nation/f3-nation/issues/2325)) ([6110894](https://github.com/F3-Nation/f3-nation/commit/61108940f3a543a0d32bcf6cc72630e5423ae5a7))
* **ui,map:** keep long dropdown names inside their box ([#2398](https://github.com/F3-Nation/f3-nation/issues/2398)) ([92fc1ad](https://github.com/F3-Nation/f3-nation/commit/92fc1adbe3ebeabb2422a9481eecab115fb4bfcc))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.4.0
    * @acme/auth bumped to 0.3.7
    * @acme/shared bumped to 0.11.1
    * @acme/ui bumped to 0.3.7
    * @acme/validators bumped to 0.7.4

## [7.14.1](https://github.com/F3-Nation/f3-nation/compare/map@7.14.0...map@7.14.1) (2026-12-23)


### Bug Fixes

* **map:** keep map links in sync and nearby pins tappable ([#2233](https://github.com/F3-Nation/f3-nation/issues/2233)) ([7d9cfac](https://github.com/F3-Nation/f3-nation/commit/7d9cfaccaa6aaa6bb2794d92f8d7693b201983b3))
* **map:** stop the desktop search spinner when results arrive ([#2306](https://github.com/F3-Nation/f3-nation/issues/2306)) ([6268dc1](https://github.com/F3-Nation/f3-nation/commit/6268dc1c8b0ecf1b4ac559bceee2ead268cddfdb))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.3.0
    * @acme/auth bumped to 0.3.6
    * @acme/ui bumped to 0.3.6
    * @acme/validators bumped to 0.7.3

## [7.14.0](https://github.com/F3-Nation/f3-nation/compare/map@7.13.1...map@7.14.0) (2026-12-21)


### Features

* **admin,homepage,api,db:** simplify annual review ([#2219](https://github.com/F3-Nation/f3-nation/issues/2219)) ([3942ac8](https://github.com/F3-Nation/f3-nation/commit/3942ac84b34324577549f8d811922dd415168643))
* **map:** show additional same-day workouts in desktop previews ([#2226](https://github.com/F3-Nation/f3-nation/issues/2226)) ([00340fe](https://github.com/F3-Nation/f3-nation/commit/00340fe28baaf9b555b20e3cdfd50bff7b76b0a6))


### Bug Fixes

* **map,repo:** stop one offline phone and staging spiking #prod-alerts ([#2208](https://github.com/F3-Nation/f3-nation/issues/2208)) ([7db428c](https://github.com/F3-Nation/f3-nation/commit/7db428c582acfb4e92614a4ef9399715f2d41d89))
* **map:** keep the map up when a location's details fail with a non-outage error ([#2093](https://github.com/F3-Nation/f3-nation/issues/2093)) ([9d4c9d0](https://github.com/F3-Nation/f3-nation/commit/9d4c9d098dbd24ac90812070cf81e56fca8b3395))
* **map:** stop server renders keeping the map data alive for 30 minutes ([#2201](https://github.com/F3-Nation/f3-nation/issues/2201)) ([ce0e283](https://github.com/F3-Nation/f3-nation/commit/ce0e283643d97c23c0318cc4bfabc5057c80e2c3))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.2.0
    * @acme/auth bumped to 0.3.5
    * @acme/shared bumped to 0.11.0
    * @acme/ui bumped to 0.3.5
    * @acme/validators bumped to 0.7.2

## [7.13.1](https://github.com/F3-Nation/f3-nation/compare/map@7.13.0...map@7.13.1) (2026-12-17)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.1.0
    * @acme/auth bumped to 0.3.4
    * @acme/validators bumped to 0.7.1

## [7.13.0](https://github.com/F3-Nation/f3-nation/compare/map@7.12.1...map@7.13.0) (2026-12-12)


### Features

* **admin,api,validators:** edit last_annual_review on locations and events ([#2039](https://github.com/F3-Nation/f3-nation/issues/2039)) ([f538cf0](https://github.com/F3-Nation/f3-nation/commit/f538cf033af3506f75300a5da722ed5bdee86ee6))
* **map:** dark panel redesign — details in the left panel, one Filters button, day labels by zoom ([#1721](https://github.com/F3-Nation/f3-nation/issues/1721)) ([4a71066](https://github.com/F3-Nation/f3-nation/commit/4a710665211445dc2cf63085eabfcdce6cff6e5b))
* **slackbot:** optionally repost changed calendar images ([#2098](https://github.com/F3-Nation/f3-nation/issues/2098)) ([8c36482](https://github.com/F3-Nation/f3-nation/commit/8c3648275055494c81caaa3e9d6f82891adcea33))


### Bug Fixes

* **admin,ui:** distinguish event instance locations ([#1934](https://github.com/F3-Nation/f3-nation/issues/1934)) ([c67fa02](https://github.com/F3-Nation/f3-nation/commit/c67fa029e166daa2cbdb861cd9fc5f2ab8f2e891))
* **map,observability:** upload PostHog source maps at build time ([#1886](https://github.com/F3-Nation/f3-nation/issues/1886)) ([8bbf438](https://github.com/F3-Nation/f3-nation/commit/8bbf4383513b215b735c98446f8d9d9685ec69b4))
* **map:** center shared event links on the event's own location ([#1939](https://github.com/F3-Nation/f3-nation/issues/1939)) ([20f106c](https://github.com/F3-Nation/f3-nation/commit/20f106cf87d2d0a937cf0348e6f547f8266513e2))
* **map:** don't show an email error on the sign-in page before the user types ([#1998](https://github.com/F3-Nation/f3-nation/issues/1998)) ([b6564da](https://github.com/F3-Nation/f3-nation/commit/b6564da4f1071a47dc6aebb66ba34c2a41d5b097))
* **map:** report only failed first loads of upcoming instances ([#1950](https://github.com/F3-Nation/f3-nation/issues/1950)) ([c60fdf1](https://github.com/F3-Nation/f3-nation/commit/c60fdf1cf29b2e95400108b41d8fbed1e10a23d8))
* **map:** stop search results borrowing another AO's logo ([#1850](https://github.com/F3-Nation/f3-nation/issues/1850)) ([47e8dfd](https://github.com/F3-Nation/f3-nation/commit/47e8dfdc7665c30f964afa9b8e524b455b07e14e))
* **map:** use next/link for internal links on the auth error page ([#1995](https://github.com/F3-Nation/f3-nation/issues/1995)) ([a036a1d](https://github.com/F3-Nation/f3-nation/commit/a036a1d1cd4ac6e57c42af41054b3df5edcc4e76))
* **slackbot:** clear explicitly emptied AO descriptions ([#1958](https://github.com/F3-Nation/f3-nation/issues/1958)) ([ee7aa87](https://github.com/F3-Nation/f3-nation/commit/ee7aa8771f78d5277bfd1e8662840453fd482275))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 1.0.0
    * @acme/auth bumped to 0.3.3
    * @acme/logger bumped to 0.4.0
    * @acme/shared bumped to 0.10.0
    * @acme/ui bumped to 0.3.4
    * @acme/validators bumped to 0.7.0

## [7.12.1](https://github.com/F3-Nation/f3-nation/compare/map@7.12.0...map@7.12.1) (2026-12-01)


### Bug Fixes

* **map,api:** show a date's own note on the map ([#1751](https://github.com/F3-Nation/f3-nation/issues/1751)) ([669188a](https://github.com/F3-Nation/f3-nation/commit/669188a97600f187767f07119cf14a2d4eaf383c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.19.1

## [7.12.0](https://github.com/F3-Nation/f3-nation/compare/map@7.11.0...map@7.12.0) (2026-11-29)


### Features

* **api,map,admin:** preserve client names in audit history ([#1795](https://github.com/F3-Nation/f3-nation/issues/1795)) ([9e54526](https://github.com/F3-Nation/f3-nation/commit/9e545263bf4dad35c89e168b18d0eb9662877e0e))
* **map:** add robots.ts and sitemap.ts ([#1660](https://github.com/F3-Nation/f3-nation/issues/1660)) ([2cffc9c](https://github.com/F3-Nation/f3-nation/commit/2cffc9cfb2e7683a7f2ccb820984af9294b34c33))


### Bug Fixes

* **api:** recover silent database connections ([#1804](https://github.com/F3-Nation/f3-nation/issues/1804)) ([a8bf075](https://github.com/F3-Nation/f3-nation/commit/a8bf075928fd61f26cae0193dece85e0372618ec))
* **map:** stop shared-location AO rows borrowing another AO's logo ([#1577](https://github.com/F3-Nation/f3-nation/issues/1577)) ([18f2708](https://github.com/F3-Nation/f3-nation/commit/18f2708129c213687ef06e73a68cd798c1f7eae0))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.19.0
    * @acme/auth bumped to 0.3.2
    * @acme/shared bumped to 0.9.0
    * @acme/ui bumped to 0.3.3
    * @acme/validators bumped to 0.6.1

## [7.11.0](https://github.com/F3-Nation/f3-nation/compare/map@7.10.0...map@7.11.0) (2026-11-24)


### Features

* **api,shared:** accept originating app claims before client rollout ([#1778](https://github.com/F3-Nation/f3-nation/issues/1778)) ([612b277](https://github.com/F3-Nation/f3-nation/commit/612b277ec1fcda8336803d3b0e5bee139051a5a6))


### Bug Fixes

* **map:** fail a proxied API response that stalls after its headers ([#1585](https://github.com/F3-Nation/f3-nation/issues/1585)) ([c8d4e8c](https://github.com/F3-Nation/f3-nation/commit/c8d4e8c893e8cb92ac0c629b3bd82e7c9f8b44d6))
* **map:** let Next.js compress the /api/orpc proxy; move to next 16.4.6 ([#1709](https://github.com/F3-Nation/f3-nation/issues/1709)) ([f83b071](https://github.com/F3-Nation/f3-nation/commit/f83b071ed218e9b0b73778dab59c6e30f4874077))
* **map:** resolve 10 suppressed react-hooks lint violations ([#1513](https://github.com/F3-Nation/f3-nation/issues/1513)) ([4175e91](https://github.com/F3-Nation/f3-nation/commit/4175e91035601c448284ab2fb8fed980df6c015b))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.18.0
    * @acme/auth bumped to 0.3.1
    * @acme/shared bumped to 0.8.0
    * @acme/ui bumped to 0.3.2
    * @acme/validators bumped to 0.6.0

## [7.10.0](https://github.com/F3-Nation/f3-nation/compare/map@7.9.0...map@7.10.0) (2026-11-17)


### Features

* **db:** attribute API writes to request actors ([#1493](https://github.com/F3-Nation/f3-nation/issues/1493)) ([a5aeed3](https://github.com/F3-Nation/f3-nation/commit/a5aeed3525167666f01b51d7c3cbb54b99dd9f95))
* **map:** default to dark theme and a wider first view ([#1583](https://github.com/F3-Nation/f3-nation/issues/1583)) ([33dc88f](https://github.com/F3-Nation/f3-nation/commit/33dc88f7389a0caabb5c7829468f8a2b334a68c3))


### Bug Fixes

* **auth:** consume email sign-in tokens atomically ([#1463](https://github.com/F3-Nation/f3-nation/issues/1463)) ([2d9695d](https://github.com/F3-Nation/f3-nation/commit/2d9695da355f8613045dae49cf72b73273af3b67))
* **map:** point auth error sign-in links at /auth/sign-in ([#1504](https://github.com/F3-Nation/f3-nation/issues/1504)) ([058c792](https://github.com/F3-Nation/f3-nation/commit/058c792d7dc0ccec9fade4cf7201ae3265e23fcf)), closes [#1461](https://github.com/F3-Nation/f3-nation/issues/1461)
* **map:** preserve AO identity after weekday filtering ([#1455](https://github.com/F3-Nation/f3-nation/issues/1455)) ([429d033](https://github.com/F3-Nation/f3-nation/commit/429d033160dc3cf1f8498ce2407ce1f3bccf88f6))
* **map:** show a fallback when Google Maps rejects the API key ([#1610](https://github.com/F3-Nation/f3-nation/issues/1610)) ([ec0b08b](https://github.com/F3-Nation/f3-nation/commit/ec0b08b4c4510b9849034901d2b02bfc7438b011))
* **slackbot:** prevent duplicate Q messages with workspace identities ([#1505](https://github.com/F3-Nation/f3-nation/issues/1505)) ([2b0ceff](https://github.com/F3-Nation/f3-nation/commit/2b0ceff18aa832a34a77903a7dc173bff03d2168))
* **slackbot:** redact hourly runner exception details ([#1589](https://github.com/F3-Nation/f3-nation/issues/1589)) ([454bef3](https://github.com/F3-Nation/f3-nation/commit/454bef347b0ae527708e730d21c3c691b0146ec0))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.17.0
    * @acme/auth bumped to 0.3.0
    * @acme/shared bumped to 0.7.0
    * @acme/ui bumped to 0.3.1
    * @acme/validators bumped to 0.5.3

## [7.9.0](https://github.com/F3-Nation/f3-nation/compare/map@7.8.1...map@7.9.0) (2026-10-29)


### Features

* **admin,auth,me,homepage,observability:** report browser errors to PostHog ([#1313](https://github.com/F3-Nation/f3-nation/issues/1313)) ([502abd8](https://github.com/F3-Nation/f3-nation/commit/502abd8dcab6322eb849bf6879987e45d324fed0))
* **ui,admin,map,me,auth,homepage:** add route error, not-found and loading boundaries ([#1316](https://github.com/F3-Nation/f3-nation/issues/1316)) ([9ecfb43](https://github.com/F3-Nation/f3-nation/commit/9ecfb43efbdbdb403aa3cf94dad261cb686d5996))


### Bug Fixes

* **admin,auth,map,me,api:** add baseline HTTP security headers ([#1339](https://github.com/F3-Nation/f3-nation/issues/1339)) ([2dd1548](https://github.com/F3-Nation/f3-nation/commit/2dd15485bf5c4174d913e5ed2905082a35e0ea39))
* **api,auth,shared:** key rate limits on the Cloud Run-appended X-Forwarded-For hop ([#1340](https://github.com/F3-Nation/f3-nation/issues/1340)) ([ab85040](https://github.com/F3-Nation/f3-nation/commit/ab850404f1e78a5422173b53f0e2b35a857cb768))
* **map,eslint:** enable React Compiler lint rules and stop marker moves leaking into the query cache ([#1295](https://github.com/F3-Nation/f3-nation/issues/1295)) ([f049283](https://github.com/F3-Nation/f3-nation/commit/f049283bf9d3c83a005475fac8f55a4e75cc4050))
* **map:** don't throw to the global error page when the parent-event fallback fails ([#1334](https://github.com/F3-Nation/f3-nation/issues/1334)) ([d6eb52c](https://github.com/F3-Nation/f3-nation/commit/d6eb52c99c378dbe4dbd4c5a966359563f4c5b9b))
* **me,map:** handle an unavailable API with an outage screen and banner ([#1343](https://github.com/F3-Nation/f3-nation/issues/1343)) ([1f1a1e3](https://github.com/F3-Nation/f3-nation/commit/1f1a1e3324194250a53c11cb64f48ee7603d843f))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.16.0
    * @acme/auth bumped to 0.2.12
    * @acme/shared bumped to 0.6.0
    * @acme/ui bumped to 0.3.0
    * @acme/validators bumped to 0.5.2

## [7.8.1](https://github.com/F3-Nation/f3-nation/compare/map@7.8.0...map@7.8.1) (2026-10-23)


### Bug Fixes

* **api:** validate region ID integer domain ([#1236](https://github.com/F3-Nation/f3-nation/issues/1236)) ([21c87c0](https://github.com/F3-Nation/f3-nation/commit/21c87c0451695a84e42523b79e775ec8b3396a69))
* **auth,map:** stop trusting client-supplied roles on JWT update ([#1341](https://github.com/F3-Nation/f3-nation/issues/1341)) ([f27c924](https://github.com/F3-Nation/f3-nation/commit/f27c9241d062ed417cd8701198cdc0583c7c4558))
* **auth:** generate cryptographically secure OTP codes ([#1306](https://github.com/F3-Nation/f3-nation/issues/1306)) ([e5395f0](https://github.com/F3-Nation/f3-nation/commit/e5395f02d2b369627f401a5813e79d80448bb9e7))
* **map:** encode the OTP code in the sign-in callback URL ([#1299](https://github.com/F3-Nation/f3-nation/issues/1299)) ([d55d004](https://github.com/F3-Nation/f3-nation/commit/d55d004cdf0107ab7a4cacbaab1ea75100cc9f73))
* **map:** give search results unique keys ([#1329](https://github.com/F3-Nation/f3-nation/issues/1329)) ([ae16de2](https://github.com/F3-Nation/f3-nation/commit/ae16de25e5581b8efd6267f11201749f8d7c00e5))
* **map:** guard Cloud Run channel configuration ([#1298](https://github.com/F3-Nation/f3-nation/issues/1298)) ([099b295](https://github.com/F3-Nation/f3-nation/commit/099b295aba13087dbac296891ec26c169830a521))
* **map:** link time input labels to their inputs ([#1283](https://github.com/F3-Nation/f3-nation/issues/1283)) ([3640306](https://github.com/F3-Nation/f3-nation/commit/3640306791e757c862e59c3992ea2e0e6a5c4049))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.15.0
    * @acme/auth bumped to 0.2.11
    * @acme/shared bumped to 0.5.1
    * @acme/ui bumped to 0.2.3
    * @acme/validators bumped to 0.5.1

## [7.8.0](https://github.com/F3-Nation/f3-nation/compare/map@7.7.0...map@7.8.0) (2026-10-14)


### Features

* **repo,db:** run several checkouts side by side with local:setup --slot ([#1246](https://github.com/F3-Nation/f3-nation/issues/1246)) ([7a1377f](https://github.com/F3-Nation/f3-nation/commit/7a1377f3ba83dd5eccae3b322947994f3379205e))


### Bug Fixes

* **api,map:** public read tier for the map API ([#378](https://github.com/F3-Nation/f3-nation/issues/378)), plus [#876](https://github.com/F3-Nation/f3-nation/issues/876) Phase 3 groundwork ([#1149](https://github.com/F3-Nation/f3-nation/issues/1149)) ([f65d3d9](https://github.com/F3-Nation/f3-nation/commit/f65d3d9120131c4cbff8bcdb019bcc546b8a6464))
* **auth:** safely resume sign-in after onboarding ([#1215](https://github.com/F3-Nation/f3-nation/issues/1215)) ([90a6ed5](https://github.com/F3-Nation/f3-nation/commit/90a6ed59228bed4912d8e4dd8f583629c5b7ad25))
* **map,api:** use one-off organizations at shared locations ([#1243](https://github.com/F3-Nation/f3-nation/issues/1243)) ([381106a](https://github.com/F3-Nation/f3-nation/commit/381106a39f8f3f51f92916354fa8e81904cbfc21))
* **map:** open the detail panel for instance-only map pins ([#1216](https://github.com/F3-Nation/f3-nation/issues/1216)) ([af265ea](https://github.com/F3-Nation/f3-nation/commit/af265ea940b6e83982ce8028b2cbeda81e891f0f))


### Performance Improvements

* **api,map:** fix regionsWithLocation, cache the map datasets, gzip the map proxy ([#1197](https://github.com/F3-Nation/f3-nation/issues/1197)) ([1747ec4](https://github.com/F3-Nation/f3-nation/commit/1747ec49fffa898f5ee70714a1f22244f677746a))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.14.0
    * @acme/auth bumped to 0.2.10
    * @acme/shared bumped to 0.5.0
    * @acme/ui bumped to 0.2.2
    * @acme/validators bumped to 0.5.0

## [7.7.0](https://github.com/F3-Nation/f3-nation/compare/map@7.6.0...map@7.7.0) (2026-10-10)


### Features

* **db:** add public-table audit history ([#1060](https://github.com/F3-Nation/f3-nation/issues/1060)) ([10454d8](https://github.com/F3-Nation/f3-nation/commit/10454d8ab47795b984a76b01768642860b7718b6))
* **db:** guarded db:migrate:local|staging|prod commands ([#1183](https://github.com/F3-Nation/f3-nation/issues/1183)) ([b7e5b66](https://github.com/F3-Nation/f3-nation/commit/b7e5b665b3d2193f607e24ca96698411463f5d23))
* **scripts:** add PII obfuscation script for staging refresh (F3-65) ([#768](https://github.com/F3-Nation/f3-nation/issues/768)) ([870d24a](https://github.com/F3-Nation/f3-nation/commit/870d24a966afd089687eb6967a05f2be16d61226))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.13.0
    * @acme/auth bumped to 0.2.9
    * @acme/logger bumped to 0.3.0
    * @acme/validators bumped to 0.4.6

## [7.6.0](https://github.com/F3-Nation/f3-nation/compare/map@7.5.0...map@7.6.0) (2026-10-06)


### Features

* **api,admin,map,slackbot:** tighten pageSize cap to 100, migrate unpaginated consumers ([#912](https://github.com/F3-Nation/f3-nation/issues/912)) ([b616753](https://github.com/F3-Nation/f3-nation/commit/b61675315b75d02164a3c0c891b4abb4424b870b))


### Bug Fixes

* **auth,map:** never register dev-mode sign-in in Production ([#1123](https://github.com/F3-Nation/f3-nation/issues/1123)) ([6d7f712](https://github.com/F3-Nation/f3-nation/commit/6d7f712c142016af41dd08b9544062e791bd746f))
* **map,repo:** show the Dev Mode sign-in button on branch previews ([#1111](https://github.com/F3-Nation/f3-nation/issues/1111)) ([dcbb924](https://github.com/F3-Nation/f3-nation/commit/dcbb924178e63e741610e26ab3ae46a183ab1ad1))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.12.0
    * @acme/auth bumped to 0.2.8
    * @acme/shared bumped to 0.4.1
    * @acme/ui bumped to 0.2.1
    * @acme/validators bumped to 0.4.5

## [7.5.0](https://github.com/F3-Nation/f3-nation/compare/map@7.4.0...map@7.5.0) (2026-09-27)


### Features

* **api,map,ci,repo:** serve the API image from the Hono bundle ([#1082](https://github.com/F3-Nation/f3-nation/issues/1082)) ([a485dec](https://github.com/F3-Nation/f3-nation/commit/a485dec238bf7e1dd5edfd28b887a25857351304))


### Bug Fixes

* **auth,map:** disable SendGrid click and open tracking on sign-in code emails ([#1077](https://github.com/F3-Nation/f3-nation/issues/1077)) ([1dfeea6](https://github.com/F3-Nation/f3-nation/commit/1dfeea6f2294d78261f58e8c9116327bd02af231))

## [7.4.0](https://github.com/F3-Nation/f3-nation/compare/map@7.3.4...map@7.4.0) (2026-09-23)


### Features

* **map,api:** route error tracking through OpenTelemetry with PostHog adapter ([#767](https://github.com/F3-Nation/f3-nation/issues/767)) ([b0da6ee](https://github.com/F3-Nation/f3-nation/commit/b0da6eed52fdb5ee6d12de4c9af7f4f111ad63d4))
* **shared,db,db-python,admin:** add territory organization type ([#1025](https://github.com/F3-Nation/f3-nation/issues/1025)) ([75996ba](https://github.com/F3-Nation/f3-nation/commit/75996ba4e1020fc499bae19d21a7b9d5cc046f78))


### Bug Fixes

* **map,api,scripts:** escape OTP email HTML and fix change-request email link ([#1037](https://github.com/F3-Nation/f3-nation/issues/1037)) ([cc93d06](https://github.com/F3-Nation/f3-nation/commit/cc93d06abada6052778a1da178a62d2a05eb7989))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.11.0
    * @acme/auth bumped to 0.2.7
    * @acme/logger bumped to 0.2.0
    * @acme/shared bumped to 0.4.0
    * @acme/ui bumped to 0.2.0
    * @acme/validators bumped to 0.4.4

## [7.3.4](https://github.com/F3-Nation/f3-nation/compare/map@7.3.3...map@7.3.4) (2026-09-16)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.10.0
    * @acme/auth bumped to 0.2.6
    * @acme/shared bumped to 0.3.1
    * @acme/ui bumped to 0.1.6
    * @acme/validators bumped to 0.4.3

## [7.3.3](https://github.com/F3-Nation/f3-nation/compare/map@7.3.2...map@7.3.3) (2026-09-11)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.9.1
    * @acme/auth bumped to 0.2.5
    * @acme/validators bumped to 0.4.2

## [7.3.2](https://github.com/F3-Nation/f3-nation/compare/map@7.3.1...map@7.3.2) (2026-09-10)


### Bug Fixes

* **slackbot:** temporarily disable broken confirmation dialogs ([#985](https://github.com/F3-Nation/f3-nation/issues/985)) ([8a51eb3](https://github.com/F3-Nation/f3-nation/commit/8a51eb31c16106d265a4339d42b8ce85c23cd326))

## [7.3.1](https://github.com/F3-Nation/f3-nation/compare/map@7.3.0...map@7.3.1) (2026-09-10)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.9.0
    * @acme/auth bumped to 0.2.4
    * @acme/shared bumped to 0.3.0
    * @acme/ui bumped to 0.1.5
    * @acme/validators bumped to 0.4.1

## [7.3.0](https://github.com/F3-Nation/f3-nation/compare/map@7.2.1...map@7.3.0) (2026-09-08)


### Features

* **admin:** add event tags and instances management modals ([#493](https://github.com/F3-Nation/f3-nation/issues/493)) ([f80ce91](https://github.com/F3-Nation/f3-nation/commit/f80ce91edc00de91d2f1c8c12a557d883fadfac8))


### Bug Fixes

* **map:** add an endpoint allowlist to the /api/orpc proxy ([#948](https://github.com/F3-Nation/f3-nation/issues/948)) ([5a4b0b7](https://github.com/F3-Nation/f3-nation/commit/5a4b0b721215f3055fa84b522d9e6aeb2ccaaf7a))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.8.0
    * @acme/auth bumped to 0.2.3
    * @acme/shared bumped to 0.2.0
    * @acme/ui bumped to 0.1.4
    * @acme/validators bumped to 0.4.0

## [7.2.1](https://github.com/F3-Nation/f3-nation/compare/map@7.2.0...map@7.2.1) (2026-08-18)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.7.0
    * @acme/auth bumped to 0.2.2
    * @acme/validators bumped to 0.3.1

## [7.2.0](https://github.com/F3-Nation/f3-nation/compare/map@7.1.0...map@7.2.0) (2026-08-12)


### Features

* **map:** add start date column to workouts table ([#807](https://github.com/F3-Nation/f3-nation/issues/807)) ([c49b48d](https://github.com/F3-Nation/f3-nation/commit/c49b48d6131e13454425d3ce0660e02093bba175))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.6.0
    * @acme/auth bumped to 0.2.1
    * @acme/validators bumped to 0.3.0

## [7.1.0](https://github.com/F3-Nation/f3-nation/compare/map@7.0.9...map@7.1.0) (2026-08-05)


### Features

* **admin,map:** enhance invalidateQueries to match nested router paths by segment name ([#701](https://github.com/F3-Nation/f3-nation/issues/701)) ([b5600ed](https://github.com/F3-Nation/f3-nation/commit/b5600edd2228a11dcf80988c46d9be935731606c))
* **repo:** ai-native sdlc — previews, e2e, ai review/triage ([#685](https://github.com/F3-Nation/f3-nation/issues/685)) ([1c66c22](https://github.com/F3-Nation/f3-nation/commit/1c66c228727c9fbc4c5575f42e41c5b2576267be))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.5.0
    * @acme/auth bumped to 0.2.0
    * @acme/validators bumped to 0.2.1

## [7.0.9](https://github.com/F3-Nation/f3-nation/compare/map@7.0.8...map@7.0.9) (2026-07-26)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.4.1
    * @acme/auth bumped to 0.1.5
    * @acme/validators bumped to 0.2.0

## [7.0.8](https://github.com/F3-Nation/f3-nation/compare/map@7.0.7...map@7.0.8) (2026-07-23)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.4.0

## [7.0.7](https://github.com/F3-Nation/f3-nation/compare/map@7.0.6...map@7.0.7) (2026-07-14)


### Bug Fixes

* **map,shared:** consolidate search trigger to 3 chars, label panel close button ([#607](https://github.com/F3-Nation/f3-nation/issues/607)) ([f1e7751](https://github.com/F3-Nation/f3-nation/commit/f1e7751cb45c8edf82d3a6673d1d02d0a704409e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.3.1
    * @acme/auth bumped to 0.1.4
    * @acme/shared bumped to 0.1.3
    * @acme/tailwind-config bumped to 0.1.3
    * @acme/ui bumped to 0.1.3
    * @acme/validators bumped to 0.1.3

## [7.0.6](https://github.com/F3-Nation/f3-nation/compare/map@7.0.5...map@7.0.6) (2026-07-08)


### Bug Fixes

* **deps:** pin internal @acme/* refs to workspace:* to prevent release-please version drift ([#587](https://github.com/F3-Nation/f3-nation/issues/587)) ([21ded4b](https://github.com/F3-Nation/f3-nation/commit/21ded4bef25dbdd00b2e66e5d8abda516b7dd0b1))
* **map:** mask session replay text and media ([#593](https://github.com/F3-Nation/f3-nation/issues/593)) ([a705d76](https://github.com/F3-Nation/f3-nation/commit/a705d767d4091566f8ed8224f968bc997694205e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.3.0
    * @acme/auth bumped to 0.1.3
    * @acme/db bumped to 0.1.2
    * @acme/mail bumped to 0.1.2
    * @acme/shared bumped to 0.1.2
    * @acme/storage bumped to 0.2.2
    * @acme/tailwind-config bumped to 0.1.2
    * @acme/ui bumped to 0.1.2
    * @acme/validators bumped to 0.1.2

## [7.0.5](https://github.com/F3-Nation/f3-nation/compare/map@7.0.4...map@7.0.5) (2026-07-05)


### Bug Fixes

* **map,admin:** regions in region picker were grayed out ([37cec72](https://github.com/F3-Nation/f3-nation/commit/37cec722b933f6a121283403b3a5eb9fd8900f5e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/api bumped to 0.2.1
    * @acme/auth bumped to 0.1.2
    * @acme/db bumped to 0.1.1
    * @acme/logger bumped to 0.1.1
    * @acme/mail bumped to 0.1.1
    * @acme/shared bumped to 0.1.1
    * @acme/storage bumped to 0.2.1
    * @acme/tailwind-config bumped to 0.1.1
    * @acme/ui bumped to 0.1.1
    * @acme/validators bumped to 0.1.1

## [7.0.4](https://github.com/F3-Nation/f3-nation/compare/map@7.0.3...map@7.0.4) (2026-07-03)


### Bug Fixes

* **repo:** trace libvips into standalone output instead of reinstalling sharp ([#560](https://github.com/F3-Nation/f3-nation/issues/560)) ([fe1dca6](https://github.com/F3-Nation/f3-nation/commit/fe1dca66dbf5f00758b4fef04522ec946d38115d))

## [7.0.3](https://github.com/F3-Nation/f3-nation/compare/map@7.0.2...map@7.0.3) (2026-07-03)


### Bug Fixes

* **repo:** repoint Turbopack hashed sharp symlink after runner reinstall ([#558](https://github.com/F3-Nation/f3-nation/issues/558)) ([c8bec3a](https://github.com/F3-Nation/f3-nation/commit/c8bec3a9067d4620b4f64b25391cce0406e0e4a9))

## [7.0.2](https://github.com/F3-Nation/f3-nation/compare/map@7.0.1...map@7.0.2) (2026-07-03)


### Bug Fixes

* **repo:** purge pnpm-store sharp shadow so runner reinstall loads libvips ([#556](https://github.com/F3-Nation/f3-nation/issues/556)) ([1f6874c](https://github.com/F3-Nation/f3-nation/commit/1f6874c2ad54f3ba464416b28dffbf0a54e79eac))

## [7.0.1](https://github.com/F3-Nation/f3-nation/compare/map@7.0.0...map@7.0.1) (2026-07-02)


### Bug Fixes

* **repo:** reinstall sharp in runner stage to fix ERR_DLOPEN_FAILED ([#550](https://github.com/F3-Nation/f3-nation/issues/550)) ([faf1f68](https://github.com/F3-Nation/f3-nation/commit/faf1f68c4b3930a6db67f8cd09cd57c21a446bbc))

## [7.0.0](https://github.com/F3-Nation/f3-nation/compare/map@6.0.1...map@7.0.0) (2026-07-02)


### ⚠ BREAKING CHANGES

* **slackbot:** slackbot monorepo integration ([#425](https://github.com/F3-Nation/f3-nation/issues/425))

### Features

* **slackbot:** slackbot monorepo integration ([#425](https://github.com/F3-Nation/f3-nation/issues/425)) ([6f8f8ad](https://github.com/F3-Nation/f3-nation/commit/6f8f8ad0bb0bf308016d7303346124f0410e8295))

## [6.0.1](https://github.com/F3-Nation/f3-nation/compare/map@6.0.0...map@6.0.1) (2026-07-01)


### Bug Fixes

* **repo:** bump node to 24.18.0 to fix GCS upload premature-close regression ([#543](https://github.com/F3-Nation/f3-nation/issues/543)) ([e96348a](https://github.com/F3-Nation/f3-nation/commit/e96348ad6252fb7e9220819d02d5a7114422e5ba))

## [6.0.0](https://github.com/F3-Nation/f3-nation/compare/map@5.1.7...map@6.0.0) (2026-07-01)


### ⚠ BREAKING CHANGES

* **ci:** add GitHub Actions workflows for API and MAP deployment ([#396](https://github.com/F3-Nation/f3-nation/issues/396))

### Features

* AO inherits parent region logo as fallback on the map ([#152](https://github.com/F3-Nation/f3-nation/issues/152)) ([57f1a61](https://github.com/F3-Nation/f3-nation/commit/57f1a61c04852e41d1492eaf8f264cb0ba8b244c))
* **ci:** add GitHub Actions workflows for API and MAP deployment ([#396](https://github.com/F3-Nation/f3-nation/issues/396)) ([87babd4](https://github.com/F3-Nation/f3-nation/commit/87babd47949661b6f140dcd924980d7f153faec9))
* **db:** add phone field to orgs table ([#414](https://github.com/F3-Nation/f3-nation/issues/414)) ([28890b6](https://github.com/F3-Nation/f3-nation/commit/28890b6d306589d34b8570b75108b5b21bbe13b8))
* **map:** implement AO grouping for location markers ([#35](https://github.com/F3-Nation/f3-nation/issues/35)) ([18e3f80](https://github.com/F3-Nation/f3-nation/commit/18e3f80010f8637ad42ce6028589a9bd0c73e144))
* **repo:** local Docker development environment without GCP credentials ([3f02d62](https://github.com/F3-Nation/f3-nation/commit/3f02d62e776a2c013296cfeef0b0e67af9cda89a))
* **repo:** triggering release ([b5e1415](https://github.com/F3-Nation/f3-nation/commit/b5e1415682df6abc3cdfa8653bc3658954fa7d0c))
* **storage:** consolidate GCS uploads into @acme/storage package ([#469](https://github.com/F3-Nation/f3-nation/issues/469)) ([92a712f](https://github.com/F3-Nation/f3-nation/commit/92a712f897ba1a787e81f2bfc6a5878541bddd3c))
* update onboarding docs ([#6](https://github.com/F3-Nation/f3-nation/issues/6)) ([8bc965f](https://github.com/F3-Nation/f3-nation/commit/8bc965fa32e9623c4cb06783c3a90a6dcd7b2c7d))
* upgrade TypeScript to 6.0.2 and ESLint to 10.2.0 ([#233](https://github.com/F3-Nation/f3-nation/issues/233)) ([0eae1e7](https://github.com/F3-Nation/f3-nation/commit/0eae1e7cfdfdc80fc1dc359c24de46c53e989554))


### Bug Fixes

* admin tables display lastAnnualReview one day behind in negative UTC offset timezones ([#159](https://github.com/F3-Nation/f3-nation/issues/159)) ([7b90e8a](https://github.com/F3-Nation/f3-nation/commit/7b90e8a8eb7ee4aa92e24745f1980346b82c8a66))
* **admin,api,auth,map,me:** updated turbo to v2 in docker files ([a033988](https://github.com/F3-Nation/f3-nation/commit/a0339888231ecb5a923feb37574b004da223c022))
* **deps:** resolve 18 high-severity CVEs in prod dependencies ([#383](https://github.com/F3-Nation/f3-nation/issues/383)) ([31f0d50](https://github.com/F3-Nation/f3-nation/commit/31f0d50ac4aaa348c2223b9d3892398c527284e2))
* **env:** add missing placeholders to local dev env examples ([d5f1adf](https://github.com/F3-Nation/f3-nation/commit/d5f1adfbdbf44efbf309ce4df0ce17f0abfb568e))
* **map,api,repo:** map.../admin redirect to admin. and email link updates to new url ([#307](https://github.com/F3-Nation/f3-nation/issues/307)) ([e559d65](https://github.com/F3-Nation/f3-nation/commit/e559d658726ca300d1f66a2ff7f6ff88fa338a5b))
* **map:** make NEXT_PUBLIC_ADMIN_URL optional, derive from channel ([#306](https://github.com/F3-Nation/f3-nation/issues/306)) ([3f9a9a5](https://github.com/F3-Nation/f3-nation/commit/3f9a9a5237e66d932e8fba529c46af69bf8618aa))
* **map:** org-level positions ([b6e7429](https://github.com/F3-Nation/f3-nation/commit/b6e7429c026974e6ebb8c8c2a305fdfd90479c69))
* **map:** restore SSG to eliminate dynamic SSR on every request ([#515](https://github.com/F3-Nation/f3-nation/issues/515)) ([cc0b49f](https://github.com/F3-Nation/f3-nation/commit/cc0b49f63c11b1df6fcffbb15b476322a6609a1f))
* **map:** switching ga tag from build to runtime ([#522](https://github.com/F3-Nation/f3-nation/issues/522)) ([d1a9b47](https://github.com/F3-Nation/f3-nation/commit/d1a9b476b39c969212109dcdcae50f5e051b02c2))
* **repo:** address PR [#282](https://github.com/F3-Nation/f3-nation/issues/282) review comments ([4d4fdab](https://github.com/F3-Nation/f3-nation/commit/4d4fdabee80cf895f53c6e2ebed0b562e1636b2d))
* **repo:** address PR [#282](https://github.com/F3-Nation/f3-nation/issues/282) review comments ([13857fe](https://github.com/F3-Nation/f3-nation/commit/13857feb32a97b4d6c87a2953b66b0ff068796b1))
* **repo:** address PR [#282](https://github.com/F3-Nation/f3-nation/issues/282) review comments ([dc5b3d8](https://github.com/F3-Nation/f3-nation/commit/dc5b3d8f1b6f15a81aae9220a07d3bab04641997))
* **repo:** enforce NODE_ENV=test and serialize packages/api test files ([015c8b2](https://github.com/F3-Nation/f3-nation/commit/015c8b253733f350193c29df0f70e9faa3e6599d))
* **repo:** updated to code were blocking deployment ([3b0e947](https://github.com/F3-Nation/f3-nation/commit/3b0e947cb9d3a2de2566058d8921ce058499acc7))
* **shared:** update node version ([d048840](https://github.com/F3-Nation/f3-nation/commit/d048840651f7d83d06f20e472089bfcfb5b9fbb7))

## [5.1.1](https://github.com/F3-Nation/f3-nation/compare/map@5.1.0...map@5.1.1) (2026-06-18)


### Bug Fixes

* **repo:** updated to code were blocking deployment ([3b0e947](https://github.com/F3-Nation/f3-nation/commit/3b0e947cb9d3a2de2566058d8921ce058499acc7))

## [5.1.0](https://github.com/F3-Nation/f3-nation/compare/map@5.0.0...map@5.1.0) (2026-06-17)


### Features

* **db:** add phone field to orgs table ([#414](https://github.com/F3-Nation/f3-nation/issues/414)) ([28890b6](https://github.com/F3-Nation/f3-nation/commit/28890b6d306589d34b8570b75108b5b21bbe13b8))
* **repo:** triggering release ([b5e1415](https://github.com/F3-Nation/f3-nation/commit/b5e1415682df6abc3cdfa8653bc3658954fa7d0c))

## [5.0.0](https://github.com/F3-Nation/f3-nation/compare/map@4.2.3...map@5.0.0) (2026-06-11)


### ⚠ BREAKING CHANGES

* **ci:** add GitHub Actions workflows for API and MAP deployment ([#396](https://github.com/F3-Nation/f3-nation/issues/396))

### Features

* AO inherits parent region logo as fallback on the map ([#152](https://github.com/F3-Nation/f3-nation/issues/152)) ([57f1a61](https://github.com/F3-Nation/f3-nation/commit/57f1a61c04852e41d1492eaf8f264cb0ba8b244c))
* **ci:** add GitHub Actions workflows for API and MAP deployment ([#396](https://github.com/F3-Nation/f3-nation/issues/396)) ([87babd4](https://github.com/F3-Nation/f3-nation/commit/87babd47949661b6f140dcd924980d7f153faec9))
* enhanced README for onboarding ([65f8096](https://github.com/F3-Nation/f3-nation/commit/65f809662abbdf0c67a3d31ee6fa6eb31a45400b))
* **map:** implement AO grouping for location markers ([#35](https://github.com/F3-Nation/f3-nation/issues/35)) ([18e3f80](https://github.com/F3-Nation/f3-nation/commit/18e3f80010f8637ad42ce6028589a9bd0c73e144))
* **repo:** local Docker development environment without GCP credentials ([3f02d62](https://github.com/F3-Nation/f3-nation/commit/3f02d62e776a2c013296cfeef0b0e67af9cda89a))
* update onboarding docs ([#6](https://github.com/F3-Nation/f3-nation/issues/6)) ([8bc965f](https://github.com/F3-Nation/f3-nation/commit/8bc965fa32e9623c4cb06783c3a90a6dcd7b2c7d))
* upgrade TypeScript to 6.0.2 and ESLint to 10.2.0 ([#233](https://github.com/F3-Nation/f3-nation/issues/233)) ([0eae1e7](https://github.com/F3-Nation/f3-nation/commit/0eae1e7cfdfdc80fc1dc359c24de46c53e989554))


### Bug Fixes

* admin tables display lastAnnualReview one day behind in negative UTC offset timezones ([#159](https://github.com/F3-Nation/f3-nation/issues/159)) ([7b90e8a](https://github.com/F3-Nation/f3-nation/commit/7b90e8a8eb7ee4aa92e24745f1980346b82c8a66))
* **admin,api,auth,map,me:** updated turbo to v2 in docker files ([a033988](https://github.com/F3-Nation/f3-nation/commit/a0339888231ecb5a923feb37574b004da223c022))
* **deps:** resolve 18 high-severity CVEs in prod dependencies ([#383](https://github.com/F3-Nation/f3-nation/issues/383)) ([31f0d50](https://github.com/F3-Nation/f3-nation/commit/31f0d50ac4aaa348c2223b9d3892398c527284e2))
* **env:** add missing placeholders to local dev env examples ([d5f1adf](https://github.com/F3-Nation/f3-nation/commit/d5f1adfbdbf44efbf309ce4df0ce17f0abfb568e))
* **map,api,repo:** map.../admin redirect to admin. and email link updates to new url ([#307](https://github.com/F3-Nation/f3-nation/issues/307)) ([e559d65](https://github.com/F3-Nation/f3-nation/commit/e559d658726ca300d1f66a2ff7f6ff88fa338a5b))
* **map:** make NEXT_PUBLIC_ADMIN_URL optional, derive from channel ([#306](https://github.com/F3-Nation/f3-nation/issues/306)) ([3f9a9a5](https://github.com/F3-Nation/f3-nation/commit/3f9a9a5237e66d932e8fba529c46af69bf8618aa))
* **map:** org-level positions ([b6e7429](https://github.com/F3-Nation/f3-nation/commit/b6e7429c026974e6ebb8c8c2a305fdfd90479c69))
* **repo:** address PR [#282](https://github.com/F3-Nation/f3-nation/issues/282) review comments ([4d4fdab](https://github.com/F3-Nation/f3-nation/commit/4d4fdabee80cf895f53c6e2ebed0b562e1636b2d))
* **repo:** address PR [#282](https://github.com/F3-Nation/f3-nation/issues/282) review comments ([13857fe](https://github.com/F3-Nation/f3-nation/commit/13857feb32a97b4d6c87a2953b66b0ff068796b1))
* **repo:** address PR [#282](https://github.com/F3-Nation/f3-nation/issues/282) review comments ([dc5b3d8](https://github.com/F3-Nation/f3-nation/commit/dc5b3d8f1b6f15a81aae9220a07d3bab04641997))
* **repo:** enforce NODE_ENV=test and serialize packages/api test files ([015c8b2](https://github.com/F3-Nation/f3-nation/commit/015c8b253733f350193c29df0f70e9faa3e6599d))
* **shared:** update node version ([d048840](https://github.com/F3-Nation/f3-nation/commit/d048840651f7d83d06f20e472089bfcfb5b9fbb7))

## Changelog
