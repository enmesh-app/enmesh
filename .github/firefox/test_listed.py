import json
import io
from unittest import TestCase
from unittest.mock import patch
from urllib.error import HTTPError

import listed
import publish_listed
import sign


class StoreBuild(TestCase):
    def test_listed_manifest_keeps_id_and_permissions(self):
        value = {"version": "0.1.14", "browser_specific_settings": {"gecko": {
            "id": sign.ADDON, "update_url": "https://enmesh.app/capture/updates.json",
            "data_collection_permissions": {"required": ["websiteContent"]},
        }}}
        original = json.dumps(value)
        result = json.loads(listed.manifest(original, "0.1.14"))
        self.assertEqual(result["version"], "0.1.14.1")
        value["version"] += ".1"
        del value["browser_specific_settings"]["gecko"]["update_url"]
        self.assertEqual(result, value)
        with self.assertRaises(ValueError):
            listed.manifest(original, "0.1.15")

    @patch("listed.prepare")
    @patch("sign.version_info")
    @patch("sign.request")
    def test_first_listing_is_manual(self, request, version_info, prepare):
        request.return_value = io.BytesIO(json.dumps({"guid": sign.ADDON, "current_version": None}).encode())
        with self.assertRaises(ValueError):
            publish_listed.publish("0.1.14")
        version_info.assert_not_called()

    @patch("sign.request")
    @patch("sign.submit")
    def test_pending_public_review_leaves_self_hosted_files_alone(self, submit, request):
        request.side_effect = HTTPError(sign.VERSIONS, 404, "Missing", {}, None)
        pending = {"channel": "listed", "version": "0.1.14.1", "file": {"status": "unreviewed"}}
        submit.side_effect = [{"processed": True, "valid": True, "uuid": "abc"}, pending]
        result = sign.version_info("0.1.14.1", True, channel="listed", package=listed.PACKAGE, source=listed.SOURCES)
        self.assertEqual(result, pending["file"])
        self.assertEqual(submit.call_args_list[0].args[1], {"channel": "listed", "upload": listed.PACKAGE})
        self.assertEqual(submit.call_args_list[1].args[1]["source"], listed.SOURCES)
        self.assertNotEqual(listed.PACKAGE, sign.UNSIGNED)
        self.assertNotEqual(listed.SOURCES, sign.SOURCE)

    @patch("sign.request")
    def test_wrong_channel_stops(self, request):
        request.return_value = io.BytesIO(b'{"version":"0.1.14.1","channel":"unlisted"}')
        with self.assertRaises(ValueError):
            sign.version_info("0.1.14.1", True, channel="listed")
