---
title: Enmesh Capture
description: Select files in the browser and save them together in Enmesh Hub.
---

Capture saves models and archives to the Managed Inbox in a Hub workspace.
A Model Set keeps the files together with the source and the details you supply.

## Install the extension

Start with a [Hub workspace](/docs/getting-started/).
Read [what Capture can access](/docs/capture/privacy/) before you connect a browser.

### Firefox 142 or later

1. Download the [signed Firefox extension](https://github.com/enmesh-app/enmesh/releases/download/v0.1.6/Enmesh-Capture-Firefox.xpi).
2. Review the permissions and select Add.
3. Pin Enmesh Capture to the toolbar.

If Firefox saves the file without an installation prompt, open Add-ons and themes.
From the gear menu, choose Install Add-on From File.
Select the downloaded `.xpi` file and continue with step 2.

Firefox keeps Capture after a restart and can install updates from Enmesh.
If you disabled automatic updates, select `Check for Updates` from the gear menu.
If Capture disappears, install the signed file again.

### Chrome, Edge or Brave

1. Download `Enmesh-Capture-Chromium.zip` from [Enmesh releases](https://github.com/enmesh-app/enmesh/releases).
2. Extract the ZIP into a permanent folder on your computer.
3. Open Extensions in Chrome, Edge or Brave.
4. Turn on Developer mode.
5. Select Load unpacked and choose the folder that contains `manifest.json`.
6. Pin Enmesh Capture to the toolbar.

Keep the folder in place.
For an upgrade, replace its contents with the new package and select Reload on the extension card.
If Capture disappears, load the folder again.

### Switch installation methods

When you switch to a store install, disable the old copy first.
If the new copy asks for a workspace, pair it with a new Capture key.
Check that you can open a saved model in Hub before you remove the old copy.
If you created a new key for the new copy, revoke the old key. Your models stay in Hub.

## Connect to Hub

1. In Hub, open Settings and select API Keys.
2. Choose Enmesh Capture with project search or Enmesh Capture only.
3. Create the key for your workspace.
4. Open a model page in your browser.
5. Select the Capture toolbar icon.
6. Enter the Hub address and key.
7. Grant the extension access to Hub.

Each key connects to one workspace.
If Hub refuses a key, forget the workspace and pair it again with a new key.
Select the workspace name in Capture to switch, pair or forget a workspace.
Project search finds Model Sets for the same Printables or MakerWorld project in your workspace.
It also lets you check saved Patreon posts and link bonuses to a release.
Existing keys keep their permissions. To add search, pair a new key with project search.

## Save a model

Open a project and select the Capture icon. Review the name, creator, source and license under Edit details and rights.
For one file, select Capture model. Keep the tab open until you see **Saved**.

### Save several files together

This workflow requires [multi-file support](https://github.com/enmesh-app/enmesh/issues/175) in both Hub and Capture.
Version 0.1.7 supports one file per capture.

1. Under Files on this page, select the files you need. For local downloads, select Change file or Local files.
2. Review the names and sizes. Each model or archive can be up to 64 MiB.
3. Review the workspace and Model Set. Capture remembers your last destination for each Printables or MakerWorld project.
4. To start a separate set, select Use a new Model Set. To add files to another match, select Choose an existing Model Set.
5. For a new set, you can include a cover image up to 8 MiB.
6. Select the capture button with the file count. When the browser asks, grant access to the selected sites.
7. Keep the tab open. Capture transfers one file at a time and shows each result.
8. If a transfer fails, select Retry failed. Capture skips the files that Hub already saved.

Within a Model Set, Hub skips a file with the same name and contents.
If the contents change, Hub keeps both copies. A remix uses its own Model Set.
To review the files, select Open in Hub.

### Which files can I select?

- **Printables** can show folders and filenames without direct links. Expand the folders in Files before you open Capture.
- **MakerWorld** can show profiles and plate counts without links to the actual files. A profile alone cannot start a download.
- **Local files** work on either site. If a page only offers a download button, download the files in your browser. Select them together in Capture.

Capture lists up to 200 visible file links. If the page provides sizes, Capture shows them.
For a single direct link, you can also enter a download URL.
If access expires, sign in to the source site again. For a new link, open Capture again and choose the same Model Set.
Saving a description, profile or file list never downloads models.

For a cover preview, Capture can reuse an image from the page.
Select Load preview to request an image without cookies.

A membership label alone does not establish commercial rights.
Review the [license terms](/docs/rights-and-licensing/) before you record commercial use.

## Save a Patreon bonus

Use [v0.1.14](https://github.com/enmesh-app/enmesh/releases/tag/v0.1.14) or later for both Hub and Capture.
[Signed-in download tests](https://github.com/enmesh-app/enmesh/issues/209) are still open for member posts, one-time purchases and trials.

1. Sign in to Patreon and open a post, your feed or a creator's Posts tab. Select Capture.
2. On a feed, filter the posts by creator or date. Capture reads up to 100 posts on the page.
   Load more posts on Patreon or narrow the feed there, then open Capture again.
3. If your key has project search, select **Check saved posts**. This sends the post IDs in the list to your workspace.
   Select **Already saved** to open a previous save.
4. Select **Review files** or **Review post**. Choose the attachments you want.
   If a creator links to another site, check the host and open the link.
   Download the files in your browser. Return to the post in Capture and choose **Local files**.
5. Check the title, creator, post date and rights. Date filters can use labels such as “Yesterday.”
   Without an exact date, Capture leaves the field blank. You can enter it yourself.
6. To link a bonus, open the original release in Hub. Copy the link from its Model Set title.
   Paste it under **Link to a saved release** in the same workspace. This step needs project search.
   For a bonus you already saved, check saved posts first and select **Link without uploading**.
7. Select the capture button to save the files. Repeat for each post.

A bonus can stand alone. Each post keeps its own source and license.
Two posts with the same title stay separate.
Hub uses the post ID to find the same Model Set after a title change.
It skips identical files, keeps new versions and preserves your build progress.

Capture does not sync your account in the background. It keeps cookies and temporary download links in your browser.
For a locked post, select **Open post** to check access on Patreon. If a download expires, sign in again and reopen Capture.
Your earlier saves stay in Hub. Access to a post does not prove commercial rights.

## Optional metadata suggestions

Capture can read page details without AI.
Follow the [server setup guide](https://github.com/enmesh-app/enmesh/tree/main/apps/extension#enable-metadata-suggestions) to enable **Suggest metadata**.
When you request suggestions, Hub sends candidate titles, creator names, and their locations on the page to TypeSafe.

## Save a Printables section

Capture reads the open tab. It does not download the files in a list.
Use the same Model Set for the description, files, and designer replies.

1. Save a model from the project in Capture.
2. On Printables, open the section that you need.
3. Expand the folders or replies that you want to include.
4. Select the Capture icon.
5. Review the section and its destination in Hub.
6. Select Save this section only.
7. In Hub, open Virtual Model Sets.
8. Select Build guide on the Model Set.

For a return visit, Capture remembers the last Model Set for the project and workspace.
To change the destination, select Choose an existing Model Set.
Enter part of its name and select Search.
Select a matching Model Set.
If search is unavailable, select Use a Model Set ID and paste the ID from the guide.
Hub keeps a remix separate from its source.

A partial list can omit files or replies.
If the latest visit misses a section, Hub keeps earlier entries.
The guide separates files on the site from files in Hub.

Capture uses the designer account to identify replies.
For a short reply, Capture can include the direct question for context.
Review the question before you rely on the answer.
The guide works without AI.

## Review corrections

In the guide, read Corrections and warnings.
Hub looks for dates, update headings, warnings, and designer replies.
This list can miss instructions.
Compare the original statements before you choose a part.

1. Enter a name under New build.
2. Select Create build.
3. On a correction, select Match to part.
4. Enter the part name.
5. If you know the revision, enter it under Version.
6. Select `Confirm match`.

A date alone does not identify a revision.
Hub groups similar filenames as suggestions.
A group can contain several formats for the same part.
Use Remove match to undo your decision.
Each build keeps its own matches and a copy of the source history.

## Save a MakerWorld section

Open the project and expand Print Files and the replies that you need.
Select the Capture icon.
Under Build guide, select the description, profiles, or replies.
Review each section.
Save each section to the same Model Set.

A print profile describes how a maker prepared the print.
Capture lists the profile title and author role.
If the page shows a plate count, Capture includes it.
A profile change does not change the revision of a part.
Hub keeps advice from another maker out of the designer corrections.

If Capture cannot identify the designer, it marks replies as unavailable.
The page can show only part of a thread.
When you save more replies, Hub keeps your progress.
Capture does not post to either site.

## Plan a build

Open Virtual Model Sets and select Build guide on a Model Set.
You can use local files, a project from Capture, or both.
Hub drafts the plan in your browser from the files and sources in the guide.
It needs no AI service.

1. Under New build, select Draft build plan and enter a name.
   For an existing build, select Review plan suggestions.
2. Open Choices to compare formats, sizes and revisions.
   Similar names do not prove that parts fit together.
3. Under Parts, open File evidence to see each path.
   A file on the source site can be missing from Hub.
4. Compare Hardware and Steps with the original instructions and designer replies.
   A direct question gives context only.
5. Select each suggestion that you want to keep.
   Edit names and alternatives as needed. If a count is missing or sources disagree, enter the quantity yourself.
6. Open Selected to review your choices. Select Apply selected.

For example, `Print 2 Foot.stl` gives a count for one file.
If several files share that name, Hub leaves the count open.
Hub looks for short hardware lists such as `4 M3 screws` and numbered instructions.
It can miss other wording, so read the sources before you print.

Dismiss hides a suggestion for this review. Back leaves the draft without a save.
Hub adds only the items you select. It leaves decisions open and adds nothing to the print queue.
After another capture, review Source changes before you draft again.
Hub keeps the existing answers, progress, hardware reservations and print history.

### Copy a build plan

To make another version of the same project, open the original under Named build.
Select Copy plan and enter a new name.

1. Review the items, quantities and steps. Hub keeps the rules, dependencies and measurements.
   It keeps the same sources and file revisions. If a file changed or went missing, read the warning before you print.
2. Choose which answers to keep. Hub selects all answers at first.
   Select any reasons or instructions you want to reuse. Hub leaves these boxes empty at first.
3. Select Create copy. To leave without a copy, select Back.
   If someone edits the original during your review, reopen the guide and review the plan again.

The original keeps its place. The copy starts with every step open and no parts on hand.
It has no reservations, print history, costs, approvals, workbench notes or queue entries.
Hub does not use stock or contact a printer. You can copy a plan with AI off.

### Add an item by hand

To start with an empty plan, enter a name under New build and select Create build.
Each named build keeps its own parts, choices, supplies, and assembly steps.

1. Under Workbench, select Add item.
2. Choose the type and required quantity.
3. For a printed part, choose a file and record the revision.
4. Record the quantity on hand and the storage location.
5. Select Review changes.
6. Select Apply changes.

Use Add step to record instructions.
Under Requires, select the parts and earlier steps that you need.
Link to the source or enter a personal note.
Use Reopen step to correct a mistake.

### Link a slice to a part

To keep a design review with a build, [send the slice review from Studio](/docs/integrations/#receive-a-slice-review).
Choose the right version of the build and the part. Compare the reviews before you accept the change.
Under Studio reviews, open Review history to return to the saved revision.

### Reserve shared hardware

Use **Shared hardware** to track pieces that several builds need.
Keep hardware that you already set aside for one build out of the shared count.

1. Open Virtual Model Sets > Shared hardware.
2. Select Add stock.
3. Enter a stock name and the total number of pieces on hand.
4. Select Save count.
5. Open the build guide and choose a named build.
6. Under Workbench, add a hardware item and enter its required quantity.
7. Enter any pieces you already set aside outside shared stock.
8. Select Review changes.
9. Select Apply changes.
10. Under Hardware, choose the matching item from Shared stock.
11. Select Request to reserve the remaining quantity.

Hub fills requests in order.
If you have ten inserts and the first build requests eight, two remain available.
If the next build requests six, Hub reserves two for it.
The shopping list shows four inserts to buy.

Open Shared hardware in any build guide or under Virtual Model Sets.
The shopping list combines shortages from all active requests in the workspace.
Select Update count to record a delivery or correct a count.
Include reserved pieces in the total.
Open Recent activity to see who changed a count or requested or released hardware.

To cancel a request, select Release request on the hardware item.
Hub gives the available pieces to the next request in line.
Release the request before you change the item or a choice that changes its quantity.
A reservation never deducts filament or marks a part as printed.

### Choices

If the project offers alternatives, select Add decision.
Enter the question and the possible answers.
For a measurement, enter the unit.
You can leave the answer open.

Edit an item to add conditions, a quantity rule, or a conflict.
Review the effects before you apply the change.
Hub keeps answers for inactive alternatives.
Select Show inactive alternatives to see them.

### Measurements

Use Compare two features to record measurements by hand or from a model.
For each model, make sure that the scale is correct.
Select Measure and pick two points on the feature.
Select Use distance.
If the designer gives a tolerance, select the source and enter the tolerance.
Hub shows the difference in millimeters.
Overall dimensions alone cannot establish fit.

## Resume a build

1. Open Virtual Model Sets.
2. Under Resume a build, select the project and the named build.
3. Read Where you stopped and Needs review.
4. Select the next action.

Hub shows the last status that it recorded.
If Hub lost contact during a print, inspect the plate.
Record all usable parts, a partial result, or a failure.
If you do not know the outcome, leave it open.
Hub counts only the parts that you report as usable.

Select All decisions to see your answers and reasons.
Select Inventory and notes to see missing items and storage locations.
You can save a note for the next session.
You do not need to pause a build before you leave.

## Review changes to a project

Save the same section again with Capture.
Open the named build and read Source changes.
Hub shows the old and new text and the work that each change can affect.
If Capture cannot read the entire section, Hub keeps earlier entries.

Select Accept for this build or Skip change for each entry.
Accept changes the reference material for this build only.
Review affected measurements and completed steps before you change a part.
Hub keeps your files, answers, notes, and print history.
Use Review history to see earlier decisions.
