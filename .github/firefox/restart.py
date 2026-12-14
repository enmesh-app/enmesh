"""Install the release in a clean Firefox profile and open Capture after a restart."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import uuid


def start(profile, url, install=None):
    firefox = subprocess.Popen([
        os.getenv("FIREFOX", "firefox"), "--headless", "--no-remote",
        "--profile", str(profile), "--marionette", url,
    ])
    try:
        for _ in range(150):
            if firefox.poll() is not None:
                raise RuntimeError("Firefox exited during startup")
            try:
                conn = socket.create_connection(("127.0.0.1", 2828), timeout=15)
                break
            except OSError:
                time.sleep(.1)
        else:
            raise RuntimeError("Firefox did not start")
        with conn, conn.makefile("rb") as reader:
            def receive():
                size = bytearray()
                while (ch := reader.read(1)) != b":":
                    if not ch.isdigit() or len(size) > 8:
                        raise RuntimeError("Invalid Marionette response")
                    size.extend(ch)
                return json.loads(reader.read(int(size)))

            seq = 0

            def call(command, **params):
                nonlocal seq
                seq += 1
                body = json.dumps([0, seq, command, params]).encode()
                conn.sendall(str(len(body)).encode() + b":" + body)
                kind, number, error, result = receive()
                if kind != 1 or number != seq or error:
                    raise RuntimeError(f"{command} failed: {error}")
                return result

            receive()
            session = call("WebDriver:NewSession", capabilities={"alwaysMatch": {}})
            print("Firefox", session["capabilities"]["browserVersion"])
            if install:
                call("Addon:Install", path=str(install.resolve()), temporary=False)
            else:
                for _ in range(50):
                    if call("WebDriver:GetTitle")["value"] == "Enmesh Capture":
                        print("Capture opened after restart")
                        break
                    time.sleep(.1)
                else:
                    raise RuntimeError("Capture did not open after restart")
            call("Marionette:Quit", flags=["eForceQuit"])
            firefox.wait(timeout=15)
    finally:
        if firefox.poll() is None:
            firefox.kill()
            firefox.wait()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        profile = Path(folder)
        internal = str(uuid.uuid4())
        ids = json.dumps({"capture@enmesh.app": internal})
        (profile / "user.js").write_text(
            'user_pref("extensions.webextensions.uuids", ' + json.dumps(ids) + ');\n'
            'user_pref("browser.shell.checkDefaultBrowser", false);\n'
            'user_pref("browser.startup.page", 0);\n'
        )
        start(profile, "about:blank", Path(sys.argv[1]))
        start(profile, f"moz-extension://{internal}/popup.html")
