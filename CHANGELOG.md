# Changelog

## [0.18.0](https://github.com/pdevito3/pdstack/compare/v0.17.0...v0.18.0) (2026-12-27)


### Features

* **post-merge-cleanup:** sweep merged branches at session start ([#123](https://github.com/pdevito3/pdstack/issues/123)) ([1e90381](https://github.com/pdevito3/pdstack/commit/1e90381b110b87833c8dd4b5ca553300b8273a90))


### Bug Fixes

* **post-merge-cleanup:** stop holding merged worktrees for rebase copies and build output ([#119](https://github.com/pdevito3/pdstack/issues/119)) ([f28ef70](https://github.com/pdevito3/pdstack/commit/f28ef701f45081907bb9d5d44774358e8740df95))

## [0.17.0](https://github.com/pdevito3/pdstack/compare/v0.16.0...v0.17.0) (2026-12-23)


### Features

* **review-gate:** repeat the review until no fix is left, up to five reviews ([#112](https://github.com/pdevito3/pdstack/issues/112)) ([bcf5365](https://github.com/pdevito3/pdstack/commit/bcf53656a4715fb2b640ddbc10ba6074d41dad35))

## [0.16.0](https://github.com/pdevito3/pdstack/compare/v0.15.0...v0.16.0) (2026-12-22)


### Features

* **forge:** add the Forgejo adapter ([#107](https://github.com/pdevito3/pdstack/issues/107)) ([c7dd5d5](https://github.com/pdevito3/pdstack/commit/c7dd5d58c1208667fdc0bc6cebfdaa2466de5f3e))
* **forge:** publish pr evidence as a GitHub PR artifact pinned to the head ([#109](https://github.com/pdevito3/pdstack/issues/109)) ([e925870](https://github.com/pdevito3/pdstack/commit/e92587008ec755ebbbf550e169aa70f9f3897424))
* **setup-pdstack:** detect the forge, document Forgejo sign-in, and move the docs onto forge verbs ([#110](https://github.com/pdevito3/pdstack/issues/110)) ([58ffeef](https://github.com/pdevito3/pdstack/commit/58ffeefd8cf7088657d79a0078dd27ed014e91ef))


### Bug Fixes

* **pdmode:** close the [#106](https://github.com/pdevito3/pdstack/issues/106) playbook gaps and the post-merge-cleanup.mjs fork fault ([#114](https://github.com/pdevito3/pdstack/issues/114)) ([9ac66d4](https://github.com/pdevito3/pdstack/commit/9ac66d4921213c6883df84fe7ff32be5892e8074))

## [0.15.0](https://github.com/pdevito3/pdstack/compare/v0.14.0...v0.15.0) (2026-12-21)


### Features

* **forge:** add the forge CLI core and GitHub adapter ([#103](https://github.com/pdevito3/pdstack/issues/103)) ([c1baf93](https://github.com/pdevito3/pdstack/commit/c1baf931298c7c638a24adbfdf06460c84cdfecf))
* **forge:** migrate the gh-spawning scripts onto the forge adapter ([#105](https://github.com/pdevito3/pdstack/issues/105)) ([dfa5961](https://github.com/pdevito3/pdstack/commit/dfa596176f5df7d20f1cb56286aef9b2428b3f69))
* **forge:** resolve the forge from project, user, or git remote config ([#102](https://github.com/pdevito3/pdstack/issues/102)) ([cf0eea7](https://github.com/pdevito3/pdstack/commit/cf0eea7dd67cc2557bcf03c35979887fd7da6d53))
* **forge:** run skill and playbook forge operations through forge verbs, with a lint ([#104](https://github.com/pdevito3/pdstack/issues/104)) ([ec10e77](https://github.com/pdevito3/pdstack/commit/ec10e77bd4e98e479def72e9b5a3f8c301438494))


### Bug Fixes

* **review-gate:** widen thermo-nuclear-review scope so rollout, consumer, and rubric gaps aren't missed ([#111](https://github.com/pdevito3/pdstack/issues/111)) ([1f43eb5](https://github.com/pdevito3/pdstack/commit/1f43eb540cdc4877e3921d853fa23e880dded453))

## [0.14.0](https://github.com/pdevito3/pdstack/compare/v0.13.1...v0.14.0) (2026-12-16)


### Features

* **pdmode:** let a decision page send answers and chat to the agent ([#101](https://github.com/pdevito3/pdstack/issues/101)) ([9c7667e](https://github.com/pdevito3/pdstack/commit/9c7667ef226f0bc20e1b69eacff597d9633a9279))
* **upstream:** review upstream to pstack-claude 843f044 and port the watch-pr check-suite handling ([#96](https://github.com/pdevito3/pdstack/issues/96)) ([6e9bc52](https://github.com/pdevito3/pdstack/commit/6e9bc52e1bf64c06356d5707a169460443b60a73))

## [0.13.1](https://github.com/pdevito3/pdstack/compare/v0.13.0...v0.13.1) (2026-12-15)


### Bug Fixes

* **opening-a-pr:** scope step 2 to all work since the last push, and skip step 9 with no new gate ([#94](https://github.com/pdevito3/pdstack/issues/94)) ([8ca3c9c](https://github.com/pdevito3/pdstack/commit/8ca3c9cc0fc3a1f3b1187c34f373d0563d93a499))

## [0.13.0](https://github.com/pdevito3/pdstack/compare/v0.12.1...v0.13.0) (2026-12-15)


### ⚠ BREAKING CHANGES

* `/pdstack` and `/pdstack:pdstack` no longer exist. Use `/pdmode` or `/pdstack:pdmode`.

### Features

* **dotnet:** add a no-reflection standard with a banned-API ban ([#90](https://github.com/pdevito3/pdstack/issues/90)) ([75f4ab2](https://github.com/pdevito3/pdstack/commit/75f4ab26583ebf03e70b1f464cd1c2fedfc27060))
* **opening-a-pr:** embed screenshots or a GIF in a PR's Verification ([#89](https://github.com/pdevito3/pdstack/issues/89)) ([c3c2ae9](https://github.com/pdevito3/pdstack/commit/c3c2ae9a490b3bef0be1503e493f748268f0c551))
* **opening-a-pr:** number the steps so deslop, no-comments, and standards run before the review gate ([#93](https://github.com/pdevito3/pdstack/issues/93)) ([59bbe19](https://github.com/pdevito3/pdstack/commit/59bbe199fb6b1bab323aa29366662b02c231e0ab))
* **pdmode:** ask decisions as one batch, with decision-page.mjs for heavy ones ([#91](https://github.com/pdevito3/pdstack/issues/91)) ([2664e3a](https://github.com/pdevito3/pdstack/commit/2664e3ad92caa89fdae09d91f9e564de4e4b15d9))
* rename the router skill from pdstack to pdmode ([#87](https://github.com/pdevito3/pdstack/issues/87)) ([ac6f59a](https://github.com/pdevito3/pdstack/commit/ac6f59af4a8e5ed03b24bc635f4fe1fd74b5a9e6))

## [0.12.1](https://github.com/pdevito3/pdstack/compare/v0.12.0...v0.12.1) (2026-12-09)


### Bug Fixes

* **codex:** load the model sheet through developer_instructions and resolve the default effort ([#84](https://github.com/pdevito3/pdstack/issues/84)) ([dc7ccaf](https://github.com/pdevito3/pdstack/commit/dc7ccaf83cd89129c87bf4ecef869f24c54042f2))
* **hooks:** fire after-merge only when gh pr merge runs and succeeds ([#83](https://github.com/pdevito3/pdstack/issues/83)) ([366ea43](https://github.com/pdevito3/pdstack/commit/366ea430b07ce8c2ad8f000b0dd1ca53f7737a82))

## [0.12.0](https://github.com/pdevito3/pdstack/compare/v0.11.1...v0.12.0) (2026-12-09)


### Features

* **codex:** load pdstack in Codex through a plugin manifest, marketplace, and codex-mapping hook ([#79](https://github.com/pdevito3/pdstack/issues/79)) ([d34a3a1](https://github.com/pdevito3/pdstack/commit/d34a3a1f7c29b5c5930e5d62454a5412f29e19e0))
* **infinitary:** build a pdstack runbook for Infinitary from the repo ([#77](https://github.com/pdevito3/pdstack/issues/77)) ([3d597a8](https://github.com/pdevito3/pdstack/commit/3d597a8d4286480f8b0d2d94d672f00e92decd1c))
* **infinitary:** publish the runbook to the infinitary-runbook branch on each release ([#78](https://github.com/pdevito3/pdstack/issues/78)) ([585668a](https://github.com/pdevito3/pdstack/commit/585668a2a567efd17b2adbbcb1a14df4275f8c26))


### Bug Fixes

* **hooks:** read the hook payload through readHookEvent ([#82](https://github.com/pdevito3/pdstack/issues/82)) ([f61cb59](https://github.com/pdevito3/pdstack/commit/f61cb59c3ccdf417eff1c2a6485636f6e90c03ca))

## [0.11.1](https://github.com/pdevito3/pdstack/compare/v0.11.0...v0.11.1) (2026-12-06)


### Bug Fixes

* **setup-pdstack:** add a closed status to the local tracker ([#74](https://github.com/pdevito3/pdstack/issues/74)) ([6ddda09](https://github.com/pdevito3/pdstack/commit/6ddda093cb9898212b5a149c77660755d666973b))

## [0.11.0](https://github.com/pdevito3/pdstack/compare/v0.10.0...v0.11.0) (2026-12-04)


### Features

* **pdstack:** add wayfinder playbook ([#71](https://github.com/pdevito3/pdstack/issues/71)) ([424ae53](https://github.com/pdevito3/pdstack/commit/424ae53876155fe6df414574cf9ac93e12bf616e))

## [0.10.0](https://github.com/pdevito3/pdstack/compare/v0.9.0...v0.10.0) (2026-12-04)


### Features

* **ablate:** add a skill that turns agent docs into checks and ablation-tests the rest ([#70](https://github.com/pdevito3/pdstack/issues/70)) ([9cafbfd](https://github.com/pdevito3/pdstack/commit/9cafbfd3a860fbdf6113fb114a6beb482c4ebf88))
* **provenance:** add humanlayer/skills feed with show-me ([#63](https://github.com/pdevito3/pdstack/issues/63)) ([27fe466](https://github.com/pdevito3/pdstack/commit/27fe4661ace82b55687f895cdae4c5228b9e45a3))


### Bug Fixes

* **pdstack:** stop finished agents and count .NET bin/ and obj/ as build output ([#68](https://github.com/pdevito3/pdstack/issues/68)) ([7653bea](https://github.com/pdevito3/pdstack/commit/7653beacec2eda67e52e9f7d100808e91d1212b7))

## [0.9.0](https://github.com/pdevito3/pdstack/compare/v0.8.0...v0.9.0) (2026-11-20)


### Features

* **pdstack:** enforce post-merge cleanup and per-request playbooks ([#60](https://github.com/pdevito3/pdstack/issues/60)) ([68fe85d](https://github.com/pdevito3/pdstack/commit/68fe85d0e701ee4c676d96e620f1a1d43a38cc59))
* **reflect:** mine past sessions through user-turns.mjs ([#59](https://github.com/pdevito3/pdstack/issues/59)) ([2d5509a](https://github.com/pdevito3/pdstack/commit/2d5509a505e1b02e22908da238de329735ae38f5))


### Bug Fixes

* share upstream clones across worktrees and close the deadline test race ([#62](https://github.com/pdevito3/pdstack/issues/62)) ([b163656](https://github.com/pdevito3/pdstack/commit/b163656962af54e89100b597c536d73abd33f7b0))

## [0.8.0](https://github.com/pdevito3/pdstack/compare/v0.7.0...v0.8.0) (2026-11-19)


### Features

* **pdstack:** take upstream changes through pstack-claude 412990b ([#55](https://github.com/pdevito3/pdstack/issues/55)) ([ffc0b6b](https://github.com/pdevito3/pdstack/commit/ffc0b6b0a21fde1bd3fc840c6b439e6146cef6d1))

## [0.7.0](https://github.com/pdevito3/pdstack/compare/v0.6.0...v0.7.0) (2026-11-18)


### Features

* **pdstack:** give each push to an open PR the feature quality bar ([#53](https://github.com/pdevito3/pdstack/issues/53)) ([c8e70f7](https://github.com/pdevito3/pdstack/commit/c8e70f7363374b57358a298ea39711153e41cca8))

## [0.6.0](https://github.com/pdevito3/pdstack/compare/v0.5.0...v0.6.0) (2026-11-16)


### Features

* **pdstack:** add failure and restart checks to thermo-nuclear-review ([#50](https://github.com/pdevito3/pdstack/issues/50)) ([3b99482](https://github.com/pdevito3/pdstack/commit/3b99482c807fb4163b8db9489e45e3dff00697c7))
* **pdstack:** run the review gate on drafts and script-opened PRs ([#49](https://github.com/pdevito3/pdstack/issues/49)) ([68c530a](https://github.com/pdevito3/pdstack/commit/68c530ac5e81067ba3cf4b86c22c37280807c439))

## [0.5.0](https://github.com/pdevito3/pdstack/compare/v0.4.0...v0.5.0) (2026-11-16)


### Features

* **pdstack:** add the merge-risk skill ([#46](https://github.com/pdevito3/pdstack/issues/46)) ([3c83d1a](https://github.com/pdevito3/pdstack/commit/3c83d1a10f51573a396a4b0a7d7ee61df5b90bca))

## [0.4.0](https://github.com/pdevito3/pdstack/compare/v0.3.0...v0.4.0) (2026-11-14)


### Features

* **pdstack:** add find-state-machines playbook ([#43](https://github.com/pdevito3/pdstack/issues/43)) ([439f326](https://github.com/pdevito3/pdstack/commit/439f32619398469c6eb140637af41eea270567af))

## [0.3.0](https://github.com/pdevito3/pdstack/compare/v0.2.0...v0.3.0) (2026-11-01)


### Features

* **pdstack:** take the statechart skill and the transcript fixes from upstream ([#36](https://github.com/pdevito3/pdstack/issues/36)) ([0acdd4f](https://github.com/pdevito3/pdstack/commit/0acdd4fe21f585da3b702a3ef555bc0704661474))
* **pdstack:** take upstream changes through pstack-claude 22b5e13 ([#38](https://github.com/pdevito3/pdstack/issues/38)) ([d5f3d92](https://github.com/pdevito3/pdstack/commit/d5f3d922453c7333e3b468462966debf447abb6e))

## [0.2.0](https://github.com/pdevito3/pdstack/compare/v0.1.1...v0.2.0) (2026-10-22)


### Features

* **pdstack:** add a review gate before the PR and stop default Fable runs ([#35](https://github.com/pdevito3/pdstack/issues/35)) ([1b1490d](https://github.com/pdevito3/pdstack/commit/1b1490d96879659a3a84811291e7193c7df28f0e))


### Bug Fixes

* **packs:** separate request rules from domain rules in dotnet verification ([a636c91](https://github.com/pdevito3/pdstack/commit/a636c91ec37bdb8eb795ed909b493b7f2e5dfca2))

## [0.1.1](https://github.com/pdevito3/pdstack/compare/v0.1.0...v0.1.1) (2026-10-21)


### Bug Fixes

* **pdstack:** read pack standards when planning and before the PR ([9389b32](https://github.com/pdevito3/pdstack/commit/9389b3222567ae4e6a07c95ce2280861437dc7fb))
* **pdstack:** run the watch-pr and ship-pr scripts with node ([0359f97](https://github.com/pdevito3/pdstack/commit/0359f973e744cd4ca506505f46d4f226b9c73e7b))
* **provenance:** drop the Codex, Pi, and Copilot mappings ([b178497](https://github.com/pdevito3/pdstack/commit/b178497192b093265b714d97ee2364f5016a2b1c))

## 0.1.0 (2026-10-20)


### Features

* add the plugin skeleton, checks, and CI ([c2d46f6](https://github.com/pdevito3/pdstack/commit/c2d46f605761685d2812e0a873f8590066c408a5)), closes [#22](https://github.com/pdevito3/pdstack/issues/22)
* apply the pdstack local changes to the copied skills ([c405e92](https://github.com/pdevito3/pdstack/commit/c405e928a58c456715e4b2b28021be14503fe1c9)), closes [#24](https://github.com/pdevito3/pdstack/issues/24)
* copy the upstream skills, playbooks, and agents with pins ([f9f734d](https://github.com/pdevito3/pdstack/commit/f9f734da8f70fbb66853f5164871154d4adf461e)), closes [#23](https://github.com/pdevito3/pdstack/issues/23)
* **packs:** add the dotnet, react, and ios stack packs ([255ffb1](https://github.com/pdevito3/pdstack/commit/255ffb19fae822244663c9b7433db325e4eac494)), closes [#28](https://github.com/pdevito3/pdstack/issues/28)
* **router:** route the audit and verifier roles, and accept GLOSSARY.md ([184042c](https://github.com/pdevito3/pdstack/commit/184042c45a749c7f39a9abb8456387dfe50f252e))
* **scripts:** port orch to Node ([97af266](https://github.com/pdevito3/pdstack/commit/97af2667cb2559d0f015e75b5fd7c36aa85ff6ce)), closes [#26](https://github.com/pdevito3/pdstack/issues/26)
* **scripts:** port watch-pr to Node ([8a9611b](https://github.com/pdevito3/pdstack/commit/8a9611b8db5545231fb3f4d3889297e6f82840da)), closes [#25](https://github.com/pdevito3/pdstack/issues/25)
* **setup:** add setup-pdstack, the config schema, and model families ([4d532d2](https://github.com/pdevito3/pdstack/commit/4d532d2098a2cbf84069113242ba711e24bc4642)), closes [#27](https://github.com/pdevito3/pdstack/issues/27)
* **tools:** add the upstream review skill and diff script ([d6355bd](https://github.com/pdevito3/pdstack/commit/d6355bd92bc396d22225856ad7b0713c15108f28)), closes [#29](https://github.com/pdevito3/pdstack/issues/29)


### Bug Fixes

* **packs:** route browser-restart preferences to localStorage ([5726922](https://github.com/pdevito3/pdstack/commit/5726922e7f5f97642e0ac51656fad08ffca48534))
* **setup-pdstack:** accept a sheet with role lines deleted ([5a92344](https://github.com/pdevito3/pdstack/commit/5a92344c73c271a10ec8b0d541883b22204f69cc))
