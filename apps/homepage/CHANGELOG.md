# Changelog

## [1.15.2](https://github.com/F3-Nation/f3-nation/compare/homepage@1.15.1...homepage@1.15.2) (2027-01-02)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.12.0
    * @acme/ui bumped to 0.3.8

## [1.15.1](https://github.com/F3-Nation/f3-nation/compare/homepage@1.15.0...homepage@1.15.1) (2026-12-29)


### Performance Improvements

* **api,db:** limit Map date lookups to non-weekly series ([#2511](https://github.com/F3-Nation/f3-nation/issues/2511)) ([680261d](https://github.com/F3-Nation/f3-nation/commit/680261d9347a2653bf185f1d7b36995e602a14e1))

## [1.15.0](https://github.com/F3-Nation/f3-nation/compare/homepage@1.14.0...homepage@1.15.0) (2026-12-28)


### Features

* **ci,infra,release:** require production approval before publishing Homepage ([#2251](https://github.com/F3-Nation/f3-nation/issues/2251)) ([a21cfe5](https://github.com/F3-Nation/f3-nation/commit/a21cfe55a9ef581a5a420e613c0947b3527d3e40))
* **homepage:** expose release version in static export metadata ([#2261](https://github.com/F3-Nation/f3-nation/issues/2261)) ([b25967b](https://github.com/F3-Nation/f3-nation/commit/b25967b56301976ff1caaa5118d56dfa7b527bb0))
* **slackbot:** restrict manual awards to region admins ([#2383](https://github.com/F3-Nation/f3-nation/issues/2383)) ([667f365](https://github.com/F3-Nation/f3-nation/commit/667f3655b01210b072dd7392dadaf030d1f6a731))


### Bug Fixes

* **auth,me,region-pages:** align app viewport colors and enable React strict mode ([#2247](https://github.com/F3-Nation/f3-nation/issues/2247)) ([5c9b483](https://github.com/F3-Nation/f3-nation/commit/5c9b483df0ee0603b41fd498307551eff05f1d24))
* **homepage:** make the active level button's label readable on the org directory ([#2362](https://github.com/F3-Nation/f3-nation/issues/2362)) ([4f48f46](https://github.com/F3-Nation/f3-nation/commit/4f48f46e255eef497cd2076c67c1d95eae8f90e1))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.11.1
    * @acme/ui bumped to 0.3.7

## [1.14.0](https://github.com/F3-Nation/f3-nation/compare/homepage@1.13.0...homepage@1.14.0) (2026-12-23)


### Features

* **homepage,api:** restore an AO from a Table link that names only the AO ([#2143](https://github.com/F3-Nation/f3-nation/issues/2143)) ([538735c](https://github.com/F3-Nation/f3-nation/commit/538735c9b92034a0fca23e2aaf5c62446994f4da))
* **homepage:** add static robots and sitemap metadata ([#2223](https://github.com/F3-Nation/f3-nation/issues/2223)) ([43b37f1](https://github.com/F3-Nation/f3-nation/commit/43b37f1aa544634a2fc51e4f87658f13efe9a547))


### Bug Fixes

* **homepage:** clarify review categories for the selected geography ([#2301](https://github.com/F3-Nation/f3-nation/issues/2301)) ([228300b](https://github.com/F3-Nation/f3-nation/commit/228300b45070a2911a48b1768be0d20baeb4e29c))
* **homepage:** keep /org filter popup contents inside the popup ([#2241](https://github.com/F3-Nation/f3-nation/issues/2241)) ([a586c0d](https://github.com/F3-Nation/f3-nation/commit/a586c0db4ec85521b5c5692b790db395a533cabe))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/ui bumped to 0.3.6

## [1.13.0](https://github.com/F3-Nation/f3-nation/compare/homepage@1.12.0...homepage@1.13.0) (2026-12-21)


### Features

* **admin,homepage,api,db:** simplify annual review ([#2219](https://github.com/F3-Nation/f3-nation/issues/2219)) ([3942ac8](https://github.com/F3-Nation/f3-nation/commit/3942ac84b34324577549f8d811922dd415168643))
* **homepage,admin:** open the reviewed item from last-reviewed links ([#2215](https://github.com/F3-Nation/f3-nation/issues/2215)) ([9b8f058](https://github.com/F3-Nation/f3-nation/commit/9b8f058ffe63b33d8e0efe793c0dfecfc197cd9e))
* **homepage,api,db:** show annual review progress and maintenance activity ([#2228](https://github.com/F3-Nation/f3-nation/issues/2228)) ([8000fed](https://github.com/F3-Nation/f3-nation/commit/8000fedf39bec60fa8b3f09032dc5a22ad02e089))
* **map:** show additional same-day workouts in desktop previews ([#2226](https://github.com/F3-Nation/f3-nation/issues/2226)) ([00340fe](https://github.com/F3-Nation/f3-nation/commit/00340fe28baaf9b555b20e3cdfd50bff7b76b0a6))


### Bug Fixes

* **repo:** upgrade Node.js to 26.15.1 across development and container builds ([#2234](https://github.com/F3-Nation/f3-nation/issues/2234)) ([61160fe](https://github.com/F3-Nation/f3-nation/commit/61160fe7e696e7a43cdbfca3a524f3c490088655))
* **slackbot:** retire superseded preblasts and check live attendance ([#2211](https://github.com/F3-Nation/f3-nation/issues/2211)) ([8112dfd](https://github.com/F3-Nation/f3-nation/commit/8112dfd08625b88a47bad982b877c6e82f5e4be2))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.11.0
    * @acme/ui bumped to 0.3.5

## [1.12.0](https://github.com/F3-Nation/f3-nation/compare/homepage@1.11.0...homepage@1.12.0) (2026-12-17)


### Features

* **homepage,api:** filter the /org Table by position and role, with AOs per region ([#2054](https://github.com/F3-Nation/f3-nation/issues/2054)) ([3272e04](https://github.com/F3-Nation/f3-nation/commit/3272e04c1b26eb7b6daf4763d52f1d221d20d28d))


### Bug Fixes

* **auth,homepage,region-pages:** rename next/image priority to preload ([#2134](https://github.com/F3-Nation/f3-nation/issues/2134)) ([63a32ca](https://github.com/F3-Nation/f3-nation/commit/63a32ca1c2c3911b391544ec0acc0011e684ddc9))

## [1.11.0](https://github.com/F3-Nation/f3-nation/compare/homepage@1.10.1...homepage@1.11.0) (2026-12-12)


### Features

* **homepage:** list rows due for annual review at /last-reviewed ([#2070](https://github.com/F3-Nation/f3-nation/issues/2070)) ([f9aea12](https://github.com/F3-Nation/f3-nation/commit/f9aea1236f82bcec03409a7c20d5f722b218991e))


### Bug Fixes

* **homepage:** keep region leadership visible when AO pins appear ([#1989](https://github.com/F3-Nation/f3-nation/issues/1989)) ([5219890](https://github.com/F3-Nation/f3-nation/commit/5219890dd2c9a4a82ad68a8111c81112473dfa7c))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.10.0
    * @acme/ui bumped to 0.3.4

## [1.10.1](https://github.com/F3-Nation/f3-nation/compare/homepage@1.10.0...homepage@1.10.1) (2026-11-29)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.9.0
    * @acme/ui bumped to 0.3.3

## [1.10.0](https://github.com/F3-Nation/f3-nation/compare/homepage@1.9.1...homepage@1.10.0) (2026-11-24)


### Features

* **homepage:** add Table view to /org directory ([#1705](https://github.com/F3-Nation/f3-nation/issues/1705)) ([845716a](https://github.com/F3-Nation/f3-nation/commit/845716a9e286bc5506ddea542ee280fc31cc9968))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.8.0
    * @acme/ui bumped to 0.3.2

## [1.9.1](https://github.com/F3-Nation/f3-nation/compare/homepage@1.9.0...homepage@1.9.1) (2026-11-17)


### Bug Fixes

* **homepage:** fix suppressed react-hooks violations in org-map ([#1576](https://github.com/F3-Nation/f3-nation/issues/1576)) ([d55d37a](https://github.com/F3-Nation/f3-nation/commit/d55d37aa27bf1c773fc9662f13dc4c2d8334e6d6))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.7.0
    * @acme/ui bumped to 0.3.1

## [1.9.0](https://github.com/F3-Nation/f3-nation/compare/homepage@1.8.1...homepage@1.9.0) (2026-10-29)


### Features

* **admin,auth,me,homepage,observability:** report browser errors to PostHog ([#1313](https://github.com/F3-Nation/f3-nation/issues/1313)) ([502abd8](https://github.com/F3-Nation/f3-nation/commit/502abd8dcab6322eb849bf6879987e45d324fed0))
* **homepage:** make /org usable on phones ([#1384](https://github.com/F3-Nation/f3-nation/issues/1384)) ([9f4f073](https://github.com/F3-Nation/f3-nation/commit/9f4f073f42c2cdc17d262449a82137c029a89de4))
* **ui,admin,map,me,auth,homepage:** add route error, not-found and loading boundaries ([#1316](https://github.com/F3-Nation/f3-nation/issues/1316)) ([9ecfb43](https://github.com/F3-Nation/f3-nation/commit/9ecfb43efbdbdb403aa3cf94dad261cb686d5996))


### Bug Fixes

* **homepage:** show only admin and editor roles on the org chart ([#1399](https://github.com/F3-Nation/f3-nation/issues/1399)) ([8c167ef](https://github.com/F3-Nation/f3-nation/commit/8c167efa97922b65bc14abb50ab924abab09f8d2))
* **map,eslint:** enable React Compiler lint rules and stop marker moves leaking into the query cache ([#1295](https://github.com/F3-Nation/f3-nation/issues/1295)) ([f049283](https://github.com/F3-Nation/f3-nation/commit/f049283bf9d3c83a005475fac8f55a4e75cc4050))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.6.0
    * @acme/ui bumped to 0.3.0

## [1.8.1](https://github.com/F3-Nation/f3-nation/compare/homepage@1.8.0...homepage@1.8.1) (2026-10-23)


### Bug Fixes

* **scripts:** add the org chart api key to the seed script ([#1330](https://github.com/F3-Nation/f3-nation/issues/1330)) ([96a5ef0](https://github.com/F3-Nation/f3-nation/commit/96a5ef049880f978fc988e46b6ae6dc802899919))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.5.1
    * @acme/ui bumped to 0.2.3

## [1.8.0](https://github.com/F3-Nation/f3-nation/compare/homepage@1.7.1...homepage@1.8.0) (2026-10-14)


### Features

* **repo,db:** run several checkouts side by side with local:setup --slot ([#1246](https://github.com/F3-Nation/f3-nation/issues/1246)) ([7a1377f](https://github.com/F3-Nation/f3-nation/commit/7a1377f3ba83dd5eccae3b322947994f3379205e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.5.0
    * @acme/ui bumped to 0.2.2

## [1.7.1](https://github.com/F3-Nation/f3-nation/compare/homepage@1.7.0...homepage@1.7.1) (2026-10-06)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.4.1
    * @acme/ui bumped to 0.2.1

## [1.7.0](https://github.com/F3-Nation/f3-nation/compare/homepage@1.6.0...homepage@1.7.0) (2026-09-23)


### Features

* **shared,db,db-python,admin:** add territory organization type ([#1025](https://github.com/F3-Nation/f3-nation/issues/1025)) ([75996ba](https://github.com/F3-Nation/f3-nation/commit/75996ba4e1020fc499bae19d21a7b9d5cc046f78))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.4.0
    * @acme/ui bumped to 0.2.0

## [1.6.0](https://github.com/F3-Nation/f3-nation/compare/homepage@1.5.1...homepage@1.6.0) (2026-09-16)


### Features

* **homepage:** aos on org chart ([#997](https://github.com/F3-Nation/f3-nation/issues/997)) ([e4b36ca](https://github.com/F3-Nation/f3-nation/commit/e4b36ca629e3c7c5366468e2eae3720ad5ff28ec))


### Bug Fixes

* **homepage:** preserve org navigation across unknown tiers ([#1019](https://github.com/F3-Nation/f3-nation/issues/1019)) ([b616b6b](https://github.com/F3-Nation/f3-nation/commit/b616b6bc2ca0ba3f1ac97874300b1e7713ab2d64))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.3.1
    * @acme/ui bumped to 0.1.6

## [1.5.1](https://github.com/F3-Nation/f3-nation/compare/homepage@1.5.0...homepage@1.5.1) (2026-09-12)


### Bug Fixes

* **homepage:** updated ci build to allow me to put in env ([#994](https://github.com/F3-Nation/f3-nation/issues/994)) ([4441028](https://github.com/F3-Nation/f3-nation/commit/44410285df7235efa125e34803bdf6054bce56ec))

## [1.5.0](https://github.com/F3-Nation/f3-nation/compare/homepage@1.4.2...homepage@1.5.0) (2026-09-11)


### Features

* **homepage:** added /org to home page ([#947](https://github.com/F3-Nation/f3-nation/issues/947)) ([d7e4f3f](https://github.com/F3-Nation/f3-nation/commit/d7e4f3f6620033cf5e2045b3d0cdf3b6b129564f))

## [1.4.2](https://github.com/F3-Nation/f3-nation/compare/homepage@1.4.1...homepage@1.4.2) (2026-09-10)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/ui bumped to 0.1.5

## [1.4.1](https://github.com/F3-Nation/f3-nation/compare/homepage@1.4.0...homepage@1.4.1) (2026-09-08)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/ui bumped to 0.1.4

## [1.4.0](https://github.com/F3-Nation/f3-nation/compare/homepage@1.3.0...homepage@1.4.0) (2026-08-12)


### Features

* **health:** add /status to homepage and introduce shared package for reporting ([#657](https://github.com/F3-Nation/f3-nation/issues/657)) ([88e7547](https://github.com/F3-Nation/f3-nation/commit/88e754751e25461e25c7361c878c78e3902daad4))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @f3nation/health bumped to 1.1.0

## [1.3.0](https://github.com/F3-Nation/f3-nation/compare/homepage@1.2.3...homepage@1.3.0) (2026-07-14)


### Features

* **homepage:** adding syncbot to the admin section ([#630](https://github.com/F3-Nation/f3-nation/issues/630)) ([755ebb9](https://github.com/F3-Nation/f3-nation/commit/755ebb9429659839c3ad6e869435a638247343bc))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @acme/tailwind-config bumped to 0.1.3

## [1.2.3](https://github.com/F3-Nation/f3-nation/compare/homepage@1.2.2...homepage@1.2.3) (2026-07-08)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @acme/tailwind-config bumped to 0.1.2

## [1.2.2](https://github.com/F3-Nation/f3-nation/compare/homepage@1.2.1...homepage@1.2.2) (2026-07-05)


### Bug Fixes

* **map,admin:** regions in region picker were grayed out ([37cec72](https://github.com/F3-Nation/f3-nation/commit/37cec722b933f6a121283403b3a5eb9fd8900f5e))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @acme/tailwind-config bumped to 0.1.1

## [1.2.1](https://github.com/F3-Nation/f3-nation/compare/homepage@1.2.0...homepage@1.2.1) (2026-06-18)


### Bug Fixes

* **repo:** updated to code were blocking deployment ([3b0e947](https://github.com/F3-Nation/f3-nation/commit/3b0e947cb9d3a2de2566058d8921ce058499acc7))

## [1.2.0](https://github.com/F3-Nation/f3-nation/compare/homepage@1.1.0...homepage@1.2.0) (2026-06-17)


### Features

* **repo:** triggering release ([b5e1415](https://github.com/F3-Nation/f3-nation/commit/b5e1415682df6abc3cdfa8653bc3658954fa7d0c))

## [1.1.0](https://github.com/F3-Nation/f3-nation/compare/homepage@1.0.0...homepage@1.1.0) (2026-06-11)


### Features

* **homepage:** grouping apps by role ([#408](https://github.com/F3-Nation/f3-nation/issues/408)) ([9a3d91f](https://github.com/F3-Nation/f3-nation/commit/9a3d91f5fde962b2121bd80681da414bf82401a0))

## 1.0.0 (2026-05-31)


### Features

* **homepage:** added to release-please ([8a367a5](https://github.com/F3-Nation/f3-nation/commit/8a367a5c7f8ceef3c15d29789bdb7e0f8806a96f))
* **homepage:** Initial release of homepage ([7f87c4a](https://github.com/F3-Nation/f3-nation/commit/7f87c4ad11e344e0c1f7ae0c4bdbb8bf44738984))
* **homepage:** redirect locally if local ([4bfdda2](https://github.com/F3-Nation/f3-nation/commit/4bfdda20783234d19b39cfc58e29d088598f9983))

## Changelog
