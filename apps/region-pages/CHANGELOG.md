# Changelog

## [0.3.6](https://github.com/F3-Nation/f3-nation/compare/region-pages@0.3.5...region-pages@0.3.6) (2027-01-02)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.12.0
  * devDependencies
    * @acme/api bumped to 1.6.0

## [0.3.5](https://github.com/F3-Nation/f3-nation/compare/region-pages@0.3.4...region-pages@0.3.5) (2026-12-29)


### Performance Improvements

* **api,db:** limit Map date lookups to non-weekly series ([#2511](https://github.com/F3-Nation/f3-nation/issues/2511)) ([680261d](https://github.com/F3-Nation/f3-nation/commit/680261d9347a2653bf185f1d7b36995e602a14e1))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @acme/api bumped to 1.5.0

## [0.3.4](https://github.com/F3-Nation/f3-nation/compare/region-pages@0.3.3...region-pages@0.3.4) (2026-12-28)


### Bug Fixes

* **auth,me,region-pages:** align app viewport colors and enable React strict mode ([#2247](https://github.com/F3-Nation/f3-nation/issues/2247)) ([5c9b483](https://github.com/F3-Nation/f3-nation/commit/5c9b483df0ee0603b41fd498307551eff05f1d24))
* **map,observability,region-pages:** route browser PostHog events through the F3 domain ([#2244](https://github.com/F3-Nation/f3-nation/issues/2244)) ([4730cf6](https://github.com/F3-Nation/f3-nation/commit/4730cf61db871f05726121771004182e1c1cd240))
* **region-pages,api:** show how often non-weekly workouts run ([#2360](https://github.com/F3-Nation/f3-nation/issues/2360)) ([038eb49](https://github.com/F3-Nation/f3-nation/commit/038eb492638151f732e251a586421123d3a7ee88))
* **region-pages:** show line breaks in region descriptions ([#2364](https://github.com/F3-Nation/f3-nation/issues/2364)) ([879f759](https://github.com/F3-Nation/f3-nation/commit/879f75926c3836e262912c702d82b1c12bbb2a77))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.11.1
  * devDependencies
    * @acme/api bumped to 1.4.0

## [0.3.3](https://github.com/F3-Nation/f3-nation/compare/region-pages@0.3.2...region-pages@0.3.3) (2026-12-23)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @acme/api bumped to 1.3.0

## [0.3.2](https://github.com/F3-Nation/f3-nation/compare/region-pages@0.3.1...region-pages@0.3.2) (2026-12-21)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.11.0
  * devDependencies
    * @acme/api bumped to 1.2.0

## [0.3.1](https://github.com/F3-Nation/f3-nation/compare/region-pages@0.3.0...region-pages@0.3.1) (2026-12-17)


### Bug Fixes

* **auth,homepage,region-pages:** rename next/image priority to preload ([#2134](https://github.com/F3-Nation/f3-nation/issues/2134)) ([63a32ca](https://github.com/F3-Nation/f3-nation/commit/63a32ca1c2c3911b391544ec0acc0011e684ddc9))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @acme/api bumped to 1.1.0

## [0.3.0](https://github.com/F3-Nation/f3-nation/compare/region-pages@0.2.4...region-pages@0.3.0) (2026-12-12)


### Features

* **region-pages:** report server and browser errors to PostHog ([#1930](https://github.com/F3-Nation/f3-nation/issues/1930)) ([bcc630b](https://github.com/F3-Nation/f3-nation/commit/bcc630b72ca4b54705504e54ecf32ecd3943cf70))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/logger bumped to 0.4.0
    * @acme/shared bumped to 0.10.0
  * devDependencies
    * @acme/api bumped to 1.0.0

## [0.2.4](https://github.com/F3-Nation/f3-nation/compare/region-pages@0.2.3...region-pages@0.2.4) (2026-12-01)


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @acme/api bumped to 0.19.1

## [0.2.3](https://github.com/F3-Nation/f3-nation/compare/region-pages@0.2.2...region-pages@0.2.3) (2026-11-29)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.9.0
  * devDependencies
    * @acme/api bumped to 0.19.0

## [0.2.2](https://github.com/F3-Nation/f3-nation/compare/region-pages@0.2.1...region-pages@0.2.2) (2026-11-24)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.8.0
  * devDependencies
    * @acme/api bumped to 0.18.0

## [0.2.1](https://github.com/F3-Nation/f3-nation/compare/region-pages@0.2.0...region-pages@0.2.1) (2026-11-17)


### Bug Fixes

* **api:** stop returning region emails from the public region list ([#1508](https://github.com/F3-Nation/f3-nation/issues/1508)) ([9184cdf](https://github.com/F3-Nation/f3-nation/commit/9184cdf5430d26fb7c804d23775207752e78c473))
* **region-pages:** cap server-rendered plain text so hydration matches ([#1443](https://github.com/F3-Nation/f3-nation/issues/1443)) ([0ecc2e7](https://github.com/F3-Nation/f3-nation/commit/0ecc2e7797570c16867219e00f6fc22b9ccb3ee9))
* **region-pages:** harden server-side HTML stripping ([#1429](https://github.com/F3-Nation/f3-nation/issues/1429)) ([abaa17f](https://github.com/F3-Nation/f3-nation/commit/abaa17fb586f43719e94fcda526ad05b473bbc30))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.7.0
  * devDependencies
    * @acme/api bumped to 0.17.0

## [0.2.0](https://github.com/F3-Nation/f3-nation/compare/region-pages@0.1.0...region-pages@0.2.0) (2026-10-29)


### Features

* **region-pages:** migrate region pages into the monorepo ([#1355](https://github.com/F3-Nation/f3-nation/issues/1355)) ([4ecc49c](https://github.com/F3-Nation/f3-nation/commit/4ecc49cc1cf622d1397df4251f57128c4fe8b097))


### Bug Fixes

* **admin,auth,map,me,api:** add baseline HTTP security headers ([#1339](https://github.com/F3-Nation/f3-nation/issues/1339)) ([2dd1548](https://github.com/F3-Nation/f3-nation/commit/2dd15485bf5c4174d913e5ed2905082a35e0ea39))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @acme/shared bumped to 0.6.0
  * devDependencies
    * @acme/api bumped to 0.16.0
