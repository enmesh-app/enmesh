---
title: Print Queue and slicers
description: Plan a batch, export a checklist, and move 3MF projects between slicers.
---

Print Queue tracks work in Hub.
Adding a file or changing its status does not start a printer.

## Find your place in the workshop

Open **Workshop** from the Hub sidebar or Print Queue.
The workshop shows printers, recent work, and items that need your attention.
Use search to find a printer by name, location, nozzle, material, or project.
Add a group or label to keep related machines together.
Pin a printer for quick access, or save a view for a set of machines.

Mark each printer as normal, experimental, under repair, off, or stored.
The mode helps you tell an expected shutdown from a printer that stopped during a job.
Open **Wall display** for a read-only view of the workshop.
It uses your Hub sign-in.

After Hub receives a reading, you can see the last contact and the last good reading.
A last good reading has a time. If Hub loses contact, that reading becomes stale.
An idle printer does not prove that a print finished.
Hub leaves the result open until you review what happened.
Some printers report an estimate of the time left.

### Review an observed job

Choose **History** or **Review jobs** on a printer.
Find the job and choose **Review result**.
Compare the current machine setup with its saved setup.
You can open a linked build to check its choices and progress.
If a job belongs to a queue item, choose that item and select **Succeeded** or **Failed**.
Choose **Save review** to record your result.
Hub does not match jobs by filename alone.
If the match is unclear, leave the job open until you know what happened.
Reviewing a job does not start another print.

Workshop uses the [printer connections](/docs/integrations/#printer-and-inventory-compatibility) already in Hub.
Moonraker history includes up to 20 recent jobs.
For other printer types, Hub shows jobs it observed while running.
The workshop works without AI.
Printer tests use simulators. Test your physical machine before relying on its readings.

### Check an alert

A print pauses while you are away. Open **Workshop** and choose **Open print** on the alert.
Hub opens the attempt that triggered the alert. Two prints can share the same filename.
If several printers lose contact in one minute, choose a printer in the shared alert.
Open **History** or **Review jobs** for the printer timeline.
Hub records changes while your browser is closed.

Choose **Mute 1h** to silence repeats for that print for an hour.
Choose **Acknowledge** to clear an alert for the workspace.
Neither action records a result. Review the part separately.

Owners and admins can set **Alert rules** for the workshop, a group or one printer.
A printer rule takes priority over a group rule. A group rule takes priority over the defaults.
Machines in storage, under repair or off stay quiet.
Choose **My delivery** to opt in to channels that your server and workspace allow.
During quiet hours, check Workshop for new alerts. Hub skips outside notices during that time.

### View a private camera

Ask the server operator to [connect a camera](/docs/integrations/#set-up-workshop-alerts-and-cameras).
Open the printer history. An owner or admin can turn on **Allow live viewing**.
Only owners and admins can see images until they share viewing with members.
A link alone gives no access.

To record a time-lapse, choose **Save stills during active prints**.
Use **Play saved stills** to watch recent frames in order.
Hub keeps stills for 24 hours by default. Choose a limit from 1 to 168 hours.
Turning off live viewing or recording deletes the saved stills.

To check for a frozen camera or a sudden change in the scene, enable **Allow advisory image checks**.
Choose **Check recent views** during a print.
Hub compares the images locally and explains what changed.
A lighting change can trigger a warning. Inspect the print before you act.
These checks cannot establish a print failure or control a printer.
Alerts and print history work without a camera or AI.

## Compare prints and reuse a setup

Open **Workshop** and choose **Print history**.
Search for a file, revision, printer, material, setting, tag or note.
Use the dates and outcome to narrow the list. Dates include both days in UTC.

1. Open a print. Hub compares it with the last successful print on that printer.
2. Choose another print to compare two setups. Check the nozzle, firmware and slicer profile.
3. Record the failure, what fixed it and any tags. Add up to four photos.
4. Enter the energy in kWh. Choose a reading or an estimate and save the notes.
5. On a successful print, name the setup and choose **Save as plate setup**.
   Check the printer and spools before you use the preset. Saving it sends no printer command.

Hub saves the setup at the start of each print. The record stays after a rebuild or disconnect.
If several plates match, Hub leaves the plate unknown.
Older prints can lack a saved setup. A matching printer name alone does not link a print.

### Read the totals

Hub counts each print once. Each retry counts as a separate print.
The success rate counts full successes out of full, partial and failed prints.
Hub leaves cancelled and unknown results out of the totals.
Reported time and weight appear separately from estimates. A blank reading means unknown.
Material cost includes waste and failed prints. Hub divides that cost by the number of usable parts.
You need prices in one currency and a part count for each print.

Choose **Export visible history** to save the filtered records and setups as a CSV file.
The file includes the number of photos. The images stay in Hub.

## Schedule printer service

Open **Workshop**, choose **Service** and select a printer.
Owners and admins can record a change to a nozzle, firmware or tuning.
Add the date and notes for a modification or calibration print.

1. Name the reminder. Choose an interval in days, print hours or grams, or select a device warning.
2. Add a checklist, parts and supplies. Choose **Add reminder**.
3. Choose **Pause new assignments** before service. This leaves the current print alone.
   If a start request is pending, check its result first.
4. Choose **Log service**, complete the checklist, add notes and choose **Save entry**.
5. When the printer is ready, choose **Resume assignments**.

Each schedule groups all the reasons into one reminder.
If you mute an alert, Hub still counts the device warning for service.
After a print finishes, Hub counts reported hours and grams. It skips missing readings and estimates.
Removing a reminder keeps the dated entries in the machine log.

## Plan a batch

1. In Hub, open Print Queue.
2. Select New batch and enter a name.
3. Select Create batch.
4. Open a file or Model Set in your library.
5. Select Add to queue.
6. Set the quantity and choose the batch.
7. Select Add to queue in the dialog.

In Print Queue, select a batch to see its items.
Select Export CSV for a spreadsheet.
For a paper or PDF checklist, select Print / Save PDF.

Use Mark printing, Mark done, or Mark failed to record progress.
Select Requeue to try a job again.

## Find, weigh and move filament

In **Filament Library**, select **Add filament**. Choose **Individual spool** to track one roll.
Choose **Total by weight** for a supply that you keep in one container.
Enter the brand, material and color. Leave an unknown weight blank.
You can add a shelf, a preset, the empty container weight, a drying date and a price per kilogram.

Set **Low stock at** to choose the weight for a reminder.
Hub counts known reservations against the available stock.
Use the cart next to a material to add it to **Shopping**. Select the cart again to remove it.
You can search by material, color, preset, printer, feeder or shelf.

1. Select **Label** to print a QR code and a barcode. You can also write the spool ID to an open NFC tag.
2. At your bench, select **Scan a spool**. Use the camera, a scanner or a compatible NFC reader.
   You can also paste the code. Camera and NFC support depend on the browser and device.
3. Select **Weigh or move**. Enter the total from the scale and the empty weight.
   Check the net weight and select **Save weight**. For a direct reading, use **Edit** and enter the net weight.
4. To record a move, choose storage or a printer. For a printer, enter the feeder, slot and tool.
   You can name a slot that this spool backs up. Check both locations before you select **Swap spools**.

Hub records your move. Change the filament at the printer.
If you disconnect a machine or change its controller, check the last location before use.
Hub keeps one record for each spool.
For FilaMan and Spoolman, use **Sync now** to refresh weights.
Hub keeps your local locations and shopping list. It never writes to either source.

## Move workshop records

Open **Workshop → Move records** as an owner or admin.
Choose **Export workshop** to save a JSON copy of supported records.
Keep the copy in your backup store.
The export includes file names and checksums, printer profile details, individual local spools, idle queue cards, manual prints, and finished print history.
Bulk inventory stays in the original workspace. Keep a separate record of it.
It does not include file contents, printer connections, passwords, access grants, active jobs, or start commands.
The saved history includes known values and results. Missing facts stay unknown.
Hub can export one archive up to 9 MB. A larger workshop needs another backup method until exports can be split.

To recover records in another workspace, first upload or scan the original files there.
Hub matches each file by checksum.
Then choose the JSON file, select **Preview import**, and read each decision.
The preview lists local file matches, records ready to add, records already present, and blocked records.
A file with no match or several matches needs your review.
The preview also names unsupported fields. Remove them from the export before you try again.
Choose **Import ready records** only after checking the list.
If the destination changes, Hub asks for a fresh preview.
Importing the same archive twice adds no duplicate records.

Hub saves imported printer profiles as templates with no connection.
Read them under **Saved printer profiles** and **Imported print history** on the same page.
Queued cards return without a printer assignment.
Imported finished controller and build history stays in the archive list.
Later exports keep these records and saved printer profiles with their original identifiers.
Manual print records keep their dates and any saved file names, revisions and materials.
If the old file is gone, Hub keeps the print record without a file link.
Check spools and files before you use a restored queue card.
This import does not restore a full server or database backup.

## Make workshop reminders

Open **Workshop → Rules** as an owner or admin.
Rules start off.
Name a rule, choose **Printer bed cools** or **Spool stock is low**, and enter a threshold.
For a bed rule, choose all available printers or a saved group.
Hub can use bed temperatures from Moonraker, PrusaLink and Bambu LAN.
Hub excludes OctoPrint because its job report has no bed temperature.
Choose **Add rule**, then **Test rule**.
The test lists affected and excluded printers or spools without saving a result.
It names machines that are stored, under repair, off, disconnected, or paused for service.
Check the group and exclusions before you choose **Turn on rules**.

A fresh idle bed reading must cross from above the threshold to that temperature or lower. Hub then adds a reminder.
A known spool weight must cross from above its threshold to that weight or lower. Hub then adds a task.
The first reading sets a starting point. It does not make a task.
Old and repeated readings do not make another result.
After a lost connection or a gap of more than two minutes, the next bed reading sets a new starting point.
Choose **Complete** beside a result to mark it done.
Choose **Turn off all rules** to stop new results for the workspace.
Turning rules on again starts from current readings.
The **Recent results** list keeps earlier results.
Rules do not send printer commands.

For home dashboards and other connections, see [workshop event feeds and webhooks](/docs/integrations/#workshop-event-feeds-and-webhooks).

## Prepare and review a plate

Open **Print Queue** and choose **Prepare** on a queued item.
Choose a source version and plate. A Model Set can hold several files and plates.
In **Setup**, compare the printer facts before you choose a machine.
Check the bed, nozzle, firmware, material, file format, and spool slots.
Map each slot to a spool. Enter the estimated grams for each slot on a plate with several colors.
Hub shows the amount you need and the weight left after other reservations.
An unknown amount stays unknown. Check the actual spools and colors at the printer.
You can save a named setup or repeat one from a successful print.

For STL and supported 3MF files, use **Layout** to move, rotate, scale, or copy parts.
Check the bed and overlap warnings.
You can also arrange the parts automatically.
To slice the new layout, download a separate STL.
Or choose **Save copy to Inbox for slicer** and then **Open layout in slicer**.
The source link in **Slice** still opens the original.
The copy holds geometry only. Review colors, supports, and slicer presets again.
Your source file stays in the library. If a project cannot be converted, download the original and open it in its own slicer.

In **Slice**, choose your slicer or open Studio.
Studio opens separately. To bring the source into Studio, download it.
You can open a supported project in a desktop slicer or download a copy.
After slicing, upload the returned G-code and choose the matching plate.
If you edited the layout, compare the parts and their positions with the preview.
Check that the G-code matches the edited layout. Hub cannot check that match for an external slicer.
Review its layers, time, material estimate, cost, and changes from the last successful run.
Wait for Hub to finish reading the G-code before you save a review.
To return later, use **Save draft**. After checking the slice, printer, and loaded material, use **Save review**.
Unknown printer facts still need your judgment.

In **Timing**, choose a start window, a prerequisite, or a hold.
The **Plate timeline** shows the order and an estimated finish for each printer.
The estimate uses the remaining quantity and the print time per plate.
Move a plate up or down to change the order. Use **Review** to reopen its plan.
If a nozzle, source, quantity, or selected spool changes, Hub asks you to review the affected plan again.
A plan and start window cannot start a printer. Preparing plates works with AI off.

When you review a successful print in **Workshop**, choose the queue item and the setup you used.
Hub can then compare that exact setup with the next plan.
If you are unsure, leave the setup blank.

## Inspect a slice

[Preview the layers](/docs/storage-and-archives/#preview-a-slice) of a G-code file before you print.
Link the slice to the source file in a Model Set to keep a history of your revisions.

## Slicer compatibility

Start with the slicer you already use.
Studio includes a preset browser for OrcaSlicer.
Hub and Studio both work without it.

| Slicer | Run on the Studio server | Open from Hub | Convert 3MF to this format |
| --- | --- | --- | --- |
| OrcaSlicer | Browser or server profile | Desktop link | Yes |
| PrusaSlicer | Server profile | Desktop link | Yes |
| Bambu Studio | File exchange | Desktop link | Yes |
| UltiMaker Cura | File exchange | Desktop link | No |
| Anycubic Slicer Next or another STL slicer | File exchange | Download | No |

### Slice in Studio

[Configure a local slicer](/docs/studio/configuration/#local-slicers) and select a profile under Prepare slice.
Studio copies the profile for each job.
File generation and review tests cover OrcaSlicer 2.5.3 and PrusaSlicer 3.0.0-alpha11 with JSON profiles.
Before printing, [compare the profile with your printer](/docs/studio/design/#profile-scope).

### Use your desktop slicer

[Hub desktop links](/docs/integrations/#2-desktop-slicer-handoffs) need an application that handles the link on your computer.
You can always download a local library file and open it yourself.
A desktop link does not run the slicer on the server.

In Studio, [export one body or the whole plate](/docs/studio/design/#slice-an-assembly) as STL.
For a saved revision, you can also download STEP.
Choose a format that your slicer accepts.

To [review a desktop slice](/docs/studio/design-workspace/#use-a-desktop-slicer), export plain text G-code and open the same saved revision.
Studio records a manual link and the file hash.
You must make sure that the file matches the revision and printer.
Binary G-code and archives cannot enter this review.
No step starts a print.

## Move a 3MF project between slicers

1. In Hub, open a 3MF model from your library.
2. Select Prepare for your default slicer or use the arrow to choose OrcaSlicer, Bambu Studio or PrusaSlicer.
3. Review the source, objects, copies, plates and filament slots.
4. Select Open in your slicer or Download copy.
5. In the slicer, review plate positions, colors and material assignments.
6. Choose your printer and material presets before you slice.

If the whole project matches the slicer, Hub offers the original.
For a different slicer, Hub prepares a separate copy and keeps the original intact.
For modifiers that Hub cannot convert, open the original in its own slicer.
Unknown source means the metadata contains no clear match.
Compare the copy with the original before you slice.

A copy keeps geometry, positions and supported colors.
It omits toolpaths, support paint, presets, thumbnails and unsupported extensions.
PrusaSlicer 3 can discard paint or slot assignments.
Slicers can also move parts on import.

If the desktop link fails, download the file and open it in your slicer.
Each link works once and expires after five minutes.
Select Refresh links for a new pair.
If you change the original, prepare it again.

Hub needs access to the model bytes.
Remote NAS catalog entries and sliced G-code packages do not support conversion.
The model and any containing archive must each fit within 128 MiB.
For unsupported projects, use Download to keep the original.

### Choose a plate

For a project with several plates, open All plates.
Choose a plate by name or number.
If any copy lacks a plate, Hub offers only the whole project.
Hub keeps the original coordinates in the separate file.
Arrange the parts inside the target bed before you slice.

The two views show the same scale from above.
Each box marks the space around a part.
Hub reads the prepared file and compares it with the source.
Amber marks a difference.
Expand the list below the views to read changes to placement, plate, paint or material assignments.
For large projects, Hub compares the first 200 copies.

### Match local presets

1. Export printer and material presets from your target slicer.
2. In the report, expand Match local presets.
3. Choose OrcaSlicer or Bambu Studio JSON files or a PrusaSlicer INI bundle.
4. For each source entry, choose a target preset.
5. Review unknown values in the slicer.
6. Select Approve mapping for each match you want to keep.
7. Select Download approved mappings.
8. Use the list to select the presets in your slicer.

Preset files stay in your browser.
Hub blocks duplicate names and known material conflicts.
Approval records names only.
It does not change machine commands or establish that the part fits your printer.

### Prepare several projects

1. In Files, select up to 20 model 3MFs.
2. Select Prepare 3MFs.
3. Choose a target slicer.
4. Select Prepare.
5. For each result, select Review file and download the file you need.

Hub prepares one project at a time.
If a file fails, select Retry for that file.
Closing the dialog stops the batch after the current project.
These actions never start a print.

## Connect a printer

Hub reads status from Moonraker, PrusaLink, Bambu LAN, and OctoPrint.
Bambu LAN and OctoPrint only report status.
Select **Test printer connection** before saving a printer.
Select **Controls and history** to see supported actions and recent requests.
Only a workspace owner can allow individual actions for owners and administrators.
Select **Send to printer** to upload a file. Choose **Upload and start print** only after you check the bed.
For a replacement controller, select **Edit connection** on the original printer to keep its notes and jobs.
Direct printing requires separate [setup and explicit approval](/docs/integrations/#9-start-a-print-from-print-queue) for Moonraker or PrusaLink.
Sending G-code to Printbuddy does not start a print.

## Queue a plate from a build

Open the build guide for a Model Set.
Select a file for each printable part in the workbench.
Use the same file for parts on one plate.

1. Select Plan a plate.
2. Choose the file and enter a plate name or number.
3. Enter the number of plate copies.
4. Enter the quantity of each part on one plate.
5. Review any copies in the queue.
6. Select Add to queue.

A queue entry does not start a printer.
When you start work, select Mark as printing.
After the print, record the outcome in the guide.
For a partial result, enter the usable count for each part across all copies.

The queue shows an incomplete plate under Failed with its usable quantities.
To retry only missing parts, plan another plate with those parts.
A retry from the queue repeats the whole plate.
The guide keeps each attempt.
If you remove a plate during a print, the guide keeps its outcome open.

Record parts from other sources under On hand outside the queue.
Hub adds the usable parts from each print you record.
Print results do not complete assembly steps.

## Track material costs

In the build guide, open Print queue and plate history.
Record the outcome before you add material.
For a failed print, include the material that you lost.

1. On the finished attempt, select Record material.
2. Choose a spool from inventory or enter a name.
3. Enter the actual grams for all copies, including waste and supports.
4. If you know the price, enter the price per kilogram and the currency code.
5. For each additional spool, select Add spool.
6. Record waste as part of the total. Select the source of the reading.
7. To update manual stock, select **Deduct the actual grams from manual inventory**.
8. Review the amounts before you select **Save material**.

Leave an unknown amount blank.
Enter zero only for a known zero.
Use **Correct material record** to fix a reading. Hub applies only the difference to stock.
A new weight from the scale sets a new starting point. Hub blocks changes to earlier deductions after that.
If you remove the spool, Hub keeps its name and price.
Estimates reserve material. To change manual stock, select the deduction option.
Hub never sends changes to Spoolman or FilaMan.

Hub divides the material cost of all finished attempts in the named build by the total number of usable parts.
A failed print adds cost and yields no parts.
A partial print adds only the parts that you mark as usable.
For example, a failed print costs 1 USD and a retry costs 3 USD.
If the retry yields two usable parts, each part costs 2 USD on average.

If a weight or price is unknown, Hub leaves the total cost unknown.
Use one currency across the build.
Hub does not convert currencies.
