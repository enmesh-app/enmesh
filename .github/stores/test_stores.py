import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import chrome
import edge
import verify


class Build(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(temp.name)
        Path("build").mkdir()
        self.run_info = dict(path=".github/workflows/release.yml", head_branch="main", event="push",
                             head_repository={"full_name": verify.REPO}, head_sha="abc", conclusion="success")
        self.tag = {"object": {"type": "commit", "sha": "abc"}}
        self.release = dict(tag_name="v0.1.14", draft=False, prerelease=False)
        self.build()

    def build(self, version="0.1.14"):
        with ZipFile(verify.ZIP, "w") as archive:
            archive.writestr("manifest.json", json.dumps({
                "name": "Enmesh Capture", "version": version, "manifest_version": 3,
                "background": {"service_worker": "background.js"},
            }))
            for name in ("capture.js", "background.js", "popup.html"):
                archive.writestr(name, "")
        data = Path(verify.ZIP).read_bytes()
        (Path("build") / verify.ZIP).write_bytes(data)
        self.digest = hashlib.sha256(data).hexdigest()
        self.release["assets"] = [{"name": verify.ZIP, "digest": "sha256:" + self.digest}]
        Path(verify.CHECKSUM).write_text(self.digest + "  " + verify.ZIP)

    def check(self, automatic=False):
        with patch("verify.api", side_effect=[self.run_info, self.release, self.tag]), patch("verify.gh"):
            return verify.verify("123", automatic)

    def test_release_matches_download(self):
        self.assertEqual(self.check(), ("0.1.14", self.digest))
        self.tag["object"]["sha"] = "different"
        self.assertIsNone(self.check(True))
        with self.assertRaises(ValueError):
            self.check()

    def test_wrong_origin_and_unstable_releases(self):
        for changes in [{"head_branch": "dev"}, {"event": "pull_request"}, {"conclusion": "failure"},
                        {"path": "another.yml"}, {"head_repository": {"full_name": "fork/enmesh"}}]:
            with patch.dict(self.run_info, changes), self.assertRaises(ValueError):
                self.check()
        for changes in [{"draft": True}, {"prerelease": True}, {"tag_name": "v1.0.0-beta"}]:
            with patch.dict(self.release, changes), self.assertRaises(ValueError):
                self.check()

    def test_mismatched_version_checksum_or_artifact(self):
        self.build("0.1.15")
        with self.assertRaises(ValueError):
            self.check()
        self.build()
        for file in (Path(verify.CHECKSUM), Path("build") / verify.ZIP, Path(verify.ZIP)):
            file.write_bytes(b"wrong")
            with self.assertRaises(ValueError):
                self.check()
            self.build()


ITEM = "a" * 32
NAME = f"publishers/example/items/{ITEM}"


def revision(state, version):
    return {"state": state, "distributionChannels": [{"crxVersion": version, "deployPercentage": 100}]}


def status(**values):
    return {"name": NAME, "publishedItemRevisionStatus": revision("PUBLISHED", "0.1.9"), **values}


def publish(*responses):
    with patch("chrome.request", side_effect=responses) as api, patch("chrome.time.sleep"):
        result = chrome.submit("example", ITEM, "0.1.14", b"ZIP")
        return result, api.call_args_list


class Chrome(unittest.TestCase):
    def test_upload_and_review(self):
        for upload in [
            [{"name": NAME, "uploadState": "SUCCEEDED", "crxVersion": "0.1.14"}],
            [{"name": NAME, "uploadState": "IN_PROGRESS"}, status(lastAsyncUploadState="IN_PROGRESS"),
             status(lastAsyncUploadState="SUCCEEDED")],
        ]:
            result, calls = publish(status(), *upload, {"name": NAME, "state": "PENDING_REVIEW"})
            self.assertEqual(result, "Submitted for review")
            self.assertEqual(calls[1].args, ("/upload/v2/" + NAME + ":upload", b"ZIP"))
            self.assertEqual(calls[-1].args[0], "/v2/" + NAME + ":publish")
            self.assertEqual(json.loads(calls[-1].args[1]),
                             {"publishType": "DEFAULT_PUBLISH", "blockOnWarnings": True})

    def test_repeat_skips_existing_versions(self):
        for row in [status(publishedItemRevisionStatus=revision("PUBLISHED", "0.1.14.0")),
                    status(submittedItemRevisionStatus=revision("PENDING_REVIEW", "0.1.14"))]:
            result, calls = publish(row)
            self.assertTrue(result.startswith("Already"))
            self.assertEqual(len(calls), 1)

    def test_stops_before_upload(self):
        for bad in [status(name="other"), status(takenDown=True), status(warned=True), {"name": NAME},
                    status(lastAsyncUploadState="IN_PROGRESS"),
                    status(publishedItemRevisionStatus=revision("PUBLISHED", "0.2.0")),
                    status(submittedItemRevisionStatus=revision("PENDING_REVIEW", "0.1.12")),
                    status(submittedItemRevisionStatus=revision("STAGED", "0.1.14")),
                    status(submittedItemRevisionStatus=revision("REJECTED", "0.1.14"))]:
            with self.assertRaises(ValueError):
                publish(bad)

    def test_failed_or_unexpected_upload_never_publishes(self):
        for upload in [{"name": NAME, "uploadState": "FAILED"},
                       {"name": NAME, "uploadState": "SUCCEEDED", "crxVersion": "0.1.13"},
                       {"name": NAME, "uploadState": "IN_PROGRESS"}]:
            with self.assertRaises(ValueError):
                publish(status(), upload, status(lastAsyncUploadState="FAILED"))
        with self.assertRaises(TimeoutError):
            publish(status(), {"name": NAME, "uploadState": "IN_PROGRESS"},
                    *[status(lastAsyncUploadState="IN_PROGRESS")] * 24)


class Edge(unittest.TestCase):
    @patch("edge.time.sleep")
    @patch("edge.request")
    def test_wait_for_upload_before_certification(self, request, sleep):
        request.side_effect = ["up", dict(id="up", status="InProgress"), dict(id="up", status="Succeeded"),
                               "cert", dict(id="cert", status="Succeeded")]
        edge.submit("prod", b"ZIP")
        path = edge.API + "prod/submissions"
        self.assertEqual(request.call_args_list[0].args, (path + "/draft/package", b"ZIP"))
        self.assertEqual(request.call_args_list[3].args[0], path)
        self.assertEqual(request.call_args.args[0], path + "/operations/cert")

    def test_failed_upload_and_bad_locations(self):
        for responses in [["https://other.example/"], ["up", dict(id="up", status="Failed")],
                          ["up", dict(id="other", status="Succeeded")]]:
            with patch("edge.request", side_effect=responses), self.assertRaises(ValueError):
                edge.submit("prod", b"ZIP")
