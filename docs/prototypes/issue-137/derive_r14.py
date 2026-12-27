"""Rebuild the approved r14 review renderer from the accepted #125 r29 source.

Run from anywhere: python3 docs/prototypes/issue-137/derive_r14.py [--write FILE]

r14-from-r29.json is an ordered list of steps. "keep" copies a range of r29's
lines and "add" inserts review-only lines. It was recorded from the approved r14
after the fact, so it reproduces r14 but is not how Claude Design drew it.
Any change to a source, the steps or the result stops with an error.
"""

import argparse
import hashlib
import json
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROTOTYPES = HERE.parent
R14 = HERE / "Shared S03 Review Foundation - issue 137 r14.dc.html"
STEPS = HERE / "r14-from-r29.json"
R29_ZIP = PROTOTYPES / "issue-125/r29/S03 Integrated Authoring r29.zip"
R29_PAGE = "exports/issue-125-r29/S03 Integrated Authoring r29.dc.html"
R29_SHA256 = "836efdea1d83002c70359ed99b30528dab4f53069803b436aa3ff1a769595e09"
PINS = {
    R29_ZIP: "a210e6495f788ff47a485787ee724056d3cae2bf4226c827489fe084f6b48a2a",
    PROTOTYPES / "issue-135/S03 v3 authoring artifact - issue 135 export v2.dc.html": (
        "c6bdb9db77f4ce6484649a028c68d9dd49fcb72a8250b70c11cfd5d534ecfbea"
    ),
    PROTOTYPES
    / "issue-140/S03 v3 authoring artifact - issue 140 connector lanes.dc.html": (
        "08aca68edc5f1de6cbf180b2104a611d67561088fc3240972cd6e1f4108e7c0d"
    ),
    STEPS: "07587ad4bd2d224edc52349fde3851cfe2bcc0753a3a0d0bd12060f689f4ae61",
}
R14_SHA256 = "e9242e5d8668e45068550852cdef88a00ab665b6c19966fe924aa6e2f63171a0"
KEPT, ADDED = 5385, 582


def check(name: str, data: bytes, expected: str) -> None:
    actual = hashlib.sha256(data).hexdigest()
    if actual != expected:
        raise SystemExit(f"FAIL {name}: expected {expected}, found {actual}")
    print(f"PASS {expected}  {name}")


def derive(source: bytes, steps: list[dict]) -> bytes:
    lines = source.split(b"\n")
    result: list[bytes] = []
    kept = added = last = 0
    for step in steps:
        if "keep" in step:
            first, end = step["keep"]
            if not last < first <= end <= len(lines):
                raise SystemExit(f"FAIL steps: lines {first}-{end} are out of order")
            result += lines[first - 1 : end]
            kept, last = kept + end - first + 1, end
        else:
            result += [line.encode() for line in step["add"]]
            added += len(step["add"])
    if (kept, added) != (KEPT, ADDED):
        raise SystemExit(f"FAIL steps: kept {kept} and added {added} lines")
    return b"\n".join(result)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--write", type=Path, help="also save the rebuilt page here")
    args = parser.parse_args()
    for path, expected in PINS.items():
        check(path.relative_to(PROTOTYPES).as_posix(), path.read_bytes(), expected)
    with zipfile.ZipFile(R29_ZIP) as bundle:
        source = bundle.read(R29_PAGE)
    check("r29 page inside the bundle", source, R29_SHA256)
    result = derive(source, json.loads(STEPS.read_text(encoding="utf-8")))
    check("r14 rebuilt from r29", result, R14_SHA256)
    check("r14 as committed", R14.read_bytes(), R14_SHA256)
    print(f"PASS {KEPT} lines come from r29 and {ADDED} are review-only")
    if args.write:
        args.write.write_bytes(result)
    return 0


if __name__ == "__main__":
    sys.exit(main())
