#!/usr/bin/env python3
"""Boot a ppeelist binary and restore synthetic app state. Never takes a data path."""

import argparse
from contextlib import contextmanager
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import secrets
import shutil
import signal
import socket
import subprocess
import tempfile
import time
from urllib.error import URLError
from urllib.request import ProxyHandler, Request, build_opener


class ScriptAssets(HTMLParser):
    def __init__(self):
        super().__init__()
        self.srcs = []

    def handle_starttag(self, tag, attrs):
        src = dict(attrs).get("src", "")
        if tag == "script" and re.fullmatch(r"/assets/[a-zA-Z0-9_.-]+\.js", src):
            self.srcs.append(src)


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


@contextmanager
def running(binary, root, env, label):
    data = root / "data"
    data.mkdir(exist_ok=True)
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    config_path = data / "config.json"
    config = json.loads(config_path.read_text(encoding="utf-8")) if config_path.is_file() else {}
    config["scheme"] = {"address": "127.0.0.1", "http_port": port, "https_port": -1}
    config_path.write_text(json.dumps(config), encoding="utf-8")
    opener = build_opener(ProxyHandler({}))

    def http(path, *, body=None, token=None):
        headers = {"Content-Type": "application/json"} if body is not None else {}
        if token:
            headers["Authorization"] = token
        payload = None if body is None else json.dumps(body).encode()
        req = Request(f"http://127.0.0.1:{port}{path}", headers=headers, data=payload)
        with opener.open(req, timeout=2) as response:
            return response.read()

    with (root / f"{label}.log").open("wb") as output:
        process = subprocess.Popen([binary, "--data", "data", "server"], cwd=root,
                                   env=env, stdout=output, stderr=subprocess.STDOUT)
        try:
            deadline = time.monotonic() + 25
            while time.monotonic() < deadline and process.poll() is None:
                try:
                    if http("/ping") == b"pong":
                        break
                except (URLError, OSError):
                    pass
                time.sleep(0.15)
            else:
                raise RuntimeError(f"{label}: server did not return pong")
            check(process.poll() is None, f"{label}: candidate exited")
            yield http
        finally:
            if process.poll() is None:
                process.send_signal(signal.SIGTERM)
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
                    raise RuntimeError(f"{label}: server did not stop cleanly")


def api(http, path, **kwargs):
    result = json.loads(http(f"/api/{path}", **kwargs))
    check(result["code"] == 200, f"{path}: API code {result['code']}")
    return result["data"]


def check_web(http):
    parser = ScriptAssets()
    parser.feed(http("/").decode())
    check(parser.srcs, "ppeelist index returned no embedded JavaScript")
    for src in parser.srcs:
        asset = http(src)
        check(len(asset) > 100 and not asset.lstrip().lower().startswith(b"<!doctype"),
              f"Embedded asset not served as JavaScript: {src}")


def smoke(binary, expected):
    with tempfile.TemporaryDirectory(prefix="ppeelist-smoke-") as temp:
        root = Path(temp)
        source, restore = root / "source", root / "restore"
        source.mkdir()
        restore.mkdir()
        env = {"PATH": "/usr/bin:/bin", "HOME": temp, "LANG": "C.UTF-8"}
        password = secrets.token_urlsafe(24)
        version = subprocess.check_output([binary, "version"], cwd=root, env=env,
                                          text=True, timeout=10).splitlines()
        check(f"Commit ID: {expected}" in version, "Binary commit does not match")
        check(f"WebVersion: ppeelist-{expected}" in version, "ppeelist web version does not match")

        def login(http):
            result = api(http, "auth/login", body={"username": "admin", "password": password})
            return result["token"]

        path = "ppeelist/watchlist"
        legacy_path = "tgvio/watchlist"
        marker = "Candidate smoke only"
        with running(binary, source, env, "seed") as http:
            check_web(http)
            check(not api(http, "public/init_status")["initialized"], "Install fixture was not empty")
            api(http, "public/init/setup", body={"username": "admin", "password": password})
            token = login(http)
            check(not api(http, path, token=token)["items"], "Watchlist fixture was not empty")
            items = api(http, path, token=token, body={
                "action": "add", "item": {"kind": "movie", "id": 987654321, "title": marker},
            })["items"]
            check(any(i["title"] == marker for i in items), "Candidate did not save fixture")

        # Only copy app state created by this run, after stopping the source.
        shutil.copytree(source / "data", restore / "data")
        source.rename(root / "stopped-source")
        with running(binary, restore, env, "restore") as http:
            token = login(http)
            items = api(http, path, token=token)["items"]
            check(any(i["key"] == "movie:987654321" and i["title"] == marker for i in items),
                  "Synthetic watchlist missing after isolated restore")
            legacy_items = api(http, legacy_path, token=token)["items"]
            check(any(i["key"] == "movie:987654321" and i["title"] == marker for i in legacy_items),
                  "Legacy tgvio/watchlist alias did not return restored watchlist")
        print("ppeelist binary revision, ping, embedded frontend, login and isolated watchlist restore passed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("expected_commit")
    args = parser.parse_args()
    smoke(str(args.binary.resolve(strict=True)), args.expected_commit)
