# Changelog

## [0.1.6](https://github.com/spacedock-dev/paseo-plugins/compare/compass-v0.1.5...compass-v0.1.6) (2026-12-20)


### Bug Fixes

* **compass:** end a failed Keep at the daily limit with the wait and show the restart instruction once ([#106](https://github.com/spacedock-dev/paseo-plugins/issues/106)) ([d58548e](https://github.com/spacedock-dev/paseo-plugins/commit/d58548e88b0afc4192fa7428ce3081c158b9e8de))
* **compass:** show the daily wait and each board instruction once ([#104](https://github.com/spacedock-dev/paseo-plugins/issues/104)) ([a67c137](https://github.com/spacedock-dev/paseo-plugins/commit/a67c13724edf9715645b37e4c89f0b5acedf4ab5))

## [0.1.5](https://github.com/spacedock-dev/paseo-plugins/compare/compass-v0.1.4...compass-v0.1.5) (2026-12-19)


### Bug Fixes

* **compass:** bind a held check to what the reader saw and name the board's location once ([#102](https://github.com/spacedock-dev/paseo-plugins/issues/102)) ([5f76bf3](https://github.com/spacedock-dev/paseo-plugins/commit/5f76bf3b2d0f672ff0b2c7118a0756fc87f7339a))

## [0.1.4](https://github.com/spacedock-dev/paseo-plugins/compare/compass-v0.1.3...compass-v0.1.4) (2026-12-18)


### Bug Fixes

* **compass:** bind the press to the shown provider, refuse a stale Steer back, and show board advice once with its location ([#99](https://github.com/spacedock-dev/paseo-plugins/issues/99)) ([a467c5e](https://github.com/spacedock-dev/paseo-plugins/commit/a467c5e1119f3f635ad31831a9cdd1ca17ad5018))
* **compass:** don't start a check when Compass can't name the destination ([#101](https://github.com/spacedock-dev/paseo-plugins/issues/101)) ([b507013](https://github.com/spacedock-dev/paseo-plugins/commit/b5070130ad53d73bd8cbf63388db16615b5e004c))
* **compass:** keep the panel's refusal reasons and show helper activity in the header ([#100](https://github.com/spacedock-dev/paseo-plugins/issues/100)) ([da94091](https://github.com/spacedock-dev/paseo-plugins/commit/da94091072c9cbf80f9765ef1f46512251453b60))
* **compass:** send the reader's consent token with progress checks ([#96](https://github.com/spacedock-dev/paseo-plugins/issues/96)) ([c57ff59](https://github.com/spacedock-dev/paseo-plugins/commit/c57ff595813ccc4353d8acf02546a8dc280152fb))

## [0.1.3](https://github.com/spacedock-dev/paseo-plugins/compare/compass-v0.1.2...compass-v0.1.3) (2026-12-17)


### Bug Fixes

* **compass:** explain each level in the board's words and name the step the reader can take ([#92](https://github.com/spacedock-dev/paseo-plugins/issues/92)) ([1b0e093](https://github.com/spacedock-dev/paseo-plugins/commit/1b0e0937eeb0e38938d4370845cf90a10a20eca3))
* **compass:** explain progress readings in the board's words ([#94](https://github.com/spacedock-dev/paseo-plugins/issues/94)) ([234ed56](https://github.com/spacedock-dev/paseo-plugins/commit/234ed566256b1ea2a5111383a8b6513038afe797))
* **compass:** give a step the reader can take at the daily limit, with an open message and with goals off ([#91](https://github.com/spacedock-dev/paseo-plugins/issues/91)) ([f55a43d](https://github.com/spacedock-dev/paseo-plugins/commit/f55a43dd97938bf94ea1089d42d8fd79c3fb8087))
* **compass:** require a shown disclosure and name only the route's destination ([#87](https://github.com/spacedock-dev/paseo-plugins/issues/87)) ([a43b625](https://github.com/spacedock-dev/paseo-plugins/commit/a43b62531b1c191d1aa9cb0c4ee5a915de1b6911))
* **compass:** say where the Compass board is wherever the panel sends the reader there ([#93](https://github.com/spacedock-dev/paseo-plugins/issues/93)) ([b022bf1](https://github.com/spacedock-dev/paseo-plugins/commit/b022bf152fe653a715f2e5ff75ab3291c6ddcc03))
* **compass:** show the lean, So far and the earlier level, as the Compass board does ([#90](https://github.com/spacedock-dev/paseo-plugins/issues/90)) ([a9ffb9c](https://github.com/spacedock-dev/paseo-plugins/commit/a9ffb9c0f6cfc8b20a84de05e05d600401c2ce6f))
* **compass:** word a departure the way the board does ([#95](https://github.com/spacedock-dev/paseo-plugins/issues/95)) ([213b85b](https://github.com/spacedock-dev/paseo-plugins/commit/213b85b107b2095dcce0a7d190e1ca13c0689f40))

## [0.1.2](https://github.com/spacedock-dev/paseo-plugins/compare/compass-v0.1.1...compass-v0.1.2) (2026-12-15)


### Bug Fixes

* **compass:** explain uncited checks, show a quiet session's span, and bind Keep goal to the goal shown ([#84](https://github.com/spacedock-dev/paseo-plugins/issues/84)) ([1e2deee](https://github.com/spacedock-dev/paseo-plugins/commit/1e2deee755bad44be2b7fe69d745c1b0916fb6ca))

## [0.1.1](https://github.com/spacedock-dev/paseo-plugins/compare/compass-v0.1.0...compass-v0.1.1) (2026-12-15)


### Bug Fixes

* **compass:** ask for a fresh press when anything a check sends changes ([#78](https://github.com/spacedock-dev/paseo-plugins/issues/78)) ([7c50aa6](https://github.com/spacedock-dev/paseo-plugins/commit/7c50aa6f54705c4448aface3bd58a5eb99ac5dc7))
* **compass:** bound Steer back Copy to three seconds and dim disabled buttons ([#82](https://github.com/spacedock-dev/paseo-plugins/issues/82)) ([71a84da](https://github.com/spacedock-dev/paseo-plugins/commit/71a84daae13aca105e0f8acec39702fd94736a10))
* **compass:** keep the draft's binding note and date an out-of-date check ([#81](https://github.com/spacedock-dev/paseo-plugins/issues/81)) ([67f60a0](https://github.com/spacedock-dev/paseo-plugins/commit/67f60a0db2f47e053d506ccef23f9b15d575873a))
* **compass:** prove the Claude Code transcript when saving a first goal ([#83](https://github.com/spacedock-dev/paseo-plugins/issues/83)) ([9bdf0d1](https://github.com/spacedock-dev/paseo-plugins/commit/9bdf0d15e4ab671cb7eefb7ea6d19d654c52b01f))

## 0.1.0 (2026-12-13)


### Features

* **compass:** add a demo-data capture harness for the panel ([#49](https://github.com/spacedock-dev/paseo-plugins/issues/49)) ([91a6a43](https://github.com/spacedock-dev/paseo-plugins/commit/91a6a43d335f8c458bd9e5466c0521c50a2d49df))
* **compass:** bridge the plugin server to the local Compass board ([#52](https://github.com/spacedock-dev/paseo-plugins/issues/52)) ([b95678e](https://github.com/spacedock-dev/paseo-plugins/commit/b95678ec6633c3275277a66b32bf2ed4b3202f8c))
* **compass:** build the panel's states on demo data ([#51](https://github.com/spacedock-dev/paseo-plugins/issues/51)) ([4a7a40a](https://github.com/spacedock-dev/paseo-plugins/commit/4a7a40a046e2b830ed4a100098d286ca1e5a30a5))
* **compass:** explain each setup and error state with one next step ([#57](https://github.com/spacedock-dev/paseo-plugins/issues/57)) ([c01a66a](https://github.com/spacedock-dev/paseo-plugins/commit/c01a66a1c9f6a8d37bd77fb7ca7ed9f04d3bb6da))
* **compass:** put a Steer back draft in the agent's composer ([#58](https://github.com/spacedock-dev/paseo-plugins/issues/58)) ([ce4f5f9](https://github.com/spacedock-dev/paseo-plugins/commit/ce4f5f95b999309d849187f6579629382c6d0f33))
* **compass:** scaffold the Compass plugin folder ([#45](https://github.com/spacedock-dev/paseo-plugins/issues/45)) ([15156ea](https://github.com/spacedock-dev/paseo-plugins/commit/15156ea0487983ca3fd1a8fd2a3b10c15e0dac0c))
* **compass:** show the worst Compass check across a workspace as a row badge ([#55](https://github.com/spacedock-dev/paseo-plugins/issues/55)) ([d803653](https://github.com/spacedock-dev/paseo-plugins/commit/d80365354c0b00f0ed065d615a9c7a0e3222f9e5))
* **compass:** wire the panel to the focused agent and live board data ([#53](https://github.com/spacedock-dev/paseo-plugins/issues/53)) ([1fac5aa](https://github.com/spacedock-dev/paseo-plugins/commit/1fac5aa564e2f5d6bc2355b8ca39834363aedc2f))


### Bug Fixes

* **compass:** let Steer back run more than once per check and keep Edit goal after Can't tell ([30193b1](https://github.com/spacedock-dev/paseo-plugins/commit/30193b1ab927c78c743acba442058e239d4a63b4))
* **compass:** name the message a clipped goal draft came from ([30193b1](https://github.com/spacedock-dev/paseo-plugins/commit/30193b1ab927c78c743acba442058e239d4a63b4))
* **compass:** require Compass 3.8.1 or newer ([#62](https://github.com/spacedock-dev/paseo-plugins/issues/62)) ([71ee0c5](https://github.com/spacedock-dev/paseo-plugins/commit/71ee0c56496bc244100e5de756198dfe864b494f))
* **compass:** require Compass 3.9.0, the first release that tells a repeated Copy apart from a refused one ([30193b1](https://github.com/spacedock-dev/paseo-plugins/commit/30193b1ab927c78c743acba442058e239d4a63b4))
* **compass:** show At a glance figures and drop the shared-ID warning ([#61](https://github.com/spacedock-dev/paseo-plugins/issues/61)) ([6dbb65e](https://github.com/spacedock-dev/paseo-plugins/commit/6dbb65ebcc4d4672105b3426ebbbb561bccb5692))
