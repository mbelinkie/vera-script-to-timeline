"""Last completed inbound review for a script and managed timeline (T17).

It keeps the rows answered Defer, and the Resolve corrections queued by Keep.
"""

import hashlib
import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from .review_corrections import corrections_for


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


def last_review(path: Path) -> dict[str, Any]:
    try:
        saved = json.loads(path.read_bytes())
    except FileNotFoundError:
        saved = []
    if isinstance(saved, list):
        # Before corrections were queued, the file held only the deferred rows.
        saved = {"deferred": saved}
    return {"deferred": [], "corrections": [], "presenter": {}, **saved}


def remember_review(
    path: Path,
    review: Mapping[str, Any],
    case: Mapping[str, Any],
    history: Mapping[str, Any] | None = None,
) -> None:
    saved = {
        "deferred": deferred_rows(review),
        "corrections": corrections_for(case, history or {}, review["cards"]),
        # Who is in a piece of media doesn't change from one review to the next.
        "presenter": (history or {}).get("presenter", {}),
    }
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    path.write_text(json.dumps(saved) + "\n")
