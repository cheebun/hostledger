# Changelog

## [0.8.0](https://github.com/cheebun/hostledger/compare/core-v0.7.0...core-v0.8.0) (2026-12-21)


### Features

* **services:** domain and misc stats endpoints ([3831bab](https://github.com/cheebun/hostledger/commit/3831bab363300fd8260a8a77aa342a762672290d))

## [0.7.0](https://github.com/cheebun/hostledger/compare/core-v0.6.0...core-v0.7.0) (2026-12-18)


### Features

* **services:** /api/domains and /api/misc handlers ([325270e](https://github.com/cheebun/hostledger/commit/325270e1166e265c16d592cb2ec0944d8c228d26))
* **services:** domain and misc repositories, usage and due-sweep registration ([6145475](https://github.com/cheebun/hostledger/commit/614547521278fd0cf13dad2881f379ecc1cafaf1))
* **services:** migration 0006 and domain / misc validation ([fe5acf3](https://github.com/cheebun/hostledger/commit/fe5acf32c8207ceb0d205be5e81251795d82c0c8))

## [0.6.0](https://github.com/cheebun/hostledger/compare/core-v0.5.0...core-v0.6.0) (2026-12-18)


### Features

* **servers:** GET /api/servers/stats ([8311d29](https://github.com/cheebun/hostledger/commit/8311d29479f6b50278d642ead0481d6831b4022d))

## [0.5.0](https://github.com/cheebun/hostledger/compare/core-v0.4.0...core-v0.5.0) (2026-12-18)


### Features

* **servers:** /api/servers CRUD with computed money ([28f0c85](https://github.com/cheebun/hostledger/commit/28f0c85bea45795a5b58b08c9fb4dd48044d00ec))
* **servers:** servers migration and request validation ([08d151a](https://github.com/cheebun/hostledger/commit/08d151ab3f7f4d20ee613a625ccc2d89f3871558))
* **servers:** transactional server repository with shared label and IP storage ([5e9821a](https://github.com/cheebun/hostledger/commit/5e9821ac2da2bcec05141870a2cb296b3e0b15c2))


### Bug Fixes

* **servers:** foreign key failing after the catalog check is a 422, not a 500 ([e86e3ef](https://github.com/cheebun/hostledger/commit/e86e3ef7e25e70fcfca0f04087eff8658b46c2df))

## [0.4.0](https://github.com/cheebun/hostledger/compare/core-v0.3.0...core-v0.4.0) (2026-12-17)


### Features

* **catalogs:** providers, locations, OS and labels API ([e2bbb13](https://github.com/cheebun/hostledger/commit/e2bbb1389793f8ef2def82705307b9b73bb6c4d8))
* **pricing:** exchange rates stored in the database, refreshed daily; due-date sweep schedule ([489bbd1](https://github.com/cheebun/hostledger/commit/489bbd1c9a555beeb3d3ea6494caec44d02cb562))
* **pricing:** GET /api/rates reports whether fetching is enabled ([5a21041](https://github.com/cheebun/hostledger/commit/5a2104174b2cc9cefddd49fa9e1e12344b45848e))
* **pricing:** integer money library, annualizing, conversion, discount and due-date sweep ([95dd588](https://github.com/cheebun/hostledger/commit/95dd588f90d1efe448d276d3591735e30aaa1084))


### Bug Fixes

* **pricing:** keep the billing day across due-date rolls; discount for one-time deals ([c95f202](https://github.com/cheebun/hostledger/commit/c95f202f8e7095cb0f363d994c3a5e55343cab53))
* **pricing:** retry a failed rate fetch after one hour ([d3c19b4](https://github.com/cheebun/hostledger/commit/d3c19b48a6cb130dbacbffa30ff428873c064c6e))
* **pricing:** scheduler follows the wall clock so sleep or suspend can't delay daily runs ([f925845](https://github.com/cheebun/hostledger/commit/f925845a1943e8d58eec8a9513d40df11e5b7a1c))

## [0.3.0](https://github.com/cheebun/hostledger/compare/core-v0.2.0...core-v0.3.0) (2026-12-14)


### Features

* **auth:** API tokens and password change ([ef96158](https://github.com/cheebun/hostledger/commit/ef961587ade63f5d1d3636e993a88ee424afa166))
* **auth:** login throttling and login log lines ([5fa53a3](https://github.com/cheebun/hostledger/commit/5fa53a3d534dd463625ddb74f40642ea54b18279))
* **auth:** owner account, first-run admin and passwd command ([98e8502](https://github.com/cheebun/hostledger/commit/98e8502ea1af068abc379225c1aebf63f3dce853))
* **auth:** sessions, protected /api and CSRF ([1b95447](https://github.com/cheebun/hostledger/commit/1b954471f5e05d044e2ef4504f7d789cdbbd6d9f))

## [0.2.0](https://github.com/cheebun/hostledger/compare/core-v0.1.0...core-v0.2.0) (2026-12-14)


### Features

* **dashboard:** app frame with theme, Tailwind v4 and coss ui ([bf58949](https://github.com/cheebun/hostledger/commit/bf589492598cd540d7a67fced13737ed6f73edf5))


### Bug Fixes

* **http:** serve the shell for path segments longer than any filename ([fb09e08](https://github.com/cheebun/hostledger/commit/fb09e08208c7379086f9b7bafaa85bbb7f0300d3))

## 0.1.0 (2026-12-09)


### Features

* add foundation: config, dual-backend storage, HTTP core and embedded SPA ([bc0066d](https://github.com/cheebun/hostledger/commit/bc0066d3a66d2f5513e80d38e63e1a87b2c9ada5))
* **chart:** Helm chart installing core and dashboard ([4c5c55b](https://github.com/cheebun/hostledger/commit/4c5c55b3a8134562b0ab2c0a93a6e01154a2162a))
* **core:** rename to hostledger-core and dashboard; serve the dashboard from HOSTLEDGER_DASHBOARD_DIR; add /api/version ([9e95791](https://github.com/cheebun/hostledger/commit/9e9579108de49599394a927a8ca5e205de54f20e))
* **deploy:** core and dashboard images for six platforms, smoke tests, third-party notices ([40928e3](https://github.com/cheebun/hostledger/commit/40928e3d0ca9c3fd217e34d724872f33f907180d))
