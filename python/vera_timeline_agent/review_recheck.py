"""Notice that Resolve changed again while an inbound review was open (#137, I07).

A read-back lists only differences from the same build, so two reads of an
untouched timeline agree. Answers belong to the first read: if a later one
differs, the review must be refreshed before anything is written.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

Json = dict[str, Any]
CHANGED_AGAIN = (
    "Resolve changed again while this review was open. Refresh before reconciling."
)
NOT_CHECKED: Json = {"status": "not checked"}


def _items(report: Mapping[str, Any]) -> dict[str, tuple[Any, Mapping[str, Any]]]:
    return {
        item["resolveItemId"]: (row["rowId"], item)
        for row in report["rows"]
        for item in row["items"]
    }


def changed_again(opened: Mapping[str, Any], latest: Mapping[str, Any]) -> Json:
    """Compare the read under review with a later read of the same timeline.

    ``rows`` names what changed, with None for clips outside every row.
    ``cannotTell`` lists what neither read could see, so could hide a change.
    """
    if any(opened.get(k) != latest.get(k) for k in ("buildId", "timelineId")):
        raise ValueError("the later read is of another build or timeline")
    before, after = _items(opened), _items(latest)
    rows = {
        (after.get(uid) or before[uid])[0]
        for uid in before.keys() | after.keys()
        if before.get(uid) != after.get(uid)
    }
    blind = sorted(
        uid
        for uid, (_, item) in after.items()
        if item.get("cannotRead") and before.get(uid) == after[uid]
    )

    def transitions(report: Mapping[str, Any]) -> list[Any]:
        return sorted(report["transitions"], key=lambda t: str(t["resolveItemId"]))

    moved = False
    if "transitions" in opened and "transitions" in latest:
        moved = transitions(opened) != transitions(latest)
    else:
        blind.append("transitions")
    result: Json = {"status": "unchanged"}
    if rows or moved:
        result = {
            "status": "changed",
            "rows": sorted(rows, key=str),
            "message": CHANGED_AGAIN,
        }
    return {**result, "cannotTell": blind} if blind else result
