# What can Enmesh do without AI?

Hub can recover progress from saved decisions and print outcomes. A model can help a maker read a long description. The maker must still control the plan.

These experiments run outside the app. They do not send data to a model or start a print.

## Return to a build after a month

The prototype in [resume.ts](resume.ts) reads an ordered list of plates and a history for one named build. Each print attempt has its own ID. The server assigns each record a sequence number within that build.

The [test](resume.test.ts) repeats the same synthetic history in 1,000 different orders. It duplicates each record and adds a result from another build. Every run gives the same answer.

- The maker accepted nine of 20 plates. Plate 9 is in bin C.
- Plate 10 started. Its outcome is unknown. Inspect that attempt before moving on.
- All 15 choices and their reasons remain available.

The test also removes each of the 34 records in turn. The prototype stops in all 34 cases. It needs the expected final sequence number to detect a missing last record. If two records disagree about the same sequence number, the prototype stops.

When a maker queues a completed item again, the [queue](../../apps/api/src/routes/workshop.ts) resets the count. Save the outcome of each attempt separately. A retry must preserve the earlier result.

This test covers one ordered plan. It does not test database recovery, parallel dependencies, partial quantities, or a change to the plan.

## Find related files

The [sample](sample.mts) reads five public GitHub projects at fixed revisions. It counts STL, 3MF, OBJ, STEP, and STP files across all folders. The sample includes old versions, CAD references, and simulation assets.

| Project | Files | Hub role hints | README links | Groups | Files in groups |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Stealthburner](https://github.com/VoronDesign/Voron-Stealthburner/tree/1572a42e6df5d2f0ddf04a2145be4dc9c3693723) | 65 | 3 | 0 | 12 | 26 |
| [Quickdraw](https://github.com/Annex-Engineering/Quickdraw_Probe/tree/90ffc6ad86e9b21b09139dd89395dd152c9ed2ea) | 15 | 1 | 1 | 2 | 4 |
| [Sofle](https://github.com/josefadamcik/SofleKeyboard/tree/fb294f7c58d0f91c379a9ef339159d4d056643e9) | 32 | 0 | 0 | 5 | 6 |
| [OpenAstroTracker](https://github.com/OpenAstroTech/OpenAstroTracker/tree/26ceb8111af01b75145f5f2c3d69e5deddb37b50) | 200 | 0 | 0 | 43 | 83 |
| [SO-ARM100](https://github.com/TheRobotStudio/SO-ARM100/tree/141aea7bcac2744d92998e30268c413202a56f96) | 153 | 0 | 23 | 24 | 57 |
| Total | 465 | 4 | 24 | 86 | 176 |

Each column measures a different task. Hub suggests a role from the path and format without slicer metadata. The link count covers files with an exact relative path in parentheses in the root README. It excludes other guides and encoded links.

The [grouping rule](neighbors.ts) compares names in the same folder and format. It requires at least three words or numbers. Exactly one must differ. Groups can overlap. Each file counts once in the last column.

The rule finds differences such as left and right, long and short, and printer models. A maker can need both halves of a pair or just one size. Show the difference and let the maker choose. These counts measure coverage. They do not measure accuracy or time saved.

Eight names occur in multiple folders within a project. The [source tests](evidence.test.ts) show how a partial list can hide a second match. Capture currently lists [up to 12 links](../../apps/extension/src/extractors/page.ts). Build the full list from the imported files before treating a name as unique. Keep the original sentence with each reference. A warning can name the same file as an instruction.

## Suggested implementation order

1. Save choices, reasons, quantities, locations, purchases, and attempt outcomes for each named build (#109, #110, #113). Let a maker enter them by hand. Keep dispatch separate.
2. Index source revisions, exact paths, hashes, plates, and measurements (#106, #107, #112). Keep designer replies separate from the questions that give them context. Show unknown versions. Dimensions alone cannot prove fit.
3. Record prerequisites and conflicts. Calculate what remains from accepted quantities and decisions. Show each proposed change separately on a new capture (#111). Preserve the active plan until the maker accepts a change.
4. Let optional models suggest links or summarize corrections. Require a source reference for each suggestion. Use the same review step for local rules, decision models, and generative models. Keep suggestions separate from accepted facts.

## Next experiment

Use a separate sample of Printables projects with different authors and build types. Label required pairs, alternatives, quantities, and unknowns before tuning any rules. Compare manual review, rules alone, and rules with optional model suggestions.

Measure time to resume, corrections per build, missed requirements, and incorrect exclusions. Repeat with AI off and with an unavailable provider. Require identical progress and next actions for the same accepted facts. With AI off, require zero calls to model providers.

## Repeat the experiments

Use the repository root with dependencies installed. Build the shared package first.

```sh
pnpm --filter @enmesh/shared build
pnpm exec tsc -p experiments/build-guides
pnpm exec vitest run experiments/build-guides
```

For the public comparison, sign in to the GitHub CLI. The script reads file lists and root READMEs. It does not download models.

```sh
pnpm --filter @enmesh/api exec tsx ../../experiments/build-guides/sample.mts
```
