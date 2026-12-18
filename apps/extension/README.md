# [![Enmesh Capture. Save more than the file. A gear inside the Capture viewfinder.](../../docs/assets/enmesh-capture.jpg)](https://enmesh.app/docs/capture/)

<div align="center">

[Firefox](https://enmesh.app/docs/capture/#firefox-142-or-later) · [Chromium](https://enmesh.app/docs/capture/#chrome-edge-or-brave) · [Pairing](https://enmesh.app/docs/capture/#connect-to-hub) · [Agents](#for-agents-and-contributors)

</div>

Enmesh Capture saves browser downloads to [Hub](../../README.md#quick-start).
Keep the source, creator, cover image, and license with the files.

## Quick start

1. [Install Capture](https://enmesh.app/docs/capture/#install-the-extension) and pin it to your toolbar.
2. In Hub, open Settings, then API Keys. Create an Enmesh Capture key for your workspace.
3. Open a model page and select Capture. Enter your Hub address and key.
4. Grant access to Hub. Select visible file links or choose several local files.
5. Review the workspace, Model Set and rights. Select the capture button and keep the tab open.
6. If a transfer fails, select Retry failed. Capture skips successful files.

Each model or archive can be up to 64 MiB. A cover can be up to 8 MiB.
On Printables and MakerWorld, choose an existing match or start a new Model Set.
If a site hides a link, download the files in your browser and select them under Local files.
[Multi-file capture](https://enmesh.app/docs/capture/#save-several-files-together) requires support in both Hub and Capture.
Version 0.1.7 supports one file at a time.

## Save a Patreon bonus

Open a post or a creator's Posts tab, then select Capture. Review one post at a time.
If the creator links to another site, use **Local files**. A bonus can stand alone.
With project search, you can check which posts you saved and link a bonus to an existing release in Hub.
The [Patreon guide](https://enmesh.app/docs/capture/#save-a-patreon-bonus) lists the steps and limits for both apps.

## Keep the build instructions

With a project search key, attach sections from [Printables](https://enmesh.app/docs/capture/#save-a-printables-section) or [MakerWorld](https://enmesh.app/docs/capture/#save-a-makerworld-section) to an existing Model Set.
[Review corrections](https://enmesh.app/docs/capture/#review-corrections) and [plan a build](https://enmesh.app/docs/capture/#plan-a-build) in Hub.

## Capture page details

Capture reads model links and metadata from the active page. It can suggest a title, creator, cover, and license. Review these fields before capture.

Capture can record a noncommercial license as personal use only. It keeps commercial rights unverified until you review them. A tier label on a page does not prove that you hold a license.

<details>
<summary>Optional metadata suggestions</summary>

## Enable metadata suggestions

1. Set `TYPESAFE_API_KEY` on the Hub server.
2. Add this line to the Hub environment file.

   ```dotenv
   ENMESH_TYPESAFE_CAPTURE_SELECTION=true
   ```

3. Restart Hub.
4. In Hub, turn on AI for the workspace.
5. In Capture, open Edit details and rights.
6. Select **Suggest metadata**.

When you click the button, Hub sends candidate titles and creator names to TypeSafe. It includes where each candidate appeared on the page.
Capture shows model tier labels for review without sending them to TypeSafe. Review your license before you change usage rights.
You can enter details and capture a model without a decision model.

</details>

## For agents and contributors

Use the [store release guide](../../.github/stores/README.md) for Chrome, Firefox and Edge.
Read the [privacy policy](https://enmesh.app/docs/capture/privacy/) before preparing a listing.

[Repository instructions](../../AGENTS.md) · [Build guide](BUILD.md) · [Markdown guide](https://enmesh.app/docs/capture/index.md) · [Release workflow](../../.github/workflows/firefox.yml)

- [Page extractors](src/extractors/) read source details and file links.
- [Capture interface](src/capture.ts) and [review logic](src/review.ts) handle user choices.
- [Transfers](src/transfers.ts) send one selected file at a time through the [Hub client](src/client.ts).
- [Hub](../api/src/routes/captures.ts) checks the source, workspace and file contents before it adds a part.

## Test a local build

From the repository root, follow the [development setup](../../README.md#local-development).
Run `pnpm --filter @enmesh/extension test` and `pnpm build`.
With Playwright, Chromium and Firefox installed, run `node apps/extension/tests/guide.mjs`.
The browser test uses local Printables and MakerWorld fixtures. It checks file selection, interrupted saves and retries.
Run `node apps/extension/tests/patreon.mjs` to check posts, feed filters and expired links in both browsers.
The fixtures need no Patreon account.

- In Chrome, Edge, or Brave, enable developer mode. Load `apps/extension/dist/chromium` as an unpacked extension.
- In Firefox, open `apps/extension/dist/firefox`. Load `manifest.json` as a temporary add-on.

Follow the [quick start](#quick-start) from step 2. Test with a source link and a local file.

<details>
<summary>Firefox signing, release recovery, and manual submission</summary>

## Firefox releases

GitHub Actions sends the extension and its source ZIP to Mozilla after a stable release.
Only the signing step on `main` reads `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET` from the `firefox-signing` environment.
Use [Mozilla API credentials](https://addons.mozilla.org/developers/addon/api/key/) for the account that owns Capture.
Set `WEB_EXT_API_KEY` to the JWT issuer.
Set `WEB_EXT_API_SECRET` to the JWT secret.

The job compares the signed files with the release build.
It installs the extension in Firefox and opens Capture after a restart.
Then it publishes the signed XPI and its SHA-256 hash and requests a site build.
The site uses the newest signed release for Firefox updates.

### Resume Firefox signing

1. Check the version in Mozilla Developer Hub. If a review is pending, wait for approval.
2. Open Firefox signing in GitHub Actions.
3. Select Run workflow on `main`.
4. Enter the release tag and the original Release & Publish Images run ID.

By default, the workflow only downloads an existing submission.
If the release stopped before submission, select **Submit the original build**.
The workflow checks the release tag and run ID. If Mozilla has no record of that version, the workflow uploads the original build.
If validation fails, review the error in Developer Hub.

### Submit manually

Capture requires Firefox 142 or later. Mozilla signs the add-on for distribution through Enmesh.
The [build instructions](BUILD.md) list the tools and explain the data that Capture sends.

1. From the repository root, run `pnpm install --frozen-lockfile`.
2. Run `pnpm --filter @enmesh/shared build`.
3. Run `pnpm --filter @enmesh/extension build`.
4. Run `python3 apps/extension/package.py`.
5. In the Mozilla Developer Hub, select **On your own** for the first submission.
6. Upload `apps/extension/dist/Enmesh-Capture-Firefox-unsigned.zip`.
7. For the source code, upload `apps/extension/dist/Enmesh-Capture-Firefox-source.zip`.

For later versions, use the same add-on ID and increase the version.
After Mozilla signs the file, test the signed XPI in a clean Firefox profile.
Restart Firefox and open Capture again.
Use the recovery workflow to publish the signed XPI after approval.

</details>

## Trademarks and independence

All third-party trademarks, registered trademarks, service marks, and logos are the property of their respective owners.
Enmesh uses these marks solely to identify products and services or describe compatibility.
Enmesh is an independent project.
The owners of these marks do not sponsor, endorse, or certify Enmesh and have no affiliation with the project.
