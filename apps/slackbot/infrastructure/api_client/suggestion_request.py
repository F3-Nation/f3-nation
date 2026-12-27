"""Isolate a suggestion lookup so the caller can stop even a blocked system resolver."""

import json
import sys
from contextlib import closing
from http.client import HTTPConnection, HTTPSConnection
from urllib.parse import urlsplit


def fetch(url: str, headers: dict[str, str], timeout: float) -> tuple[int, bytes]:
    target = urlsplit(url)
    if target.scheme not in ("http", "https") or not target.hostname:
        raise ValueError("Invalid suggestion URL")
    transport = HTTPSConnection if target.scheme == "https" else HTTPConnection
    with closing(transport(target.hostname, target.port, timeout=timeout)) as connection:
        connection.request("GET", target.path, headers=headers)
        with connection.getresponse() as response:
            return response.status, response.read() if response.status == 200 else b""


if __name__ == "__main__":
    try:
        status, body = fetch(*json.load(sys.stdin))
    except TimeoutError:
        sys.stdout.buffer.write(b"timeout\n")
    else:
        sys.stdout.buffer.write(f"{status}\n".encode() + body)
