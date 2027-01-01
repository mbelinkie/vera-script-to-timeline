"""Assemble the pinned root filesystem that LinuxPdfCropSandbox runs Poppler in.

    python3 provision.py NEW_DIRECTORY   prints the verified runtime digest

Every package comes from conda-forge and must match the SHA-256 in the lock.
Its Poppler recipe builds the unpatched upstream tarball named there. Only the
listed files are kept: pdfinfo, pdftoppm, the libraries they load, and fonts.
The finished tree is read back from disk and must match `runtimeDigest`.
Needs the `zstd` command. The result is for running, not for redistribution.
"""

import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import urllib.request
import zipfile
from pathlib import Path

LOCK = json.loads(Path(__file__).with_name("poppler-26.05.0.lock.json").read_text())

# conda packages carry this build path where the install location belongs.
PLACEHOLDER = re.compile(rb"/[^\0\s\"'<>]*?_h_env_placehold[_placehold]*")

# Liberation is metric-compatible with the PDF base fonts a page may name
# without embedding. The cache goes to the sandbox's private /tmp.
ALIASES = {
    "Helvetica": "Liberation Sans",
    "Arial": "Liberation Sans",
    "Times": "Liberation Serif",
    "Courier": "Liberation Mono",
}
FONTS = (
    '<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">\n'
    "<fontconfig>\n  <dir>/usr/share/fonts</dir>\n"
    "  <cachedir>/tmp/fontconfig</cachedir>\n"
    + "".join(
        f'  <alias binding="same"><family>{name}</family>'
        f"<prefer><family>{font}</family></prefer></alias>\n"
        for name, font in ALIASES.items()
    )
    + "</fontconfig>\n"
)


def relocate(data: bytes) -> bytes:
    """Point conda's build path at /usr, keeping every binary offset unchanged."""

    def patch(match: re.Match[bytes]) -> bytes:
        text = match.group(0)
        return PLACEHOLDER.sub(b"/usr", text).ljust(len(text), b"\0")

    return re.sub(PLACEHOLDER.pattern + rb"[^\0]*", patch, data)


def package_files(package: dict[str, object]) -> dict[str, bytes]:
    url, files = str(package["url"]), package["files"]
    assert isinstance(files, dict)
    with urllib.request.urlopen(url, timeout=120) as response:
        data = response.read()
    if hashlib.sha256(data).hexdigest() != package["sha256"]:
        raise SystemExit(f"Digest mismatch: {url}")
    found: dict[str, bytes] = {}
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        name = next(n for n in archive.namelist() if n.startswith("pkg-"))
        tar = subprocess.run(
            ["zstd", "-dc"],
            input=archive.read(name),
            stdout=subprocess.PIPE,
            check=True,
        ).stdout
    with tarfile.open(fileobj=io.BytesIO(tar)) as contents:
        for target, member in files.items():
            stream = contents.extractfile(member)
            if stream is None:
                raise SystemExit(f"Not a file: {member} in {url}")
            found[target] = relocate(stream.read())
    return found


def tree_digest(root: Path) -> str:
    """One digest over every path, permission and byte in the tree."""
    entries = []
    for path in sorted(root.rglob("*")):
        if path.is_symlink() or not (path.is_dir() or path.is_file()):
            raise SystemExit(f"Unexpected entry: {path}")
        content = "" if path.is_dir() else hashlib.sha256(path.read_bytes()).hexdigest()
        entries.append(
            [path.relative_to(root).as_posix(), path.stat().st_mode & 0o7777, content]
        )
    canonical = json.dumps(sorted(entries), separators=(",", ":"))
    return "sha256:" + hashlib.sha256(canonical.encode()).hexdigest()


def main(root: Path) -> None:
    os.umask(0o022)
    root.mkdir(parents=True)
    for mount in ("dev", "proc", "tmp"):
        (root / mount).mkdir()
    files = {"usr/etc/fonts/fonts.conf": FONTS.encode()}
    for package in LOCK["packages"]:
        files |= package_files(package)
    for target, data in files.items():
        path = root / target
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        path.chmod(0o555 if target.startswith(("usr/bin/", "lib64/ld-")) else 0o444)
    digest = tree_digest(root)
    if digest != LOCK["runtimeDigest"]:
        raise SystemExit(f"Runtime digest mismatch: built {digest}")
    print(digest)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
