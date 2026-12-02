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


MARKER = "report-citation-text/v1"


def _inputs() -> tuple[Json, Json, Json, Json]:
    document: Json = {
        "activeDraft": {
            "supportingItems": [
                {
                    "id": "c1",
                    "version": 3,
                    "role": "citation",
                    "content": "Research evidence",
                    "placement": {"kind": "point", "anchor": {}},
                },
                {
                    "id": "c2",
                    "version": 2,
                    "role": "citation",
                    "content": "Detached evidence",
                    "placement": {"kind": "unplaced", "reason": "Removed"},
                },
                {
                    "id": "n1",
                    "version": 1,
                    "role": "editor_note",
                    "content": "Note",
                    "placement": {"kind": "unplaced", "reason": "Detached"},
                },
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
    dependencies: Json = {
        "compiler": {"version": "compiler/v2", "reportCitationText": MARKER}
    }
    return document, dependencies, manifest, {"itemResults": report_rows}


def test_exact_citation_rows_pass() -> None:
    document, dependencies, manifest, report = _inputs()
    _validate_citation_rows(document, dependencies, manifest, report)


def test_report_frozen_before_citation_text_still_verifies() -> None:
    document, dependencies, manifest, report = _inputs()
    del dependencies["compiler"]["reportCitationText"]
    for row in report["itemResults"]:
        del row["content"]
    _validate_citation_rows(document, dependencies, manifest, report)
    document["activeDraft"]["supportingItems"][0]["content"] = "Edited later"
    _validate_citation_rows(document, dependencies, manifest, report)


def test_text_without_the_frozen_marker_is_rejected() -> None:
    document, dependencies, manifest, report = _inputs()
    del dependencies["compiler"]["reportCitationText"]
    with pytest.raises(V2PackageError, match="citation"):
        _validate_citation_rows(document, dependencies, manifest, report)


def test_current_build_cannot_drop_every_row_text_with_a_wrong_id_and_version() -> None:
    document, dependencies, manifest, report = _inputs()
    for row in report["itemResults"]:
        del row["content"]
    for rows in (report["itemResults"], manifest["supportingItemResults"]):
        rows[0].update(itemId="forged", version=9)
    with pytest.raises(V2PackageError, match="citation"):
        _validate_citation_rows(document, dependencies, manifest, report)


def test_current_build_requires_text_on_every_citation_row() -> None:
    document, dependencies, manifest, report = _inputs()
    del report["itemResults"][1]["content"]
    with pytest.raises(V2PackageError, match="citation"):
        _validate_citation_rows(document, dependencies, manifest, report)


def test_unknown_marker_value_is_rejected() -> None:
    document, dependencies, manifest, report = _inputs()
    dependencies["compiler"]["reportCitationText"] = "report-citation-text/v9"
    with pytest.raises(V2PackageError, match="citation"):
        _validate_citation_rows(document, dependencies, manifest, report)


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
        "reason-in-both",
        "reason-dropped-in-both",
        "disposition-in-both",
        "range-in-both",
        "extra-manifest-row",
        "conflicting-version-other-role",
        "conflicting-version-same-role",
        "conflicting-version-manifest-only",
        "conflicting-version-report-only",
        "conflicting-version-manifest-first",
    ],
)
def test_mismatched_citation_evidence_is_rejected(damage: str) -> None:
    document, dependencies, manifest, report = _inputs()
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
    elif damage in {
        "reason-in-both",
        "reason-dropped-in-both",
        "disposition-in-both",
        "range-in-both",
    }:
        # The same wrong outcome in both artifacts still differs from the placement.
        for results in (rows, manifest["supportingItemResults"]):
            if damage == "reason-in-both":
                results[1]["reason"] = "A different reason"
            elif damage == "reason-dropped-in-both":
                results[0]["reason"] = "Invented reason"
            elif damage == "disposition-in-both":
                results[0]["disposition"] = "placed"
                results[0]["recordRange"] = {"startFrame": 0, "endFrame": 1}
            else:
                results[0]["recordRange"] = {"startFrame": 0, "endFrame": 1}
    elif damage == "extra-manifest-row":
        manifest["supportingItemResults"].append(
            {**manifest["supportingItemResults"][0], "itemId": "ghost"}
        )
    elif damage in {
        "conflicting-version-other-role",
        "conflicting-version-same-role",
        "conflicting-version-manifest-only",
        "conflicting-version-report-only",
        "conflicting-version-manifest-first",
    }:
        role = "citation" if damage.endswith("same-role") else "reference"
        twin = {**rows[0], "version": 9, "role": role}
        del twin["content"]
        bare = {k: v for k, v in twin.items() if k != "content"}
        if damage not in {
            "conflicting-version-manifest-only",
            "conflicting-version-manifest-first",
        }:
            if role == "citation":
                twin["content"] = "Research evidence"
            rows.append(twin)
        if damage == "conflicting-version-manifest-first":
            manifest["supportingItemResults"].insert(0, bare)
        elif damage != "conflicting-version-report-only":
            manifest["supportingItemResults"].append(bare)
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
        _validate_citation_rows(document, dependencies, manifest, report)
