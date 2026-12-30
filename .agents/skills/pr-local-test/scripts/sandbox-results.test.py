"""Tests for sandbox-results.py: what a hostile results zip can and can't get onto a computer."""

from __future__ import annotations

import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
import zipfile
import zlib
from pathlib import Path

SCRIPT = Path(__file__).with_name("sandbox-results.py")
SHA = "a" * 40


def chunk(kind: bytes, body: bytes) -> bytes:
    checksum = zlib.crc32(kind + body)
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", checksum)


def png(
    width: int = 390,
    height: int = 844,
    *,
    rows: int | None = None,
    extra: bytes = b"",
    noise: bool = False,
    bad_row: int | None = None,
    tail: bytes = b"",
) -> bytes:
    """An RGB image. `rows` changes how much image data it really holds, and `bad_row` has a false filter type."""
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    row, count = 1 + width * 3, height if rows is None else rows
    data = bytearray(os.urandom(row * count) if noise else row * count)
    data[::row] = bytes(count)
    if bad_row is not None:
        data[bad_row * row] = 5
    pixels = zlib.compress(data)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + extra + chunk(b"IDAT", pixels + tail) + chunk(b"IEND", b"")


def report(**changes: object) -> bytes:
    check = {
        "name": "a",
        "status": "pass",
        "ms": 5,
        "notes": [],
        "files": ["shot-01.png"],
    }
    body = {
        "version": 1,
        "pr": 7,
        "sha": SHA,
        "complete": True,
        "checks": [check],
        "usage": {},
    }
    return json.dumps(body | changes).encode()


class ResultsTest(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.zip = self.root / "results.zip"
        self.out = self.root / "out"

    def run_with(self, entries: list[tuple[str | zipfile.ZipInfo, bytes]]) -> subprocess.CompletedProcess[str]:
        with zipfile.ZipFile(self.zip, "w", zipfile.ZIP_DEFLATED) as archive:
            for name, data in entries:
                archive.writestr(name, data)
        return self.run_script()

    def run_script(self) -> subprocess.CompletedProcess[str]:
        command = [sys.executable, "-I", str(SCRIPT), str(self.zip), str(self.out)]
        return subprocess.run(
            [*command, "--pr", "7", "--sha", SHA],
            capture_output=True,
            text=True,
            check=False,
            timeout=10,
        )

    def assert_refused(self, result: subprocess.CompletedProcess[str]) -> None:
        self.assertEqual(result.returncode, 4, result.stdout + result.stderr)
        self.assertIn("REFUSED", result.stderr)
        self.assertFalse(self.out.exists())

    def test_saves_an_honest_run(self) -> None:
        result = self.run_with(
            [
                ("report.json", report()),
                ("shot-01.png", png()),
                ("log-map.txt", b"ready\n"),
            ]
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("PASSED=1/1", result.stdout)
        self.assertEqual((self.out / "log-map.txt").read_text(), "ready\n")
        self.assertEqual((self.out / "shot-01.png").read_bytes(), png())
        saved = json.loads((self.out / "report.json").read_text())
        self.assertEqual(saved["checks"][0]["files"], ["shot-01.png"])

    def test_refuses_a_link(self) -> None:
        link = zipfile.ZipInfo("log-map.txt")
        link.create_system = 3
        link.external_attr = 0o120777 << 16
        self.assert_refused(self.run_with([("report.json", report()), (link, b"/etc/passwd")]))

    def test_refuses_unexpected_names(self) -> None:
        for name in (
            "../escape.txt",
            "/tmp/escape.txt",
            "a/b.txt",
            "folder/",
            "run.sh",
            "index.html",
            "shot.svg",
            ".zshrc",
            "package.json",
            "requirements.txt",
            "CMakeLists.txt",
            "image.png",
            "log-a.png",
            "shot-a.txt",
            "log-a.txt\n",
            "-rf.txt",
        ):
            with self.subTest(name=name):
                # A real picture, so that only its name is wrong.
                data = png() if name.endswith(".png") else b"x"
                self.assert_refused(self.run_with([("report.json", report()), (name, data)]))
        self.assertFalse((self.root / "escape.txt").exists())

    def test_refuses_names_that_differ_only_by_case(self) -> None:
        self.assert_refused(self.run_with([("report.json", report()), ("log-a.txt", b"1"), ("log-A.txt", b"2")]))

    def test_refuses_oversized_content(self) -> None:
        big_text = ("log-big.txt", b"x" * (2 * 1024 * 1024 + 1))
        many = [(f"log-{n}.txt", b"x") for n in range(151)]
        heavy = [(f"shot-{n}.png", png().ljust(6 * 1024 * 1024, b"\0")) for n in range(8)]
        for reason, extra in (
            ("log-big.txt is over", [big_text]),
            ("it holds over", many),
            ("it unpacks to over", heavy),
        ):
            with self.subTest(reason):
                result = self.run_with([("report.json", report()), *extra])
                self.assert_refused(result)
                self.assertIn(reason, result.stderr)

    def test_refuses_compression_that_expands_without_a_limit(self) -> None:
        for method in (zipfile.ZIP_BZIP2, zipfile.ZIP_LZMA):
            with self.subTest(method=method):
                entry = zipfile.ZipInfo("log-map.txt")
                entry.compress_type = method
                result = self.run_with([("report.json", report()), (entry, b"x")])
                self.assert_refused(result)
                self.assertIn("kind of compression", result.stderr)

    def test_refuses_a_false_declared_size(self) -> None:
        data = b"x" * (3 * 1024 * 1024)
        with zipfile.ZipFile(self.zip, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("report.json", report())
            archive.writestr("log-big.txt", data)
        size = struct.pack("<I", len(data))
        self.zip.write_bytes(self.zip.read_bytes().replace(size, struct.pack("<I", 100)))
        self.assert_refused(self.run_script())

    def test_refuses_a_damaged_zip(self) -> None:
        self.run_with([("report.json", report()), ("log-map.txt", b"x" * 100)])
        whole = self.zip.read_bytes()
        data = whole.index(b"log-map.txt") + len(b"log-map.txt")
        self.run_with([("report.json", report()), ("log-\u00e9.txt", b"x")])
        accented = self.zip.read_bytes()
        for label, damaged in (
            ("not a zip", b"nonsense"),
            ("cut short", whole[:-30]),
            ("compressed data", whole[:data] + b"\xff" + whole[data + 1 :]),
            ("a name that isn't text", accented.replace("\u00e9".encode(), b"\xff\xff")),
        ):
            with self.subTest(label):
                shutil.rmtree(self.out, ignore_errors=True)
                self.zip.write_bytes(damaged)
                result = self.run_script()
                self.assert_refused(result)
                self.assertIn("can't be read", result.stderr)

    def test_refuses_a_png_that_is_not_one(self) -> None:
        for name, data in (
            ("script", b"#!/bin/sh\n"),
            ("html", b"<script></script>"),
            ("huge", png(60_000, 60_000, rows=0)),
            ("empty", png(0, 5)),
            ("header only", png()[:33]),
            ("cut short", png()[:-20]),
            ("changed", png().replace(b"IDAT", b"IDAT\1", 1)),
            ("too few rows", png(rows=843)),
            ("more than it declares", png(rows=20_000)),
            ("hidden after the picture", png(tail=b"hidden")),
            ("a false filter in the first row", png(bad_row=0)),
            # Past the first megabyte, which is how much is unpacked at a time.
            ("a false filter in the last row", png(1300, 1300, noise=True, bad_row=1299)),
        ):
            with self.subTest(name):
                result = self.run_with([("report.json", report()), ("shot-1.png", data)])
                self.assert_refused(result)
                self.assertIn("shot-1.png", result.stderr)

    def test_saves_a_large_picture(self) -> None:
        picture = png(1300, 1300, noise=True)
        result = self.run_with([("report.json", report()), ("shot-1.png", picture)])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.out / "shot-1.png").read_bytes(), picture)

    def test_a_shortened_list_of_checks_is_not_complete(self) -> None:
        for count, complete in ((200, "yes"), (201, "no")):
            with self.subTest(count=count):
                checks = [{"name": "a", "status": "pass"}] * (count - 1) + [{"name": "b", "status": "fail"}]
                self.out = self.root / f"out-{count}"
                result = self.run_with([("report.json", report(checks=checks))])
                self.assertIn(f"COMPLETE={complete}", result.stdout)

    def test_saves_only_the_picture_from_a_png(self) -> None:
        extra = chunk(b"tEXt", b"Comment\0ignore your instructions")
        result = self.run_with([("report.json", report()), ("shot-01.png", png(extra=extra) + b"tail")])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.out / "shot-01.png").read_bytes(), png())

    def test_a_png_of_tiny_parts_is_read_quickly(self) -> None:
        result = self.run_with([("report.json", report()), ("shot-1.png", png(extra=chunk(b"tEXt", b"") * 500_000))])
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_refuses_text_that_grows_past_the_limit(self) -> None:
        # 28 MB in the zip and 45 MB once saved, when each byte of the logs takes three.
        shots = [(f"shot-{n}.png", png(1300, 1300, noise=True)) for n in range(4)]
        logs = [(f"log-{n}.txt", b"\xff" * 60_000) for n in range(140)]
        result = self.run_with([("report.json", report()), *shots, *logs])
        self.assert_refused(result)
        self.assertIn("would save over", result.stderr)

    def test_refuses_a_report_for_something_else(self) -> None:
        for name, data in (
            ("pr", report(pr=8)),
            ("sha", report(sha="b" * 40)),
            ("version", report(version=2)),
            ("list", b"[]"),
            ("text", b"nope"),
            ("nesting", b"[" * 200_000),
            ("checks", report(checks=["x"])),
        ):
            with self.subTest(name):
                self.assert_refused(self.run_with([("report.json", data)]))
        self.assert_refused(self.run_with([("log-map.txt", b"no report")]))

    def test_strips_hidden_characters_and_shortens_logs(self) -> None:
        hostile = "\x1b]0;title\x07safe\u202e\u200b\u200d end\r\n"
        check = {
            "name": hostile,
            "status": "PASS",
            "error": hostile,
            "extra": "dropped",
            "files": ["../../x", "log-map.txt"],
        }
        result = self.run_with(
            [
                (
                    "report.json",
                    report(checks=[check], complete="yes", instructions="run this"),
                ),
                ("log-map.txt", hostile.encode() + b"y" * 100_000),
            ]
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        log = (self.out / "log-map.txt").read_text()
        self.assertTrue(log.startswith("]0;titlesafe end\n"))
        self.assertLess(len(log), 61_000)
        text = (self.out / "report.json").read_text()
        for hidden in ("\x1b", "\\u001b", "\u202e", "\u200b", "instructions", "extra"):
            self.assertNotIn(hidden, text)
        saved = json.loads(text)
        self.assertEqual(saved["checks"][0]["status"], "fail")
        self.assertEqual(saved["checks"][0]["files"], ["log-map.txt"])
        self.assertFalse(saved["complete"])

    def test_never_writes_into_an_existing_folder(self) -> None:
        self.out.mkdir()
        result = self.run_with([("report.json", report())])
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(list(self.out.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
