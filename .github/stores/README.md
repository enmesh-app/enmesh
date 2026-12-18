# Capture store releases

Use the [Capture store updates workflow](../workflows/stores.yml) for a stable release on main.
A failed store review does not block the signed Firefox XPI or the Chromium ZIP.
Each store stays off until its first public release. Keep the current downloads available.

## First publication

1. Run **Capture store updates** on main. Enter the successful **Release & Publish Images** run ID and leave **target** at **verify**.
   The job compares the latest public release, tag commit, original artifact, SHA-256 digest and manifest. It needs no store credentials.
2. Use the verified release ZIP in the [Chrome dashboard](https://chrome.google.com/webstore/devconsole)
   and [Microsoft Partner Center](https://partner.microsoft.com/dashboard/microsoftedge/overview).
   Create one item per store. Use the [privacy policy](https://enmesh.app/docs/capture/privacy/).
3. In the release run, download the `firefox-submission` artifact. Extract both ZIP files into the same folder without opening the ZIP files.
   From that folder, run `python3 /path/to/enmesh/.github/firefox/listed.py 0.1.14`. Replace the example version with the release number.
   Use the existing add-on in [Mozilla Developer Hub](https://addons.mozilla.org/developers/).
   Select distribution on the site and provide the listed ZIP and its matching source ZIP.
4. Review the listing, permissions, privacy details and test instructions. Submit each listing in its dashboard.
   Verify that a new profile can install Capture, pair with a test Hub, save a sample file and reopen the workspace after a restart.
5. After approval, enable each store through the separate store stack in the Enmesh infrastructure repository.
   Add the verified public link to the install guide. Verify a real update with the same profile and workspace.

## What runs on each release

Only a successful release workflow on main can supply a package. The workflow skips pushes without a matching new release.
The Google job uses short-lived credentials. It verifies the published version, rollout and pending submissions.
The Edge job waits for the package operation before requesting certification.
Mozilla gets a fourth version number of 1 for the listed build. The signed download keeps the three-part version and its own update feed.
Mozilla gets the same code and add-on ID in both packages. Only the version and update URL differ.

Use these items only for automated package uploads after setup.
The APIs do not show every unsent dashboard edit. Pause the store in Pulumi before changing a draft.
Wait for the running job to finish. Clear or submit your draft before enabling updates again.

## Recovery

- If a store reports a pending review, inspect its dashboard. A successful submission does not mean the listing is live.
- If a request fails or times out, look for an existing upload first. Finish that draft in the dashboard or discard it before a retry.
- To retry one store, run the workflow on main with the same release run ID and that store as the target.
  If Microsoft already accepted the submission, do not retry Edge.
- If a store rejects the package, read the review notes. Ship a higher version for code changes.
  If the original build artifact expired, start a new release. Do not replace the published ZIP.

See the [Chrome API](https://developer.chrome.com/docs/webstore/using-api),
[Mozilla distribution guide](https://extensionworkshop.com/documentation/publish/self-distribution/)
and [Edge API](https://learn.microsoft.com/en-us/microsoft-edge/extensions/update/api/using-addons-api).
