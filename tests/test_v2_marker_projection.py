"""Media-free negative controls for the v2 authored marker projection boundary."""

from __future__ import annotations

import copy
from typing import Any

import pytest
from vera_timeline_agent.presenter_warning_validation import _stable_compiler_id
from vera_timeline_agent.v2_package import (
    V2PackageError,
    _delivery_view,
    _validate_delivery_view,
)

Json = dict[str, Any]


def _marker_inputs() -> tuple[Json, Json, Json]:
    document: Json = {"id": "doc", "activeDraft": {"supportingItems": []}}
    manifest: Json = {
        "document": {"documentId": "doc"},
        "timeline": {"frameRate": {"numerator": 24, "denominator": 1}},
        "events": [],
        "tracks": [],
        "sources": [],
        "composition": {},
        "supportingItemResults": [],
    }
    for index in range(2):
        origin = f"note-{index}"
        content = f"\r\n\u2003\r\n Title {index} \r\nDetail"
        record_range = {"startFrame": index, "endFrame": index + 1}
        document["activeDraft"]["supportingItems"].append(
            {
                "id": origin,
                "version": 2,
                "role": "editor_note",
                "placement": {"kind": "point"},
                "content": content,
            }
        )
        manifest["events"].append(
            {
                "eventId": _stable_compiler_id(f"script-marker:doc:{origin}:2"),
                "kind": "script_marker",
                "recordRange": record_range,
                "provenance": {"documentId": "doc"},
                "marker": {"supportingItemId": origin, "text": content},
            }
        )
        manifest["supportingItemResults"].append(
            {
                "itemId": origin,
                "version": 2,
                "role": "editor_note",
                "disposition": "placed",
                "recordRange": record_range,
                "reason": None,
            }
        )
    report = {"itemResults": copy.deepcopy(manifest["supportingItemResults"])}
    return document, manifest, report


@pytest.mark.parametrize(
    "damage",
    [
        "missing-item",
        "duplicate-item",
        "wrong-role",
        "placement",
        "content",
        "event-version",
        "manifest-version",
        "report-version",
        "disposition",
        "range",
    ],
)
def test_projection_requires_exact_authored_evidence(damage: str) -> None:
    document, manifest, report = _marker_inputs()
    items = document["activeDraft"]["supportingItems"]
    item = items[0]
    event = manifest["events"][0]
    if damage == "missing-item":
        items.pop(0)
    elif damage == "duplicate-item":
        items.append(copy.deepcopy(item))
    elif damage == "wrong-role":
        item["role"] = "citation"
    elif damage == "placement":
        item["placement"]["kind"] = "unplaced"
    elif damage == "content":
        item["content"] = "Different frozen note"
    elif damage == "event-version":
        event["eventId"] = _stable_compiler_id("script-marker:doc:note-0:1")
    elif damage == "manifest-version":
        manifest["supportingItemResults"][0]["version"] = 1
    elif damage == "report-version":
        report["itemResults"][0]["version"] = 1
    elif damage == "disposition":
        report["itemResults"][0]["disposition"] = "unplaced"
    elif damage == "range":
        manifest["supportingItemResults"][0]["recordRange"] = {
            "startFrame": 10,
            "endFrame": 11,
        }
    with pytest.raises(V2PackageError, match="differs from its frozen placed note"):
        _delivery_view(manifest, {}, {}, {}, document=document, report=report)


def test_projection_rejects_blank_new_title() -> None:
    document, manifest, report = _marker_inputs()
    blank = "\r\n\t\u2003\n"
    document["activeDraft"]["supportingItems"][0]["content"] = blank
    manifest["events"][0]["marker"]["text"] = blank
    with pytest.raises(V2PackageError, match="no nonblank title line"):
        _delivery_view(manifest, {}, {}, {}, document=document, report=report)


@pytest.mark.parametrize("damage", ["mixed-first", "mixed-second", "note", "origin"])
def test_verification_rejects_nonexact_whole_view(damage: str) -> None:
    document, manifest, report = _marker_inputs()
    current = _delivery_view(manifest, {}, {}, {}, document=document, report=report)
    assert [marker["name"] for marker in current["markers"]] == ["Title 0", "Title 1"]
    legacy = copy.deepcopy(current)
    for marker in legacy["markers"]:
        marker["name"] = marker["note"]
    for exact in (current, legacy):
        _validate_delivery_view(
            manifest,
            {},
            exact,
            {},
            {},
            document=document,
            report=report,
            allow_legacy_marker_names=True,
        )
    # Generation must never admit a historical view.
    with pytest.raises(V2PackageError, match="exact v2 manifest projection"):
        _validate_delivery_view(
            manifest,
            {},
            legacy,
            {},
            {},
            document=document,
            report=report,
        )
    bad = copy.deepcopy(current if damage.startswith("mixed") else legacy)
    marker = bad["markers"][1 if damage == "mixed-second" else 0]
    if damage.startswith("mixed"):
        marker["name"] = marker["note"]
    elif damage == "note":
        marker["note"] = "Truncated"
    elif damage == "origin":
        marker["provenance"]["marker"]["supportingItemId"] = "note-1"
    with pytest.raises(V2PackageError, match="exact v2 manifest projection"):
        _validate_delivery_view(
            manifest,
            {},
            bad,
            {},
            {},
            document=document,
            report=report,
            allow_legacy_marker_names=True,
        )
