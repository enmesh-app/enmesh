"""Submit an update only after the first public listing exists."""
import json
import sys
from zipfile import ZipFile

import listed
import sign


def publish(version):
    listed.prepare(version)
    addon = json.load(sign.request(sign.API + "addon/" + sign.ADDON + "/"))
    if addon["guid"] != sign.ADDON or not addon.get("current_version") or addon.get("is_disabled"):
        raise ValueError("Check the public Firefox listing first")
    file = sign.version_info(version + ".1", True, channel="listed",
                             package=listed.PACKAGE, source=listed.SOURCES)
    if file["status"] == "public":
        with ZipFile(listed.PACKAGE) as original:
            sign.verify(sign.request(file["url"]).read(2 * 1024 * 1024), file["hash"], original)
        print("Mozilla published the matching package.")
    else:
        print("Mozilla review pending. Check the developer dashboard.")


if __name__ == "__main__":
    publish(sys.argv[1])
