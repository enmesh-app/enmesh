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
