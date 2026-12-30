# Changelog

## [1.5.1](https://github.com/F3-Nation/f3-nation/compare/analytics@1.5.0...analytics@1.5.1) (2026-12-29)


### Bug Fixes

* **deps:** update python dependencies (non-major) ([#2449](https://github.com/F3-Nation/f3-nation/issues/2449)) ([8b65bb7](https://github.com/F3-Nation/f3-nation/commit/8b65bb75d64666bd8408a09cabf91c61725bcb27))

## [1.5.0](https://github.com/F3-Nation/f3-nation/compare/analytics@1.4.0...analytics@1.5.0) (2026-12-28)


### Features

* **analytics:** publish event type and tag ids in event_info ([#2381](https://github.com/F3-Nation/f3-nation/issues/2381)) ([854d60b](https://github.com/F3-Nation/f3-nation/commit/854d60b4359598672e29559ea106e36e17209e54))
* **analytics:** report ETL errors to PostHog ([#2157](https://github.com/F3-Nation/f3-nation/issues/2157)) ([d6fc68c](https://github.com/F3-Nation/f3-nation/commit/d6fc68ca11eafff94839a3d7d1350a460923d956))

## [1.4.0](https://github.com/F3-Nation/f3-nation/compare/analytics@1.3.0...analytics@1.4.0) (2026-12-01)


### Features

* **analytics,github:** deploy release cleanup as a schedulable Cloud Run job ([#1854](https://github.com/F3-Nation/f3-nation/issues/1854)) ([f1dd4db](https://github.com/F3-Nation/f3-nation/commit/f1dd4dbe71168940655c7a1f9d988a334ab01c2e))


### Bug Fixes

* **deps:** update python dependencies (non-major) ([#1905](https://github.com/F3-Nation/f3-nation/issues/1905)) ([6a8ddc6](https://github.com/F3-Nation/f3-nation/commit/6a8ddc687d7d9c809a07610bc9f12c9c353a5fd6))

## [1.3.0](https://github.com/F3-Nation/f3-nation/compare/analytics@1.2.2...analytics@1.3.0) (2026-11-24)


### Features

* **analytics:** add generation-aware release cleanup command ([#1634](https://github.com/F3-Nation/f3-nation/issues/1634)) ([4698af1](https://github.com/F3-Nation/f3-nation/commit/4698af134d26a9d86a4d865683bee51bd538412e))


### Bug Fixes

* **analytics:** write pv_event_details with 8,192-row Parquet row groups ([#1722](https://github.com/F3-Nation/f3-nation/issues/1722)) ([1cbbf30](https://github.com/F3-Nation/f3-nation/commit/1cbbf308250909fe2202ab54b6cb8eb54772fe18))
* **deps:** update python dependencies (non-major) ([#1782](https://github.com/F3-Nation/f3-nation/issues/1782)) ([d19751a](https://github.com/F3-Nation/f3-nation/commit/d19751a29733d7152ef1815372712f5dc8b215df))

## [1.2.2](https://github.com/F3-Nation/f3-nation/compare/analytics@1.2.1...analytics@1.2.2) (2026-11-17)


### Bug Fixes

* **deps:** update dependency duckdb to v2 ([#1470](https://github.com/F3-Nation/f3-nation/issues/1470)) ([4ef5d02](https://github.com/F3-Nation/f3-nation/commit/4ef5d0262688d35c3655b870e7f7c84c5bbda855))
* **deps:** update python dependencies (non-major) ([#1465](https://github.com/F3-Nation/f3-nation/issues/1465)) ([a416306](https://github.com/F3-Nation/f3-nation/commit/a41630638e8eb83c27fdb50246c3ed34ebad91b8))
* **deps:** update python dependencies (non-major) ([#1700](https://github.com/F3-Nation/f3-nation/issues/1700)) ([648912e](https://github.com/F3-Nation/f3-nation/commit/648912e085c616177fc840defaf05c3e69c3cf9b))
* **repo:** prevent cached Python missing-tool skips ([#1459](https://github.com/F3-Nation/f3-nation/issues/1459)) ([8726631](https://github.com/F3-Nation/f3-nation/commit/872663132125e957eb28dbc3e1794a7e0f996a88))

## [1.2.1](https://github.com/F3-Nation/f3-nation/compare/analytics@1.2.0...analytics@1.2.1) (2026-10-29)


### Bug Fixes

* **deps:** pin dependencies ([#1389](https://github.com/F3-Nation/f3-nation/issues/1389)) ([f16af61](https://github.com/F3-Nation/f3-nation/commit/f16af61d0dcd0869971d659e1cd5dd198c185570))

## [1.2.0](https://github.com/F3-Nation/f3-nation/compare/analytics@1.1.0...analytics@1.2.0) (2026-10-23)


### Features

* **analytics:** splitting pv_events for more efficient loading ([#1230](https://github.com/F3-Nation/f3-nation/issues/1230)) ([0445ebb](https://github.com/F3-Nation/f3-nation/commit/0445ebb254475abe16e61390d2e06b1a5750a5bd))


### Bug Fixes

* **analytics:** make CTAS worker deadline test independent of runner speed ([#1255](https://github.com/F3-Nation/f3-nation/issues/1255)) ([eb00cb0](https://github.com/F3-Nation/f3-nation/commit/eb00cb065977ef283108af1923ca03a53f29e793))
* **deps:** update python dependencies and CA bundles ([#1325](https://github.com/F3-Nation/f3-nation/issues/1325)) ([3cc6edf](https://github.com/F3-Nation/f3-nation/commit/3cc6edf62b97c03a232523d65b99fa052f57b9fc))

## [1.1.0](https://github.com/F3-Nation/f3-nation/compare/analytics@1.0.0...analytics@1.1.0) (2026-10-14)


### Features

* **analytics:** adding lifetime calcs to pv_pax and new pv_attendance ([#1179](https://github.com/F3-Nation/f3-nation/issues/1179)) ([61b7528](https://github.com/F3-Nation/f3-nation/commit/61b7528a7d8b16e849eb00257260289cb68439b9))


### Bug Fixes

* **analytics:** stop CTAS supervisor test flaking on loaded runners ([#1244](https://github.com/F3-Nation/f3-nation/issues/1244)) ([8aae558](https://github.com/F3-Nation/f3-nation/commit/8aae55822fff7e82c75d848ac1d19fb713459452))
* **deps:** update python dependencies (non-major) ([#1214](https://github.com/F3-Nation/f3-nation/issues/1214)) ([d2f6e95](https://github.com/F3-Nation/f3-nation/commit/d2f6e950ce1b94a573b27852eb24a83629c0ff2d))

## [1.0.0](https://github.com/F3-Nation/f3-nation/compare/analytics@0.4.0...analytics@1.0.0) (2026-10-06)


### Bug Fixes

* **analytics:** disabling duckdb filter pushdown and adding duckdb logging ([#1033](https://github.com/F3-Nation/f3-nation/issues/1033)) ([732690d](https://github.com/F3-Nation/f3-nation/commit/732690d18064bcdf352940f8739c780950877589))

## [0.4.0](https://github.com/F3-Nation/f3-nation/compare/analytics@0.3.1...analytics@0.4.0) (2026-09-16)


### Features

* **analytics:** new approach to batch releases ([#1013](https://github.com/F3-Nation/f3-nation/issues/1013)) ([e5b0c43](https://github.com/F3-Nation/f3-nation/commit/e5b0c433e864f5613b6a311daf59d5610cfdd5a2))
* **analytics:** territory implementation for analytics ([#991](https://github.com/F3-Nation/f3-nation/issues/991)) ([f8793f0](https://github.com/F3-Nation/f3-nation/commit/f8793f0a6a54790c073f68a395c50c669d555d56))

## [0.3.1](https://github.com/F3-Nation/f3-nation/compare/analytics@0.3.0...analytics@0.3.1) (2026-09-11)


### Bug Fixes

* **deps:** update python dependencies (non-major) ([#959](https://github.com/F3-Nation/f3-nation/issues/959)) ([7f45d87](https://github.com/F3-Nation/f3-nation/commit/7f45d876ab3c2d587feb84098d9d7ed2436527e3))

## [0.3.0](https://github.com/F3-Nation/f3-nation/compare/analytics@0.2.0...analytics@0.3.0) (2026-09-10)


### Features

* **analytics:** upgrade duckdb to 1.5.5 ([#978](https://github.com/F3-Nation/f3-nation/issues/978)) ([a58f0cb](https://github.com/F3-Nation/f3-nation/commit/a58f0cb5215afc25bcf090053af0f28169e32736))

## [0.2.0](https://github.com/F3-Nation/f3-nation/compare/analytics@0.1.0...analytics@0.2.0) (2026-09-08)


### Features

* **repo:** added analytics app ([#800](https://github.com/F3-Nation/f3-nation/issues/800)) ([f7c5123](https://github.com/F3-Nation/f3-nation/commit/f7c512377d93f051495a1ab8ca793af13f3667ec))


### Bug Fixes

* **map,admin:** regions in region picker were grayed out ([37cec72](https://github.com/F3-Nation/f3-nation/commit/37cec722b933f6a121283403b3a5eb9fd8900f5e))
