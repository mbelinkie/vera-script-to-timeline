"""Public v2 package controls for readable citation rows in the build report."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from issue177_package_fixture import (
    CITATION_TEXT_MARKER,
    _refresh_document_closure,
    _write_json,
    make_package_case,
    set_citations,
)
from vera_timeline_agent.narration.models import canonical_json_bytes
from vera_timeline_agent.v2_package import (
    BUILD_DIRECTORY,
    VERIFICATION_FILENAME,
    V2PackageError,
    verify_v2_package,
)
from vera_timeline_agent.workflow_v2_cli import attest_package_v2

Json = dict[str, Any]
_Mutation = Callable[[Json, Json, Json, Json], None]


def _case(tmp_path: Path, *, current: bool) -> Any:
    case = make_package_case(tmp_path, scenario="editor-note-marker")
    set_citations(case, current=current)
    return case


def _read(case: Any) -> tuple[Json, Json, Json, Json]:
    return (
        json.loads(case.document_path.read_text()),
        json.loads(case.dependencies_path.read_text()),
        json.loads(case.manifest_path.read_text()),
        json.loads(case.report_path.read_text()),
    )


def _write(
    case: Any, document: Json, dependencies: Json, manifest: Json, report: Json
) -> None:
    _refresh_document_closure(document, dependencies, manifest, report)
    for path, value in (
        (case.document_path, document),
        (case.dependencies_path, dependencies),
        (case.manifest_path, manifest),
        (case.report_path, report),
    ):
        _write_json(path, value)


def _citation_rows(report: Json) -> list[Json]:
    return [row for row in report["itemResults"] if row["role"] == "citation"]


def test_current_build_packages_verifies_and_attests_exact_citation_text(
    tmp_path: Path,
) -> None:
    case = _case(tmp_path, current=True)
    built = case.build()
    verified = verify_v2_package(case.project_root)
    package = case.project_root / BUILD_DIRECTORY / built.build_id
    report = json.loads((package / "build-report.json").read_text())
    manifest = json.loads((package / "timeline-manifest.json").read_text())

    assert verified.build_id == built.build_id
    assert [row["content"] for row in _citation_rows(report)] == [
        "Research evidence",
        "Detached evidence — café",
    ]
    assert not any("content" in row for row in manifest["supportingItemResults"])
    assert report["compiler"]["reportCitationText"] == CITATION_TEXT_MARKER
    # No citation becomes a timeline event or marker.
    assert verified.marker_count == 1
    assert attest_package_v2(case.project_root, tmp_path / "attestation.json")


def test_historical_build_without_citation_text_still_packages_and_attests(
    tmp_path: Path,
) -> None:
    case = _case(tmp_path, current=False)
    built = case.build()
    package = case.project_root / BUILD_DIRECTORY / built.build_id
    report = json.loads((package / "build-report.json").read_text())

    assert verify_v2_package(case.project_root).build_id == built.build_id
    assert len(_citation_rows(report)) == 2
    assert not any("content" in row for row in _citation_rows(report))
    assert "reportCitationText" not in report["compiler"]
    assert attest_package_v2(case.project_root, tmp_path / "attestation.json")


def _forge_text(_d: Json, _p: Json, _m: Json, report: Json) -> None:
    _citation_rows(report)[0]["content"] = "Forged evidence"


def _wrong_revision_in_both(_d: Json, _p: Json, manifest: Json, report: Json) -> None:
    for rows in (manifest["supportingItemResults"], report["itemResults"]):
        next(row for row in rows if row["role"] == "citation")["version"] = 4


def _frozen_revision_edited(document: Json, *_rest: Json) -> None:
    # The report still carries the earlier revision's text and number.
    next(
        item
        for item in document["activeDraft"]["supportingItems"]
        if item["role"] == "citation"
    ).update(version=4, content="Edited after the report was built")


def _same_wrong_reason_in_both(
    _d: Json, _p: Json, manifest: Json, report: Json
) -> None:
    for rows in (manifest["supportingItemResults"], report["itemResults"]):
        row = [row for row in rows if row["role"] == "citation"][1]
        row["reason"] = "A reason the author never gave"


def _text_dropped_with_wrong_identity(
    _d: Json, _p: Json, manifest: Json, report: Json
) -> None:
    for row in _citation_rows(report):
        del row["content"]
    for rows in (manifest["supportingItemResults"], report["itemResults"]):
        first = next(row for row in rows if row["role"] == "citation")
        first.update(itemId="00000000-0000-4000-8000-0000000000ff", version=9)


def _missing_citation_row(_d: Json, _p: Json, manifest: Json, report: Json) -> None:
    for rows in (manifest["supportingItemResults"], report["itemResults"]):
        rows.pop()


def _text_in_the_manifest(_d: Json, _p: Json, manifest: Json, _r: Json) -> None:
    next(row for row in manifest["supportingItemResults"] if row["role"] == "citation")[
        "content"
    ] = "Research evidence"


def _stripped_marker_keeps_text(
    _d: Json, dependencies: Json, manifest: Json, report: Json
) -> None:
    for record in (dependencies, manifest, report):
        del record["compiler"]["reportCitationText"]


@pytest.mark.parametrize(
    "mutation",
    [
        _forge_text,
        _wrong_revision_in_both,
        _frozen_revision_edited,
        _same_wrong_reason_in_both,
        _text_dropped_with_wrong_identity,
        _missing_citation_row,
        _text_in_the_manifest,
        _stripped_marker_keeps_text,
    ],
)
def test_package_refuses_mismatched_citation_evidence_and_revisions(
    tmp_path: Path, mutation: _Mutation
) -> None:
    case = _case(tmp_path, current=True)
    document, dependencies, manifest, report = _read(case)
    mutation(document, dependencies, manifest, report)
    _write(case, document, dependencies, manifest, report)

    # The closed manifest schema refuses citation text before the semantic checks do.
    with pytest.raises(V2PackageError, match=r"citation|supportingItemResults"):
        case.build()
    assert not (case.project_root / BUILD_DIRECTORY).exists()


def test_verification_refuses_package_citation_text_changed_after_the_build(
    tmp_path: Path,
) -> None:
    case = _case(tmp_path, current=True)
    built = case.build()
    package = case.project_root / BUILD_DIRECTORY / built.build_id
    report_path = package / "build-report.json"
    report = json.loads(report_path.read_text())
    _citation_rows(report)[0]["content"] = "Forged after packaging"
    report_path.write_bytes(canonical_json_bytes(report))
    receipt_path = package / VERIFICATION_FILENAME
    receipt = json.loads(receipt_path.read_text())
    key = (Path(BUILD_DIRECTORY) / built.build_id / "build-report.json").as_posix()
    receipt["fileHashes"][key] = (
        "sha256:" + hashlib.sha256(report_path.read_bytes()).hexdigest()
    )
    receipt_path.write_bytes(canonical_json_bytes(receipt))

    with pytest.raises(V2PackageError, match="citation"):
        verify_v2_package(case.project_root)
