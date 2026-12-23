# Coordinate a security release

## Keep the report private

1. Follow the [security policy](../SECURITY.md) to report the issue.
2. Open a [draft advisory](https://github.com/enmesh-app/enmesh/security/advisories) and invite only the people who need access.
3. Record the impact, severity, affected versions and workarounds. Separate test results from source review.
4. Ask the reporter about credit and agree on a release window. A [CVE request](https://docs.github.com/en/code-security/security-advisories/working-with-repository-security-advisories/publishing-a-repository-security-advisory) is optional.
5. Keep private examples, credentials and deployment details out of public records.

## Review the patch

1. Create a [temporary private fork](https://docs.github.com/en/code-security/security-advisories/working-with-repository-security-advisories/collaborating-in-a-temporary-private-fork-to-resolve-a-repository-security-vulnerability) from the advisory.
2. Use synthetic data for a regression test. Make sure that it fails before the fix and passes after it.
3. Test the actions that must still work. Review the patch and record the commit and results in private.
4. Run the relevant checks locally. GitHub skips status checks in the temporary fork.
5. Rehearse the release in isolation. Test the proposed versions with the patch and the current main branch.
6. If the source changes, repeat the affected checks.

## Release and notify

1. Get approval for the disclosure window. A public branch exposes the patch immediately.
2. During that window, apply the reviewed patch to the release PR. Keep the branch rules in place.
3. Compare the patch with the private commit. Make sure that the release PR includes the intended version.
4. After review and successful checks on the final commit, merge the release PR. Wait for the release workflow to finish.
5. Match the tag and image revisions to the release commit. Check [image attestations](../SECURITY.md#official-release-images) and anonymous pulls.
6. Test the published bundle on a fresh installation and an upgrade. Repeat the regression test.
7. If publication fails, notify the release owner. If the patch is visible, share mitigation guidance promptly. Never move an existing tag.
8. Add the fixed version and upgrade instructions to the advisory. Publish it and notify the reporter.
9. Give operators the release link, commit, image digests and test results. Track deployment separately.
