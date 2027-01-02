# Changelog

## [0.5.0](https://github.com/F3-Nation/f3-nation/compare/pkg-env@0.4.0...pkg-env@0.5.0) (2027-01-02)


### Features

* **api:** add a feedback endpoint that creates a GitHub issue ([#2607](https://github.com/F3-Nation/f3-nation/issues/2607)) ([82e2391](https://github.com/F3-Nation/f3-nation/commit/82e2391fa03423e001a51e3473cf9755be81f9ed))

## [0.4.0](https://github.com/F3-Nation/f3-nation/compare/pkg-env@0.3.0...pkg-env@0.4.0) (2026-12-12)


### Features

* **api,slackbot,db:** store Strava connections through the API ([#2077](https://github.com/F3-Nation/f3-nation/issues/2077)) ([347a36e](https://github.com/F3-Nation/f3-nation/commit/347a36e8a0614ee591d2cb82d908a4030525902a))


### Bug Fixes

* **env:** stop reading --url from argv as DATABASE_URL ([#1976](https://github.com/F3-Nation/f3-nation/issues/1976)) ([e4d0a36](https://github.com/F3-Nation/f3-nation/commit/e4d0a36ce500b7a71fedb7280d2415d3d876520d))

## [0.3.0](https://github.com/F3-Nation/f3-nation/compare/pkg-env@0.2.0...pkg-env@0.3.0) (2026-11-29)


### Features

* **storage,admin,me:** upload public images as the Cloud Run service identity ([#1818](https://github.com/F3-Nation/f3-nation/issues/1818)) ([86c6d6e](https://github.com/F3-Nation/f3-nation/commit/86c6d6e71d81447560535ba3867aabe155c56f8c))

## [0.2.0](https://github.com/F3-Nation/f3-nation/compare/pkg-env@0.1.4...pkg-env@0.2.0) (2026-10-29)


### Features

* **api:** trust a list of auth issuers (AUTH_TRUSTED_ISSUERS) ([#1321](https://github.com/F3-Nation/f3-nation/issues/1321)) ([b88c157](https://github.com/F3-Nation/f3-nation/commit/b88c157a6b4d009e735f5e3e4407a898add1e725))


### Bug Fixes

* **api,auth,shared:** key rate limits on the Cloud Run-appended X-Forwarded-For hop ([#1340](https://github.com/F3-Nation/f3-nation/issues/1340)) ([ab85040](https://github.com/F3-Nation/f3-nation/commit/ab850404f1e78a5422173b53f0e2b35a857cb768))

## [0.1.4](https://github.com/F3-Nation/f3-nation/compare/pkg-env@0.1.3...pkg-env@0.1.4) (2026-10-06)


### Bug Fixes

* **db:** clarify local and test database env usage ([#1148](https://github.com/F3-Nation/f3-nation/issues/1148)) ([b11dfe7](https://github.com/F3-Nation/f3-nation/commit/b11dfe79c1a28a90432fd343e3956c6c596425ad))

## [0.1.3](https://github.com/F3-Nation/f3-nation/compare/pkg-env@0.1.2...pkg-env@0.1.3) (2026-09-23)


### Bug Fixes

* **map,api,scripts:** escape OTP email HTML and fix change-request email link ([#1037](https://github.com/F3-Nation/f3-nation/issues/1037)) ([cc93d06](https://github.com/F3-Nation/f3-nation/commit/cc93d06abada6052778a1da178a62d2a05eb7989))

## [0.1.2](https://github.com/F3-Nation/f3-nation/compare/pkg-env@0.1.1...pkg-env@0.1.2) (2026-07-08)


### Bug Fixes

* **deps:** pin internal @acme/* refs to workspace:* to prevent release-please version drift ([#587](https://github.com/F3-Nation/f3-nation/issues/587)) ([21ded4b](https://github.com/F3-Nation/f3-nation/commit/21ded4bef25dbdd00b2e66e5d8abda516b7dd0b1))

## [0.1.1](https://github.com/F3-Nation/f3-nation/compare/pkg-env@0.1.0...pkg-env@0.1.1) (2026-07-05)


### Bug Fixes

* **map,admin:** regions in region picker were grayed out ([37cec72](https://github.com/F3-Nation/f3-nation/commit/37cec722b933f6a121283403b3a5eb9fd8900f5e))
