# CHANGELOG

<!-- version list -->

## [2.20.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.19.0...slackbot@2.20.0) (2027-01-02)


### Features

* **api,db,slackbot:** save missing-backblast dismissals through the API ([#2618](https://github.com/F3-Nation/f3-nation/issues/2618)) ([ca3bbc3](https://github.com/F3-Nation/f3-nation/commit/ca3bbc336260a038f958a0d72d75723e01c93655))
* **api,slackbot:** create F3 users through the API ([#2613](https://github.com/F3-Nation/f3-nation/issues/2613)) ([36c3dfb](https://github.com/F3-Nation/f3-nation/commit/36c3dfbcb930c56cf18c6c6a1c63e673d1140358))
* **api,slackbot:** save region details and admins through the API in one step ([#2611](https://github.com/F3-Nation/f3-nation/issues/2611)) ([66eda9d](https://github.com/F3-Nation/f3-nation/commit/66eda9d41acb34bc167caf985ff74007584f4ca6))
* **api:** let a job read automatic achievement rules and save awards in bulk ([#2579](https://github.com/F3-Nation/f3-nation/issues/2579)) ([122f810](https://github.com/F3-Nation/f3-nation/commit/122f810d80d245850e6e8177d3278d7a0b34e0b7))
* **db,api,shared,slackbot:** tables for account merge requests, and a block on retired emails ([#2465](https://github.com/F3-Nation/f3-nation/issues/2465)) ([db28a27](https://github.com/F3-Nation/f3-nation/commit/db28a274dbb78d25ecd4630b9172685919e66a9b))
* **slackbot,api:** base the Gloom Misery Index on the actual temperature ([#2539](https://github.com/F3-Nation/f3-nation/issues/2539)) ([1b644d9](https://github.com/F3-Nation/f3-nation/commit/1b644d939d4d487b78a3493696619bf2c46ac108))
* **slackbot,db:** skip terminal Slack renewals until reinstall ([#2678](https://github.com/F3-Nation/f3-nation/issues/2678)) ([64c1b56](https://github.com/F3-Nation/f3-nation/commit/64c1b5622a5e87abea5842590b41ee7911161ba0))
* **slackbot,db:** track cross-posted backblasts and Q lineups in bot tables ([#2610](https://github.com/F3-Nation/f3-nation/issues/2610)) ([2910db8](https://github.com/F3-Nation/f3-nation/commit/2910db8b95cc2258d594cefe1db40be05b747d98))
* **slackbot:** open the Missing Backblasts list to every PAX ([#2617](https://github.com/F3-Nation/f3-nation/issues/2617)) ([65b2de4](https://github.com/F3-Nation/f3-nation/commit/65b2de4de3e472eac80ce383eb92dcb6f249ab12))


### Bug Fixes

* **slackbot:** keep a slash in a region name from breaking calendar generation ([#2544](https://github.com/F3-Nation/f3-nation/issues/2544)) ([2327a98](https://github.com/F3-Nation/f3-nation/commit/2327a980ffced901ad5c88c46889375d4be91933))
* **slackbot:** keep F3 names from notifying anyone in preblasts and Q lineups ([#2538](https://github.com/F3-Nation/f3-nation/issues/2538)) ([18ec440](https://github.com/F3-Nation/f3-nation/commit/18ec4408944c6f90ecb3a57444d7079f712ca8ee))
* **slackbot:** keep mentions typed by a visiting Q from notifying another region ([#2531](https://github.com/F3-Nation/f3-nation/issues/2531)) ([055247d](https://github.com/F3-Nation/f3-nation/commit/055247df536503f0876638731848f00d02f6fecc))
* **slackbot:** open the Tag achievements form when an achievement has no description ([#2592](https://github.com/F3-Nation/f3-nation/issues/2592)) ([ab55d33](https://github.com/F3-Nation/f3-nation/commit/ab55d3335e3f1a48ee82546222f4c4b9b7e36768))
* **slackbot:** reject blank choices when saving a custom backblast dropdown ([#2560](https://github.com/F3-Nation/f3-nation/issues/2560)) ([34484b5](https://github.com/F3-Nation/f3-nation/commit/34484b5f6c5095b8ec4f29c64d17e129abff3f8b))
* **slackbot:** shorten long button labels so /preblast and /backblast open ([#2586](https://github.com/F3-Nation/f3-nation/issues/2586)) ([3722208](https://github.com/F3-Nation/f3-nation/commit/3722208f5f9de02523289764e33adde588c00ff0)), refs [#2584](https://github.com/F3-Nation/f3-nation/issues/2584)
* **slackbot:** shorten long names in dropdowns and searches so windows open ([#2591](https://github.com/F3-Nation/f3-nation/issues/2591)) ([2e3d079](https://github.com/F3-Nation/f3-nation/commit/2e3d079d1c21e42b9cccf9289267869365de20ff))

## [2.19.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.18.0...slackbot@2.19.0) (2026-12-29)


### Features

* **api,slackbot:** award achievements by hand through the API ([#2289](https://github.com/F3-Nation/f3-nation/issues/2289)) ([15cee00](https://github.com/F3-Nation/f3-nation/commit/15cee00ad84eca0971471c3aa77bd7a27313cd7a))


### Bug Fixes

* **api,slackbot:** reject an unknown or unavailable event tag on an event instance ([#2488](https://github.com/F3-Nation/f3-nation/issues/2488)) ([6982317](https://github.com/F3-Nation/f3-nation/commit/6982317e0853e5bfe77f097e1d4c5c94cbde3fbf))
* **deps:** update python dependencies (non-major) ([#2449](https://github.com/F3-Nation/f3-nation/issues/2449)) ([8b65bb7](https://github.com/F3-Nation/f3-nation/commit/8b65bb75d64666bd8408a09cabf91c61725bcb27))
* **slackbot:** disable PostHog local evaluation to stop the feature-flag warning ([#2491](https://github.com/F3-Nation/f3-nation/issues/2491)) ([#2497](https://github.com/F3-Nation/f3-nation/issues/2497)) ([d94f79d](https://github.com/F3-Nation/f3-nation/commit/d94f79d7f05d67045716ef668c6920217c7830e0))
* **slackbot:** keep a location's map pin in place when it is edited ([#2520](https://github.com/F3-Nation/f3-nation/issues/2520)) ([252a381](https://github.com/F3-Nation/f3-nation/commit/252a3810cfc386d31f43e989a79cab2c3f06b649))
* **slackbot:** keep backblast custom fields of the same type separate ([#2471](https://github.com/F3-Nation/f3-nation/issues/2471)) ([234e39b](https://github.com/F3-Nation/f3-nation/commit/234e39b68b6e63aedc950407660f4cdf02137a45))
* **slackbot:** keep mentions in downrange backblast copies from notifying anyone ([#2506](https://github.com/F3-Nation/f3-nation/issues/2506)) ([c0cc413](https://github.com/F3-Nation/f3-nation/commit/c0cc413f2d5e0a3246b46bcbb4fba8485d44652b))
* **slackbot:** keep whole numbers whole in decimal number inputs ([#2514](https://github.com/F3-Nation/f3-nation/issues/2514)) ([4bf6c33](https://github.com/F3-Nation/f3-nation/commit/4bf6c33f167d0b18f5866a9b63b593ae73c89526))

## [2.18.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.17.2...slackbot@2.18.0) (2026-12-28)


### Features

* **api,slackbot:** backfill home regions through the API ([#2407](https://github.com/F3-Nation/f3-nation/issues/2407)) ([df8d090](https://github.com/F3-Nation/f3-nation/commit/df8d090928baae50d20ea06fc46a23c288c975b9))
* **api,slackbot:** reassign PAXminer events through the API ([#2272](https://github.com/F3-Nation/f3-nation/issues/2272)) ([b3b2a18](https://github.com/F3-Nation/f3-nation/commit/b3b2a18dc6c42fa2015756988d4dd7241714320e))
* **ci,infra,release:** require a team approval before each Staging deploy ([#2336](https://github.com/F3-Nation/f3-nation/issues/2336)) ([7e95913](https://github.com/F3-Nation/f3-nation/commit/7e95913edec0ab7178c78fb069eceb8d787a5fd0))
* **slackbot:** let regions disable preblast reminders ([#2418](https://github.com/F3-Nation/f3-nation/issues/2418)) ([999f6f8](https://github.com/F3-Nation/f3-nation/commit/999f6f807889d1321f9b8731ff3c2e88450157c0))
* **slackbot:** restrict manual awards to region admins ([#2383](https://github.com/F3-Nation/f3-nation/issues/2383)) ([667f365](https://github.com/F3-Nation/f3-nation/commit/667f3655b01210b072dd7392dadaf030d1f6a731))
* **slackbot:** write another region's backblast from your own Slack ([#2184](https://github.com/F3-Nation/f3-nation/issues/2184)) ([120bd02](https://github.com/F3-Nation/f3-nation/commit/120bd0228be8d6108c02380a8fc135d92e75891b))


### Bug Fixes

* **api,me,slackbot:** offer only eligible home regions ([#2415](https://github.com/F3-Nation/f3-nation/issues/2415)) ([bd876e3](https://github.com/F3-Nation/f3-nation/commit/bd876e3f27ca18e507a35c6007f55d6b84406d3f))
* **api:** reject an invalid event instance date instead of returning a 500 ([#2413](https://github.com/F3-Nation/f3-nation/issues/2413)) ([a003eaf](https://github.com/F3-Nation/f3-nation/commit/a003eaf2e18ec1d936f70a7bf4efb10210a6ee40))
* **api:** reject an unknown event type on an event instance instead of returning a 500 ([#2440](https://github.com/F3-Nation/f3-nation/issues/2440)) ([02328fd](https://github.com/F3-Nation/f3-nation/commit/02328fdc6db961b69f2c81b4b764a7bf6b09bce2))
* **api:** restrict Co-Q assignments to event leaders and org editors ([#2273](https://github.com/F3-Nation/f3-nation/issues/2273)) ([d65c5e9](https://github.com/F3-Nation/f3-nation/commit/d65c5e96662af06b5f45fe282a5f944f474cf2a2))
* **map,api:** show the next date for non-weekly workouts ([#2416](https://github.com/F3-Nation/f3-nation/issues/2416)) ([923847e](https://github.com/F3-Nation/f3-nation/commit/923847e730b98448a72cec839f446e9cdf517569))
* **slackbot,api:** keep an AO's contact details when it is edited in Slack ([#2419](https://github.com/F3-Nation/f3-nation/issues/2419)) ([3ea08a4](https://github.com/F3-Nation/f3-nation/commit/3ea08a44c4f49eff8bf6f5ffb2f98d4630e7e4b4))
* **slackbot,api:** preserve the current AO and event types on backblast saves ([#2414](https://github.com/F3-Nation/f3-nation/issues/2414)) ([ca3cf82](https://github.com/F3-Nation/f3-nation/commit/ca3cf82911c7731b4e2075dd9e13d3d1454a806c))
* **slackbot:** escape achievement text in Slack mrkdwn ([#2302](https://github.com/F3-Nation/f3-nation/issues/2302)) ([af86648](https://github.com/F3-Nation/f3-nation/commit/af866482e29902a8c1e36738f2a97783d71319a1))
* **slackbot:** join mapped AO channels when preblast verification requires it ([#2254](https://github.com/F3-Nation/f3-nation/issues/2254)) ([cf3ae35](https://github.com/F3-Nation/f3-nation/commit/cf3ae35859c28046871580afd50546d3e258ab04))
* **slackbot:** redraw the preblast after an HC from Nearby Special Events ([#2204](https://github.com/F3-Nation/f3-nation/issues/2204)) ([56c3727](https://github.com/F3-Nation/f3-nation/commit/56c3727153f2d3a0e8e693bc83d9924cee5e863b))
* **slackbot:** rename loop variable shadowing sqlalchemy's text import ([#2454](https://github.com/F3-Nation/f3-nation/issues/2454)) ([b512513](https://github.com/F3-Nation/f3-nation/commit/b5125137eb8928f880cbd349316d807766fef7fd))
* **slackbot:** save unchecked "Do not send auto-preblasts" when editing a series ([#2339](https://github.com/F3-Nation/f3-nation/issues/2339)) ([d86728f](https://github.com/F3-Nation/f3-nation/commit/d86728f074d1a77bc33725dfca4c1e8e32c81b86))
* **slackbot:** send preblasts scheduled for midnight at midnight ([#2445](https://github.com/F3-Nation/f3-nation/issues/2445)) ([cf8764e](https://github.com/F3-Nation/f3-nation/commit/cf8764e2438623fd5ee8c19d8a468a8dd7d98c53)), refs [#2420](https://github.com/F3-Nation/f3-nation/issues/2420)

## [2.17.2](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.17.1...slackbot@2.17.2) (2026-12-23)


### Bug Fixes

* **admin,slackbot:** confirm recurring workout end dates ([#2210](https://github.com/F3-Nation/f3-nation/issues/2210)) ([524e536](https://github.com/F3-Nation/f3-nation/commit/524e53647184522baa979434bd1bc855af7952d5))
* **api,db:** preserve Q assignments when series end dates change ([#2213](https://github.com/F3-Nation/f3-nation/issues/2213)) ([46a0aae](https://github.com/F3-Nation/f3-nation/commit/46a0aae48854bcb28794531ae8140b4d57db45ca))
* **slackbot,api:** preserve concurrent event edits on backblast saves ([#2274](https://github.com/F3-Nation/f3-nation/issues/2274)) ([4169614](https://github.com/F3-Nation/f3-nation/commit/41696142598dc9f5d65f756bb2bd615079414292))
* **slackbot:** ignore unknown keys in stored Slack settings instead of rejecting the region ([#2198](https://github.com/F3-Nation/f3-nation/issues/2198)) ([a41bbb2](https://github.com/F3-Nation/f3-nation/commit/a41bbb21720700d15d4792e5fcf357e8a79eee9d))
* **slackbot:** offer the posts_at_ao metric in the achievement form ([#2253](https://github.com/F3-Nation/f3-nation/issues/2253)) ([a57b53a](https://github.com/F3-Nation/f3-nation/commit/a57b53a6d34888f509c17e64537b49634979062f))
* **slackbot:** persist only bot_log_channel when setting up the bot log channel ([#2197](https://github.com/F3-Nation/f3-nation/issues/2197)) ([ade8459](https://github.com/F3-Nation/f3-nation/commit/ade84598570277e30d27c02c0ba2408d6ee5164b))

## [2.17.1](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.17.0...slackbot@2.17.1) (2026-12-21)


### Bug Fixes

* **slackbot:** retire superseded preblasts and check live attendance ([#2211](https://github.com/F3-Nation/f3-nation/issues/2211)) ([8112dfd](https://github.com/F3-Nation/f3-nation/commit/8112dfd08625b88a47bad982b877c6e82f5e4be2))

## [2.17.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.16.0...slackbot@2.17.0) (2026-12-17)


### Features

* **slackbot:** make the Gloom Misery Index opt-in and show only its number ([#2183](https://github.com/F3-Nation/f3-nation/issues/2183)) ([70a34d0](https://github.com/F3-Nation/f3-nation/commit/70a34d0ecac5e3d8fef265e63c95402c0960986a))


### Bug Fixes

* **slackbot:** fit preblast dropdown labels within Slack limits ([#2104](https://github.com/F3-Nation/f3-nation/issues/2104)) ([01e3f6a](https://github.com/F3-Nation/f3-nation/commit/01e3f6a5677954fba46b32284d8d3ada3ec63375))
* **slackbot:** fix destination spelling in general settings modal ([#2148](https://github.com/F3-Nation/f3-nation/issues/2148)) ([#2155](https://github.com/F3-Nation/f3-nation/issues/2155)) ([530a17a](https://github.com/F3-Nation/f3-nation/commit/530a17a2847f804c5021a8de81b538e97f0ec4f9))
* **slackbot:** keep AO and F-indicator filter clauses when editing an achievement in Slack ([#2101](https://github.com/F3-Nation/f3-nation/issues/2101)) ([c3c21ea](https://github.com/F3-Nation/f3-nation/commit/c3c21eae4493edea7783a11427faff976c279875))
* **slackbot:** leave closed events out of the region's Special Events list ([#2151](https://github.com/F3-Nation/f3-nation/issues/2151)) ([8eac23c](https://github.com/F3-Nation/f3-nation/commit/8eac23c89489eb19f71f821dc4daa04e0e40f97a))

## [2.16.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.15.0...slackbot@2.16.0) (2026-12-12)


### Features

* **api,slackbot,db:** manage achievement definitions through the API ([#2038](https://github.com/F3-Nation/f3-nation/issues/2038)) ([35a1952](https://github.com/F3-Nation/f3-nation/commit/35a1952b7f4b844030a1be27583b973e6fa4c73d))
* **api,slackbot,db:** store Strava connections through the API ([#2077](https://github.com/F3-Nation/f3-nation/issues/2077)) ([347a36e](https://github.com/F3-Nation/f3-nation/commit/347a36e8a0614ee591d2cb82d908a4030525902a))
* **api,slackbot:** save a backblast and capture its weather through the API ([#2091](https://github.com/F3-Nation/f3-nation/issues/2091)) ([ce3e4bc](https://github.com/F3-Nation/f3-nation/commit/ce3e4bc092500a97a5d03671cba702a992243ca6))
* **api,slackbot:** save Slack profile edits through the API as the member ([#1873](https://github.com/F3-Nation/f3-nation/issues/1873)) ([0755664](https://github.com/F3-Nation/f3-nation/commit/07556647a93e468b2277ae34aae0d4c2c05215be))
* **slackbot:** add a "Send only if no Q" automated preblast option ([#2064](https://github.com/F3-Nation/f3-nation/issues/2064)) ([3039ec6](https://github.com/F3-Nation/f3-nation/commit/3039ec6f3da9a7b528543734b24cdcd7de45d01b))
* **slackbot:** capture weather and Gloom Misery Index on backblasts ([#1946](https://github.com/F3-Nation/f3-nation/issues/1946)) ([304eaf9](https://github.com/F3-Nation/f3-nation/commit/304eaf95eb3c884232869eaa2a14050538587f54))
* **slackbot:** edit another region's preblast from your own Slack ([#1973](https://github.com/F3-Nation/f3-nation/issues/1973)) ([672260c](https://github.com/F3-Nation/f3-nation/commit/672260c61da9c793886e6cc411366a3c4af52bc1))
* **slackbot:** optionally repost changed calendar images ([#2098](https://github.com/F3-Nation/f3-nation/issues/2098)) ([8c36482](https://github.com/F3-Nation/f3-nation/commit/8c3648275055494c81caaa3e9d6f82891adcea33))
* **slackbot:** per-AO Q lineup settings, two-week and open-slot lineups ([#2069](https://github.com/F3-Nation/f3-nation/issues/2069)) ([7566d2e](https://github.com/F3-Nation/f3-nation/commit/7566d2e3da4daaa9e63126381aa172e669f40e30))
* **slackbot:** report errors to PostHog error tracking ([#1931](https://github.com/F3-Nation/f3-nation/issues/1931)) ([7b70b86](https://github.com/F3-Nation/f3-nation/commit/7b70b869e76e4d15595a5179b334d8c88dc11562))
* **slackbot:** save the "Yes, switch!" home region through the API as the member ([#2011](https://github.com/F3-Nation/f3-nation/issues/2011)) ([6cc3321](https://github.com/F3-Nation/f3-nation/commit/6cc332100ddec2db40e98e22c28930899cdebf0a))
* **slackbot:** show special events on Calendar Images and own region in Nearby ([#2066](https://github.com/F3-Nation/f3-nation/issues/2066)) ([e4f014b](https://github.com/F3-Nation/f3-nation/commit/e4f014b8fa2fc78e6f1af4970b1163571cb2ea38))


### Bug Fixes

* **db,api,slackbot,db-python:** allow one planned Q per event instance ([#1991](https://github.com/F3-Nation/f3-nation/issues/1991)) ([ee1ceb7](https://github.com/F3-Nation/f3-nation/commit/ee1ceb734015ca708ac75d2e7dffd56442042eb1))
* **slackbot:** align Q reminder preblast promise with q_only send gate ([#2086](https://github.com/F3-Nation/f3-nation/issues/2086)) ([a1e67f1](https://github.com/F3-Nation/f3-nation/commit/a1e67f1752d1b9f8287ca81d320a46927db4f6af))
* **slackbot:** alphabetize preblast and backblast dropdowns ([#1917](https://github.com/F3-Nation/f3-nation/issues/1917)) ([77ccac9](https://github.com/F3-Nation/f3-nation/commit/77ccac97050e9bc600277efa61981da52df94e64))
* **slackbot:** build special-events list when org meta is null ([#2085](https://github.com/F3-Nation/f3-nation/issues/2085)) ([d06b0b7](https://github.com/F3-Nation/f3-nation/commit/d06b0b7a10877996f2e3620d8382e1c1da1b1354))
* **slackbot:** clear explicitly emptied AO descriptions ([#1958](https://github.com/F3-Nation/f3-nation/issues/1958)) ([ee7aa87](https://github.com/F3-Nation/f3-nation/commit/ee7aa8771f78d5277bfd1e8662840453fd482275))
* **slackbot:** keep events whose Q has no F3 name out of the open-Q filter ([#1943](https://github.com/F3-Nation/f3-nation/issues/1943)) ([f89352a](https://github.com/F3-Nation/f3-nation/commit/f89352a59d8fafe478ef9935c0c97bdbd396584a))
* **slackbot:** leave closed events out of Missing Backblasts ([#1956](https://github.com/F3-Nation/f3-nation/issues/1956)) ([fe2ea77](https://github.com/F3-Nation/f3-nation/commit/fe2ea7779c3dbf786fc655dec0a90f5e7bf4a3ec))
* **slackbot:** leave deleted event types out of the Calendar Home filter ([#1933](https://github.com/F3-Nation/f3-nation/issues/1933)) ([90ef48b](https://github.com/F3-Nation/f3-nation/commit/90ef48bad011e031dce00e671420bc91f4e7502a))
* **slackbot:** log the Slack error when the bot can't join the Q lineup channel ([#1940](https://github.com/F3-Nation/f3-nation/issues/1940)) ([e50d42c](https://github.com/F3-Nation/f3-nation/commit/e50d42cac38dca3739a2fbafb08ce9a7a22c1ac5))
* **slackbot:** offer only eligible home regions in nudges ([#2018](https://github.com/F3-Nation/f3-nation/issues/2018)) ([c1f6080](https://github.com/F3-Nation/f3-nation/commit/c1f60801aae8eefcfe84df3ec3c748067b06e718))
* **slackbot:** post rich-text-only preblasts at the scheduled preblast time ([#2095](https://github.com/F3-Nation/f3-nation/issues/2095)) ([588a193](https://github.com/F3-Nation/f3-nation/commit/588a193c8da36da2e8490e35b2e0fe2478c3ab7c))
* **slackbot:** read achievement metrics from real tables and unschedule the award job ([#2065](https://github.com/F3-Nation/f3-nation/issues/2065)) ([61f51ce](https://github.com/F3-Nation/f3-nation/commit/61f51ceb13463778c0a3294d17a17cf69ad3307c))
* **slackbot:** record the replacement preblast Home posts when an update fails ([#1927](https://github.com/F3-Nation/f3-nation/issues/1927)) ([961e980](https://github.com/F3-Nation/f3-nation/commit/961e980bdc1f5ad540829d1c69a776547f7a9cc6))
* **slackbot:** say what's missing when an event type can't be saved ([#1941](https://github.com/F3-Nation/f3-nation/issues/1941)) ([33ab6b3](https://github.com/F3-Nation/f3-nation/commit/33ab6b362ebbb05abfe220ed217d4127d39839a3))
* **slackbot:** snapshot SLACK_USERS before iterating in Positions lookup ([#1926](https://github.com/F3-Nation/f3-nation/issues/1926)) ([7568467](https://github.com/F3-Nation/f3-nation/commit/75684678ce8baedaaa9fedb5a8a91355635afbfd))
* **slackbot:** write a single attendance type per record ([#1990](https://github.com/F3-Nation/f3-nation/issues/1990)) ([4cc6053](https://github.com/F3-Nation/f3-nation/commit/4cc6053d02a93b92ebede3d67778edc9618f58b5))

## [2.15.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.14.0...slackbot@2.15.0) (2026-12-01)


### Features

* **slackbot:** save Calendar Home filters as my default view ([#1910](https://github.com/F3-Nation/f3-nation/issues/1910)) ([afa9e43](https://github.com/F3-Nation/f3-nation/commit/afa9e4308e9e0c9562d7a5daed28a6483b9b3f9e))


### Bug Fixes

* **deps:** update python dependencies (non-major) ([#1905](https://github.com/F3-Nation/f3-nation/issues/1905)) ([6a8ddc6](https://github.com/F3-Nation/f3-nation/commit/6a8ddc687d7d9c809a07610bc9f12c9c353a5fd6))
* **slackbot,github:** keep Staging calendar images out of Production's bucket ([#1897](https://github.com/F3-Nation/f3-nation/issues/1897)) ([5fbf1dc](https://github.com/F3-Nation/f3-nation/commit/5fbf1dcad01da94b7cf01307202fca5583df0739))
* **slackbot:** allow clearing preblast location field on mobile ([#1789](https://github.com/F3-Nation/f3-nation/issues/1789)) ([2eb8aa5](https://github.com/F3-Nation/f3-nation/commit/2eb8aa580288ffcccbbb0187353a39e14d04fd0c))
* **slackbot:** fail the achievement job when its Slack announcements fail ([#1824](https://github.com/F3-Nation/f3-nation/issues/1824)) ([e19dccd](https://github.com/F3-Nation/f3-nation/commit/e19dccde9d1b605da6b5e2fe0bf17f0363e12345))


### Performance Improvements

* **slackbot:** find Calendar Home events through the org_id index ([#1912](https://github.com/F3-Nation/f3-nation/issues/1912)) ([14df4d0](https://github.com/F3-Nation/f3-nation/commit/14df4d03007106fa803ab8f9ab8ce7f1579d17e4))

## [2.14.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.13.0...slackbot@2.14.0) (2026-11-29)


### Features

* **api,slackbot,db,shared,admin:** accept API calls made on behalf of an F3 user ([#1868](https://github.com/F3-Nation/f3-nation/issues/1868)) ([9091836](https://github.com/F3-Nation/f3-nation/commit/90918367665228f4cc8130f9a8a4f2da35429bd8))
* **slackbot:** add hourly Slack token refresh and conversion/re-key CLIs ([#1620](https://github.com/F3-Nation/f3-nation/issues/1620)) ([8b32fd2](https://github.com/F3-Nation/f3-nation/commit/8b32fd2f058b70800fb0c9e62d87d14419ecab51))
* **slackbot:** cleaner Calendar Home layout with paging and collapsible filters ([#1759](https://github.com/F3-Nation/f3-nation/issues/1759)) ([d305fb3](https://github.com/F3-Nation/f3-nation/commit/d305fb320cec21ed9118386259a565c3f190fad1))
* **slackbot:** show nearby and searched regions' events on calendar home ([#1871](https://github.com/F3-Nation/f3-nation/issues/1871)) ([334c1a8](https://github.com/F3-Nation/f3-nation/commit/334c1a8799ac2075d928daf74b53f2fc672a5954))


### Bug Fixes

* **slackbot:** log inner scheduled-job errors without exception payloads ([#1820](https://github.com/F3-Nation/f3-nation/issues/1820)) ([280ebd1](https://github.com/F3-Nation/f3-nation/commit/280ebd1fe28fac61b6df6f6e82190f37c451ac2a))
* **slackbot:** require recent attendance for anniversaries ([#1811](https://github.com/F3-Nation/f3-nation/issues/1811)) ([8068bde](https://github.com/F3-Nation/f3-nation/commit/8068bdedef8dfe7357b65056c5c972708bf03c6e))
* **slackbot:** stop cache-refresh stampede and fix SMTP hang and Home Take Q errors ([#1847](https://github.com/F3-Nation/f3-nation/issues/1847)) ([c4eabad](https://github.com/F3-Nation/f3-nation/commit/c4eabada9364fbb7d19d88e998d35c422b23d913))

## [2.13.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.12.0...slackbot@2.13.0) (2026-11-24)


### Features

* **slackbot,api,db:** read Slack bot tokens through one rotation-ready store ([#1619](https://github.com/F3-Nation/f3-nation/issues/1619)) ([646827b](https://github.com/F3-Nation/f3-nation/commit/646827b6f226035292fdb97331e5a9f9f8b37d16))


### Bug Fixes

* **deps:** update python dependencies (non-major) ([#1782](https://github.com/F3-Nation/f3-nation/issues/1782)) ([d19751a](https://github.com/F3-Nation/f3-nation/commit/d19751a29733d7152ef1815372712f5dc8b215df))
* **slackbot:** send each FNG reminder once and keep emails out of FNG error logs ([#1408](https://github.com/F3-Nation/f3-nation/issues/1408)) ([0a636ca](https://github.com/F3-Nation/f3-nation/commit/0a636ca447132bc2f0e712b3af960a28b7a4cd05))

## [2.12.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.11.0...slackbot@2.12.0) (2026-11-17)


### Features

* **slackbot:** store files in the local GCS emulator in local dev ([#1425](https://github.com/F3-Nation/f3-nation/issues/1425)) ([d128b0f](https://github.com/F3-Nation/f3-nation/commit/d128b0ffb1873b279229c5e3ca20d07319379a6e))
* **slackbot:** store preblast photos in event image storage ([#1419](https://github.com/F3-Nation/f3-nation/issues/1419)) ([921281d](https://github.com/F3-Nation/f3-nation/commit/921281da43576703d1e74c119eaa875fde851246))


### Bug Fixes

* **api:** allow source admins to correct member home regions ([#1612](https://github.com/F3-Nation/f3-nation/issues/1612)) ([986faa5](https://github.com/F3-Nation/f3-nation/commit/986faa54a7490b8dc8412a4f76f3b4d83f52c0a2))
* **deps:** update python dependencies (non-major) ([#1465](https://github.com/F3-Nation/f3-nation/issues/1465)) ([a416306](https://github.com/F3-Nation/f3-nation/commit/a41630638e8eb83c27fdb50246c3ed34ebad91b8))
* **deps:** update python dependencies (non-major) ([#1472](https://github.com/F3-Nation/f3-nation/issues/1472)) ([ffa307e](https://github.com/F3-Nation/f3-nation/commit/ffa307e7db7136fa86784f01b464fb9abed63646))
* **deps:** update python dependencies (non-major) ([#1700](https://github.com/F3-Nation/f3-nation/issues/1700)) ([648912e](https://github.com/F3-Nation/f3-nation/commit/648912e085c616177fc840defaf05c3e69c3cf9b))
* **repo:** prevent cached Python missing-tool skips ([#1459](https://github.com/F3-Nation/f3-nation/issues/1459)) ([8726631](https://github.com/F3-Nation/f3-nation/commit/872663132125e957eb28dbc3e1794a7e0f996a88))
* **slackbot,repo:** move local health port off region-pages' 3006 ([#1426](https://github.com/F3-Nation/f3-nation/issues/1426)) ([45c16c3](https://github.com/F3-Nation/f3-nation/commit/45c16c3501a0feff4b21713bbc5c0d35c5906486))
* **slackbot:** fix /fng invite emails when the saved invite link isn't a bare URL ([#1608](https://github.com/F3-Nation/f3-nation/issues/1608)) ([1a1d8b8](https://github.com/F3-Nation/f3-nation/commit/1a1d8b80fd9d2a551c174f56f8abf5ad6f73a9d7))
* **slackbot:** keep manual hourly runs from parsing achievement CLI flags ([#1638](https://github.com/F3-Nation/f3-nation/issues/1638)) ([a90f2cd](https://github.com/F3-Nation/f3-nation/commit/a90f2cd6d5074067073c0e365543d19e8733ceb3))
* **slackbot:** omit empty calendar special-event sections ([#1477](https://github.com/F3-Nation/f3-nation/issues/1477)) ([f2a5f7f](https://github.com/F3-Nation/f3-nation/commit/f2a5f7f0c2a21b12420ea24079d1e1813e4adfe8))
* **slackbot:** preserve punctuation in welcome email subjects ([#1438](https://github.com/F3-Nation/f3-nation/issues/1438)) ([56c9f2b](https://github.com/F3-Nation/f3-nation/commit/56c9f2b0ac47ce182f01cd5a604db1e6c4f72e06))
* **slackbot:** prevent duplicate Q messages with workspace identities ([#1505](https://github.com/F3-Nation/f3-nation/issues/1505)) ([2b0ceff](https://github.com/F3-Nation/f3-nation/commit/2b0ceff18aa832a34a77903a7dc173bff03d2168))
* **slackbot:** prevent race condition timeout in calendar refresh test ([#1489](https://github.com/F3-Nation/f3-nation/issues/1489)) ([08151ba](https://github.com/F3-Nation/f3-nation/commit/08151baee0f5e28ee863cc3232382b9d325e759f))
* **slackbot:** redact hourly runner exception details ([#1589](https://github.com/F3-Nation/f3-nation/issues/1589)) ([454bef3](https://github.com/F3-Nation/f3-nation/commit/454bef347b0ae527708e730d21c3c691b0146ec0))
* **slackbot:** render monthly summary charts without mplcyberpunk ([#1503](https://github.com/F3-Nation/f3-nation/issues/1503)) ([e42792c](https://github.com/F3-Nation/f3-nation/commit/e42792c590c174a29b093281dac11040883f51f5))

## [2.11.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.10.0...slackbot@2.11.0) (2026-10-29)


### Features

* **region-pages:** migrate region pages into the monorepo ([#1355](https://github.com/F3-Nation/f3-nation/issues/1355)) ([4ecc49c](https://github.com/F3-Nation/f3-nation/commit/4ecc49cc1cf622d1397df4251f57128c4fe8b097))
* **slackbot:** tell an FNG's battle buddy when he joins Slack, remind until he does ([#1388](https://github.com/F3-Nation/f3-nation/issues/1388)) ([fcd22dd](https://github.com/F3-Nation/f3-nation/commit/fcd22ddc2f8c72fcadd805b04d8f82fbf1e639d5))


### Bug Fixes

* **deps:** pin dependencies ([#1389](https://github.com/F3-Nation/f3-nation/issues/1389)) ([f16af61](https://github.com/F3-Nation/f3-nation/commit/f16af61d0dcd0869971d659e1cd5dd198c185570))
* **slackbot:** /fng asks who brought the FNG instead of assuming the buddy ([#1353](https://github.com/F3-Nation/f3-nation/issues/1353)) ([35f2ce1](https://github.com/F3-Nation/f3-nation/commit/35f2ce1f9d00bf16d5b71a5acf3af6e5641545a0))
* **slackbot:** ignore HC/Un-HC clicks from the event's Q or Co-Q ([#1416](https://github.com/F3-Nation/f3-nation/issues/1416)) ([f86e31f](https://github.com/F3-Nation/f3-nation/commit/f86e31fcc40e3b0c1123d48a87071e3d30bf01d9))
* **slackbot:** link cached Slack users that have no F3 user in get_user ([#1396](https://github.com/F3-Nation/f3-nation/issues/1396)) ([98541f6](https://github.com/F3-Nation/f3-nation/commit/98541f64b64015121cf52d999b8f175d027a7264))
* **slackbot:** report emergency notification outcomes ([#1362](https://github.com/F3-Nation/f3-nation/issues/1362)) ([efd8401](https://github.com/F3-Nation/f3-nation/commit/efd8401879ca61c5710e3bd878a53b7a5f7d1166))

## [2.10.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.9.0...slackbot@2.10.0) (2026-10-23)


### Features

* **slackbot:** add /fng to sign up a new PAX ([#1224](https://github.com/F3-Nation/f3-nation/issues/1224)) ([3ae6695](https://github.com/F3-Nation/f3-nation/commit/3ae6695bfc036e34d490c93ea3423140f4408b02))


### Bug Fixes

* **api,shared:** parse REST Boolean inputs explicitly ([#1252](https://github.com/F3-Nation/f3-nation/issues/1252)) ([5136da6](https://github.com/F3-Nation/f3-nation/commit/5136da69dc08445cea4d55abac5891f59a75c7bf))
* **deps:** update python dependencies and CA bundles ([#1325](https://github.com/F3-Nation/f3-nation/issues/1325)) ([3cc6edf](https://github.com/F3-Nation/f3-nation/commit/3cc6edf62b97c03a232523d65b99fa052f57b9fc))
* **slackbot:** downrange and connect optimizations ([#1370](https://github.com/F3-Nation/f3-nation/issues/1370)) ([50ae512](https://github.com/F3-Nation/f3-nation/commit/50ae512496ed9b689fb13dbc5ac74e3f2eb1ffc8))
* **slackbot:** route shared email through configured SMTP ([#1276](https://github.com/F3-Nation/f3-nation/issues/1276)) ([014c644](https://github.com/F3-Nation/f3-nation/commit/014c644982cf3a150d4db0249124b6f6cdcefd0f))


### Performance Improvements

* **slackbot:** addressing high db spikes on calendar query ([#1270](https://github.com/F3-Nation/f3-nation/issues/1270)) ([1715159](https://github.com/F3-Nation/f3-nation/commit/1715159fe6c5cd9d9df8e869ed2929a51ef0f338))

## [2.9.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.8.0...slackbot@2.9.0) (2026-10-14)


### Features

* **slackbot:** bound the Slack bot's database connection pool ([#1120](https://github.com/F3-Nation/f3-nation/issues/1120)) ([0e553b8](https://github.com/F3-Nation/f3-nation/commit/0e553b8690638058e4e79177932b957d7796bdfe))


### Bug Fixes

* **deps:** update python dependencies (non-major) ([#1214](https://github.com/F3-Nation/f3-nation/issues/1214)) ([d2f6e95](https://github.com/F3-Nation/f3-nation/commit/d2f6e950ce1b94a573b27852eb24a83629c0ff2d))
* **slackbot:** regenerate stale calendar images ([#1139](https://github.com/F3-Nation/f3-nation/issues/1139)) ([48f3730](https://github.com/F3-Nation/f3-nation/commit/48f37307e6f703b245c325043bb2b0aedc62696d))
* **slackbot:** restore confirmation dialogs ([#1193](https://github.com/F3-Nation/f3-nation/issues/1193)) ([f6422d2](https://github.com/F3-Nation/f3-nation/commit/f6422d25d93957c7a2f40db5329c1c331e8e172b))

## [2.8.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.7.0...slackbot@2.8.0) (2026-10-06)


### Features

* **api,admin,map,slackbot:** tighten pageSize cap to 100, migrate unpaginated consumers ([#912](https://github.com/F3-Nation/f3-nation/issues/912)) ([b616753](https://github.com/F3-Nation/f3-nation/commit/b61675315b75d02164a3c0c891b4abb4424b870b))
* **slackbot:** add F3versary announcements ([#943](https://github.com/F3-Nation/f3-nation/issues/943)) ([65c080e](https://github.com/F3-Nation/f3-nation/commit/65c080e3f50114aaea520fca95c7a945938aa3a7))
* **slackbot:** added PII obfuscation for non-prod environments ([#1101](https://github.com/F3-Nation/f3-nation/issues/1101)) ([4a842b8](https://github.com/F3-Nation/f3-nation/commit/4a842b8f256cb812fed4437cae16ab00f490ce47))
* **slackbot:** remove _expanded view dependencies ([#1069](https://github.com/F3-Nation/f3-nation/issues/1069)) ([56ccb26](https://github.com/F3-Nation/f3-nation/commit/56ccb260485ef4bddbef208682e8c9f3e863aab3))


### Bug Fixes

* **deps:** update dependency requests-oauthlib to v2 ([#1100](https://github.com/F3-Nation/f3-nation/issues/1100)) ([a439e69](https://github.com/F3-Nation/f3-nation/commit/a439e6955caa5b16635ebc99ddef4e4f5594d88b))
* **deps:** update python dependencies (non-major) ([#1162](https://github.com/F3-Nation/f3-nation/issues/1162)) ([4c09c3b](https://github.com/F3-Nation/f3-nation/commit/4c09c3b040aa51b569599eb0a718578750cf18b8))
* **slackbot:** exclude inactive event types from backblast picker ([#1164](https://github.com/F3-Nation/f3-nation/issues/1164)) ([4e8514a](https://github.com/F3-Nation/f3-nation/commit/4e8514a39f50bfa833fc6320abc802b75353bc93))
* **slackbot:** fixing Kotter Report's remove-after default behavior ([#1116](https://github.com/F3-Nation/f3-nation/issues/1116)) ([d908f18](https://github.com/F3-Nation/f3-nation/commit/d908f18f50e0fe8675b18c2d40d09d3064f21219))

## [2.7.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.6.0...slackbot@2.7.0) (2026-09-27)


### Features

* **slackbot:** add more snarky comments to hc's ([#1062](https://github.com/F3-Nation/f3-nation/issues/1062)) ([7558b29](https://github.com/F3-Nation/f3-nation/commit/7558b2903863f18f2f959561d45a5736c9ac5aff))

## [2.6.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.5.1...slackbot@2.6.0) (2026-09-23)


### Features

* **shared,db,db-python,admin:** add territory organization type ([#1025](https://github.com/F3-Nation/f3-nation/issues/1025)) ([75996ba](https://github.com/F3-Nation/f3-nation/commit/75996ba4e1020fc499bae19d21a7b9d5cc046f78))

## [2.5.1](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.5.0...slackbot@2.5.1) (2026-09-16)


### Bug Fixes

* **deps:** update dependency pillow-heif to &gt;=1.7.0,&lt;1.8.0 ([#1009](https://github.com/F3-Nation/f3-nation/issues/1009)) ([aa4958d](https://github.com/F3-Nation/f3-nation/commit/aa4958d72098a03206c8649e8234e05512e5bdf8))
* **slackbot, api:** persisting tags on series and allowing removal ([#979](https://github.com/F3-Nation/f3-nation/issues/979)) ([807630d](https://github.com/F3-Nation/f3-nation/commit/807630d961b09d9934b7deac33aafc927135173c))
* **slackbot:** fixing calendar send script pandas error ([#990](https://github.com/F3-Nation/f3-nation/issues/990)) ([47bf01f](https://github.com/F3-Nation/f3-nation/commit/47bf01f9f55d38e1d356a132a7e9a9029abb9099))

## [2.5.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.4.3...slackbot@2.5.0) (2026-09-11)


### Features

* **slackbot:** configurable 2 or 3 week calendar display ([#829](https://github.com/F3-Nation/f3-nation/issues/829)) ([1ba2dd5](https://github.com/F3-Nation/f3-nation/commit/1ba2dd52d06996a9bece59c777b491d1d613005e))
* **slackbot:** now setting `seriesException=different-time` on time change ([#989](https://github.com/F3-Nation/f3-nation/issues/989)) ([cd5008e](https://github.com/F3-Nation/f3-nation/commit/cd5008e3275d1e44194b22f35a37e0a7a5217960))


### Bug Fixes

* **deps:** update python dependencies (non-major) ([#959](https://github.com/F3-Nation/f3-nation/issues/959)) ([7f45d87](https://github.com/F3-Nation/f3-nation/commit/7f45d876ab3c2d587feb84098d9d7ed2436527e3))

## [2.4.3](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.4.2...slackbot@2.4.3) (2026-09-10)


### Bug Fixes

* **slackbot:** temporarily disable broken confirmation dialogs ([#985](https://github.com/F3-Nation/f3-nation/issues/985)) ([8a51eb3](https://github.com/F3-Nation/f3-nation/commit/8a51eb31c16106d265a4339d42b8ce85c23cd326))

## [2.4.2](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.4.1...slackbot@2.4.2) (2026-09-10)


### Bug Fixes

* **ci:** resolve Cloud Run job image digest using exact tag match via jq ([#982](https://github.com/F3-Nation/f3-nation/issues/982)) ([c884180](https://github.com/F3-Nation/f3-nation/commit/c884180e6d9f52dfe822a1a74e5e569d25fe44ce))

## [2.4.1](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.4.0...slackbot@2.4.1) (2026-09-10)


### Bug Fixes

* **slackbot, analytics:** hotfix for a couple of build steps ([#975](https://github.com/F3-Nation/f3-nation/issues/975)) ([46eebb7](https://github.com/F3-Nation/f3-nation/commit/46eebb711aad369dff38dad208da813fb3c6c9cd))

## [2.4.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.3.2...slackbot@2.4.0) (2026-09-08)


### Features

* **admin:** add event tags and instances management modals ([#493](https://github.com/F3-Nation/f3-nation/issues/493)) ([f80ce91](https://github.com/F3-Nation/f3-nation/commit/f80ce91edc00de91d2f1c8c12a557d883fadfac8))
* **repo:** added analytics app ([#800](https://github.com/F3-Nation/f3-nation/issues/800)) ([f7c5123](https://github.com/F3-Nation/f3-nation/commit/f7c512377d93f051495a1ab8ca793af13f3667ec))


### Bug Fixes

* **deps:** update python dependencies (non-major) ([#861](https://github.com/F3-Nation/f3-nation/issues/861)) ([419ac1e](https://github.com/F3-Nation/f3-nation/commit/419ac1eb5c93c8d472f1f03362e1440d8278594e))

## [2.3.2](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.3.1...slackbot@2.3.2) (2026-08-27)


### Bug Fixes

* **slackbot:** fixing HC button on non-default channel posting ([#895](https://github.com/F3-Nation/f3-nation/issues/895)) ([aa3fac7](https://github.com/F3-Nation/f3-nation/commit/aa3fac7eebacfe764cb035a9d37ecb516cd798f1))

## [2.3.1](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.3.0...slackbot@2.3.1) (2026-08-25)


### Bug Fixes

* **slackbot:** prevent calendar modal block overflow ([#881](https://github.com/F3-Nation/f3-nation/issues/881)) ([faf7807](https://github.com/F3-Nation/f3-nation/commit/faf7807e8bd41fa6392f40787e4b5059899c470a))

## [2.3.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.2.1...slackbot@2.3.0) (2026-08-18)


### Features

* **slackbot:** upgrade to python 3.13 and many dependencies ([#847](https://github.com/F3-Nation/f3-nation/issues/847)) ([9d1d13a](https://github.com/F3-Nation/f3-nation/commit/9d1d13a840b74380d7aca6742ff363a5baf7bc0b))


### Bug Fixes

* **api:** raise per-IP rate limit to 500 ([#850](https://github.com/F3-Nation/f3-nation/issues/850)) ([b8e320a](https://github.com/F3-Nation/f3-nation/commit/b8e320a30a6be2f8f79c912a6ae3cf3dedf86c91))
* **slackbot,repo:** make python checks skip cleanly and fix macOS lint bug ([#828](https://github.com/F3-Nation/f3-nation/issues/828)) ([1deaba1](https://github.com/F3-Nation/f3-nation/commit/1deaba1eb57f44e19e9bec8c2883bfbade782069))
* **slackbot:** acknowledging requests prior to sending loading modal ([#846](https://github.com/F3-Nation/f3-nation/issues/846)) ([8daf80f](https://github.com/F3-Nation/f3-nation/commit/8daf80f8a0a5610216978a3e6c718447ad41b19a))
* **slackbot:** read selected_time/selected_date for picker elements ([#816](https://github.com/F3-Nation/f3-nation/issues/816)) ([8f3d6fc](https://github.com/F3-Nation/f3-nation/commit/8f3d6fc9610fa839df64b66434d7d929b3355bd9))

## [2.2.1](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.2.0...slackbot@2.2.1) (2026-08-12)


### Bug Fixes

* **slackbot:** truncate long Strava activity button labels ([#810](https://github.com/F3-Nation/f3-nation/issues/810)) ([e6d6f84](https://github.com/F3-Nation/f3-nation/commit/e6d6f84841f299bf283adb65ccc307a63e41dc4b))

## [2.2.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.1.3...slackbot@2.2.0) (2026-08-05)


### Features

* **slackbot:** adding kotter reports ([#703](https://github.com/F3-Nation/f3-nation/issues/703)) ([4b4c9bb](https://github.com/F3-Nation/f3-nation/commit/4b4c9bbe6d5896482aec199cdd8adc98a0785d03))


### Bug Fixes

* **deps:** update dependency pillow-heif to v1 [security] ([#773](https://github.com/F3-Nation/f3-nation/issues/773)) ([6cf133d](https://github.com/F3-Nation/f3-nation/commit/6cf133dddc8c1b5e232c94917ed637d016fa47a1))

## [2.1.3](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.1.2...slackbot@2.1.3) (2026-07-27)


### Bug Fixes

* **slackbot:** fixed the 'no preblast text entered' bug ([#724](https://github.com/F3-Nation/f3-nation/issues/724)) ([1ffdce7](https://github.com/F3-Nation/f3-nation/commit/1ffdce7825b1e31dbc215d141eb3cbc18f82c9f5))

## [2.1.2](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.1.1...slackbot@2.1.2) (2026-07-26)


### Bug Fixes

* **slackbot:** another hotfix for auto preblasts ([#722](https://github.com/F3-Nation/f3-nation/issues/722)) ([ee0581c](https://github.com/F3-Nation/f3-nation/commit/ee0581c97158102aa6a51d374b84267838423dea))

## [2.1.1](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.1.0...slackbot@2.1.1) (2026-07-24)


### Bug Fixes

* **slackbot:** preblast hotfixes ([#716](https://github.com/F3-Nation/f3-nation/issues/716)) ([1db0567](https://github.com/F3-Nation/f3-nation/commit/1db0567e0bd7811072a5a92d72b7a64cc05e426b))

## [2.1.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.0.4...slackbot@2.1.0) (2026-07-23)


### Features

* **slackbot, api:** preblast feature refactor + some extras ([#599](https://github.com/F3-Nation/f3-nation/issues/599)) ([f5766df](https://github.com/F3-Nation/f3-nation/commit/f5766dfc3972759a3641221d8cadaca916a911b4))

## [2.0.4](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.0.3...slackbot@2.0.4) (2026-07-14)


### Bug Fixes

* **slackbot,tailwind,sso:** fixing local lint issues ([#659](https://github.com/F3-Nation/f3-nation/issues/659)) ([030cb9b](https://github.com/F3-Nation/f3-nation/commit/030cb9becb28159e32f6340201dc5bf9149f0124))

## [2.0.3](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.0.2...slackbot@2.0.3) (2026-07-08)


### Bug Fixes

* **slackbot:** skip deactivated Slack accounts during user sync/bootstrap ([#596](https://github.com/F3-Nation/f3-nation/issues/596)) ([7a198f7](https://github.com/F3-Nation/f3-nation/commit/7a198f75149138ffd3ce301b4bb5a0d5a4952cfa))

## [2.0.2](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.0.1...slackbot@2.0.2) (2026-07-05)


### Bug Fixes

* **map,admin:** regions in region picker were grayed out ([37cec72](https://github.com/F3-Nation/f3-nation/commit/37cec722b933f6a121283403b3a5eb9fd8900f5e))

## [2.0.1](https://github.com/F3-Nation/f3-nation/compare/slackbot@2.0.0...slackbot@2.0.1) (2026-07-02)


### Bug Fixes

* **slackbot:** getting slackbot version in line with release-please ([#555](https://github.com/F3-Nation/f3-nation/issues/555)) ([a5d4177](https://github.com/F3-Nation/f3-nation/commit/a5d4177dbf90aa297196727225bead15c782fe83))

## [2.0.0](https://github.com/F3-Nation/f3-nation/compare/slackbot@1.13.0...slackbot@2.0.0) (2026-07-02)


### ⚠ BREAKING CHANGES

* **slackbot:** slackbot monorepo integration ([#425](https://github.com/F3-Nation/f3-nation/issues/425))

### Features

* **repo:** triggering release ([b5e1415](https://github.com/F3-Nation/f3-nation/commit/b5e1415682df6abc3cdfa8653bc3658954fa7d0c))
* **slackbot:** slackbot monorepo integration ([#425](https://github.com/F3-Nation/f3-nation/issues/425)) ([6f8f8ad](https://github.com/F3-Nation/f3-nation/commit/6f8f8ad0bb0bf308016d7303346124f0410e8295))


### Bug Fixes

* **repo:** updated to code were blocking deployment ([3b0e947](https://github.com/F3-Nation/f3-nation/commit/3b0e947cb9d3a2de2566058d8921ce058499acc7))

## v1.13.0 (2026-06-06)

### Bug Fixes

- Making both inputs required on adding event tag
  ([`27d70da`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/27d70da96967e39a26e57be13fd9ea851a10e51f))

### Features

- Migrated SLT/positions to utilize the API
  ([`361b82e`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/361b82e9d29c43d48c779ee6ae60ef0ee3531054))

### Refactoring

- Added access control header to root path to better reflect status
  ([`be75f6a`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/be75f6a3d748c9cea86864a973959d8c05503495))


## v1.12.0 (2026-06-01)

### Features

- Added context to DR posts so DR users (with possible incorrect home region ids) can be identified
  ([`4126820`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/4126820d3384b7e88febe362aff1576f3cfb8b2c))


## v1.11.2 (2026-05-21)

### Bug Fixes

- Dropping a COQ from the preblast now actually removes them
  ([`0cfcd77`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/0cfcd77972ffff605c2be64540bba747475ce71c))

- Fixed backblast reminders only being sent for closed events
  ([`db813bc`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/db813bcd06c3318f4e079610dbb08ab7df62db4c))


## v1.11.1 (2026-05-20)

### Bug Fixes

- Hotfix for event instance and series forms only showing custom event types and tags
  ([`ec675ac`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/ec675ac58f535a625faaa80a7fbc4c16d045db01))


## v1.11.0 (2026-05-20)

### Bug Fixes

- Cleaned up bot logging messages a bit
  ([`5316f87`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/5316f873fe2611ac3bd857b771e4ba25a54bae5d))

- Fixed error on closing events
  ([`e7ea76a`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/e7ea76a1caf4207fad1a87d20b6c722e349d4436))

- Help response now has stats link that points to the correct user_id
  ([`ccc667d`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/ccc667da179ab4442297b10383ad4c75748e89d4))

### Features

- Added bot logging to Slack ([#211](https://github.com/F3-Nation/f3-nation-slack-bot/pull/211),
  [`bf36107`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/bf361078b31e3a3fc0941866f6d6559a0724c45e))

### Refactoring

- Added application and infrastructure modules to script container build
  ([`a9e00b0`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/a9e00b0e6b228f675e34380728021decfa508004))

- Beginning migration to our API (starting with event tags admin) and other refactorings
  ([`0f30861`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/0f30861ce2edffdf73936ffc2823d582a1d5132c))

- Fixing a production query issue on achievements
  ([`46a1d0a`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/46a1d0a9a0d62308a3ebd13942980ba11d9a3f56))

- Launching achievements in dark release
  ([`2c3d1be`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/2c3d1be9b6a0ef60195b995496c67cd15d35b401))

- Making manual achievement message more consistent with auto achievement
  ([`1d90891`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/1d908919f1d55dcaf790dcf9be2f9b2b929ab08f))

- Updated all dependencies and some additional paxminer cleanup
  ([`cf58eda`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/cf58eda984dde66b40d7bdb5fd115c7a0aec050c))


## v1.10.3 (2026-05-05)

### Bug Fixes

- Fixed users and channels not being tagged in backblast text
  ([`d631b8e`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/d631b8e7c1ae0c74a2203f6b415302cf3e659868))


## v1.10.2 (2026-05-02)


## v1.10.1 (2026-05-02)

### Bug Fixes

- Hotfix for backblast moleskin parsing preventing database save
  ([`504f76f`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/504f76fbbf14fcb4fce13bd25067c7249b7ee07b))


## v1.10.0 (2026-05-02)

### Features

- Added option to change OPEN color on calendar images (Calendar Settings -> General Calendar
  Settings)
  ([`73c0689`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/73c0689a2059cebec6ef5a0d26acf9c2736bea98))

- Added priority ordering of coloring logic
  ([`858b4a7`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/858b4a7c78734ec7ad331d7fb3a3158895f54fb4))

### Refactoring

- Removed handling of map update webhook as the API now has cascading
  ([`fa08c76`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/fa08c76c0b1fb39e7923c3a8fe6eb1febbc2ba1f))


## v1.9.0 (2026-04-30)

### Bug Fixes

- Fixing user mentions in moleskin of downrange cross posts
  ([`392486a`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/392486ae760c7e03fba970cf0c37d537a6e4fa68))

- Preventing invalid trigger error when a new position is added, and other SLT menu enhancements
  ([`0a6bc35`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/0a6bc35ca05c8bd47a04c03fa5cdee846b86ab62))

### Features

- Added boybands to automated downrange posts
  ([`8df4049`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/8df4049c270264eb1f700be3eedbfd99a743ab16))

- Added setting for when Q / preblast reminders go out to Qs
  ([`c076a6a`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/c076a6a6936d5c972ce4648ad8e29bde8618b660))


## v1.8.0 (2026-04-26)

### Features

- Added a missing backblast menu for admins and site Qs, accessible from the New Backblast selection
  screen
  ([`34a808c`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/34a808c666d867ed3b56a687381b117918723e7b))


## v1.7.0 (2026-04-24)

### Features

- Added a new `nearby special events` menu to see upcoming special events in nearby regions
  ([`92c6649`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/92c664913584bf7b1ed285cef720ffa89bc48f1e))


## v1.6.0 (2026-04-23)

### Documentation

- Added new snarky responses for HC and un-HC events; enhance welcome message templates
  ([#197](https://github.com/F3-Nation/f3-nation-slack-bot/pull/197),
  [`11a2172`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/11a2172659f047a3f07bda5b6940e0a3fcbb6507))

### Features

- Added option to only announce HCs or unHCs in preblast and preventing thread spamming
  ([`bd4e272`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/bd4e2722e4a51194a963abb228c0e943df41de32))


## v1.5.2 (2026-04-22)

### Bug Fixes

- Logic on when to run the home region nudge script
  ([`3c90e8e`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/3c90e8e1c8d4882639b070ef9f1a38c1ffaca773))


## v1.5.1 (2026-04-22)

### Bug Fixes

- Fixed divide by zero error on home region nudge script
  ([`ea10c90`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/ea10c90869cfc7640cc8dcdbc40a2845b1d8f47c))


## v1.5.0 (2026-04-21)

### Features

- Added script for nudging users about their home region when it looks like they joined a new one
  ([`cb2f798`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/cb2f798defc1017f4c90ab28568d67a84f855ecd))


## v1.4.2 (2026-04-21)

### Bug Fixes

- Fixed downrange region selector not working for non-admin
  ([`8d53263`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/8d53263423686e4765b5c2e95d43db531672aae9))


## v1.4.1 (2026-04-20)

### Bug Fixes

- Added direct email method and surfacing region contact info on downrange search
  ([`b411e93`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/b411e93e597c6787162e57ce041c5312f2113bbe))

- Fixed user mention and other formatting for downrange posts
  ([`e9dc680`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/e9dc68080bab2b54f70d6064d11c83d923a99ea9))


## v1.4.0 (2026-04-20)

### Bug Fixes

- Fixed query which was preventing preblast reminders from generating
  ([`0ed3404`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/0ed3404286ddf5f974b59d12ad5ce9bf8d4d52e6))

### Features

- Added a downrange feature for automated DR posts and requesting Slack space invites
  ([`a71008d`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/a71008d125ee9af8767e2ff2b15540d98360e16d))


## v1.3.0 (2026-04-18)

### Features

- Feat: added HC / unHC thread callout functionality
  ([`3b36a60`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/3b36a60a38b309773845cf5d98a875d90b5c13e0))


## v1.2.0 (2026-04-18)

### Features

- Added optional location to unscheduled backblast form
  ([`18bd74f`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/18bd74f8702523dbddcc2c17f48ee64bf2b7ab62))


## v1.1.1 (2026-04-15)

### Bug Fixes

- More cleanup
  ([`61e8bbe`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/61e8bbef6c31ac4b102a5b1a4da52977321f35f4))

- Removed leftover PaxMiner migration bits
  ([#192](https://github.com/F3-Nation/f3-nation-slack-bot/pull/192),
  [`f1d283a`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/f1d283a53d065f6f710f26637c33f63478590d31))

### Refactoring

- Removed all legacy paxminer functionality
  ([`61e8bbe`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/61e8bbef6c31ac4b102a5b1a4da52977321f35f4))


## v1.1.0 (2026-04-11)

### Bug Fixes

- Improved user search to sort by relevance and optionally include home region
  ([`adba213`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/adba2139c3a7cb818e863631685d88d7fd1431f7))

### Features

- Added new fields to user form: who brought you, f3 name origin story, and my f3why
  ([`b809f50`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/b809f50d50e0ec42c0fff2e95a8a2caf468c8abb))


## v1.0.3 (2026-04-10)

### Bug Fixes

- Fixed calendar list showing all regions' locations when group by location used
  ([#189](https://github.com/F3-Nation/f3-nation-slack-bot/pull/189),
  [`f8b69dc`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/f8b69dcc26520e93f5c863a5fa11198640cf418a))


## v1.0.2 (2026-04-08)

### Bug Fixes

- Added a better backblast error message for channel not found
  ([`fbc789f`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/fbc789faf298bbe62170e277a420b2b40827a27c))

- Addressed common IntegrityErrors from backblasts and HC calendar events
  ([`210e180`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/210e1806b9e3fc1489730f17d0d2d66cf20945fd))

- Fixed preblast send default behavior to 'send now' for day before event
  ([`12ccbb6`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/12ccbb657a70efa4c61ae4958dc90ca8eb318f35))

- Preventing re-deployment on staging when automerging back to main
  ([`f852377`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/f85237785a3214059fed6f234ff82a9264a6e7dc))


## v1.0.1 (2026-04-08)

### Bug Fixes

- Added CHANGELOG.md and version automation
  ([#188](https://github.com/F3-Nation/f3-nation-slack-bot/pull/188),
  [`7fa0b75`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/7fa0b756e23de1ba1371fb8e673aac8d31b4ba17))

- Removed poetry build step from release automation
  ([`fdddfcb`](https://github.com/F3-Nation/f3-nation-slack-bot/commit/fdddfcb94108a1789860379f7e6da00823e4d536))


## v1.0.0 (2026-04-08)

- Initial Release
