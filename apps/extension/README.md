# Test Enmesh Capture locally

Capture saves one model or archive to a Hub workspace. It creates a Model Set with the source, creator, cover image, and rights that you supply.

1. Run `pnpm build` from the repository root.
2. In Chrome, Edge, or Brave, enable developer mode in the extensions page.
3. Load the unpacked extension from `apps/extension/dist/chromium`.
4. In Firefox, load `apps/extension/dist/firefox/manifest.json` as a temporary add-on.
5. In Hub, open Settings, then API Keys.
6. Create an Enmesh Capture key for the workspace.
7. Open the source page and click the Capture toolbar icon.
8. Enter the Hub origin and key.
9. Grant the extension access to Hub.
10. Enter a model download URL or select a local model.
11. Review the metadata under Source and rights.
12. Click Capture model.

Repeat the pairing steps for each workspace. A key grants access to one workspace. Capture asks for access to a source host before it downloads a file. The browser supplies site cookies for the download.

The model limit is 64 MiB. The cover image limit is 8 MiB. Keep the Capture tab open until Hub confirms the save.

## Capture page details

Capture reads model links and metadata from the active page. It can suggest a title, creator, cover, and license. Review these fields before capture. If the site uses a download button with no file link, use the site's download button. Then select the downloaded file in Capture.

Capture can record a noncommercial license as personal use only. It keeps commercial rights unverified until you review them. A tier label on a page does not prove that you hold a license.

## Enable Jev suggestions

1. Set `TYPESAFE_API_KEY` on the Hub server.
2. Set `ENMESH_TYPESAFE_CAPTURE_SELECTION=true` on the Hub server.
3. Restart Hub.
4. In Hub, turn on AI for the workspace.
5. In Capture, open Source and rights.
6. Click Suggest metadata with Jev.

When you click the button, Hub sends candidate titles and creator names to TypeSafe. It includes where each candidate appeared on the page.
Capture shows model tier labels for review without sending them to TypeSafe. Review your license before you change usage rights.
You can enter details and capture a model without Jev.
