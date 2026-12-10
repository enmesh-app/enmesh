# Changelog

## [0.1.5](https://github.com/enmesh-app/enmesh/compare/v0.1.4...v0.1.5) (2026-12-10)


### Features

* **api:** add read-only Hub MCP catalog tools ([#91](https://github.com/enmesh-app/enmesh/issues/91)) ([92aaff9](https://github.com/enmesh-app/enmesh/commit/92aaff9c1a0b818a00453f5acf137309b51de15f))
* **capture:** extract model details from source pages ([#75](https://github.com/enmesh-app/enmesh/issues/75)) ([eb8f447](https://github.com/enmesh-app/enmesh/commit/eb8f447805f6dcf3c6eba2b15161dfb62c7c9ab1)), closes [#45](https://github.com/enmesh-app/enmesh/issues/45)
* **capture:** pair workspaces and upload to Managed Inbox ([#73](https://github.com/enmesh-app/enmesh/issues/73)) ([5a28442](https://github.com/enmesh-app/enmesh/commit/5a28442c11f2a0707fa8d1e9ba2afb83bae5a189)), closes [#44](https://github.com/enmesh-app/enmesh/issues/44)
* **catalog:** classify Model Set pack roles ([#86](https://github.com/enmesh-app/enmesh/issues/86)) ([75be6f9](https://github.com/enmesh-app/enmesh/commit/75be6f95fceacf0af80ab971abd9aac33ce068f3))
* **creators:** add optional Jev creator matching ([#85](https://github.com/enmesh-app/enmesh/issues/85)) ([b32d63f](https://github.com/enmesh-app/enmesh/commit/b32d63f9bc9a88721d11706bef56d85d43b9c777))
* **dedup:** add opt-in Jev thumbnail matching ([#83](https://github.com/enmesh-app/enmesh/issues/83)) ([bed4783](https://github.com/enmesh-app/enmesh/commit/bed478337170ae605c88410f745e4facc9dd5b91))
* **search:** add optional hybrid catalog retrieval ([#81](https://github.com/enmesh-app/enmesh/issues/81)) ([3b9430f](https://github.com/enmesh-app/enmesh/commit/3b9430f800be3ddcf13602bf017919fc66d943d4)), closes [#47](https://github.com/enmesh-app/enmesh/issues/47)
* **search:** use workspace keys for cloud embeddings ([#88](https://github.com/enmesh-app/enmesh/issues/88)) ([27e5c2a](https://github.com/enmesh-app/enmesh/commit/27e5c2ae7ae66901f417a96b83d9eef13262498c))
* **settings:** add workspace provider keys ([#87](https://github.com/enmesh-app/enmesh/issues/87)) ([1b7ccb3](https://github.com/enmesh-app/enmesh/commit/1b7ccb3e90a76d8a71077e9911dbfdec1763d897))
* **settings:** verify saved OpenAI workspace keys ([#90](https://github.com/enmesh-app/enmesh/issues/90)) ([a8bb273](https://github.com/enmesh-app/enmesh/commit/a8bb273a99b8eba31882d60650484fb7502d1be9))
* **vision:** add optional thumbnail captions ([#82](https://github.com/enmesh-app/enmesh/issues/82)) ([75e3aaa](https://github.com/enmesh-app/enmesh/commit/75e3aaa35e90e9fbe53113bb478b5bc8c8675056))
* **vision:** use saved workspace keys for captions ([#89](https://github.com/enmesh-app/enmesh/issues/89)) ([4e56c72](https://github.com/enmesh-app/enmesh/commit/4e56c72f650c4304cf09fb40feb9b624980e626a))
* **workshop:** add Print Queue, filaments, and print history ([#76](https://github.com/enmesh-app/enmesh/issues/76)) ([a00f117](https://github.com/enmesh-app/enmesh/commit/a00f117502ac133cda57833c36d52910c5fe891a)), closes [#46](https://github.com/enmesh-app/enmesh/issues/46)


### Bug Fixes

* **capture:** ground optional metadata suggestions in page evidence ([#79](https://github.com/enmesh-app/enmesh/issues/79)) ([efda352](https://github.com/enmesh-app/enmesh/commit/efda35219398d2591cd4ffd08d69b3c38ec8bfb6)), closes [#78](https://github.com/enmesh-app/enmesh/issues/78)
* **search:** preserve pagination and database fallback ([#80](https://github.com/enmesh-app/enmesh/issues/80)) ([25c436f](https://github.com/enmesh-app/enmesh/commit/25c436f212b0bca2b6bb63523b86f1f94c57053c)), closes [#77](https://github.com/enmesh-app/enmesh/issues/77)

## [0.1.4](https://github.com/enmesh-app/enmesh/compare/v0.1.3...v0.1.4) (2026-12-07)


### Features

* **catalog:** add viewer measurements and bulk catalog tools ([#72](https://github.com/enmesh-app/enmesh/issues/72)) ([39b37ef](https://github.com/enmesh-app/enmesh/commit/39b37effa04b4fbb6e1ae85cd9639689ff233f1d))
* **dedup:** add synchronized duplicate review and recoverable trash ([#71](https://github.com/enmesh-app/enmesh/issues/71)) ([e9a54b1](https://github.com/enmesh-app/enmesh/commit/e9a54b115c9edfd3d239072ece7c6ea1c427a8c4))
* **dedup:** implement full 7-stage geometry-aware duplicate detection pipeline (pgvector) ([#68](https://github.com/enmesh-app/enmesh/issues/68)) ([fed1492](https://github.com/enmesh-app/enmesh/commit/fed14927ebe1f94c496abcc8784e36e2403cc902))
* **worker:** add Rhino (.3dm) and Fusion 360 (.f3d/.f3z) preview and metadata extraction ([#67](https://github.com/enmesh-app/enmesh/issues/67)) ([2a412ab](https://github.com/enmesh-app/enmesh/commit/2a412ab1a9ae1b39bf4fadd66b895fad792904b5))
* **worker:** add SolidCraft STEP/IGES and FBX ingestion with assembly viewer ([#66](https://github.com/enmesh-app/enmesh/issues/66)) ([b553db9](https://github.com/enmesh-app/enmesh/commit/b553db98ffd3fc3496d4dd5be9531b33eaf0985c))
* **worker:** extend Archive VFS to RAR, 7Z, TAR/TGZ and S3 Range ZIP ([#64](https://github.com/enmesh-app/enmesh/issues/64)) ([0cf7885](https://github.com/enmesh-app/enmesh/commit/0cf7885e4ab0b285f3c502dca6182b38e0921992))

## [0.1.3](https://github.com/enmesh-app/enmesh/compare/v0.1.2...v0.1.3) (2026-12-07)


### Features

* **ai:** prototype opt-in TypeSafe Jev search reranking and license triage ([#58](https://github.com/enmesh-app/enmesh/issues/58)) ([d65073f](https://github.com/enmesh-app/enmesh/commit/d65073faedee8045ecccdd1a7b1f80a72eb95a1c))
* **api:** add signed slicer download tokens and Printbuddy push handoff ([#62](https://github.com/enmesh-app/enmesh/issues/62)) ([ed28e39](https://github.com/enmesh-app/enmesh/commit/ed28e39b0bfe42e9bb781bab6ffa9d2640357c36))
* **api:** add Studio revision ingest API and Manyfold v0 shim ([#61](https://github.com/enmesh-app/enmesh/issues/61)) ([af1c0f5](https://github.com/enmesh-app/enmesh/commit/af1c0f5dfd333a7ee1eab622c45570b7ea005a65))
* **site:** consolidate suite documentation and cross-repo CI/CD sync ([#31](https://github.com/enmesh-app/enmesh/issues/31)) ([7b6b2b0](https://github.com/enmesh-app/enmesh/commit/7b6b2b0b4c3b9d72ad1ea46e1f140235f145ddee))
* **site:** redesign enmesh.app landing page around the Enmesh Suite and link live roadmap ([#52](https://github.com/enmesh-app/enmesh/issues/52)) ([8e566fa](https://github.com/enmesh-app/enmesh/commit/8e566fa9cd186eff31b428bcee33407a35c550c0))


### Bug Fixes

* **ai:** omit single-option grant_url Choice in TypeSafe license triage ([#59](https://github.com/enmesh-app/enmesh/issues/59)) ([30efd04](https://github.com/enmesh-app/enmesh/commit/30efd04ecddd54144316a1e0150b8421e6c0c7ec))


### Documentation

* **roadmap:** document optional TypeSafe Jev triage items for Milestone 3 ([#56](https://github.com/enmesh-app/enmesh/issues/56)) ([2954ffd](https://github.com/enmesh-app/enmesh/commit/2954ffd38ab36d04df2174e4b5978e4b3d1456f1))
* **site:** align roadmap and Studio docs with SolidCraft CAD pivot ([#60](https://github.com/enmesh-app/enmesh/issues/60)) ([f1b6317](https://github.com/enmesh-app/enmesh/commit/f1b63170763727ce5cf50ec03b462fd76c6c29cb))
* streamline documentation and align with Simple English standard ([#53](https://github.com/enmesh-app/enmesh/issues/53)) ([d7f5e7a](https://github.com/enmesh-app/enmesh/commit/d7f5e7a7177a431b0e6326dd8ce84db9fbd23bbc))
* **suite:** link enmesh-app/enmesh-studio across README, landing page, and docs ([#27](https://github.com/enmesh-app/enmesh/issues/27)) ([1777a4b](https://github.com/enmesh-app/enmesh/commit/1777a4bdc0bfcb5f06e02642c810d9b70f001e7d))

## [0.1.2](https://github.com/enmesh-app/enmesh/compare/v0.1.1...v0.1.2) (2026-12-06)


### Bug Fixes

* **deploy:** allow Cargo.lock workspace version sync during Release Please builds ([#20](https://github.com/enmesh-app/enmesh/issues/20)) ([dc499f5](https://github.com/enmesh-app/enmesh/commit/dc499f583aaa51e501e5eb70aed004ff4095d575))

## [0.1.1](https://github.com/enmesh-app/enmesh/compare/v0.1.0...v0.1.1) (2026-12-06)


### Features

* scaffold Milestone 1 platform, enmesh.app site/docs, and CI/CD ([795f4d7](https://github.com/enmesh-app/enmesh/commit/795f4d733810e98b1eff99dedcbf21d1796e458c))
* Update funding sources in FUNDING.yml ([cc61ed6](https://github.com/enmesh-app/enmesh/commit/cc61ed641f362a957c971c857635bd9a1af0744e))


### Documentation

* add Enmesh security policy ([#3](https://github.com/enmesh-app/enmesh/issues/3)) ([2f73795](https://github.com/enmesh-app/enmesh/commit/2f737951984e0764b86ce5c8aa84c46071902392))
* record enmesh-app GitHub org and enmesh.app domain ([a9406df](https://github.com/enmesh-app/enmesh/commit/a9406dff911777714d93b01c84d90b064912c1ef))
