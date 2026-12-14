# Enmesh Capture

Capture saves one model or archive to a Hub workspace. It creates a Model Set with the source, creator, cover image, and rights that you supply.

[Install Capture and connect it to Hub](https://enmesh.app/docs/capture/).
For projects with several parts, [plan a build](https://enmesh.app/docs/capture/#plan-a-build) and track your choices in Hub.

## Test a local build

1. Run `pnpm build` from the repository root.
2. In Chrome, Edge, or Brave, enable developer mode in the extensions page.
3. Load the unpacked extension from `apps/extension/dist/chromium`.
4. In Firefox, load `apps/extension/dist/firefox/manifest.json` as a temporary add-on.
5. In Hub, open Settings, then API Keys.
6. Create an Enmesh Capture key for the workspace.
7. Open the source page and click the Capture toolbar icon.
8. Enter the Hub origin and key.
9. Grant the extension access to Hub.
10. Review the detected file or choose a local model.
11. Review the metadata under Edit details and rights.
12. Click Capture model.

Select the workspace name to manage connections. For the project picker, choose Enmesh Capture with project search in Hub. A key grants access to one workspace. Capture asks for access to a source host before it downloads a file. The browser supplies site cookies for the download.

The model limit is 64 MiB. The cover image limit is 8 MiB. Keep the Capture tab open until Hub confirms the save.

## Capture page details

Capture reads model links and metadata from the active page. It can suggest a title, creator, cover, and license. Review these fields before capture. If the site uses a download button with no file link, use the site's download button. Then select the downloaded file in Capture.

Capture can record a noncommercial license as personal use only. It keeps commercial rights unverified until you review them. A tier label on a page does not prove that you hold a license.

## Enable Jev suggestions

1. Set `TYPESAFE_API_KEY` on the Hub server.
2. Set `ENMESH_TYPESAFE_CAPTURE_SELECTION=true` on the Hub server.
3. Restart Hub.
4. In Hub, turn on AI for the workspace.
5. In Capture, open Edit details and rights.
6. Click Suggest metadata with Jev.

When you click the button, Hub sends candidate titles and creator names to TypeSafe. It includes where each candidate appeared on the page.
Capture shows model tier labels for review without sending them to TypeSafe. Review your license before you change usage rights.
You can enter details and capture a model without Jev.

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

### Resume a pending review

1. In Mozilla Developer Hub, make sure that Mozilla approved the version.
2. Open Firefox signing in GitHub Actions.
3. Select Run workflow on `main`.
4. Enter the release tag and the original Release & Publish Images run ID.

This action only collects an existing submission.
If validation fails, review the error in Developer Hub.
If the original release job stopped before submission, rerun the failed job.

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
