"""Controls for readable citation rows in a v2 build report."""

from __future__ import annotations

import copy
from typing import Any

import pytest
from vera_timeline_agent.v2_package import (
    V2PackageError,
    _validate_citation_rows,
)

Json = dict[str, Any]


def _inputs() -> tuple[Json, Json, Json]:
    document: Json = {
        "activeDraft": {
            "supportingItems": [
                {
                    "id": "c1",
                    "version": 3,
                    "role": "citation",
                    "content": "Research evidence",
                },
                {
                    "id": "c2",
                    "version": 2,
                    "role": "citation",
                    "content": "Detached evidence",
                },
                {"id": "n1", "version": 1, "role": "editor_note", "content": "Note"},
            ]
        }
    }
    rows: list[Json] = [
        {
            "itemId": "c1",
            "version": 3,
            "role": "citation",
            "disposition": "omitted",
            "recordRange": None,
            "reason": None,
        },
        {
            "itemId": "c2",
            "version": 2,
            "role": "citation",
            "disposition": "unplaced",
            "recordRange": None,
            "reason": "Removed",
        },
    ]
    manifest: Json = {"supportingItemResults": copy.deepcopy(rows)}
    report_rows = copy.deepcopy(rows)
    report_rows[0]["content"] = "Research evidence"
    report_rows[1]["content"] = "Detached evidence"
    return document, manifest, {"itemResults": report_rows}


def test_exact_citation_rows_pass() -> None:
    document, manifest, report = _inputs()
    _validate_citation_rows(document, manifest, report)


def test_older_report_without_citation_text_still_verifies() -> None:
    document, manifest, report = _inputs()
    for row in report["itemResults"]:
        del row["content"]
    _validate_citation_rows(document, manifest, report)
    document["activeDraft"]["supportingItems"][0]["content"] = "Edited later"
    _validate_citation_rows(document, manifest, report)


@pytest.mark.parametrize(
    "damage",
    [
        "text",
        "version",
        "unknown-id",
        "missing-row",
        "duplicate-row",
        "stash-or-note-id",
        "manifest-text",
        "disposition",
        "text-on-note",
    ],
)
def test_mismatched_citation_evidence_is_rejected(damage: str) -> None:
    document, manifest, report = _inputs()
    rows = report["itemResults"]
    if damage == "text":
        rows[0]["content"] = "Forged evidence"
    elif damage == "version":
        rows[0]["version"] = 4
        manifest["supportingItemResults"][0]["version"] = 4
    elif damage == "unknown-id":
        rows[0]["itemId"] = "other"
    elif damage == "missing-row":
        rows.pop()
    elif damage == "duplicate-row":
        rows.append(copy.deepcopy(rows[0]))
    elif damage == "stash-or-note-id":
        rows[0]["itemId"] = "n1"
    elif damage == "manifest-text":
        manifest["supportingItemResults"][0]["content"] = "Research evidence"
    elif damage == "disposition":
        rows[1]["disposition"] = "omitted"
    elif damage == "text-on-note":
        rows.append(
            {
                "itemId": "n1",
                "version": 1,
                "role": "editor_note",
                "disposition": "omitted",
                "recordRange": None,
                "reason": None,
                "content": "Note",
            }
        )
        manifest["supportingItemResults"].append(
            {k: v for k, v in rows[-1].items() if k != "content"}
        )
    with pytest.raises(V2PackageError, match="citation"):
        _validate_citation_rows(document, manifest, report)
