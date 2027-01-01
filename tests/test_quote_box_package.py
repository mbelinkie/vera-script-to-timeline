"""Offline Node-to-Python package coverage for authored quote boxes."""

from __future__ import annotations

import copy
import hashlib
import json
from pathlib import Path
from typing import Any
from uuid import uuid4

import opentimelineio as otio  # type: ignore[import-untyped]
import pytest
from issue177_package_fixture import (
    _refresh_document_closure,
    _stable_id,
    make_package_case,
    set_quote_background_intentional,
)
from PIL import Image
from vera_timeline_agent import quote_box_inputs
from vera_timeline_agent.build_compiler_bridge import BlockedBuildReport, invoke_bridge
from vera_timeline_agent.build_jobs import BuildJobError
from vera_timeline_agent.narration.models import canonical_json_bytes
from vera_timeline_agent.native_image_motion import native_still_stem
from vera_timeline_agent.placeholder_slate import (
    render_placeholder_slate,
    transparent_graphic_carrier,
)
from vera_timeline_agent.quote_template_registry import (
    QuoteInstallIdentity,
    QuoteProbeEvidence,
    QuoteTemplateRegistry,
    ev24_profile,
    profile_digest,
    validate_profile,
)
from vera_timeline_agent.still_credit import freeze_still_credit_inputs, render_credit
from vera_timeline_agent.table_native import (
    TABLE_TEMPLATE_REVISION,
    highlight_word_warnings,
)
from vera_timeline_agent.v2_package import (
    BUILD_DIRECTORY,
    DELIVERY_VIEW_FILENAME,
    OTIO_FILENAME,
    V2PackageError,
    _validate_manifest_semantics,
    _validate_report_semantics,
    verify_v2_package,
)
from vera_timeline_agent.workflow_package import sha256
from vera_timeline_agent.workflow_v2 import load_verified_package_v2
from vera_timeline_agent.workflow_v2_cli import attest_package_v2

QUOTE_BOX_SHA256 = (
    "sha256:b089282e6ccab68426eb5f0b39168cb11c051e6798cbe08230b41bf640ff3754"
)


@pytest.mark.parametrize("research", [False, True])
def test_quote_slate_report_counts_exact_disposition(research: bool) -> None:
    event: dict[str, Any] = {
        "eventId": "slate",
        "kind": "placeholder",
        "trackId": "picture",
        "recordRange": {"startFrame": 0, "endFrame": 48},
        "provenance": {"sourceId": None},
        "pictureTreatment": {
            "kind": "slate",
            "purpose": "unresolved" if research else "intentional",
        },
    }
    manifest = {"events": [event], "preparationBindings": []}
    result: dict[str, Any] = {
        "eventId": "slate",
        "kind": "placeholder",
        "trackId": "picture",
        "recordRange": event["recordRange"],
        "sourceId": None,
        "disposition": "placeholder" if research else "placed",
    }
    report: dict[str, Any] = {
        "eventResults": [result],
        "diagnostics": [],
        "recoveryActions": [],
        "mediaPreparation": {"status": "not_required", "requirements": []},
        "summary": {
            "eventCount": 1,
            "placedCount": int(not research),
            "placeholderCount": int(research),
            "blockedCount": 0,
            "diagnosticCount": 0,
            "manualCompletionCount": 0,
            "recoveryActionCount": 0,
        },
    }
    validated = {"slate"} if research else set()
    _validate_report_semantics(manifest, report, {}, set(), validated)
    if research:
        with pytest.raises(V2PackageError, match="lacks a validated Research quote"):
            _validate_report_semantics(manifest, report, {}, set(), set())
    result["disposition"] = "placed" if research else "placeholder"
    with pytest.raises(V2PackageError, match="does not exactly cover event"):
        _validate_report_semantics(manifest, report, {}, set(), validated)
    result["disposition"] = "placeholder" if research else "placed"
    report["summary"]["placeholderCount"] = int(not research)
    with pytest.raises(V2PackageError, match="summary does not describe"):
        _validate_report_semantics(manifest, report, {}, set(), validated)


@pytest.fixture
def quote_case(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Any:
    """Use the pinned template revision without requiring Resolve on CI."""
    monkeypatch.setattr(
        quote_box_inputs,
        "verify_installed_quote_box_setting",
        lambda path=None: tmp_path / "EV24 Quote Box.setting",
    )
    return make_package_case(tmp_path / "fixture", scenario="quote-background")


def _compile_case(case: Any) -> dict[str, Any]:
    previous_manifest = json.loads(case.manifest_path.read_text())
    compiled = invoke_bridge("compile", case.document_path, case.dependencies_path)
    result = compiled.result
    assert result["report"]["status"] == "ready"
    previous_sources = {
        event["eventId"]: event["provenance"].get("sourceId")
        for event in previous_manifest["events"]
    }
    for event in result["manifest"]["events"]:
        old_source_id = previous_sources.get(event["eventId"])
        new_source_id = event["provenance"].get("sourceId")
        if not old_source_id or not new_source_id or old_source_id == new_source_id:
            continue
        for prefix in ("source:", "original:"):
            old_key = f"{prefix}{old_source_id}"
            if old_key in case.media_paths:
                case.media_paths[f"{prefix}{new_source_id}"] = case.media_paths.pop(
                    old_key
                )
    case.manifest_path.write_bytes(result["manifestJson"].encode("utf-8"))
    case.report_path.write_bytes(result["reportJson"].encode("utf-8"))
    return result


def _compile_intentional_quote_case(
    case: Any, *, research: bool = False
) -> dict[str, Any]:
    set_quote_background_intentional(case, research=research)
    text = "Find a picture for this Research quote." if research else "Need to Find"
    compiled = _compile_case(case)
    manifest = compiled["manifest"]
    (slate,) = [event for event in manifest["events"] if event["kind"] == "placeholder"]
    assert slate["pictureTreatment"] == {
        "kind": "slate",
        "purpose": "unresolved" if research else "intentional",
        "text": text,
    }
    path = case.document_path.parent / "need-to-find.png"
    path.write_bytes(
        render_placeholder_slate(
            text,
            manifest["timeline"]["width"],
            manifest["timeline"]["height"],
        )
    )
    case.media_paths[f"event:{slate['eventId']}"] = path
    return compiled


@pytest.mark.slow
@pytest.mark.parametrize(
    "research", [False, True], ids=["onscreen-placeholder", "research-need-to-find"]
)
def test_intentional_quote_background_packages_and_verifies(
    quote_case: Any, research: bool
) -> None:
    compiled = _compile_intentional_quote_case(quote_case, research=research)
    message = (
        "Quote box background still needs a picture."
        if research
        else "Quote box background is an intentional Need to Find placeholder."
    )
    manifest, report = compiled["manifest"], compiled["report"]
    quotes = [event for event in manifest["events"] if event["kind"] == "quote_box"]
    assert len(quotes) == 3
    assert len(report["diagnostics"]) == 3
    assert all(
        row["code"] == "VISUAL_UNDEFINED"
        and row["severity"] == "warning"
        and row["message"] == message
        and row["recoveryActionKinds"] == ["repair_document"]
        for row in report["diagnostics"]
    )
    assert report["recoveryActions"] == [
        {
            "kind": "repair_document",
            "documentId": manifest["document"]["documentId"],
            "entity": {
                "kind": "document",
                "id": manifest["document"]["documentId"],
                "path": "document",
            },
            "instruction": "Repair the authored source and compile again.",
        }
    ]
    assert report["manualCompletionItems"] == []
    (slate,) = [event for event in manifest["events"] if event["kind"] == "placeholder"]
    (slate_result,) = [
        row for row in report["eventResults"] if row["eventId"] == slate["eventId"]
    ]
    assert slate_result["disposition"] == ("placeholder" if research else "placed")
    assert report["summary"]["placeholderCount"] == int(research)
    assert report["summary"]["placedCount"] == len(manifest["events"]) - int(research)
    built = quote_case.build()
    assert verify_v2_package(built.project_root).event_count == len(manifest["events"])
    retained = (
        built.project_root / BUILD_DIRECTORY / built.build_id / "build-report.json"
    )
    assert json.loads(retained.read_bytes()) == report


@pytest.mark.slow
def test_package_refuses_quote_warning_for_unowned_overlay(quote_case: Any) -> None:
    compiled = _compile_intentional_quote_case(quote_case)
    report = copy.deepcopy(compiled["report"])
    warning = report["diagnostics"][0]
    overlay_id = str(uuid4())
    warning["entity"]["id"] = overlay_id
    warning["id"] = _stable_id(
        f"VISUAL_UNDEFINED:overlay_event:{overlay_id}:"
        f"quoteBox/backgroundPayloadId:{warning['message']}"
    )
    report["diagnostics"].sort(
        key=lambda row: (row["code"], row["entity"]["id"], row["id"])
    )
    quote_case.report_path.write_bytes(canonical_json_bytes(report))
    with pytest.raises(V2PackageError, match="non-canonical quote background warning"):
        quote_case.build()


def test_adjacent_quote_rows_package_one_continuous_still(quote_case: Any) -> None:
    case = quote_case
    document, deps, manifest, report = [
        json.loads(path.read_text())
        for path in (
            case.document_path,
            case.dependencies_path,
            case.manifest_path,
            case.report_path,
        )
    ]
    rows = document["activeDraft"]["blocks"]
    first = rows[0]
    first_slot = first["primaryVisualSequence"]["slots"][0]
    asset_hash = deps["occurrenceResolutions"][0]["sourceSnapshot"]["contentHash"]
    picture = {
        "researchProjectId": str(uuid4()),
        "ownerKind": "web_capture",
        "ownerId": str(uuid4()),
        "revisionId": str(uuid4()),
        "original": {
            "versionId": "kept-v1",
            "sha256": asset_hash.removeprefix("sha256:"),
            "byteCount": 10,
            "mimeType": "image/png",
            "width": 1920,
            "height": 1080,
        },
    }
    first_slot["payload"]["researchQuotePicture"] = picture
    first["overlayEvents"] = first["overlayEvents"][:1]
    first_box = first["overlayEvents"][0]
    first_box["quoteBox"].update(
        researchProjectId=picture["researchProjectId"],
        researchSourceId=str(uuid4()),
        researchQuoteUseId=str(uuid4()),
        researchQuoteVersion=1,
    )
    last = first["tokens"][-1]
    first_box["timing"].pop("durationMs")
    first_box["timing"]["end"] = {
        "kind": "audible_word_end",
        "anchor": {
            **first_box["timing"]["start"]["anchor"],
            "tokenId": last["id"],
            "quotedWord": last["value"],
            "affinity": "after",
        },
    }

    second = copy.deepcopy(first)
    second.update(id=str(uuid4()), orderKey="b")
    rows.append(second)
    timing = copy.deepcopy(deps["narrationTimingMaps"][0])
    timing["blockId"] = second["id"]
    ids = {token["id"]: str(uuid4()) for token in second["tokens"]}
    for token, observation in zip(second["tokens"], timing["tokens"], strict=True):
        token["id"] = ids[token["id"]]
        observation["tokenId"] = token["id"]
    deps["narrationTimingMaps"].append(timing)
    sequence = second["primaryVisualSequence"]
    sequence["id"] = str(uuid4())
    slot = sequence["slots"][0]
    slot["id"] = str(uuid4())
    payload_id = str(uuid4())
    slot["payload"]["payloadId"] = payload_id
    overlay = second["overlayEvents"][0]
    overlay["id"] = str(uuid4())
    overlay["payload"]["payloadId"] = str(uuid4())
    overlay["quoteBox"].update(
        researchQuoteId=str(uuid4()),
        researchQuoteUseId=str(uuid4()),
        backgroundPayloadId=payload_id,
    )
    for edge in ("start", "end"):
        anchor = overlay["timing"][edge]["anchor"]
        anchor.update(blockId=second["id"], tokenId=ids[anchor["tokenId"]])
    deps["occurrenceResolutions"].append(
        {
            **deps["occurrenceResolutions"][0],
            "payloadId": payload_id,
            "owner": {
                "kind": "primary_slot",
                "sequenceId": sequence["id"],
                "slotId": slot["id"],
            },
        }
    )
    deps["timeline"]["durationFrames"] *= 2
    _refresh_document_closure(document, deps, manifest, report)
    case.document_path.write_text(json.dumps(document))
    case.dependencies_path.write_text(json.dumps(deps))

    compiled = _compile_case(case)["manifest"]
    pictures = [
        event for event in compiled["events"] if event["kind"] == "primary_visual"
    ]
    assert len(pictures) == 1
    assert len(pictures[0]["quoteBackgroundParts"]) == 2
    assert sum(event["kind"] == "quote_box" for event in compiled["events"]) == 2
    assert verify_v2_package(case.build().project_root).event_count == 5


def _mixed_quote_inputs(
    case: Any, tmp_path: Path
) -> tuple[dict[str, Any], dict[str, Any], QuoteTemplateRegistry, Path]:
    document, deps, manifest, report = [
        json.loads(path.read_text())
        for path in (
            case.document_path,
            case.dependencies_path,
            case.manifest_path,
            case.report_path,
        )
    ]
    setting = tmp_path / "separate.setting"
    setting.write_bytes(b"synthetic separate quote template")
    sha = "sha256:" + hashlib.sha256(setting.read_bytes()).hexdigest()
    profile = ev24_profile()
    profile["settingSha256"] = sha
    profile["fields"].pop("speaker")
    profile["fields"].update(speakerName="Name", speakerTitle="Title")
    identity = QuoteInstallIdentity(
        document["projectId"],
        "revision_" + "a" * 24,
        "sha256:" + "b" * 64,
        sha,
        profile_digest(profile),
    )
    registry = QuoteTemplateRegistry(
        tmp_path / "receipts", lambda value: value == identity, lambda _: setting
    )
    registry.install(
        identity,
        profile,
        lambda data, candidate: QuoteProbeEvidence(
            "sha256:" + hashlib.sha256(data).hexdigest(),
            profile_digest(candidate),
            tuple(sorted(validate_profile(candidate))),
            candidate["graph"],
            "synthetic Studio",
            400,
            1080,
        ),
    )
    quotes = document["activeDraft"]["blocks"][0]["overlayEvents"]
    quotes[1]["quoteBox"].update(
        templateRevision=sha, templateProjectRevisionId=identity.project_revision_id
    )
    # A second use shares the exact frozen proof, never a second lane.
    quotes[2]["quoteBox"].update(
        templateRevision=sha, templateProjectRevisionId=identity.project_revision_id
    )
    before = copy.deepcopy(deps["tracks"])
    assert quote_box_inputs.freeze_quote_box_inputs(document, deps, registry=registry)
    assert deps["tracks"] == before
    assert len(deps["quoteBoxTemplateBindings"]) == 1
    assert (
        deps["quoteBoxTemplateBindings"][0]
        == registry.resolve(identity).frozen_binding()
    )
    _refresh_document_closure(document, deps, manifest, report)
    case.document_path.write_text(json.dumps(document))
    case.dependencies_path.write_text(json.dumps(deps))
    return document, deps, registry, setting


@pytest.mark.slow
@pytest.mark.parametrize("mixed", [False, True])
def test_quote_boxes_compile_package_roundtrip_and_attest(
    quote_case: Any, tmp_path: Path, mixed: bool
) -> None:
    case = quote_case
    if mixed:
        _mixed_quote_inputs(case, tmp_path)
    compiled = _compile_case(case)
    manifest = compiled["manifest"]
    assert (
        manifest["document"]["contentHash"]
        == json.loads(case.document_path.read_text())["liveContentHash"]
    )
    assert case.dependencies_path.read_text()

    quote_events = [
        event for event in manifest["events"] if event["kind"] == "quote_box"
    ]
    assert len(quote_events) == 3
    assert [event["recordRange"] for event in quote_events] == [
        {"startFrame": 0, "endFrame": 24},
        {"startFrame": 24, "endFrame": 48},
        {"startFrame": 48, "endFrame": 72},
    ]
    quote_track = next(
        track for track in manifest["tracks"] if track["id"] == "quote-graphics"
    )
    base_event = next(
        event for event in manifest["events"] if event["kind"] == "primary_visual"
    )
    assert quote_track["index"] == 4
    assert quote_track["index"] > next(
        track["index"]
        for track in manifest["tracks"]
        if track["id"] == base_event["trackId"]
    )
    assert all(event["trackId"] == "quote-graphics" for event in quote_events)
    assert all(
        event["sourceRange"] is None
        and event["sourceTimeMapping"] is None
        and event["preparationBindingHash"] is None
        and event["pictureTreatment"] is None
        and event["audio"] is None
        for event in quote_events
    )
    authored = json.loads(case.document_path.read_text())["activeDraft"]["blocks"][0][
        "overlayEvents"
    ]
    assert [event["quoteBox"] for event in quote_events] == [
        event["quoteBox"] for event in authored
    ]
    assert quote_events[0]["quoteBox"]["templateRevision"] == QUOTE_BOX_SHA256
    if mixed:
        assert all(
            "templateProjectRevisionId" in event["quoteBox"]
            for event in quote_events[1:]
        )
    else:
        assert all(
            event["quoteBox"]["templateRevision"] == QUOTE_BOX_SHA256
            for event in quote_events
        )

    built = case.build()
    verified = verify_v2_package(built.project_root)
    assert verified.event_count == len(manifest["events"])
    build_root = built.project_root / BUILD_DIRECTORY / built.build_id
    view = json.loads((build_root / DELIVERY_VIEW_FILENAME).read_text())
    quote_view = [event for event in view["events"] if event["kind"] == "quote_box"]
    assert [event["recordRange"] for event in quote_view] == [
        {"startFrame": 0, "durationFrames": 24},
        {"startFrame": 24, "durationFrames": 24},
        {"startFrame": 48, "durationFrames": 24},
    ]

    source_by_id = {source["id"]: source for source in view["sources"]}
    for event in quote_view:
        source = source_by_id[event["sourceId"]]
        carrier = build_root.parent.parent / source["path"]
        assert source["id"] == event["id"]
        assert source["kind"] == "still"
        assert source["path"] == f"Media/Resolved/{native_still_stem(event['id'])}.png"
        assert carrier.read_bytes() == transparent_graphic_carrier(
            manifest["timeline"]["width"], manifest["timeline"]["height"]
        )

    timeline = otio.adapters.read_from_file(str(build_root / OTIO_FILENAME))
    quote_otio_track = next(
        track
        for track in timeline.tracks
        if track.metadata["vera"]["track_id"] == "quote-graphics"
    )
    assert quote_otio_track.metadata["vera"]["track_index"] == 4
    quote_clips = [
        child for child in quote_otio_track if isinstance(child, otio.schema.Clip)
    ]
    assert [clip.metadata["vera"]["event_kind"] for clip in quote_clips] == [
        "quote_box",
        "quote_box",
        "quote_box",
    ]
    assert [clip.metadata["vera"]["record_range"] for clip in quote_clips] == [
        {"startFrame": 0, "durationFrames": 24},
        {"startFrame": 24, "durationFrames": 24},
        {"startFrame": 48, "durationFrames": 24},
    ]
    assert all(clip.source_range.start_time.to_frames() == 0 for clip in quote_clips)
    assert all(clip.source_range.duration.to_frames() == 24 for clip in quote_clips)

    attestation = attest_package_v2(
        built.project_root, case.project_root.parent / "quote-box-attestation.json"
    )
    attested = json.loads(attestation.read_text())
    assert attested["status"] == "ready_to_import"
    assert attested["verification"] == {
        "eventCount": verified.event_count,
        "markerCount": verified.marker_count,
        "mediaCount": verified.media_count,
    }


@pytest.mark.slow
def test_unverified_quote_pin_blocks_without_fallback(
    quote_case: Any, tmp_path: Path
) -> None:
    case = quote_case
    document, deps, registry, setting = _mixed_quote_inputs(case, tmp_path)
    setting.write_bytes(b"changed installed bytes")
    assert quote_box_inputs.freeze_quote_box_inputs(document, deps, registry=registry)
    assert deps["quoteBoxTemplateBindings"] == []
    assert deps["quoteBoxTemplateRevision"] == QUOTE_BOX_SHA256
    case.dependencies_path.write_text(json.dumps(deps))
    with pytest.raises(BlockedBuildReport) as blocked:
        invoke_bridge("compile", case.document_path, case.dependencies_path)
    result = blocked.value.response.result
    assert result["report"]["status"] == "blocked"
    assert (
        sum(
            d["code"] == "QUOTE_BOX_TEMPLATE_MISSING"
            for d in result["report"]["diagnostics"]
        )
        == 2
    )
    assert (
        sum(event["kind"] == "quote_box" for event in result["manifest"]["events"]) == 3
    )


@pytest.mark.slow
def test_package_refuses_ready_report_without_exact_quote_binding(
    quote_case: Any, tmp_path: Path
) -> None:
    case = quote_case
    document, deps, _, _ = _mixed_quote_inputs(case, tmp_path)
    _compile_case(case)
    manifest = json.loads(case.manifest_path.read_text())
    report = json.loads(case.report_path.read_text())
    deps["quoteBoxTemplateBindings"] = []
    _refresh_document_closure(document, deps, manifest, report)
    case.dependencies_path.write_text(json.dumps(deps))
    case.report_path.write_text(json.dumps(report))
    with pytest.raises(
        V2PackageError, match="no exact frozen project template binding"
    ):
        case.build()


@pytest.mark.slow
def test_lower_third_packages_a_source_free_editable_v4_title(quote_case: Any) -> None:
    case = quote_case
    document, deps, manifest, report = [
        json.loads(path.read_text())
        for path in (
            case.document_path,
            case.dependencies_path,
            case.manifest_path,
            case.report_path,
        )
    ]
    row = document["activeDraft"]["blocks"][0]
    row["overlayEvents"] = row["overlayEvents"][:1]
    event = row["overlayEvents"][0]
    del event["quoteBox"]
    event["timing"]["durationMs"] = 3000
    revision = "sha256:7abb4e07a3c6472fd93e6b752a8623855f2fa03a8591fff10e6e33746e7ff2df"
    event["lowerThird"] = {
        "templateRevision": revision,
        "values": {
            "country": "switzerland",
            "year": 2024,
            "topLineOverride": None,
            "bottomLineOverride": "Nemo",
            "badgeOverrideAssetId": None,
        },
    }
    deps["lowerThirdTemplateRevision"] = revision
    del deps["quoteBoxTemplateRevision"]
    _refresh_document_closure(document, deps, manifest, report)
    case.document_path.write_text(json.dumps(document))
    case.dependencies_path.write_text(json.dumps(deps))
    _compile_case(case)

    built = case.build()
    verified = verify_v2_package(built.project_root)
    build_root = built.project_root / BUILD_DIRECTORY / built.build_id
    view = json.loads((build_root / DELIVERY_VIEW_FILENAME).read_text())
    [title] = [item for item in view["events"] if item["kind"] == "lower_third"]
    assert title["recordRange"] == {"startFrame": 0, "durationFrames": 72}
    assert title["v2Event"]["lowerThird"] == event["lowerThird"]
    assert title["trackId"] == "quote-graphics"
    assert title["sourceId"] == title["id"]
    assert verified.event_count == len(view["events"])


@pytest.mark.slow
def test_table_packages_exact_source_free_title_and_refuses_tampering(
    quote_case: Any,
    tmp_path: Path,
) -> None:
    case = quote_case
    document, deps, manifest, report = [
        json.loads(path.read_text())
        for path in (
            case.document_path,
            case.dependencies_path,
            case.manifest_path,
            case.report_path,
        )
    ]
    row = document["activeDraft"]["blocks"][0]
    row["overlayEvents"] = row["overlayEvents"][:1]
    overlay = row["overlayEvents"][0]
    del overlay["quoteBox"]
    overlay["timing"]["durationMs"] = 3000
    overlay["table"] = {
        "templateRevision": TABLE_TEMPLATE_REVISION,
        "values": {
            "title": 'Café "Scores"',
            "tableData": [
                ["Country", "Votes", "Notes"],
                ["España", "", ""],
                ["日本", "12", 'a"b'],
            ],
            "layout": "single",
            "highlightRows": [1, 2],
            "tableTextSize": 56.5,
            "shrinkToFit": True,
            "columnWidths": [2, 1.5, 3],
            "highlightWord": copy.deepcopy(overlay["timing"]["start"]["anchor"]),
        },
    }
    deps["tableTemplateRevision"] = TABLE_TEMPLATE_REVISION
    del deps["quoteBoxTemplateRevision"]
    _refresh_document_closure(document, deps, manifest, report)
    case.document_path.write_text(json.dumps(document))
    case.dependencies_path.write_text(json.dumps(deps))
    compiled = _compile_case(case)
    manifest, report = compiled["manifest"], compiled["report"]
    [table] = [item for item in manifest["events"] if item["kind"] == "table"]
    event_id = table["eventId"]
    assert table["recordRange"] == {"startFrame": 0, "endFrame": 72}
    assert table["table"] == overlay["table"]
    assert table["provenance"]["sourceId"] is None
    [warning] = [
        item
        for item in report["diagnostics"]
        if item["code"] == "TABLE_HIGHLIGHT_WORD_UNAPPLIED"
    ]
    assert warning["severity"] == "warning"
    assert warning["entity"]["id"] == overlay["id"]
    assert "not applied yet" in warning["message"]
    assert highlight_word_warnings(report) == (warning["message"],)

    built = case.build()
    verified = verify_v2_package(built.project_root)
    build_root = built.project_root / BUILD_DIRECTORY / built.build_id
    view = json.loads((build_root / DELIVERY_VIEW_FILENAME).read_text())
    [title] = [item for item in view["events"] if item["kind"] == "table"]
    assert title["recordRange"] == {"startFrame": 0, "durationFrames": 72}
    assert title["sourceRange"] == {"startFrame": 0, "durationFrames": 72}
    assert title["v2Event"] == table
    assert title["trackId"] == "quote-graphics"
    assert title["sourceId"] == title["id"] == event_id
    assert verified.event_count == len(view["events"])
    [carrier] = [source for source in view["sources"] if source["id"] == event_id]
    assert carrier["kind"] == "still"
    assert carrier["path"] == f"Media/Resolved/{native_still_stem(event_id)}.png"
    raw = (built.project_root / carrier["path"]).read_bytes()
    assert raw == transparent_graphic_carrier(
        manifest["timeline"]["width"], manifest["timeline"]["height"]
    )
    assert carrier["contentHash"] == "sha256:" + hashlib.sha256(raw).hexdigest()
    transport = otio.adapters.read_from_file(str(build_root / OTIO_FILENAME))
    video_tracks = [track for track in transport.tracks if track.kind == "Video"]
    # The fixture also configures an ordinary overlay at V6. Transport must
    # preserve that lane and the empty intervening lanes, not truncate to V4.
    assert [track.metadata["vera"]["track_index"] for track in video_tracks] == list(
        range(1, 7)
    )
    graphics = video_tracks[3]
    assert graphics.metadata["vera"]["track_id"] == "quote-graphics"
    [clip] = [child for child in graphics if isinstance(child, otio.schema.Clip)]
    assert clip.metadata["vera"]["event_id"] == event_id
    assert clip.metadata["vera"]["event_kind"] == "table"
    assert clip.metadata["vera"]["record_range"] == title["recordRange"]
    assert clip.source_range.start_time.to_frames() == 0
    assert clip.source_range.duration.to_frames() == 72
    # Offline attestation must accept the signed carrier without any installed
    # setting; native preflight separately rechecks the installed pin.
    attestation = attest_package_v2(
        built.project_root, tmp_path / "table-attestation.json"
    )
    loaded = load_verified_package_v2(attestation, sha256(attestation))
    assert loaded.view == view

    # Exercise the independent semantic checks even with reclosed inputs.
    for pin in (None, "sha256:" + "0" * 64):
        wrong_deps = {**deps, "tableTemplateRevision": pin}
        with pytest.raises(V2PackageError, match="no exact frozen EV24 revision"):
            _validate_manifest_semantics(document, wrong_deps, manifest)
    for key, value in (
        ("title", "Forged"),
        (
            "tableData",
            [["Country", "Votes", "Notes"], ["España", "9", ""], ["日本", "12", 'a"b']],
        ),
        ("columnWidths", [3, 2, 1]),
        ("highlightRows", [2]),
    ):
        forged = copy.deepcopy(manifest)
        event = next(item for item in forged["events"] if item["eventId"] == event_id)
        event["table"]["values"][key] = value
        with pytest.raises(V2PackageError, match="differs from its authored overlay"):
            _validate_manifest_semantics(document, deps, forged)
    for patch, message in (
        ({"recordRange": {"startFrame": 0, "endFrame": 47}}, "at least 48 frames"),
        (
            {"trackId": deps["roles"]["primaryRootTrackId"]},
            "outside a configured overlay track",
        ),
        ({"sourceRange": {"startFrame": 0, "endFrame": 72}}, "generated V4 graphic"),
    ):
        forged = copy.deepcopy(manifest)
        next(item for item in forged["events"] if item["eventId"] == event_id).update(
            patch
        )
        with pytest.raises(V2PackageError, match=message):
            _validate_manifest_semantics(document, deps, forged)
    missing = copy.deepcopy(manifest)
    missing["events"] = [
        item for item in missing["events"] if item["eventId"] != event_id
    ]
    with pytest.raises(V2PackageError, match="authored Table is absent"):
        _validate_manifest_semantics(document, deps, missing)
    duplicate = copy.deepcopy(manifest)
    duplicate["events"].append({**table, "eventId": str(uuid4())})
    with pytest.raises(V2PackageError, match="differs from its authored overlay"):
        _validate_manifest_semantics(document, deps, duplicate)
    forged_report = copy.deepcopy(report)
    forged_report["diagnostics"].remove(warning)
    forged_report["summary"]["diagnosticCount"] -= 1
    with pytest.raises(V2PackageError, match="exactly one unapplied warning"):
        _validate_report_semantics(manifest, forged_report, deps, set(), set())
    forged_report = copy.deepcopy(report)
    next(item for item in forged_report["eventResults"] if item["eventId"] == event_id)[
        "kind"
    ] = "lower_third"
    with pytest.raises(V2PackageError, match="does not exactly cover event"):
        _validate_report_semantics(manifest, forged_report, deps, set(), set())
    # The carrier bytes in the actual package are also checked at verification.
    (built.project_root / carrier["path"]).write_bytes(b"forged")
    with pytest.raises(V2PackageError, match=r"hash|bytes|carrier"):
        verify_v2_package(built.project_root)


def test_still_credit_compiles_packages_and_verifies_real_graphic(
    tmp_path: Path,
) -> None:
    case = make_package_case(tmp_path / "fixture", scenario="still-credit")
    document, deps, manifest, report = [
        json.loads(path.read_text())
        for path in (
            case.document_path,
            case.dependencies_path,
            case.manifest_path,
            case.report_path,
        )
    ]
    row = document["activeDraft"]["blocks"][0]
    payload = row["primaryVisualSequence"]["slots"][0]["payload"]
    asset_hash = deps["occurrenceResolutions"][0]["sourceSnapshot"][
        "contentHash"
    ].removeprefix("sha256:")
    pin: dict[str, Any] = {
        "researchProjectId": str(uuid4()),
        "itemId": str(uuid4()),
        "itemVersion": 1,
        "sourceId": str(uuid4()),
        "title": "Fixture still",
        "credit": "Example Credit",
        "provenance": {
            "kind": "still_crop",
            "sourceUrl": "https://example.com/a.jpg",
            "resolvedUrl": "https://example.com/a.jpg",
            "pageUrl": "https://example.com/",
            "altText": "Fixture",
            "parentItemId": str(uuid4()),
            "crop": {"x": 0, "y": 0, "width": 1, "height": 1},
            "inputSha256": asset_hash,
        },
        "original": {
            "versionId": "kept-v1",
            "sha256": asset_hash,
            "byteCount": 46,
            "mimeType": "image/jpeg",
            "width": 1920,
            "height": 1080,
        },
    }
    payload["researchStill"] = pin
    before = copy.deepcopy(deps)
    assert not freeze_still_credit_inputs(document, deps)
    assert deps == before
    payload["showResearchStillCredit"] = True
    for unusable_credit in ("写真", "\x85"):
        pin["credit"] = unusable_credit
        with pytest.raises(BuildJobError, match="Still credit cannot be displayed"):
            freeze_still_credit_inputs(document, deps)
        assert deps == before
    pin["credit"] = "Example Credit"
    assert freeze_still_credit_inputs(document, deps)
    once = copy.deepcopy(deps)
    assert freeze_still_credit_inputs(document, deps)
    assert deps == once
    _refresh_document_closure(document, deps, manifest, report)
    case.document_path.write_text(json.dumps(document))
    case.dependencies_path.write_text(json.dumps(deps))
    compiled = _compile_case(case)["manifest"]
    credits = [event for event in compiled["events"] if event["kind"] == "still_credit"]
    assert len(credits) == 1
    assert credits[0]["recordRange"] == {"startFrame": 24, "endFrame": 96}
    assert credits[0]["stillCredit"]["text"] == pin["credit"]
    built = case.build()
    assert verify_v2_package(built.project_root).event_count == len(compiled["events"])
    build_root = built.project_root / BUILD_DIRECTORY / built.build_id
    view = json.loads((build_root / DELIVERY_VIEW_FILENAME).read_text())
    event = next(event for event in view["events"] if event["kind"] == "still_credit")
    source = next(
        source for source in view["sources"] if source["id"] == event["sourceId"]
    )
    carrier = built.project_root / source["path"]
    assert carrier.read_bytes() == render_credit(
        pin["credit"], compiled["timeline"]["width"], compiled["timeline"]["height"]
    )
    with Image.open(carrier) as graphic:
        assert graphic.mode == "RGBA"
        assert graphic.getchannel("A").getextrema() == (0, 255)
    assert attest_package_v2(built.project_root, tmp_path / "attestation.json").exists()


@pytest.mark.slow
@pytest.mark.parametrize("moved", [False, True], ids=["removed", "later-slot"])
def test_quote_without_covering_research_background(
    quote_case: Any, moved: bool
) -> None:
    case = quote_case
    set_quote_background_intentional(case, research=True)
    document, dependencies, manifest, report = [
        json.loads(path.read_text())
        for path in (
            case.document_path,
            case.dependencies_path,
            case.manifest_path,
            case.report_path,
        )
    ]
    block = document["activeDraft"]["blocks"][0]
    overlays = block["overlayEvents"]
    slots = block["primaryVisualSequence"]["slots"]
    if moved:
        later = copy.deepcopy(slots[0])
        later.update(
            id=str(uuid4()),
            relation={"kind": "sequential"},
            boundaryBefore={
                "kind": "spoken_word",
                "anchor": overlays[1]["timing"]["start"]["anchor"],
            },
        )
        slots.append(later)
    slots[0]["payload"].update(
        payloadId=str(uuid4()),
        pictureKind="intentional_placeholder",
        source={"kind": "intentional_placeholder", "text": "Opening"},
    )
    del overlays[1:]
    _refresh_document_closure(document, dependencies, manifest, report)
    case.document_path.write_bytes(canonical_json_bytes(document))
    case.dependencies_path.write_bytes(canonical_json_bytes(dependencies))
    result = _compile_case(case)
    assert result["report"]["diagnostics"] == []
    assert result["report"]["summary"]["placeholderCount"] == int(moved)
    timeline = result["manifest"]["timeline"]
    for event in result["manifest"]["events"]:
        if event["kind"] == "placeholder":
            path = case.document_path.parent / (event["eventId"] + ".png")
            path.write_bytes(
                render_placeholder_slate(
                    event["pictureTreatment"]["text"],
                    timeline["width"],
                    timeline["height"],
                )
            )
            case.media_paths["event:" + event["eventId"]] = path
    built = case.build()
    assert verify_v2_package(built.project_root).event_count == len(
        result["manifest"]["events"]
    )
