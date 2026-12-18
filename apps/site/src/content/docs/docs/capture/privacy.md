---
title: Enmesh Capture privacy policy
description: Find out what Capture reads, where it sends files and how to remove a workspace key.
---

Enmesh Capture saves 3D models and build instructions to the Enmesh Hub workspace you choose.
It does not track your browsing in the background, sell your data or use it for advertising.

## When you open Capture

Capture uses **activeTab** and **scripting** to read the page where you select the extension.
It can read the page address, title, creator, cover, visible files, license text and build instructions.
On supported sites this can include profile details, designer replies, questions and membership labels.
On a Patreon feed it can read visible post titles, dates, creators, links and attachment details.

Capture holds this page information in browser session storage until the review tab reads it or the browser session ends.
Closing the review tab discards unsaved choices. Capture does not sync a creator account.

## When you connect to Hub

You choose the server. Use HTTPS for a remote workspace. HTTP does not encrypt traffic.
Capture asks for permission to contact that host. It sends the workspace API key to that Hub to sign in.
Capture uses **storage** to keep the server address, key, workspace name, permissions and selected workspace in your browser profile.
It also remembers the last Model Set for each Printables or MakerWorld project you save.
Treat your browser profile as private. Anyone who can use it can use the saved connection.

## What leaves your browser

- When you search your workspace, Capture sends the project identifier and your search text to Hub.
  **Check saved posts** sends the visible Patreon post IDs. Linking a bonus sends the post ID and the Model Set ID.
- When you choose **Load preview**, Capture can request a cover image from its host without cookies.
- When you capture files, your browser can send site cookies to the download host to get files you can access.
  Capture asks for host access as needed. It does not copy your browser cookies to Hub.
- Hub receives the files you select, their names, the source link and the details you supply.
  These can include a creator, date, license, rights holder, cover and guide excerpts.
  A source link can identify a member post. Check the link and who can access the workspace before you save.
- If the server and workspace enable suggestions, **Suggest metadata** asks Hub to send candidate titles, creator names
  and their locations on the page to TypeSafe. You can enter the details yourself with AI off.

The Hub operator controls who can read saved projects and how long the server keeps files, logs and backups.
The Enmesh project does not receive a separate copy of your captures.

## Remove access or data

1. In Capture, select the workspace name and choose **Forget workspace** to remove the saved connection.
2. In Hub, open **Settings → API Keys** and revoke the key. Removing the extension alone leaves the key valid.
3. Use your browser's extension settings to remove site permissions. Uninstall Capture to clear its local data, including remembered destinations.
4. Remove saved files and records in Hub or ask your workspace administrator about removal and backup retention.

For privacy questions about the extension, email [contact@enmesh.app](mailto:contact@enmesh.app).
Leave API keys, private links and model files out of email.
