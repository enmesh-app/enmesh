import io
import json
import unittest
from unittest.mock import call, patch
from urllib.error import HTTPError
from zipfile import ZipFile

import feed
import sign


def response(value):
    return io.BytesIO(json.dumps(value).encode())


def archive(files):
    data = io.BytesIO()
    with ZipFile(data, "w") as package:
        for name, body in files.items():
            package.writestr(name, body)
    return data.getvalue()


def missing():
    return HTTPError("https://addons.mozilla.org/", 404, "Missing", {}, None)


APPROVED = {"version": "0.1.6", "channel": "unlisted", "file": {"status": "public"}}


class Signing(unittest.TestCase):
    @patch("sign.urlopen")
    def test_missing_credentials_stop_before_contacting_mozilla(self, urlopen):
        for name in ("WEB_EXT_API_KEY", "WEB_EXT_API_SECRET"):
            with self.subTest(name=name), patch.dict(sign.os.environ, WEB_EXT_API_KEY="issuer", WEB_EXT_API_SECRET="test"):
                sign.os.environ[name] = ""
                with self.assertRaisesRegex(ValueError, "firefox-signing"):
                    sign.request(sign.VERSIONS)
        urlopen.assert_not_called()

    def test_authentication_uses_short_lived_unique_tokens(self):
        key = "test-only-" * 4
        with patch.dict(sign.os.environ, WEB_EXT_API_KEY="user:123:1", WEB_EXT_API_SECRET=key):
            tokens = [sign.token().removeprefix("JWT ") for _ in range(2)]
        first, second = [sign.jwt.decode(token, key, algorithms=["HS256"]) for token in tokens]
        self.assertEqual(first["iss"], "user:123:1")
        self.assertEqual(first["exp"] - first["iat"], 60)
        self.assertNotEqual(first["jti"], second["jti"])

    @patch("sign.submit")
    @patch("sign.request")
    def test_submit_only_after_validation(self, request, submit):
        request.side_effect = missing()
        submit.side_effect = [{"processed": True, "valid": True, "uuid": "test"}, APPROVED]
        self.assertEqual(sign.version_info("0.1.6", True), APPROVED["file"])
        self.assertEqual(submit.call_args_list, [
            call(sign.API + "upload/", {"channel": "unlisted", "upload": sign.UNSIGNED}),
            call(sign.VERSIONS, {"upload": "test", "source": sign.SOURCE}),
        ])

    @patch("sign.submit")
    @patch("sign.request")
    def test_recovery_never_submits(self, request, submit):
        request.side_effect = missing()
        with self.assertRaises(HTTPError):
            sign.version_info("0.1.6", False)
        submit.assert_not_called()

    @patch("sign.time.sleep")
    @patch("sign.submit")
    @patch("sign.request")
    def test_wait_for_existing_review(self, request, submit, sleep):
        request.side_effect = [response(dict(APPROVED, file={"status": "unreviewed"})), response(APPROVED)]
        self.assertEqual(sign.version_info("0.1.6", True), APPROVED["file"])
        sleep.assert_called_once()
        submit.assert_not_called()

    def test_wrong_release_or_disabled(self):
        for changes in ({"version": "0.1.5"}, {"channel": "listed"}, {"file": {"status": "disabled"}}):
            with patch("sign.request", return_value=response(dict(APPROVED, **changes))):
                with self.assertRaises(ValueError):
                    sign.version_info("0.1.6", True)

    def test_no_credentials_to_other_hosts(self):
        with self.assertRaises(ValueError):
            sign.request(sign.ORIGIN + ".example.org/addon")

    def test_exact_payload_and_checksum(self):
        files = {"manifest.json": "test", "popup.html": "ok"}
        data = archive({**files, "META-INF/mozilla.rsa": "signature"})
        with ZipFile(io.BytesIO(archive(files))) as original:
            sign.verify(data, "sha256:" + sign.sha256(data).hexdigest(), original)
            with self.assertRaises(ValueError):
                sign.verify(data, "wrong", original)
            for changes in ({"popup.html": "no"}, {"new.js": "new"}):
                altered = archive({**files, **changes})
                with self.assertRaises(ValueError):
                    sign.verify(altered, "sha256:" + sign.sha256(altered).hexdigest(), original)

    def test_feed_skips_pending_and_preview_releases(self):
        assets = [{"name": feed.NAME + suffix, "state": "uploaded", "digest": "sha256:" + "a" * 64}
                  for suffix in ("", ".sha256")]
        stable = {"tag_name": "v0.1.10", "draft": False, "prerelease": False, "assets": assets}
        chosen = feed.latest([dict(stable, tag_name="v0.1.11", assets=assets[:1]),
                              dict(stable, tag_name="v0.1.12", prerelease=True),
                              dict(stable, tag_name="v0.1.9"), stable])
        self.assertEqual(chosen["version"], "0.1.10")
        self.assertTrue(chosen["update_link"].endswith("/v0.1.10/" + feed.NAME))
        with self.assertRaises(ValueError):
            feed.latest([dict(stable, assets=[])])
