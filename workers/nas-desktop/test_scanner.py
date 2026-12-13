import json
import os
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from scanner import Pair, result


class Fixture(BaseHTTPRequestHandler):
    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["content-length"])))
        self.server.received.append(data)
        answers = {"start": {"runId": "f3c4bfba-8d11-4eaf-a527-af2adcd3792a"},
                   "file": {"needsPreview": False}, "finish": {"count": 1}}
        self.send_response(401 if self.headers["Authorization"] == "Bearer enm_revoked" else 200)
        self.end_headers()
        self.wfile.write(json.dumps(answers[data["action"]]).encode())


class ScannerTests(unittest.TestCase):
    def test_reconnect_and_revocation(self):
        with tempfile.TemporaryDirectory() as temp, HTTPServer(("127.0.0.1", 0), Fixture) as hub:
            folder = Path(temp) / "share"
            worker = Path(os.environ.get("ENMESH_NAS_TEST_BIN", "target/debug/enmesh-geometry-worker")).resolve()
            url = f"http://127.0.0.1:{hub.server_port}"
            pair = Pair(url, "enm_test", folder)
            self.assertNotIn(pair.key, repr(pair))
            with self.assertRaises(OSError):
                pair.start(worker)
            folder.mkdir()
            original = folder / "part.stl"
            original.write_bytes(b"model stays private")
            hub.received = []
            threading.Thread(target=hub.serve_forever, daemon=True).start()
            try:
                rejected = Pair(url, "enm_revoked", folder)
                self.assertTrue(result(rejected.start(worker))[1])
                self.assertEqual(hub.received, [{"action": "start"}])
                self.assertIn("Indexed 1 files", result(pair.start(worker))[0])
                self.assertNotIn("model stays private", str(hub.received))
                self.assertEqual(list(folder.iterdir()), [original])
                self.assertEqual(original.read_bytes(), b"model stays private")
            finally:
                hub.shutdown()
