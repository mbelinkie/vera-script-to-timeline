"""Fail when media_preparation.py no longer matches a recorded qualification.

CI cannot run the Producer's ffmpeg, so this takes the tool fingerprint retained by
the last Mac qualification, swaps in the hash of the checked-in source, and asks the
same gate the product asks. It cannot see an ffmpeg or macOS change on the Mac; the
product's own gate still refuses those. Never edit the records to make this pass:
rerun docs/verification/issue-174/qualify.py on the Mac.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from vera_timeline_agent import media_preparation as media
from vera_timeline_agent.narration.models import identity_hash

REPOSITORY = Path(media.__file__).resolve().parents[2]
PROOF = REPOSITORY / "docs/verification/issue-174/qualification.json"


def check() -> str:
    """Return the qualified tool hash, or raise with the reason."""
    proof = json.loads(PROOF.read_bytes())
    source_hash = media.file_hash(Path(media.__file__).resolve())
    if proof["implementationSourceHash"] != source_hash:
        raise ValueError(
            "media_preparation.py changed since the last qualification: "
            f"qualified {proof['implementationSourceHash']}, checked in {source_hash}"
        )
    tool_hash = identity_hash({**proof["tools"], "adapterSourceHash": source_hash})
    if {case["toolHash"] for case in proof["cases"]} != {tool_hash}:
        raise ValueError("the measured cases used a different tool fingerprint")
    media._qualified_tools(tool_hash)
    return tool_hash


def main() -> int:
    try:
        tool_hash = check()
    except (OSError, KeyError, ValueError, media.MediaPreparationError) as error:
        print(
            f"Media preparation is not qualified: {error}\n"
            "New stills and picture clips will be refused on the Producer's Mac.\n"
            "Rerun the qualification there and commit the two records it names:\n"
            "uv run --frozen python docs/verification/issue-174/qualify.py",
            file=sys.stderr,
        )
        return 1
    print(f"Media preparation matches qualification {tool_hash}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
