---
title: Public roadmap
description: Follow work on Hub, Capture, and Studio. Find the releases and guides for each step of a build.
---

The [Enmesh Suite Roadmap](https://github.com/orgs/enmesh-app/projects/1) shows planned work, work in progress, and completed issues.
For a specific feature, open its issue to see the scope and follow the discussion.

## Run a personal workshop

[M6](https://github.com/enmesh-app/enmesh/issues/222) brings a personal workshop into Hub.
[Hub v0.1.16](https://github.com/enmesh-app/enmesh/releases/tag/v0.1.16) includes printer controls, filament tracking and print history.
[Hub v0.1.17](https://github.com/enmesh-app/enmesh/releases/tag/v0.1.17) adds [workshop recovery](/docs/print-queue/#move-workshop-records), [optional reminders](/docs/print-queue/#make-workshop-reminders) and [event feeds](/docs/integrations/#workshop-event-feeds-and-webhooks).

You own two printers of the same model. One has a larger nozzle. The other is halfway through a rebuild.
Which one printed your last good part, and what changed since then?

Hub tracks [print attempts](/docs/print-queue/) and [build progress](/docs/capture/#resume-a-build).
Open the [Workshop view](/docs/print-queue/#find-your-place-in-the-workshop) to see the printer, plate and build together.
After a break, see the last known result, what remains uncertain and the next action.
If a printer loses contact mid-print, Hub keeps the result open until you review it.

### First, see what needs attention

- [Find a printer](https://github.com/enmesh-app/enmesh/issues/223) by location, nozzle, material or project. Save views for active builds, experiments and repairs.
- [Choose your alerts](https://github.com/enmesh-app/enmesh/issues/224) by printer or group. Open the affected print from a [shared outage alert](/docs/print-queue/#check-an-alert). Private cameras and time-lapse playback are optional.

### Prepare and run the next print

- [Prepare a plate](/docs/print-queue/#prepare-and-review-a-plate) from a file or saved build. Compare printers, review slices, save setups, and check the plate timeline.
- [Choose printer controls](/docs/integrations/#printer-and-inventory-compatibility) for each machine. Check which commands each printer supports before you turn them on.
- [Check loaded spools](/docs/print-queue/#find-weigh-and-move-filament) against the whole plate. Account for color changes, waste and retries.

### Keep the workshop ready

- [Schedule service](/docs/print-queue/#schedule-printer-service) and [compare test prints](/docs/print-queue/#compare-prints-and-reuse-a-setup) before and after a change.
- [Restore workshop records](/docs/print-queue/#move-workshop-records). Check file matches and skipped records before you import.
- [Test a reminder](/docs/print-queue/#make-workshop-reminders) for a cool bed or low stock. Send selected events to a [home dashboard](/docs/integrations/#workshop-event-feeds-and-webhooks).

One person can manage a large collection without a team account or a production schedule.
Core tasks work with AI off. Printer control stays optional. Reminders cannot start a print.
[Shared facilities, print farms and commercial tools](https://github.com/enmesh-app/enmesh/issues/230) come last, outside M6.

## Find features in your version

A change can reach the main branch before it appears in a release.
Compare your installed version with the [Hub and Capture releases](https://github.com/enmesh-app/enmesh/releases) or [Studio releases](https://github.com/enmesh-app/enmesh-studio/releases).
Hub and Studio have separate release schedules.

### Switch between Hub and Studio

The [suite switcher](https://github.com/enmesh-app/enmesh/issues/220) adds a link to the other app in each header.
It opens a new tab so you can browse the library while you work on a design.
Track both releases in the issue. Each app still works on its own.

### Set up the workshop

Run [Hub](/docs/getting-started/) and [Studio](/docs/studio/) together or on separate servers.
Open them in a browser on Windows, macOS or Linux. [Capture](/docs/capture/) stays in your browser.
Look for `Enmesh-Compose.zip` in the Hub release assets.
For releases without a bundle, follow the [source setup](/docs/getting-started/#build-hub-from-source).

Mount a library directly on the Hub server where possible.
For a share on another host, [sync the catalog](/docs/storage-and-archives/#sync-a-remote-nas-catalog) without copying the original files.
[Return a CAD edit](/docs/studio/desktop-companion/) through the browser and keep the earlier revision.

Track release checks for the [Compose bundle](https://github.com/enmesh-app/enmesh/issues/174), [scanner](https://github.com/enmesh-app/enmesh/issues/173) and [Studio image](https://github.com/enmesh-app/enmesh-studio/issues/64).

### Capture project files

We plan to add automatic updates through three stores.
Track the [Chrome Web Store](https://github.com/enmesh-app/enmesh/issues/216),
[Firefox Add-ons](https://github.com/enmesh-app/enmesh/issues/217) and
[Microsoft Edge Add-ons](https://github.com/enmesh-app/enmesh/issues/218) listings.
Until each listing goes live, use the [signed Firefox download or Chromium ZIP](/docs/capture/#install-the-extension).

[Select several files](/docs/capture/#save-several-files-together) for one Model Set.
You can retry failed transfers without copying the other files again.
Both Hub and Capture need [multi-file support](https://github.com/enmesh-app/enmesh/issues/175).
Version 0.1.7 supports single-file capture.

[Hub and Capture v0.1.14](https://github.com/enmesh-app/enmesh/releases/tag/v0.1.14) added the Patreon post browser.
Filter posts by creator or date. [Save a Patreon bonus](/docs/capture/#save-a-patreon-bonus) on its own or link it to a release from another site.
Follow [#209](https://github.com/enmesh-app/enmesh/issues/209) for the remaining signed-in download tests.

The same release fixes how Capture reads model titles, creators and licenses on Printables and MakerWorld.

### Compare two revisions

[Compare the members of two Model Sets](/docs/compare-revisions/) with an assistant you already use.
The [Hub trial](https://github.com/enmesh-app/enmesh/issues/188) checked file IDs, dimensions and a question about fit.
You can keep workspace AI off.

## M5 · From library to repeatable builds

You left a 20-plate build halfway through plate 10.
A month later, you want to finish it and start a second version.
M5 lets you reuse the plan and keep your decisions. Hub counts each part once.
The guides below cover changes on the main branch. Look for the controls in your installed version.

### Turn a file list into a plan

In Hub, [review a draft build plan](/docs/capture/#plan-a-build) from local files or a project from Capture.
The [plan review](https://github.com/enmesh-app/enmesh/issues/176) shows the source for each suggestion.
Edit counts and choose which parts and steps to keep. The guide works without AI.

[Copy a build plan](/docs/capture/#copy-a-build-plan) to make another version of the same project.
Choose which answers and reasons to keep. The [new build](https://github.com/enmesh-app/enmesh/issues/177) starts without completed steps, reserved hardware or print history.

### Keep design work with the build

In Studio, [recover a sketch draft](/docs/studio/design-workspace/#recover-a-sketch-draft) after a reload or a switch to another design.
[Draft recovery](https://github.com/enmesh-app/enmesh-studio/issues/62) keeps unsaved edits in the current browser.
[Send a slice review](/docs/integrations/#receive-a-slice-review) to a named Hub build.
Choose the part and compare the change before you accept it.
The [Studio review](https://github.com/enmesh-app/enmesh-studio/issues/63) never starts a print.

### Other integrations

[Check FilaMan stock](/docs/integrations/#import-active-spools-from-filaman) in the Filament Library before you plan a print.
[FilaMan support](https://github.com/enmesh-app/enmesh/issues/158) needs the Spoolman API plugin. Select **Sync now** to refresh the list.

## Follow a project from download to print

### Move an existing library

[Preview a PrintStash, Manyfold or CSV catalog](/docs/storage-and-archives/#import-from-printstash-manyfold-or-csv) against the files in your library.
Check [which fields Hub can import](https://github.com/enmesh-app/enmesh/issues/165) and select the records to keep.
[Bring your Printventory catalog into Hub](/docs/storage-and-archives/#import-from-printventory) from a database backup or a JSON export.
[Review saved searches and workshop records](/docs/storage-and-archives/#review-workshop-records) before you link printers or spools.
[Relink moved files](/docs/storage-and-archives/#relink-a-moved-library) to keep build progress, notes and slice links.

### Keep the instructions with the parts

A project can include several versions of a part and corrections from the designer.
[Review corrections](/docs/capture/#review-corrections) alongside their sources.
If the designer updates the project, [choose which changes to accept](/docs/capture/#review-changes-to-a-project).
Each named build keeps its own choices and progress.
[Reserve shared hardware](/docs/capture/#reserve-shared-hardware) and see one shopping list across builds.

### Design and revise a part

[Model a part in Studio](/docs/studio/design-workspace/#model-a-part-interactively) or [adapt an existing part](/docs/studio/design-workspace/#adapt-an-existing-part).
Save a revision before you compare a new fit or change a dimension.
The interactive tools work without AI.
For conversational design and other optional features, see [AI features](/docs/suite/#choose-optional-ai-features).

### Move between slicers

[Compare slicer support](/docs/print-queue/#slicer-compatibility) for desktop links, local slicing, and file exchange.
When you [prepare a 3MF copy](/docs/print-queue/#move-a-3mf-project-between-slicers), review which settings carry over.
Hub keeps the original file intact.

### Resume a build

[Review unfinished work](/docs/capture/#resume-a-build) before you [queue another plate](/docs/print-queue/#queue-a-plate-from-a-build).
You can track progress without a printer connection.
[Track material costs](/docs/print-queue/#track-material-costs) across failed prints and retries to see the cost per usable part.
To start a print from Hub, [set up direct printing](/docs/integrations/#9-start-a-print-from-print-queue) separately.
