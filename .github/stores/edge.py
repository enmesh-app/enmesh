"""Upload and submit the approved Edge product using Partner Center API v1.1."""
import json
import os
from pathlib import Path
import re
import time
from urllib.request import Request, build_opener

from chrome import NoRedirects

API = "https://api.addons.microsoftedge.microsoft.com/v1/products/"


def request(url, body=None):
    req = Request(url, data=body)
    req.add_unredirected_header("Authorization", "ApiKey " + os.environ["EDGE_API_KEY"])
    req.add_unredirected_header("X-ClientID", os.environ["EDGE_CLIENT_ID"])
    if body is not None:
        req.add_header("Content-Type", "application/zip" if url.endswith("/package") else "application/json")
    with build_opener(NoRedirects).open(req, timeout=60) as response:
        if body is None:
            return json.load(response)
        if response.status != 202:
            raise ValueError("Expected Edge to accept the operation")
        return response.headers["Location"]


def perform(url, body):
    # Only accept operation IDs. Never send a credential to a returned URL.
    operation = request(url, body)
    if not operation or not re.fullmatch("[A-Za-z0-9_-]+", operation):
        raise ValueError("Invalid Edge operation ID")
    for _ in range(24):
        result = request(url + "/operations/" + operation)
        if result.get("id") != operation:
            raise ValueError("Unexpected Edge operation")
        if result["status"] == "Succeeded":
            return
        if result["status"] != "InProgress":
            raise ValueError("Edge rejected the operation. Check Partner Center.")
        time.sleep(10)
    raise TimeoutError("Check the pending operation in Partner Center before retrying.")


def submit(product, package):
    if not re.fullmatch("[A-Za-z0-9-]+", product):
        raise ValueError("Invalid Edge product")
    path = API + product + "/submissions"
    perform(path + "/draft/package", package)
    perform(path, b'{"notes":"Use the Enmesh Hub setup and test steps at https://enmesh.app/docs/capture/."}')
    print("Edge accepted the submission. Check certification in Partner Center.")


if __name__ == "__main__":
    submit(os.environ["EDGE_PRODUCT_ID"], Path("Enmesh-Capture-Chromium.zip").read_bytes())
