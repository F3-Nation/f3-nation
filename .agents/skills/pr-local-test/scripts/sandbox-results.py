"""Lets a sandbox run's results onto this computer, after checking them.

    python3 -I sandbox-results.py <results.zip> <new folder> --pr <n> --sha <commit>

The zip comes from a machine the pull request may have taken over, so nothing in it is trusted.
Only report.json, plain-text logs and PNG screenshots are written, under names and sizes checked
here. Anything else refuses the whole zip: an honest run never makes it.
"""

import argparse
import json
import re
import stat
import struct
import sys
import unicodedata
import zipfile
import zlib
from pathlib import Path

MB = 1024 * 1024
MAX_FILES = 150
MAX_TOTAL = 40 * MB
# The names runner.sh and sandbox-checks.mjs save files under.
NAME = re.compile(r"report\.json|(log|page)-[A-Za-z0-9-]{1,80}\.txt|shot-[A-Za-z0-9-]{1,80}\.png")
# The most of each type that is read. Text is then shortened to MAX_TEXT.
MAX_BYTES = {"json": MB, "txt": 2 * MB, "png": 6 * MB}
MAX_TEXT = 60_000
MAX_CHECKS = 200
MAX_PIXELS = 5_000 * 12_000
PNG_START = b"\x89PNG\r\n\x1a\n"
# Bytes per pixel for each color type a browser's screenshot can have.
PNG_COLORS = {0: 1, 2: 3, 4: 2, 6: 4}


class Refused(Exception):
    """The zip holds something an honest run doesn't produce."""


def clean(text: str, limit: int) -> str:
    """Drops control and invisible characters, which can hide text or drive a terminal."""
    kept = "".join(c for c in text if c in "\n\t" or unicodedata.category(c)[0] != "C")
    if len(kept) <= limit:
        return kept
    half = limit // 2
    return f"{kept[:half]}\n[... {len(kept) - limit} characters removed ...]\n{kept[-half:]}"


def read_entry(archive: zipfile.ZipFile, entry: zipfile.ZipInfo) -> bytes:
    limit = MAX_BYTES[entry.filename.rsplit(".", 1)[1]]
    # Reads one byte past the limit, because the size a zip declares can be false.
    with archive.open(entry) as source:
        data = source.read(limit + 1)
    if len(data) > limit:
        raise Refused(f"{entry.filename} is over {limit} bytes")
    return data


def check_entry(entry: zipfile.ZipInfo) -> None:
    kind = stat.S_IFMT(entry.external_attr >> 16)
    if entry.is_dir() or kind not in (0, stat.S_IFREG):
        raise Refused(f"{clean(entry.filename, 100)!r} isn't a plain file")
    if not NAME.fullmatch(entry.filename):
        raise Refused(f"unexpected file name {clean(entry.filename, 100)!r}")
    # zipfile expands the other methods without a limit, so a tiny file could fill the memory.
    if entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
        raise Refused(f"{entry.filename} uses an unexpected kind of compression")


def png_chunks(data: bytes) -> list[tuple[bytes, bytes]]:
    """The parts of a PNG up to its end marker, or none if any is damaged or missing."""
    if not data.startswith(PNG_START):
        return []
    chunks = []
    at = len(PNG_START)
    while at + 12 <= len(data):
        size = int.from_bytes(data[at : at + 4], "big")
        kind, body = data[at + 4 : at + 8], data[at + 8 : at + 8 + size]
        checksum = data[at + 8 + size : at + 12 + size]
        if zlib.crc32(kind + body).to_bytes(4, "big") != checksum:
            return []
        chunks.append((kind, body))
        if kind == b"IEND":
            return chunks
        at += 12 + size
    return []


def unpacks_to(packed: bytes, rows: int, row_size: int) -> bool:
    """Whether this is only zlib data holding `rows` whole PNG rows, without keeping it in memory."""
    unpacker = zlib.decompressobj()
    size = rows * row_size
    total = 0
    try:
        while total <= size and not unpacker.eof:
            pixels = unpacker.decompress(packed, MB)
            packed = unpacker.unconsumed_tail
            # Each row starts with its filter type, and PNG has five.
            if max(pixels[-total % row_size :: row_size], default=0) > 4:
                return False
            total += len(pixels)
            if not pixels and not packed:
                break
        return unpacker.eof and not unpacker.unused_data and total == size
    except zlib.error:
        return False


def rebuild_png(name: str, data: bytes) -> bytes:
    """Returns only the picture, without the text, profiles and other extras a PNG can carry."""
    chunks = png_chunks(data)
    if not chunks or chunks[0][0] != b"IHDR" or len(chunks[0][1]) != 13:
        raise Refused(f"{name} isn't a whole PNG image")
    header = chunks[0][1]
    width, height, depth, color, *methods = struct.unpack(">IIBBBBB", header)
    if not width or not height or width * height > MAX_PIXELS:
        raise Refused(f"{name} is {width}x{height}, which is too large")
    if depth != 8 or color not in PNG_COLORS or methods != [0, 0, 0]:
        raise Refused(f"{name} isn't the kind of PNG a browser saves")
    packed = b"".join(body for kind, body in chunks if kind == b"IDAT")
    if not unpacks_to(packed, height, 1 + width * PNG_COLORS[color]):
        raise Refused(f"{name} has damaged image data")
    return PNG_START + b"".join(png_chunk(*part) for part in ((b"IHDR", header), (b"IDAT", packed), (b"IEND", b"")))


def png_chunk(kind: bytes, body: bytes) -> bytes:
    checksum = zlib.crc32(kind + body)
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", checksum)


def text_of(value: object, limit: int) -> str:
    return clean(value, limit) if isinstance(value, str) else ""


def number_of(value: object) -> float:
    is_number = isinstance(value, (int, float)) and not isinstance(value, bool)
    return value if is_number and 0 <= value < 1e9 else 0


def list_of(value: object, most: int) -> list:
    return value[:most] if isinstance(value, list) else []


def rebuild_report(data: bytes, pr: int, sha: str, names: set[str]) -> dict:
    """Copies only the fields a report has, so nothing unexpected is passed on."""
    try:
        raw = json.loads(data.decode("utf-8"))
    except (ValueError, RecursionError) as error:
        raise Refused("report.json isn't JSON") from error
    if not isinstance(raw, dict) or raw.get("version") != 1:
        raise Refused("report.json isn't a report")
    if raw.get("pr") != pr or raw.get("sha") != sha:
        raise Refused("report.json is for another pull request or commit")
    checks = []
    listed = list_of(raw.get("checks"), MAX_CHECKS + 1)
    for item in listed[:MAX_CHECKS]:
        if not isinstance(item, dict):
            raise Refused("report.json holds a check that isn't one")
        checks.append(
            {
                "name": text_of(item.get("name"), 200),
                # Anything but a plain "pass" counts as a failure.
                "status": "pass" if item.get("status") == "pass" else "fail",
                "ms": number_of(item.get("ms")),
                "error": text_of(item.get("error"), 3000),
                "notes": [text_of(n, 500) for n in list_of(item.get("notes"), 50)],
                "files": [f for f in list_of(item.get("files"), 50) if isinstance(f, str) and f in names],
            }
        )
    all_kept = len(listed) <= MAX_CHECKS
    error = text_of(raw.get("error"), 3000) if all_kept else f"only the first {MAX_CHECKS} checks were kept"
    usage = raw.get("usage") if isinstance(raw.get("usage"), dict) else {}
    fields = (
        "mapLoads",
        "searchSuggestions",
        "placeLookups",
        "checkSeconds",
        "diskFreeGb",
    )
    return {
        "pr": pr,
        "sha": sha,
        "complete": raw.get("complete") is True and all_kept,
        "error": error,
        "checks": checks,
        "usage": {field: number_of(usage.get(field)) for field in fields},
    }


def read_results(zip_path: Path, pr: int, sha: str) -> dict[str, bytes]:
    files: dict[str, bytes] = {}
    total = 0
    with zipfile.ZipFile(zip_path) as archive:
        entries = archive.infolist()
        if len(entries) > MAX_FILES:
            raise Refused(f"it holds over {MAX_FILES} files")
        for entry in entries:
            check_entry(entry)
            # Some disks treat names that differ only by case as one file.
            if entry.filename.lower() in {name.lower() for name in files}:
                raise Refused(f"{entry.filename} appears twice")
            data = read_entry(archive, entry)
            total += len(data)
            if total > MAX_TOTAL:
                raise Refused(f"it unpacks to over {MAX_TOTAL} bytes")
            if entry.filename.endswith(".png"):
                data = rebuild_png(entry.filename, data)
            elif entry.filename.endswith(".txt"):
                text = clean(data.decode("utf-8", "replace"), MAX_TEXT)
                data = text.encode("utf-8")
            files[entry.filename] = data
    if "report.json" not in files:
        raise Refused("it holds no report.json")
    report = rebuild_report(files["report.json"], pr, sha, set(files))
    files["report.json"] = json.dumps(report, indent=2, ensure_ascii=False).encode()
    # Cleaning can lengthen text: each byte that isn't valid UTF-8 becomes three.
    if sum(map(len, files.values())) > MAX_TOTAL:
        raise Refused(f"it would save over {MAX_TOTAL} bytes")
    return files


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("zip", type=Path)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--pr", type=int, required=True)
    parser.add_argument("--sha", required=True)
    args = parser.parse_args()
    try:
        files = read_results(args.zip, args.pr, args.sha)
    except Refused as reason:
        print(f"REFUSED: {reason}. Nothing was saved.", file=sys.stderr)
        return 4
    except Exception as error:  # a damaged zip can raise almost anything, and nothing is saved yet
        print(f"REFUSED: the zip can't be read ({type(error).__name__}).", file=sys.stderr)
        return 4
    # Fails when the folder exists, so results never mix with, or write through, what was there.
    args.folder.mkdir(mode=0o700)
    for name, data in files.items():
        (args.folder / name).write_bytes(data)
    report = json.loads(files["report.json"])
    passed = sum(check["status"] == "pass" for check in report["checks"])
    print(f"RESULTS={args.folder}")
    print(f"COMPLETE={'yes' if report['complete'] else 'no'}")
    print(f"PASSED={passed}/{len(report['checks'])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
