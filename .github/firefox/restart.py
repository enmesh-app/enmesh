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


FIREFOX = os.getenv("FIREFOX", "firefox")


def install(profile, package):
    firefox = subprocess.Popen([
        FIREFOX, "--headless", "--no-remote",
        "--profile", str(profile), "--marionette", "about:blank",
    ])
    try:
        for _ in range(450):
            if firefox.poll() is not None:
                raise RuntimeError("Firefox exited during startup")
            try:
                conn = socket.create_connection(("127.0.0.1", 2828), timeout=30)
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
            call("Addon:Install", path=str(package.resolve()), temporary=False)
            call("Marionette:Quit", flags=["eForceQuit"])
            firefox.wait(timeout=30)
    finally:
        if firefox.poll() is None:
            firefox.kill()
            firefox.wait()


def reopen(profile, url):
    # Firefox 161 restricts WebDriver commands on extension pages.
    # Launch normally and read the window title on an isolated X display.
    firefox = subprocess.Popen([FIREFOX, "--no-remote", "--profile", str(profile), url])
    try:
        for _ in range(450):
            if firefox.poll() is not None:
                raise RuntimeError("Firefox exited during restart")
            windows = subprocess.check_output(["xwininfo", "-root", "-tree"])
            if b'"Enmesh Capture ' in windows:
                print("Capture opened after restart")
                return
            time.sleep(.1)
        raise RuntimeError(f"Capture did not open after restart. Windows: {windows[:1000]!r}")
    finally:
        if firefox.poll() is None:
            firefox.terminate()
            firefox.wait(timeout=10)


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
        install(profile, Path(sys.argv[1]))
        reopen(profile, f"moz-extension://{internal}/popup.html")
