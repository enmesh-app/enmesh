---
title: Library storage and archives
description: Connect an existing folder, choose a destination for uploads, and browse files inside archives.
---

To browse models where you already store them, connect a read-only folder.
For uploads and browser captures, choose a writable destination such as the Managed Inbox.

## Choose a storage location

| Location | Access | Use it for |
| --- | --- | --- |
| Local folder or mounted NAS share (`local_ro`) | Read only | Index an existing collection without changing the files. |
| Managed Inbox (`local_rw`) | Read and write within the configured folder | Save uploads and files from Capture on the Hub server. |
| Object storage (`s3`) | Read and write | Store files in an S3, Cloudflare R2, or MinIO bucket. |

Hub limits local paths to the folders in `ENMESH_LIBRARY_ROOTS`.
It stores thumbnails and `.glb` previews in `ENMESH_DERIVATIVES_DIR`, outside your library folders.

## Relink a moved library

If you moved files between two read-only folders, keep the original library in Hub.
Attach the destination as a second read-only library.
Wait for its scan to finish.
You need permission to edit the catalog.

1. Open Libraries > Relink files.
2. Choose the original library and the destination library.
3. For a partial move, enter each folder relative to its library.
4. For a whole library, leave both folders blank.
5. Select Preview matches.
6. Review the paths and select the copies to use.
7. Select Relink selected.

Hub compares the original scan with the contents of each destination file.
If another file uses the old name, Hub can still find the renamed plate.
If several copies match, choose one or select Keep separate.
If the contents differ, Hub keeps the files separate.
It also skips copies that already belong to a project or contain print history.

Hub keeps the original file ID, build progress, notes and slice links.
It hides the destination entry and keeps its data for undo.
Neither folder changes.
If the original folder goes offline, Hub uses its last scan.
If the destination goes offline, reconnect it and scan again.

To reverse a link, open Previous links and select Undo.
Select Confirm undo to restore the original catalog path.
If the file no longer exists there, restore it before you open it.
If another entry occupies the old path, Hub cannot undo the link.

This workflow needs two folders that the Hub server can read.
It excludes remote NAS catalogs, uploads and object storage.
When you upgrade Hub, upgrade the scanner worker at the same time.
Older workers cannot scan with the new database index.

## Import from PrintStash, Manyfold or CSV

Connect the folder that holds your models and wait for Hub to scan it.
You need permission to edit the catalog.
Hub adds information to files in that library. It leaves the original files in place.

1. Open Libraries > Import catalog.
2. Choose a catalog file from the formats below.
3. If the CSV has a header, select **First row contains column names**.
4. For CSV, match **Relative path** to the file path column. Review the other columns and select **Use these columns**.
5. Choose the scanned Hub library.
6. If the Manyfold or CSV paths start in a subfolder, enter its name in **Folder inside the library**.
7. If **Fields Hub skips** appears, open it to see what Hub leaves out.
8. Select **Preview matches**. Open **View details** and compare each match with the file you expect.
9. Select the records you want and choose **Import selected**.

| Catalog | How Hub finds the file |
| --- | --- |
| PrintStash v2 metadata JSON | The SHA-256 hash must occur once in each catalog. The file sizes must match. Hub keeps file and model IDs, versions and revision labels. |
| Manyfold `datapackage.json` | Hub uses the path of each resource in the Manyfold 0.0 profile. Compare the files because a path alone cannot prove a match. |
| Folder catalog in CSV | Use a comma-separated UTF-8 file with a relative path for each file. If you map size in bytes or SHA-256, Hub compares those values too. |

For example, a package lists `Parts/gear.stl` and Hub shows `Drive/Parts/gear.stl`.
Enter `Drive` in **Folder inside the library**. If the paths already match, leave it blank.
For CSV, expand **Details and rights** to map notes, tags, revisions or license information.
Select **Change columns** to correct a mapping before you import.

The browser reads the catalog. Preview sends only the library ID and paths or hashes to Hub.
Hub saves the records you select. It keeps the reported license, rights holder and usage rights separate.
These claims do not change your rights in Hub. The import needs no AI and never updates the other application.

We tested exports from PrintStash 0.17.1, Manyfold 0.154.4 and a folder list from rclone 1.76.1.
Use the metadata file alone. Hub skips embedded analysis, linked images and printer settings.
Choose a file up to 128 MiB with up to 50,000 file records.
CSV rows must have the same number of columns, up to 128.
Each batch can contain up to 500 records and 4 MiB of data.
[Undo a batch](#repeat-or-undo-an-import) before you replace its records.

## Import from Printventory

To bring over stock or service records alone, [review workshop records](#review-workshop-records).
For model files, connect the original model folder to Hub before you start.
Wait for the scan to finish.
You need permission to edit the catalog.
The import adds information to files that Hub can see.
It leaves the model files in place.

1. In Printventory, open Tools > Backup/Restore.
2. Select Create Backup to keep collection names and identify removed models.
3. If you cannot create a backup, select Export Library to get a JSON file.
4. In Hub, open Libraries > Import catalog.
5. Choose the backup or JSON file.
6. Enter the original folder from Printventory, such as `D:\Models`.
7. Choose the Hub library that contains the same files.
8. Select Preview matches.
9. Open View details to review the notes, tags and print attempts.
10. Select the files to include.
11. Select Import selected.

The browser reads the backup locally.
The preview sends relative paths and ZIP member names to Hub.
Hub compares exact paths and available sizes.
Two files with the same path and size can still differ.

A backup identifies removed models so that Hub can skip their records.
This does not hide files that the scanner found.
JSON omits removal dates and collection membership.
If you use JSON, review each entry before you select it.

Open a file in Hub to see its Printventory history.
Search for a collection name, a designer, a note or a tag such as `tag:gear`.
Hub keeps the reported license separate from your usage rights.
It never starts a print or deducts material during import.

### Repeat or undo an import

Hub keeps one imported catalog record per file. It skips files that already have one.
To replace a batch, select Undo under Previous imports and then select Confirm undo.
This removes the imported records and preserves your Hub edits.
Preview the new file before you import it.

### Review workshop records

You can import workshop records without a model folder.
You need permission to edit the catalog and workshop.

1. Open Libraries > Import catalog.
2. Choose a database backup or JSON export.
3. Select Workshop records.
4. Review each search, quantity, price and service entry.
5. Expand Skipped records to see any rules that Hub cannot translate.
6. Select up to 100 records.
7. To link a record, choose a printer or spool from this workspace.
8. To leave a record independent, use Keep separate.
9. Select Save workshop records.

Open Workshop records again to see saved entries without the source file.
To remove one entry, select Undo and then Confirm undo.
When you undo an import, Hub keeps your changes to a smart collection.

#### Saved searches

A supported saved search becomes a smart collection across the workspace.
Review the Hub query because the two applications search different fields.
Hub supports text, tags that must all match and common file formats.
The STEP filter includes both `.step` and `.stp` files.
If any rule lacks a translation, Hub skips that search and lists the reasons.
Hub also skips names that existing collections use.
Manual collections remain names on the imported files.

#### Stock and service history

Hub stores a copy of the reported quantities, prices per kilogram and service dates.
A new balance creates another dated record.
Hub skips identical records on repeat imports.
To change a link, undo that record and import it again.

A link never updates a spool balance or connects to a printer.
A Spoolman number alone cannot identify a spool across servers.
Match the connection name and spool number before you choose a spool.
If you already use a FilaMan bridge, select its existing Hub spool.
The import does not set up a new connection.
A service reminder records the original due date without scheduling a notification.

JSON can include parts and printer service records.
Use a backup for saved searches, spool balances and prices.

### Compatibility and limits

Hub supports the Printventory 3.0.5 server backup and the 1.0 JSON format.
The browser accepts files up to 128 MiB with up to 50,000 models.
Import up to 500 model records or 100 workshop records per batch.
Each batch can contain up to 4 MiB.
The preview accepts up to 10,000 workshop records.
For larger catalogs, preview again after each batch.

Hub stores collection names with each file.
It skips device connections and links without files.
Hub keeps web addresses as text and removes query strings and fragments.
Print attempts stay in the imported history.

## Browse an archive

Open a ZIP file in Hub to inspect its contents without extracting the entire archive.
The preview shows up to four models from the archive.
When you open or download a file, Hub streams only that entry.
Hub also reads TAR and TGZ files.
The worker can scan 7z files and read uncompressed RAR entries with its own readers.
Hub needs optional tools to open a member of a 7z or RAR file.
The worker needs those tools for compressed RAR entries.

For a single archive, extract it yourself into a new folder and add the folder to Hub.
For frequent use, see [how to build images with archive tools](https://github.com/enmesh-app/enmesh/blob/main/docs/archive-tools.md).
The standard images omit those tools.
PDF text and 3D previews work without them.

## Sync a remote NAS catalog

If the Hub host can mount your share, use a direct read-only library mount.
Set `ENMESH_HOST_LIBRARY_DIR` in the release bundle's `.env` file to the share's absolute host path.
Start Hub, then attach `/library` as a read-only library in the setup wizard.
Hub can index and open original files through that mount.
Do not use the optional scanner for a share that Hub can mount directly.

If Hub cannot mount the share, run the optional `nas` service on a host that can.
The service uses the same geometry worker image as Hub.
It sends file names, sizes, dates, hashes and available previews to Hub.
It does not send original model files or write to the share.
To download, convert or slice a file, give Hub access to a local copy.

1. Copy only `nas.compose.yaml` to a private folder on the scanner host. Create a separate `.env` there.
2. Set `ENMESH_HOST_LIBRARY_DIR` in `.env` to the share's absolute host path.
3. Set `ENMESH_NAS_HUB_ORIGIN` in `.env` to the HTTPS address of Hub.
4. In Hub, open API Keys and choose NAS sync only.
5. Create a key with a unique name for this library.
6. Save the key in `./nas-key` beside `nas.compose.yaml` and set file permissions to `0600`.
7. Set `ENMESH_NAS_UID` and `ENMESH_NAS_GID` in `.env` to the numeric user and group IDs of the key owner.
   Run `id -u` and `id -g` as that user. This account needs read access to the share.
8. Start the service with `docker compose --env-file .env -f nas.compose.yaml up -d nas`.

The service mounts the share at `/library:ro` and the key at `/run/secrets/nas-key:ro`.
Keep the key file outside the source library and out of Git.
Use one key and one scanner service per library.
The default schedule is daily. Set `ENMESH_NAS_INTERVAL=hourly` for hourly scans.
For an immediate one-time scan, run this command beside `nas.compose.yaml`:

```sh
docker compose --env-file .env -f nas.compose.yaml run --rm -e ENMESH_NAS_INTERVAL=once nas
```

Hub shows the last successful scan under Libraries.
An incomplete scan keeps earlier catalog entries.
If the share goes offline, reconnect it and start another scan.
If Hub refuses a revoked key, create a new key with the same library name and replace `./nas-key`.
After you replace the file, run `docker compose -f nas.compose.yaml up -d --force-recreate nas`.

For an existing desktop scanner, stop its schedule before you start the container service.
Use the same library name so that Hub can reconcile the catalog.
Store the key in `./nas-key` or create a new NAS sync key in Hub.
The old desktop downloads remain available in earlier releases, but Enmesh does not publish new ones.

## Compare duplicate previews

A decision model can compare previews for files with matching geometry or similar shapes. Each comparison sends the two selected previews and their geometry match information to TypeSafe.

Set `TYPESAFE_API_KEY` on the Hub server. In **Settings → AI & Semantic Search**, turn on workspace AI and **Thumbnail matching**. Select the save button.

In **Duplicate Review**, select two files and choose **Compare thumbnails**. The result applies to those files only. Use the manual controls to resolve duplicates. If the model is unavailable, you can still inspect and resolve the files.

## Classify files in a Model Set

Open **Pack roles** on a Model Set. Select a role for each file or use the suggestions from file names and formats. Select **Save roles** to apply your changes. The roles describe files within the set. File contents and licensing stay the same.

If the Hub server has a TypeSafe key, enable workspace AI and **Pack classification** in **Settings → AI & Semantic Search**. In the pack, select **Suggest roles with AI**. Hub sends names, relative paths, and up to six previews from this page to TypeSafe. Review the suggested roles before you save. If the model is unavailable, you can still use local suggestions or set roles by hand.

## Review license terms

On the Hub server, set `TYPESAFE_API_KEY` and `ENMESH_TYPESAFE_LICENSE_TRIAGE=true`. In **Settings → AI & Semantic Search**, enable workspace AI and **License review**. Select the save button.

Open a model or document. Under **Rights & Licensing**, choose **Review license terms** beside a text, Markdown, or PDF file. Hub sends selected passages, links, and dates to TypeSafe. Hub stores the request, answers, and document path in your workspace.

Hub reads documents up to 1 MiB in the same folder or inside archives up to 64 MiB. Hub extracts PDF text locally and limits the output to 1 MiB. TypeSafe receives no PDF files or images.

Review scanned pages and password-protected PDFs manually. Hub only reads the text layer. If extraction fails, Hub skips the request and keeps manual editing available.

The Hub container includes Poppler. For a local installation, install Poppler with `pdftotext`. On Linux, also install `prlimit` from `util-linux`.

Compare each suggestion with the original terms. If terms conflict, keep rights unverified until you resolve the conflict. Make sure that the grant covers commercial use before you select **Save Rights**. The decision model never changes saved rights. You can edit rights without AI.

## Preview a slice

Open a `.gcode`, `.bgcode`, or `.gcode.3mf` file in the catalog.
If the file contains several plates, select a plate.
Move the slider to a layer.
Select **2D** to see the paths on that layer.
Select **3D** to see the layers below it as well.
Drag the preview to rotate it.

If the slicer supplies print time, filament use, and temperatures, Hub shows them.
Hub reads extrusion paths without sending commands to a printer.
The preview draws arcs as straight lines.
For large files, Hub samples the paths to keep the preview at or below 200,000 segments.
Hub limits each preview to 128 MiB of input, 128 MiB of decoded data, 32 plates, and 20,000 layers.

## Save a slice revision

A revision links a slice to its source geometry.
Hub records the SHA-256 hash of each file.
If a file changes, the history keeps these hashes.
To keep both versions available, save each slice in a separate file.

1. Open the slice in the catalog.
2. Select **Link to a Model Set**.
3. Choose the Model Set and the source file.
4. Select **Save revision**.
5. In **Virtual Model Sets**, select **Slices** to see the history.

For a Studio import, Hub links the slice to the only mesh in the bundle.
If the bundle has no mesh, Hub uses the only CAD file.
If several files qualify, select the source in the catalog.
