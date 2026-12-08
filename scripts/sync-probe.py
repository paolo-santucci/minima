#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Explicit opt-in probes against an existing remote folder. No production data is used."""
import argparse
import base64
import json
import os
import secrets
import urllib.error
import urllib.parse
import urllib.request

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

opener = urllib.request.build_opener(NoRedirect())
def request(url, method, headers=None, data=None, allowed=(200,)):
    req = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
    try:
        with opener.open(req, timeout=30) as response:
            status, response_headers, body = response.status, response.headers, response.read()
    except urllib.error.HTTPError as error:
        status, response_headers, body = error.code, error.headers, error.read()
    if status not in allowed:
        raise RuntimeError(f"{method} returned HTTP {status}; expected {allowed}")
    return status, response_headers, body

def webdav():
    base = os.environ["MINIMA_WEBDAV_URL"].rstrip("/") + "/"
    parsed = urllib.parse.urlsplit(base)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError("Use an HTTPS folder URL without embedded credentials or query")
    user, password = os.environ["MINIMA_WEBDAV_USER"], os.environ["MINIMA_WEBDAV_PASSWORD"]
    auth = "Basic " + base64.b64encode(f"{user}:{password}".encode()).decode()
    headers = {"Authorization": auth}
    request(base, "PROPFIND", {**headers, "Depth": "0"}, allowed=(207,))
    url = urllib.parse.urljoin(base, "minima-probe-" + secrets.token_hex(16) + ".txt")
    print("Probe file:", url)
    created = False
    try:
        request(url, "PUT", {**headers, "If-None-Match": "*"}, b"one", (201,))
        created = True
        _, h, body = request(url, "GET", headers)
        if body != b"one": raise RuntimeError("Round-trip mismatch")
        etag = h.get("ETag")
        if not etag or etag.startswith("W/"): raise RuntimeError("Strong ETag required")
        request(url, "PUT", {**headers, "If-None-Match": "*"}, b"bad", (412,))
        request(url, "PUT", {**headers, "If-Match": etag}, b"two", (200, 204))
        request(url, "PUT", {**headers, "If-Match": etag}, b"bad", (412,))
        _, _, body = request(url, "GET", headers)
        if body != b"two": raise RuntimeError("Conditional write mismatch")
    finally:
        if created:
            request(url, "DELETE", headers, allowed=(200, 204))
    print("WebDAV: round trip, create-only and stale ETag rejection passed")

def dropbox():
    token = os.environ["MINIMA_DROPBOX_TOKEN"]
    headers = {"Authorization": "Bearer " + token}
    folder = os.environ.get("MINIMA_DROPBOX_FOLDER", "").rstrip("/")
    if folder and not folder.startswith("/"): raise ValueError("Dropbox folder must start with /")
    def rpc(route, payload, allowed=(200,)):
        return request("https://api.dropboxapi.com/2/" + route, "POST",
            {**headers, "Content-Type":"application/json"}, json.dumps(payload).encode(), allowed)
    def content(route, args, data=None, allowed=(200,)):
        return request("https://content.dropboxapi.com/2/" + route, "POST",
            {**headers, "Dropbox-API-Arg":json.dumps(args, ensure_ascii=True),
             "Content-Type":"application/octet-stream"}, data if data is not None else b"", allowed)
    _, _, listing = rpc("files/list_folder", {"path":folder, "limit":100})
    cursor = json.loads(listing)["cursor"]
    path = folder + "/minima-probe-" + secrets.token_hex(16) + ".txt"
    print("Probe file:", path)
    created = False
    try:
        args = {"path":path, "mode":"add", "autorename":False, "strict_conflict":True}
        _, _, uploaded = content("files/upload", args, b"one")
        created = True
        rev = json.loads(uploaded)["rev"]
        _, _, body = content("files/download", {"path":path})
        if body != b"one": raise RuntimeError("Round-trip mismatch")
        content("files/upload", args, b"bad", (409,))
        update = {**args, "mode":{".tag":"update", "update":rev}}
        content("files/upload", update, b"two")
        content("files/upload", update, b"bad", (409,))
        _, _, body = content("files/download", {"path":path})
        if body != b"two": raise RuntimeError("Revision write mismatch")
        rpc("files/list_folder/continue", {"cursor":cursor})
    finally:
        if created: rpc("files/delete_v2", {"path":path})
    print("Dropbox: round trip, revision conflict and cursor request passed")

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("provider", choices=("webdav","dropbox"))
    args = parser.parse_args()
    globals()[args.provider]()
