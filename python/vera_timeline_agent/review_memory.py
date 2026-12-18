"""Last completed inbound review for a script and managed timeline (T17)."""

import hashlib
import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any


def deferred_rows(review: Mapping[str, Any]) -> list[str]:
    """A passage is answered once but may split into several cards next time."""
    if not review["canReconcile"]:
        raise ValueError("Cannot remember an unfinished review")
    return [
        row
        for card in review["cards"]
        if card["decision"] == "Defer"
        for row in card["rows"]
    ]


def memory_path(document: Mapping[str, Any], saved: Mapping[str, Any]) -> Path:
    # Build IDs and document revisions change during ordinary updates.
    identity = [
        document["projectId"],
        document["id"],
        saved["resolveProjectId"],
        saved["timelineId"],
    ]
    key = hashlib.sha256(json.dumps(identity).encode()).hexdigest()
    return Path.home() / ".local/state/vera/inbound-review" / f"{key}.json"


def last_review(path: Path) -> dict[str, list[str]]:
    try:
        rows = json.loads(path.read_bytes())
    except FileNotFoundError:
        rows = []
    return {"deferred": rows}


def remember_review(path: Path, review: Mapping[str, Any]) -> None:
    rows = deferred_rows(review)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    path.write_text(json.dumps(rows) + "\n")
