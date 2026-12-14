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

## Browse an archive

Open a ZIP file in Hub to inspect its contents without extracting the entire archive.
The preview shows up to four models from the archive.
When you open or download a file, Hub streams only that entry.
For local libraries, Hub also reads RAR, 7Z, TAR, and TGZ archives.

## Sync a remote NAS catalog

Use Enmesh NAS on a computer that can read the share.
Hub receives relative paths, sizes, dates, hashes and available dimensions and previews.
The scanner never changes your files.
Catalog entries support search and preview.
To download, convert or slice a model, give Hub access to a local copy.

1. Download the `Enmesh-NAS` archive for Apple silicon or Linux x86-64 from [Enmesh releases](https://github.com/enmesh-app/enmesh/releases).
2. Extract the archive and open `Enmesh-NAS`.
3. In Hub, open API Keys and select NAS sync only.
4. Name the key after your library.
5. In the scanner, enter your HTTPS Hub address and the new key.
6. Choose the mounted folder.
7. Select Pair and scan.

Use a separate key for each folder.
Select Hourly or Daily for automatic scans while the window stays open.
Select Refresh now for an immediate scan.
Hub shows the last successful scan under Libraries.
The scanner shows the last result and the next scheduled scan.

If the share goes offline, reconnect it and select Refresh now.
If Hub refuses a revoked key, create a new key with the same library name.
Pair the folder again.
Closing the scanner stops the schedule and clears the key.

For an unattended server, see the [operator guide](https://github.com/enmesh-app/enmesh/blob/main/workers/geometry-rs/README.md#sync-a-read-only-nas-library).

## Compare duplicate previews with Jev

Jev can compare previews for files with matching geometry or similar shapes. Each comparison sends the two selected previews and their geometry match information to TypeSafe.

Set `TYPESAFE_API_KEY` on the Hub server. In **Settings → AI & Semantic Search**, turn on workspace AI and **Jev thumbnail matching**. Select the save button.

In **Duplicate Review**, select two files and choose **Compare thumbnails with Jev**. The result applies to those files only. Use the manual controls to resolve duplicates. If Jev is unavailable, you can still inspect and resolve the files.

## Classify files in a Model Set

Open **Pack roles** on a Model Set. Select a role for each file or use the suggestions from file names and formats. Select **Save roles** to apply your changes. The roles describe files within the set. File contents and licensing stay the same.

If the Hub server has a TypeSafe key, enable workspace AI and **Jev pack classification** in **Settings → AI & Semantic Search**. Select **Suggest roles with Jev** in the pack to send names, relative paths, and up to six rendered previews from the current page. Review the suggested roles before you save. If Jev is unavailable, you can still use local suggestions or set roles by hand.

## Review license terms with Jev

On the Hub server, set `TYPESAFE_API_KEY` and `ENMESH_TYPESAFE_LICENSE_TRIAGE=true`. In **Settings → AI & Semantic Search**, enable workspace AI and **Jev license review**. Select the save button.

Open a model or document. Under **Rights & Licensing**, choose **Review with Jev** beside a text, Markdown, or PDF file. Hub sends selected passages, links, and dates to TypeSafe. Hub stores the request, answers, and document path in your workspace.

Hub reads documents up to 1 MiB in the same folder or inside archives up to 64 MiB. Hub extracts PDF text locally and limits the output to 1 MiB. TypeSafe receives no PDF files or images.

Review scanned pages and password-protected PDFs manually. Hub only reads the text layer. If extraction fails, Hub skips the request and keeps manual editing available.

The Hub container includes Poppler. For a local installation, install Poppler with `pdftotext`. On Linux, also install `prlimit` from `util-linux`.

Compare each suggestion with the original terms. If terms conflict, keep rights unverified until you resolve the conflict. Make sure that the grant covers commercial use before you select **Save Rights**. Jev never changes saved rights. You can edit rights without Jev.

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
