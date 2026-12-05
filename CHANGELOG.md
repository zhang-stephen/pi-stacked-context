# Changelog

## [2.2.0](https://github.com/zhang-stephen/pi-stacked-context/compare/pi-stacked-context-v2.1.0...pi-stacked-context-v2.2.0) (2026-12-05)


### Features

* add subcommand completion for /stacked-context ([759bfb0](https://github.com/zhang-stephen/pi-stacked-context/commit/759bfb0e784cb40b69643aa0cd79ec03680c03ea))
* edit adapters in a nested settings subroute ([29198e8](https://github.com/zhang-stephen/pi-stacked-context/commit/29198e84a605b8175ee13fb5953f008892a202d7))


### Bug Fixes

* keep project adapter overrides inherited ([0300ac9](https://github.com/zhang-stephen/pi-stacked-context/commit/0300ac982a9fe3f56a40c3f1ab3a9ea8396c00f2))
* refresh the inherited adapter baseline after a save ([391437e](https://github.com/zhang-stephen/pi-stacked-context/commit/391437ec4155c80872778f42c0e243e683764348))

## [2.1.0](https://github.com/zhang-stephen/pi-stacked-context/compare/pi-stacked-context-v2.0.0...pi-stacked-context-v2.1.0) (2026-12-05)


### Features

* make status a compact operational summary ([afe2942](https://github.com/zhang-stephen/pi-stacked-context/commit/afe2942d2f22173eec273104bb37b7e62e7cfe73))


### Bug Fixes

* coalesce changed diagnostics into one notification ([ca1904a](https://github.com/zhang-stephen/pi-stacked-context/commit/ca1904a3b1de18531b17e53962e415da1ec5c3e8))
* emit one rule diagnostic summary per multi-scope event ([d7ef38c](https://github.com/zhang-stephen/pi-stacked-context/commit/d7ef38c25d50efe3d27fa4f3308c7ef5d151b43b))
* keep skill diagnostics and bounded adapter names in status and explain ([eece0cd](https://github.com/zhang-stephen/pi-stacked-context/commit/eece0cdfab6273e7107bc3d5189bb2fca93170ff))

## [2.0.0](https://github.com/zhang-stephen/pi-stacked-context/compare/pi-stacked-context-v1.3.1...pi-stacked-context-v2.0.0) (2026-12-05)


### ⚠ BREAKING CHANGES

* 2.0.0 removes every implicit harness adapter and the adapter project channel. Declare the sources you need under skills.adapters.<name> with global and local values, replace project with local, rename any adapter called agents, and remove ui.showStatus settings. The standard ~/.agents and **/.agents sources move to skills.agentSkills.global and skills.agentSkills.local, both enabled by default. Existing settings files are not rewritten; run native /reload after editing.

### Features

* add standard Agent Skills source switches ([129ea8c](https://github.com/zhang-stephen/pi-stacked-context/commit/129ea8c70d77c2c0a8202285231c17ad521c08ee))
* remove implicit adapters and legacy source fields ([8c49dda](https://github.com/zhang-stephen/pi-stacked-context/commit/8c49dda2f24331732fe9a3685918d788c65af3d8))
* rename adapter project channel to local ([91d85a2](https://github.com/zhang-stephen/pi-stacked-context/commit/91d85a274b966a7777c88e1140680a271942c8ac))


### Bug Fixes

* reject unsafe adapter names in settings fields ([af52171](https://github.com/zhang-stephen/pi-stacked-context/commit/af52171d7b8bd1727d358eb6d72b0c651b7775fb))

## [1.3.1](https://github.com/zhang-stephen/pi-stacked-context/compare/pi-stacked-context-v1.3.0...pi-stacked-context-v1.3.1) (2026-12-05)


### Bug Fixes

* upgrade vulnerable minimatch dependency ([3d1ac5a](https://github.com/zhang-stephen/pi-stacked-context/commit/3d1ac5a08f25c59cae8816a15e6590f11fe83302))

## [1.3.0](https://github.com/zhang-stephen/pi-stacked-context/compare/pi-stacked-context-v1.2.0...pi-stacked-context-v1.3.0) (2026-12-05)


### Features

* add operations and diagnostics ([540a83c](https://github.com/zhang-stephen/pi-stacked-context/commit/540a83cca3fbc8dbef0a019e16fd757b5a603de1))


### Bug Fixes

* canonicalize explain cwd aliases ([e2bc775](https://github.com/zhang-stephen/pi-stacked-context/commit/e2bc775fa59a3f3dfc4c2ef6ca49fa2a37453c7e))

## [1.2.0](https://github.com/zhang-stephen/pi-stacked-context/compare/pi-stacked-context-v1.1.0...pi-stacked-context-v1.2.0) (2026-12-05)


### Features

* add additive rule packs ([aa64368](https://github.com/zhang-stephen/pi-stacked-context/commit/aa643689fa80a56f3d38a9a43c5d56a54432664b))


### Bug Fixes

* handle Windows rule path aliases ([3876bc4](https://github.com/zhang-stephen/pi-stacked-context/commit/3876bc4c1249066479109b3b34c861c675361818))

## [1.1.0](https://github.com/zhang-stephen/pi-stacked-context/compare/pi-stacked-context-v1.0.0...pi-stacked-context-v1.1.0) (2026-12-05)


### Features

* add directory instructions ([6e60479](https://github.com/zhang-stephen/pi-stacked-context/commit/6e604795508fe60cb8e9180b58cea6ce92b864e2))

## 1.0.0 (2026-12-05)


### Features

* add configured skill discovery ([513fabf](https://github.com/zhang-stephen/pi-stacked-context/commit/513fabf8f454d3f2bf1fad834b170a1e91bbee50))
