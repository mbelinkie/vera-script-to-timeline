from __future__ import annotations

import copy
import hashlib
import json
import os
import shutil
import wave
from dataclasses import dataclass, replace
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import opentimelineio as otio  # type: ignore[import-untyped]
import pytest
from issue174_media_fixture import generate_synthetic_media
from issue177_package_fixture import (
    PackageCase,
    _append_report_event,
    _refresh_document_closure,
    _stable_id,
    make_package_case,
    set_editor_note,
)
from vera_timeline_agent import native_image_motion, v2_package, workflow_v2
from vera_timeline_agent.build_compiler_bridge import invoke_bridge
from vera_timeline_agent.build_timeline_once import (
    CompileResult,
    PreparedInputs,
    StageTimings,
    package_compiled,
)
from vera_timeline_agent.media_preparation import (
    MediaTools,
    _prepare_audio,
    inspect_media,
    preparation_geometry,
)
from vera_timeline_agent.music_input import music_event_id, resolve_music_bindings
from vera_timeline_agent.narration.models import canonical_json_bytes, identity_hash
from vera_timeline_agent.package_cache import PackageCache
from vera_timeline_agent.transition_delivery_v2 import (
    QUALIFIED_EDGE_WIPE,
    TransitionRefusal,
    validate_signed_transitions,
)
from vera_timeline_agent.v2_package import (
    BUILD_DIRECTORY,
    OTIO_FILENAME,
    VERIFICATION_FILENAME,
    V2PackageError,
    V2PackageVerification,
    _compiler_hash,
    _delivery_view,
    _InputArtifact,
    _Preparation,
    _render_slate,
    _source_audio_range,
    _validate_manifest_semantics,
    build_v2_package,
    verify_v2_package,
)
from vera_timeline_agent.workflow_package import sha256
from vera_timeline_agent.workflow_v2 import run_workflow_delivery_v2
from vera_timeline_agent.workflow_v2_cli import (
    _verify_release,
    attest_package_v2,
    build_release_v2,
)


def _music_package_case(
    tmp_path: Path,
    *,
    missing: bool = False,
    short: bool = False,
    anchored: bool = False,
    matched: bool = False,
    pin_mode: str | None = None,
    fade_out: tuple[int, int] | None = None,
    scenario: str = "default",
    recompile_ready: bool = False,
) -> tuple[Any, str, str]:
    """A real 48 kHz mono PCM bed under a synthetic program row."""
    case = make_package_case(
        tmp_path, scenario=scenario, recompile_ready=recompile_ready
    )
    document = json.loads(case.document_path.read_text())
    dependencies = json.loads(case.dependencies_path.read_text())
    manifest = json.loads(case.manifest_path.read_text())
    report = json.loads(case.report_path.read_text())
    if scenario == "source-audio-no":
        # The 24 fps visual-only fixture retains an unused historic A5
        # source-audio track. Relocate that empty declaration to A2 so the
        # dedicated signed music A5 reservation cannot silently overlap it.
        for record in (dependencies, manifest):
            for track in record["tracks"]:
                if track["id"] == "source-audio":
                    track["index"] = 2
    row = document["activeDraft"]["blocks"][0]
    row_id = row["id"]
    original_event = manifest["events"][0]
    end_frame = original_event["recordRange"]["endFrame"]
    source = {
        "mediaReferenceId": "00000000-0000-4000-8000-000000000201",
        "artifactId": "00000000-0000-4000-8000-000000000202",
        "artifactVersion": 1,
        "contentHash": "sha256:" + "0" * 64,
    }
    wav_path = tmp_path / "media" / "bed.wav"
    frames = 48000 if short else 48000 * (6 if matched or pin_mode == "row" else 3)
    if not missing:
        with wave.open(str(wav_path), "wb") as writer:
            writer.setnchannels(1)
            writer.setsampwidth(2)
            writer.setframerate(48000)
            writer.writeframes(b"\0\0" * frames)
        source["contentHash"] = (
            "sha256:" + hashlib.sha256(wav_path.read_bytes()).hexdigest()
        )
    span_id = "00000000-0000-4000-8000-000000000203"
    document["rowAudioSpans"] = [
        {
            "id": span_id,
            "startRowId": row_id,
            "endRowId": row_id,
            "source": source,
            "settings": {"gainDb": -12},
        }
    ]
    binding: dict[str, Any] = {
        "spanId": span_id,
        "source": source,
        "displayFilename": wav_path.name,
        "status": "missing" if missing else "ready",
    }
    event_id = music_event_id(document["id"], span_id, str(source["artifactId"]))
    source_id = _stable_id(f"music-source:{span_id}:{source['artifactId']}")
    if not missing:
        binding.update({"sampleRate": 48000, "channels": 1, "durationSamples": frames})
        dependencies["roles"]["musicTrackId"] = "music-a5"
        track = {"id": "music-a5", "kind": "audio", "index": 5, "name": "A5 Music"}
        dependencies["tracks"].append(track)
        manifest["tracks"].append(track)
        manifest["roles"]["musicTrackId"] = "music-a5"
        manifest["sources"].append({"id": source_id, "musicAudio": binding})
        rate = manifest["timeline"]["frameRate"]
        end = min(
            end_frame, frames * rate["numerator"] // (48000 * rate["denominator"])
        )
        fade = min(6, end // 2)
        provenance = dict(original_event["provenance"])
        provenance.update(
            {
                "blockId": row_id,
                "sourceId": source_id,
                "originalSourceHash": source["contentHash"],
                "deliveredSourceHash": source["contentHash"],
                "timingMapHash": None,
            }
        )
        music_event: dict[str, Any] = {
            "eventId": event_id,
            "kind": "music",
            "trackId": "music-a5",
            "trackRole": "music",
            "recordRange": {"startFrame": 0, "endFrame": end},
            "provenance": provenance,
            "sourceRange": {"startFrame": 0, "endFrame": end},
            "sourceTimeMapping": None,
            "preparationBindingHash": None,
            "audio": None,
            "music": {
                "spanId": span_id,
                "startRowId": row_id,
                "endRowId": row_id,
                "audioHash": source["contentHash"],
                "gainDb": -12,
                "fadeInFrames": fade,
                "fadeOutFrames": fade,
                "requestedEndFrame": end_frame,
            },
        }
        if anchored:
            span = document["rowAudioSpans"][0]
            source_out = frames * rate["numerator"] // (48000 * rate["denominator"])
            span["timing"] = {
                "sourceOutFrame": source_out,
                "timelineIn": {"kind": "frame", "frame": 30},
                "timelineOut": {"kind": "row_edge", "blockId": row_id, "edge": "end"},
            }
            music_event["recordRange"] = {"startFrame": 30, "endFrame": end_frame}
            music_event["sourceRange"] = {
                "startFrame": source_out - (end_frame - 30),
                "endFrame": source_out,
            }
        if matched:
            document["activeDraft"]["blocks"][0]["visualOnlyTiming"][
                "matchAudioDuration"
            ] = {"cueId": span_id}
            document["rowAudioSpans"][0]["timing"] = {
                "sourceInFrame": 12,
                "sourceOutFrame": 12 + end_frame,
                "timelineIn": {"kind": "frame", "frame": 5},
            }
            music_event["sourceRange"] = {"startFrame": 12, "endFrame": 12 + end_frame}
        if pin_mode == "row":
            document["rowAudioSpans"][0]["timing"] = {
                "sourceInFrame": 0,
                "timelineIn": {"kind": "row_edge", "blockId": row_id, "edge": "start"},
                "timelineOut": {"kind": "row_edge", "blockId": row_id, "edge": "end"},
            }
        elif pin_mode == "word":
            token = row["tokens"][1]  # beta, with onset 1s and evidenced end 2s
            anchor = {
                "blockId": row_id,
                "tokenId": token["id"],
                "quotedWord": token["value"],
                "anchorVersion": row["version"],
            }
            document["rowAudioSpans"][0]["timing"] = {
                "sourceInFrame": 10,
                "timelineIn": {
                    "kind": "word",
                    "anchor": {**anchor, "affinity": "before"},
                },
                "timelineOut": {
                    "kind": "word",
                    "anchor": {**anchor, "affinity": "after"},
                },
            }
            music_event["recordRange"] = {"startFrame": 24, "endFrame": 48}
            music_event["sourceRange"] = {"startFrame": 10, "endFrame": 34}
            music_event["music"]["requestedEndFrame"] = 48
        if fade_out is not None:
            milliseconds, fade_frames = fade_out
            document["rowAudioSpans"][0]["settings"]["fadeOutMs"] = milliseconds
            music_event["music"]["fadeOutFrames"] = fade_frames
        _append_report_event(manifest, report, music_event)
        report["summary"]["sourceCount"] += 1
        case.media_paths[f"source:{source_id}"] = wav_path
        case.media_paths[f"original:{source_id}"] = wav_path
    dependencies["musicBindings"] = [binding]
    _refresh_document_closure(document, dependencies, manifest, report)
    for path, value in (
        (case.document_path, document),
        (case.dependencies_path, dependencies),
        (case.manifest_path, manifest),
        (case.report_path, report),
    ):
        path.write_bytes(canonical_json_bytes(value))
    return case, event_id, source_id


def _overlapping_music_case(
    tmp_path: Path, mutation: str | None = None
) -> tuple[Any, list[str]]:
    """The same bed placed twice at once: the second needs an added track (#1194)."""
    case, first_id, source_id = _music_package_case(
        tmp_path, scenario="root-child-overlay-return", pin_mode="word"
    )
    paths = (
        case.document_path,
        case.dependencies_path,
        case.manifest_path,
        case.report_path,
    )
    values = [json.loads(path.read_text()) for path in paths]
    document, dependencies, manifest, report = values
    span = copy.deepcopy(document["rowAudioSpans"][0])
    span["id"] = "00000000-0000-4000-8000-000000000204"
    document["rowAudioSpans"].append(span)
    artifact = span["source"]["artifactId"]
    binding = {**dependencies["musicBindings"][0], "spanId": span["id"]}
    dependencies["musicBindings"].append(binding)
    second_source = _stable_id(f"music-source:{span['id']}:{artifact}")
    manifest["sources"].append({"id": second_source, "musicAudio": binding})
    track = {"id": "sound-a6", "kind": "audio", "index": 6, "name": "A6 Sound"}
    manifest["tracks"].append(track)
    event = copy.deepcopy(
        next(item for item in manifest["events"] if item["eventId"] == first_id)
    )
    event["eventId"] = music_event_id(document["id"], span["id"], artifact)
    event["trackId"] = track["id"]
    event["music"]["spanId"] = span["id"]
    event["provenance"]["sourceId"] = second_source
    if mutation == "same-track":
        event["trackId"] = "music-a5"
        manifest["tracks"].pop()
    elif mutation == "higher-track":
        track.update({"id": "sound-a7", "index": 7, "name": "A7 Sound"})
        event["trackId"] = track["id"]
    elif mutation == "unused-track":
        manifest["tracks"].append(
            {"id": "sound-a7", "kind": "audio", "index": 7, "name": "A7 Sound"}
        )
    _append_report_event(manifest, report, event)
    report["summary"]["sourceCount"] += 1
    for kind in ("source", "original"):
        case.media_paths[f"{kind}:{second_source}"] = case.media_paths[
            f"{kind}:{source_id}"
        ]
    _refresh_document_closure(document, dependencies, manifest, report)
    for path, value in zip(paths, values, strict=True):
        path.write_bytes(canonical_json_bytes(value))
    return case, [first_id, event["eventId"]]


def test_overlapping_sounds_are_packaged_on_separate_tracks(tmp_path: Path) -> None:
    case, event_ids = _overlapping_music_case(tmp_path)
    built = case.build()
    verify_v2_package(built.project_root)
    root = built.project_root / BUILD_DIRECTORY / built.build_id
    view = json.loads((root / "delivery-view.json").read_text())
    tracks = {event["id"]: event["trackId"] for event in view["events"]}
    assert [tracks[event_id] for event_id in event_ids] == ["music-a5", "sound-a6"]


@pytest.mark.parametrize("mutation", ["same-track", "higher-track", "unused-track"])
def test_package_recomputes_the_track_of_an_overlapping_sound(
    tmp_path: Path, mutation: str
) -> None:
    case, _ = _overlapping_music_case(tmp_path, mutation)
    with pytest.raises(V2PackageError, match=r"tracks differ|free track"):
        case.build()


@pytest.mark.parametrize(
    ("role", "mutation"),
    [
        ("music", None),
        ("ambience", None),
        ("effects", None),
        ("dialogue", None),
        ("music", "gain"),
        ("ambience", "attenuation"),
        ("effects", "fade"),
        ("dialogue", "geometry"),
        ("dialogue", "false_acknowledgment"),
    ],
)
def test_signed_s17_cue_checks_gain_fades_and_calculated_start(
    tmp_path: Path, role: str, mutation: str | None
) -> None:
    case, event_id, _ = _music_package_case(
        tmp_path, scenario="root-child-overlay-return", pin_mode="word"
    )
    document = json.loads(case.document_path.read_text())
    dependencies = json.loads(case.dependencies_path.read_text())
    manifest = json.loads(case.manifest_path.read_text())
    report = json.loads(case.report_path.read_text())
    span = document["rowAudioSpans"][0]
    span["settings"] = {"gainDb": -9, "level": "low", "fadeInMs": 125, "fadeOutMs": 0}
    if role == "dialogue":
        span["settings"]["narrationOverlapAcknowledged"] = (
            mutation != "false_acknowledgment"
        )
    del span["timing"]["sourceInFrame"]
    span["timing"]["sourceOutFrame"] = 12
    dependencies["rowAudioLowAttenuationDb"] = -7
    event = next(event for event in manifest["events"] if event["eventId"] == event_id)
    if role != "music":
        lane = {"ambience": 6, "effects": 7, "dialogue": 8}[role]
        track_id = f"{role}-a{lane}"
        span["role"] = role
        for payload in (dependencies, manifest):
            del payload["roles"]["musicTrackId"]
            payload["roles"][f"{role}TrackId"] = track_id
            payload["tracks"][-1] = {
                "id": track_id,
                "kind": "audio",
                "index": lane,
                "name": f"A{lane}",
            }
        event.update({"kind": "row_audio", "trackId": track_id, "trackRole": role})
    event["recordRange"] = {"startFrame": 36, "endFrame": 48}
    event["sourceRange"] = {"startFrame": 0, "endFrame": 12}
    event["music"].update(
        {"gainDb": -16, "fadeInFrames": 3, "fadeOutFrames": 0, "requestedEndFrame": 48}
    )
    if mutation == "gain":
        event["music"]["gainDb"] = -9
    elif mutation == "attenuation":
        dependencies["rowAudioLowAttenuationDb"] = -8
    elif mutation == "fade":
        event["music"]["fadeInFrames"] = 2
    elif mutation == "geometry":
        event["recordRange"] = {"startFrame": 24, "endFrame": 36}
    result = next(row for row in report["eventResults"] if row["eventId"] == event_id)
    result.update({key: event[key] for key in ("kind", "trackId", "recordRange")})
    _refresh_document_closure(document, dependencies, manifest, report)
    for path, value in (
        (case.document_path, document),
        (case.dependencies_path, dependencies),
        (case.manifest_path, manifest),
        (case.report_path, report),
    ):
        path.write_bytes(canonical_json_bytes(value))
    if mutation is None:
        built = case.build()
        verify_v2_package(built.project_root)
    else:
        with pytest.raises(
            V2PackageError,
            match={
                "gain": "gain or fades",
                "attenuation": "gain or fades",
                "fade": "gain or fades",
                "geometry": "three signed timing pins",
                "false_acknowledgment": "writer acknowledgement",
            }[mutation],
        ):
            case.build()


def _speech_overlap_warning(span_id: str) -> dict[str, Any]:
    code, message = "SPEECH_OVER_NARRATION", "Speech bed.wav plays over narration."
    path = f"rowAudioSpans/{span_id}"
    return {
        "id": _stable_id(f"{code}:block:{span_id}:{path}:{message}"),
        "severity": "warning",
        "code": code,
        "message": message,
        "entity": {"id": span_id, "kind": "block", "path": path},
        "evidence": {"kind": "details", "message": message},
        "recoveryActionKinds": ["none"],
    }


@pytest.mark.parametrize(
    ("role", "settings", "fades", "mutation", "error"),
    [
        ("music", {}, (12, 11), None, None),
        ("music", {"fadeInMs": 0}, (0, 12), None, None),
        ("music", {"fadeInFrames": 6}, (6, 12), None, None),
        ("music", {"fadeOutMs": 1000}, (0, 23), None, None),
        ("ambience", {}, (10, 10), None, None),
        ("effects", {}, (0, 0), None, None),
        ("dialogue", {}, (0, 0), None, None),
        ("dialogue", {"narrationOverlapAcknowledged": True}, (0, 0), None, None),
        ("music", {}, (6, 6), None, "gain or fades"),
        ("effects", {}, (1, 1), None, "gain or fades"),
        ("ambience", {}, (12, 12), None, "gain or fades"),
        ("music", {"fadeInMs": 0}, (12, 12), None, "gain or fades"),
        ("dialogue", {}, (0, 0), "no_warning", "exactly one warning"),
        ("dialogue", {}, (0, 0), "two_warnings", "exactly one warning"),
        ("effects", {}, (0, 0), "warning", "does not name speech placed over"),
        ("dialogue", {}, (0, 0), "no_treatment", "writer acknowledgement"),
        (
            "dialogue",
            {"narrationOverlapAcknowledged": False},
            (0, 0),
            None,
            "writer acknowledgement",
        ),
    ],
)
def test_signed_treatment_checks_default_fades_and_speech_warning(
    tmp_path: Path,
    role: str,
    settings: dict[str, Any],
    fades: tuple[int, int],
    mutation: str | None,
    error: str | None,
) -> None:
    case, event_id, _ = _music_package_case(
        tmp_path, scenario="root-child-overlay-return", pin_mode="word"
    )
    document = json.loads(case.document_path.read_text())
    dependencies = json.loads(case.dependencies_path.read_text())
    manifest = json.loads(case.manifest_path.read_text())
    report = json.loads(case.report_path.read_text())
    span = document["rowAudioSpans"][0]
    span["settings"] = {"gainDb": -9, **settings}
    if mutation != "no_treatment":
        dependencies["rowAudioTreatment"] = {
            "defaultFadeMs": {
                "music": 1000,
                "ambience": 400,
                "effects": 0,
                "dialogue": 0,
            },
            "speechOverNarration": "warn",
        }
    event = next(event for event in manifest["events"] if event["eventId"] == event_id)
    if role != "music":
        lane = {"ambience": 6, "effects": 7, "dialogue": 8}[role]
        track_id = f"{role}-a{lane}"
        span["role"] = role
        for payload in (dependencies, manifest):
            del payload["roles"]["musicTrackId"]
            payload["roles"][f"{role}TrackId"] = track_id
            payload["tracks"][-1] = {
                "id": track_id,
                "kind": "audio",
                "index": lane,
                "name": f"A{lane}",
            }
        event.update({"kind": "row_audio", "trackId": track_id, "trackRole": role})
    event["music"].update(
        {"gainDb": -9, "fadeInFrames": fades[0], "fadeOutFrames": fades[1]}
    )
    warnings = {"no_warning": 0, "no_treatment": 0, "two_warnings": 2, "warning": 1}
    count = warnings.get(mutation or "", int(role == "dialogue"))
    report["diagnostics"] = [_speech_overlap_warning(span["id"])] * count
    if count:
        report["recoveryActions"] = [
            {"kind": "none", "instruction": "No repair action is required."}
        ]
    report["summary"]["diagnosticCount"] = count
    report["summary"]["recoveryActionCount"] = len(report["recoveryActions"])
    result = next(row for row in report["eventResults"] if row["eventId"] == event_id)
    result.update({key: event[key] for key in ("kind", "trackId", "recordRange")})
    _refresh_document_closure(document, dependencies, manifest, report)
    for path, value in (
        (case.document_path, document),
        (case.dependencies_path, dependencies),
        (case.manifest_path, manifest),
        (case.report_path, report),
    ):
        path.write_bytes(canonical_json_bytes(value))
    if error is None:
        built = case.build()
        verify_v2_package(built.project_root)
    else:
        with pytest.raises(V2PackageError, match=error):
            case.build()


@pytest.mark.parametrize("variant", ["valid", "altered", "missing", "without_opt_in"])
def test_signed_ducking_curve_and_resolve_refusal(tmp_path: Path, variant: str) -> None:
    case, event_id, _ = _music_package_case(
        tmp_path, scenario="root-child-overlay-return", pin_mode="word"
    )
    paths = (
        case.document_path,
        case.dependencies_path,
        case.manifest_path,
        case.report_path,
    )
    document, dependencies, manifest, report = [
        json.loads(path.read_text()) for path in paths
    ]
    if variant != "without_opt_in":
        dependencies["rowAudioDucking"] = "speech-v1"
    event = next(event for event in manifest["events"] if event["eventId"] == event_id)
    points = [
        {"frameOffset": 0, "gainMilliDb": -18_000},
        {"frameOffset": 24, "gainMilliDb": -18_000},
    ]
    if variant != "missing":
        event["music"]["levelPoints"] = points
    if variant == "altered":
        points[1]["gainMilliDb"] += 1
    _refresh_document_closure(document, dependencies, manifest, report)
    for path, value in zip(
        paths, (document, dependencies, manifest, report), strict=True
    ):
        path.write_bytes(canonical_json_bytes(value))

    if variant != "valid":
        with pytest.raises(
            V2PackageError, match="level points differ from frozen ducking"
        ):
            case.build()
        return

    built = case.build()
    verify_v2_package(built.project_root)
    receipt = (
        built.project_root / BUILD_DIRECTORY / built.build_id / VERIFICATION_FILENAME
    )
    assert json.loads(receipt.read_bytes())["status"] == "awaiting_resolve_check"
    attestation = tmp_path / "ducking-delivery.json"
    with pytest.raises(
        workflow_v2.WorkflowV2Error,
        match="Resolve delivery does not yet support audio ducking",
    ):
        attest_package_v2(built.project_root, attestation)
    assert not attestation.exists()


def test_compiled_ducking_curve_packages_when_cue_ends_during_return(
    tmp_path: Path,
) -> None:
    case, event_id, _ = _music_package_case(
        tmp_path, scenario="root-child-overlay-return", recompile_ready=True
    )
    document = json.loads(case.document_path.read_bytes())
    dependencies = json.loads(case.dependencies_path.read_bytes())
    # Extend the program past the 96-frame narration so the cue can end mid-ramp.
    document["activeDraft"]["blocks"].append(
        {
            "type": "visual_only",
            "id": _stable_id("ducking-tail-row"),
            "orderKey": "z0",
            "version": 1,
            "payload": {
                "kind": "visual",
                "payloadId": _stable_id("ducking-tail-payload"),
                "pictureKind": "intentional_placeholder",
                "source": {
                    "kind": "intentional_placeholder",
                    "text": "Visual-only tail",
                },
                "audioPolicy": "mute",
                "framingPolicy": "contain",
            },
            "visualOnlyTiming": {"kind": "visual_only", "durationOverrideMs": 1000},
        }
    )
    document["rowAudioSpans"][0]["timing"] = {
        "sourceInFrame": 0,
        "timelineIn": {"kind": "frame", "frame": 48},
        "timelineOut": {"kind": "frame", "frame": 105},
    }
    timeline = dependencies["timeline"]
    timeline["durationFrames"] = 120
    dependencies["rowAudioDucking"] = "speech-v1"
    manifest = json.loads(case.manifest_path.read_bytes())
    report = json.loads(case.report_path.read_bytes())
    _refresh_document_closure(document, dependencies, manifest, report)
    case.document_path.write_bytes(canonical_json_bytes(document))
    case.dependencies_path.write_bytes(canonical_json_bytes(dependencies))

    compiled = invoke_bridge(
        "compile", case.document_path, case.dependencies_path
    ).result
    assert compiled["report"]["status"] == "ready", compiled["report"]["diagnostics"]
    case.manifest_path.write_text(compiled["manifestJson"])
    case.report_path.write_text(compiled["reportJson"])
    events = compiled["manifest"]["events"]
    music = next(event["music"] for event in events if event["eventId"] == event_id)
    assert music["levelPoints"] == [
        {"frameOffset": 0, "gainMilliDb": -18_000},
        {"frameOffset": 48, "gainMilliDb": -18_000},
        {"frameOffset": 57, "gainMilliDb": -13_500},
    ]
    slate = next(event for event in events if event["kind"] == "placeholder")
    slate_path = tmp_path / "tail.png"
    slate_path.write_bytes(
        _render_slate("Visual-only tail", timeline["width"], timeline["height"])
    )
    case.media_paths[f"event:{slate['eventId']}"] = slate_path

    built = case.build()
    verify_v2_package(built.project_root)


@pytest.mark.parametrize("gain", [-12, -24])
@pytest.mark.parametrize(
    "mutation", [None, "track", "geometry", "source", "fade", "gain"]
)
def test_effects_signed_word_point_and_native_refusal(
    tmp_path: Path, mutation: str | None, gain: int
) -> None:
    case, event_id, source_id = _music_package_case(
        tmp_path, scenario="root-child-overlay-return", pin_mode="word"
    )
    document = json.loads(case.document_path.read_text())
    dependencies = json.loads(case.dependencies_path.read_text())
    manifest = json.loads(case.manifest_path.read_text())
    report = json.loads(case.report_path.read_text())
    span = document["rowAudioSpans"][0]
    span["role"] = "effects"
    span["settings"]["gainDb"] = gain
    del span["timing"]["timelineOut"]
    span["timing"]["sourceOutFrame"] = 16
    for item in (dependencies, manifest):
        item["roles"].pop("musicTrackId")
        item["roles"]["effectsTrackId"] = "effects-a7"
        item["tracks"][-1] = {
            "id": "effects-a7",
            "kind": "audio",
            "index": 7,
            "name": "A7 Effects",
        }
    event = next(item for item in manifest["events"] if item["eventId"] == event_id)
    event.update(
        {
            "kind": "row_audio",
            "trackId": "effects-a7",
            "trackRole": "effects",
            "recordRange": {"startFrame": 24, "endFrame": 30},
            "sourceRange": {"startFrame": 10, "endFrame": 16},
        }
    )
    event["music"].update(
        {"gainDb": gain, "fadeInFrames": 1, "fadeOutFrames": 1, "requestedEndFrame": 30}
    )
    row = next(item for item in report["eventResults"] if item["eventId"] == event_id)
    row.update(
        {
            "kind": "row_audio",
            "trackId": "effects-a7",
            "recordRange": event["recordRange"],
        }
    )
    if mutation == "track":
        for item in (dependencies, manifest):
            item["tracks"][-1]["index"] = 6
    elif mutation == "geometry":
        event["sourceRange"] = {"startFrame": 9, "endFrame": 15}
    elif mutation == "source":
        event["provenance"]["deliveredSourceHash"] = "sha256:" + "b" * 64
    elif mutation == "fade":
        event["music"]["fadeInFrames"] = 0
    elif mutation == "gain":
        event["music"]["gainDb"] = gain + 1
    _refresh_document_closure(document, dependencies, manifest, report)
    for path, value in (
        (case.document_path, document),
        (case.dependencies_path, dependencies),
        (case.manifest_path, manifest),
        (case.report_path, report),
    ):
        path.write_bytes(canonical_json_bytes(value))
    if mutation:
        with pytest.raises(
            V2PackageError,
            match={
                "track": "dedicated audio A7",
                "geometry": "three signed timing pins",
                "source": "verified PCM identity",
                "fade": "fade",
                "gain": "gain",
            }[mutation],
        ):
            case.build()
        return
    # Freeze the same generated source through the existing occurrence locator.
    media = {key: str(path) for key, path in case.media_paths.items()}
    media[f"event:{event_id}"] = media.pop(f"source:{source_id}")
    del media[f"original:{source_id}"]
    frozen = resolve_music_bindings(document, dependencies, media)
    assert frozen.dependencies == dependencies
    paths = tmp_path / "media-paths.json"
    paths.write_text(json.dumps(frozen.media_paths))
    preparations = tmp_path / "preparation-paths.json"
    preparations.write_text(
        json.dumps({key: str(path) for key, path in case.preparation_paths.items()})
    )
    inputs = PreparedInputs(
        case.document_path, case.dependencies_path, None, None, preparations, paths
    )
    compiled = CompileResult(
        inputs, tmp_path, case.manifest_path, case.report_path, {}, frozen
    )
    package, _, _ = package_compiled(compiled, timings=StageTimings())
    verified = verify_v2_package(package.root)
    root = package.root / BUILD_DIRECTORY / verified.build_id
    view = json.loads((root / "delivery-view.json").read_text())
    effect = next(item for item in view["events"] if item["kind"] == "row_audio")
    assert effect["trackId"] == "effects-a7"
    assert effect["sourceRange"] == {"startFrame": 10, "durationFrames": 6}
    assert effect["recordRange"] == {"startFrame": 24, "durationFrames": 6}
    attestation = attest_package_v2(package.root, tmp_path / "effect-delivery.json")

    def unexpected_adapter(_: Any) -> Any:
        pytest.fail("unqualified Effects reached the native adapter")

    result = run_workflow_delivery_v2(
        object(),
        attestation,
        sha256(attestation),
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=unexpected_adapter,
        existing_project="Existing",
    )
    assert result["status"] == "stopped_safely"
    assert "only into a new project" in result["refusal"]


@pytest.mark.parametrize("variant", ["full", "short", "exact", "track", "trim", "gain"])
def test_ambience_signed_word_span_and_trim(tmp_path: Path, variant: str) -> None:
    short = variant in {"short", "exact"}
    case, event_id, source_id = _music_package_case(
        tmp_path, scenario="root-child-overlay-return", pin_mode="word", short=short
    )
    document = json.loads(case.document_path.read_text())
    dependencies = json.loads(case.dependencies_path.read_text())
    manifest = json.loads(case.manifest_path.read_text())
    report = json.loads(case.report_path.read_text())
    span = document["rowAudioSpans"][0]
    span["role"] = "ambience"
    span["settings"] = {"gainDb": -18}
    if variant == "exact":
        span["settings"]["exactEnd"] = True
    for item in (dependencies, manifest):
        item["roles"].pop("musicTrackId")
        item["roles"]["ambienceTrackId"] = "ambience-a6"
        item["tracks"][-1] = {
            "id": "ambience-a6",
            "kind": "audio",
            "index": 5 if variant == "track" else 6,
            "name": "A6 Ambience",
        }
    event = next(item for item in manifest["events"] if item["eventId"] == event_id)
    frames = 14 if short else 24
    event.update(
        {
            "kind": "row_audio",
            "trackId": "ambience-a6",
            "trackRole": "ambience",
            "recordRange": {"startFrame": 24, "endFrame": 24 + frames},
            "sourceRange": {"startFrame": 10, "endFrame": 10 + frames},
        }
    )
    event["music"].update(
        {
            "gainDb": -12 if variant == "gain" else -18,
            "fadeInFrames": 6,
            "fadeOutFrames": 6,
            "requestedEndFrame": 48,
        }
    )
    if variant == "trim":
        event["sourceRange"] = {"startFrame": 9, "endFrame": 33}
    row = next(item for item in report["eventResults"] if item["eventId"] == event_id)
    row.update(
        {
            "kind": "row_audio",
            "trackId": "ambience-a6",
            "recordRange": event["recordRange"],
        }
    )
    _refresh_document_closure(document, dependencies, manifest, report)
    for path, value in (
        (case.document_path, document),
        (case.dependencies_path, dependencies),
        (case.manifest_path, manifest),
        (case.report_path, report),
    ):
        path.write_bytes(canonical_json_bytes(value))
    if variant in {"exact", "track", "trim", "gain"}:
        with pytest.raises(
            V2PackageError,
            match={
                "exact": "signed word span",
                "track": "dedicated audio A6",
                "trim": "signed word span",
                "gain": "gain or fades",
            }[variant],
        ):
            case.build()
        return
    media = {key: str(path) for key, path in case.media_paths.items()}
    media[f"event:{event_id}"] = media.pop(f"source:{source_id}")
    del media[f"original:{source_id}"]
    frozen = resolve_music_bindings(document, dependencies, media)
    assert frozen.dependencies == dependencies
    built = case.build()
    verify_v2_package(built.project_root)
    root = built.project_root / BUILD_DIRECTORY / built.build_id
    view = json.loads((root / "delivery-view.json").read_text())
    ambience = next(item for item in view["events"] if item["kind"] == "row_audio")
    assert ambience["trackId"] == "ambience-a6"
    assert ambience["sourceRange"] == {"startFrame": 10, "durationFrames": frames}
    assert ambience["recordRange"] == {"startFrame": 24, "durationFrames": frames}


@pytest.mark.parametrize(
    "mutation", [None, "track", "geometry", "source_shift", "source", "fade", "ack"]
)
def test_dialogue_signed_word_range_and_native_refusal(
    tmp_path: Path, mutation: str | None
) -> None:
    case, event_id, source_id = _music_package_case(
        tmp_path, scenario="root-child-overlay-return", pin_mode="word"
    )
    document = json.loads(case.document_path.read_text())
    dependencies = json.loads(case.dependencies_path.read_text())
    manifest = json.loads(case.manifest_path.read_text())
    report = json.loads(case.report_path.read_text())
    span = document["rowAudioSpans"][0]
    span["role"] = "dialogue"
    span["settings"] = {"gainDb": -6, "narrationOverlapAcknowledged": True}
    span["timing"]["sourceOutFrame"] = 34
    for item in (dependencies, manifest):
        item["roles"].pop("musicTrackId")
        item["roles"]["dialogueTrackId"] = "dialogue-a8"
        item["tracks"][-1] = {
            "id": "dialogue-a8",
            "kind": "audio",
            "index": 8,
            "name": "A8 Dialogue",
        }
    event = next(item for item in manifest["events"] if item["eventId"] == event_id)
    event.update(
        {
            "kind": "row_audio",
            "trackId": "dialogue-a8",
            "trackRole": "dialogue",
            "recordRange": {"startFrame": 24, "endFrame": 48},
            "sourceRange": {"startFrame": 10, "endFrame": 34},
        }
    )
    event["music"].update(
        {"gainDb": -6, "fadeInFrames": 2, "fadeOutFrames": 2, "requestedEndFrame": 48}
    )
    row = next(item for item in report["eventResults"] if item["eventId"] == event_id)
    row.update(
        {
            "kind": "row_audio",
            "trackId": "dialogue-a8",
            "recordRange": event["recordRange"],
        }
    )
    if mutation == "track":
        for item in (dependencies, manifest):
            item["tracks"][-1]["index"] = 6
    elif mutation == "geometry":
        event["sourceRange"] = {"startFrame": 9, "endFrame": 15}
    elif mutation == "source_shift":
        # Preserve duration so only the signed source-window comparison can reject it.
        event["sourceRange"] = {"startFrame": 9, "endFrame": 33}
    elif mutation == "source":
        event["provenance"]["deliveredSourceHash"] = "sha256:" + "b" * 64
    elif mutation == "fade":
        event["music"]["fadeInFrames"] = 0
    elif mutation == "ack":
        span["settings"]["narrationOverlapAcknowledged"] = False
    _refresh_document_closure(document, dependencies, manifest, report)
    for path, value in (
        (case.document_path, document),
        (case.dependencies_path, dependencies),
        (case.manifest_path, manifest),
        (case.report_path, report),
    ):
        path.write_bytes(canonical_json_bytes(value))
    if mutation:
        with pytest.raises(
            V2PackageError,
            match={
                "track": "dedicated audio A8",
                "geometry": "signed source and measured word range",
                "source_shift": "signed source and measured word range",
                "source": "verified PCM identity",
                "fade": "fade",
                "ack": "affirmative narration overlap",
            }[mutation],
        ):
            case.build()
        return
    # Freeze the same generated source through the existing occurrence locator.
    media = {key: str(path) for key, path in case.media_paths.items()}
    media[f"event:{event_id}"] = media.pop(f"source:{source_id}")
    del media[f"original:{source_id}"]
    frozen = resolve_music_bindings(document, dependencies, media)
    assert frozen.dependencies == dependencies
    paths = tmp_path / "media-paths.json"
    paths.write_text(json.dumps(frozen.media_paths))
    preparations = tmp_path / "preparation-paths.json"
    preparations.write_text(
        json.dumps({key: str(path) for key, path in case.preparation_paths.items()})
    )
    inputs = PreparedInputs(
        case.document_path, case.dependencies_path, None, None, preparations, paths
    )
    compiled = CompileResult(
        inputs, tmp_path, case.manifest_path, case.report_path, {}, frozen
    )
    package, _, _ = package_compiled(compiled, timings=StageTimings())
    verified = verify_v2_package(package.root)
    root = package.root / BUILD_DIRECTORY / verified.build_id
    view = json.loads((root / "delivery-view.json").read_text())
    effect = next(item for item in view["events"] if item["kind"] == "row_audio")
    assert effect["trackId"] == "dialogue-a8"
    assert effect["sourceRange"] == {"startFrame": 10, "durationFrames": 24}
    assert effect["recordRange"] == {"startFrame": 24, "durationFrames": 24}
    attestation = attest_package_v2(package.root, tmp_path / "dialogue-delivery.json")

    def unexpected_adapter(_: Any) -> Any:
        pytest.fail("unqualified Dialogue reached the native adapter")

    result = run_workflow_delivery_v2(
        object(),
        attestation,
        sha256(attestation),
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=unexpected_adapter,
        existing_project="Existing",
    )
    assert result["status"] == "stopped_safely"
    assert "only into a new project" in result["refusal"]


@pytest.mark.parametrize(
    "scenario,pin_mode,fade_out,record_range,source_range",
    [
        ("root-child-overlay-return", "word", (500, 12), (24, 24), (10, 24)),
        ("root-child-overlay-return", "row", (3000, 72), (0, 96), (0, 96)),
        # A fade over the whole cue: Resolve holds length - 1 frames of fades,
        # so the 6-frame fade-in leaves 68 of 75 (#1194).
        ("intentional-slate", "row", (3000, 68), (0, 75), (0, 75)),
    ],
)
def test_music_package_delivers_exact_pins_and_explicit_fades(
    tmp_path: Path,
    scenario: str,
    pin_mode: str,
    fade_out: tuple[int, int],
    record_range: tuple[int, int],
    source_range: tuple[int, int],
) -> None:
    case, _, _ = _music_package_case(
        tmp_path, scenario=scenario, pin_mode=pin_mode, fade_out=fade_out
    )
    built = case.build()
    verify_v2_package(built.project_root)
    root = built.project_root / BUILD_DIRECTORY / built.build_id
    view = json.loads((root / "delivery-view.json").read_text())
    music = next(event for event in view["events"] if event["kind"] == "music")
    for key, (start, duration) in (
        ("recordRange", record_range),
        ("sourceRange", source_range),
    ):
        assert music[key] == {"startFrame": start, "durationFrames": duration}
    assert music["musicTreatment"]["fadeOutFrames"] == fade_out[1]
    timeline = otio.adapters.read_from_file(str(root / OTIO_FILENAME))
    a5 = next(
        track
        for track in timeline.tracks
        if track.metadata["vera"]["track_id"] == "music-a5"
    )
    clip = next(item for item in a5 if isinstance(item, otio.schema.Clip))
    assert clip.metadata["vera"]["music_treatment"] == music["musicTreatment"]


@pytest.mark.parametrize(
    "mutation,message",
    [
        ("forged-fade", "fades differ from signed span"),
        ("overrun", "fade-out is longer than the cue"),
        ("conflict", "both an explicit and a legacy fade-out"),
        ("stale-token", "needs a current exact spoken word"),
        ("unevidenced-end", "lacks evidence for the selected word edge"),
    ],
)
def test_music_package_rejects_rehashed_explicit_fade_or_word_pin_changes(
    tmp_path: Path, mutation: str, message: str
) -> None:
    word_pin = mutation in {"stale-token", "unevidenced-end"}
    case, _, _ = _music_package_case(
        tmp_path,
        scenario="root-child-overlay-return",
        pin_mode="word" if word_pin else None,
        fade_out=(500, 12) if word_pin else (3000, 72),
    )
    document = json.loads(case.document_path.read_text())
    dependencies = json.loads(case.dependencies_path.read_text())
    manifest = json.loads(case.manifest_path.read_text())
    report = json.loads(case.report_path.read_text())
    span = document["rowAudioSpans"][0]
    if mutation == "forged-fade":
        event = next(event for event in manifest["events"] if event["kind"] == "music")
        event["music"]["fadeOutFrames"] = 71
    elif mutation == "overrun":
        span["settings"]["fadeOutMs"] = 3001
    elif mutation == "conflict":
        span["settings"]["fadeOutFrames"] = 6
    elif mutation == "stale-token":
        span["timing"]["timelineOut"]["anchor"]["tokenId"] = _stable_id("deleted beta")
    else:
        timing = dependencies["narrationTimingMaps"][0]["tokens"][1]
        del timing["audibleEnd"]
        timing["endBasis"] = "next_word_derived"
    _refresh_document_closure(document, dependencies, manifest, report)
    for path, value in (
        (case.document_path, document),
        (case.dependencies_path, dependencies),
        (case.manifest_path, manifest),
        (case.report_path, report),
    ):
        path.write_bytes(canonical_json_bytes(value))
    with pytest.raises(V2PackageError, match=message):
        case.build()


@pytest.mark.parametrize("shifted", [False, True])
def test_matched_music_package_checks_visual_range(
    tmp_path: Path, shifted: bool
) -> None:
    case, _, _ = _music_package_case(
        tmp_path, matched=True, scenario="intentional-slate"
    )
    if not shifted:
        built = case.build()
        assert verify_v2_package(built.project_root).build_id == built.build_id
        return
    document = json.loads(case.document_path.read_text())
    dependencies = json.loads(case.dependencies_path.read_text())
    manifest = json.loads(case.manifest_path.read_text())
    report = json.loads(case.report_path.read_text())
    music = next(event for event in manifest["events"] if event["kind"] == "music")
    music["recordRange"]["startFrame"] += 5
    music["sourceRange"]["startFrame"] += 5
    next(item for item in report["eventResults"] if item["kind"] == "music")[
        "recordRange"
    ] = music["recordRange"]
    _refresh_document_closure(document, dependencies, manifest, report)
    for path, value in (
        (case.document_path, document),
        (case.dependencies_path, dependencies),
        (case.manifest_path, manifest),
        (case.report_path, report),
    ):
        path.write_bytes(canonical_json_bytes(value))
    with pytest.raises(V2PackageError, match="signed visual match"):
        case.build()


@pytest.mark.slow
def test_short_spoken_outro_packages_music_through_the_picture_tail(
    tmp_path: Path,
) -> None:
    case, event_id, source_id = _music_package_case(
        tmp_path, scenario="editor-note-marker", recompile_ready=True
    )
    document = json.loads(case.document_path.read_bytes())
    dependencies = json.loads(case.dependencies_path.read_bytes())
    opening = document["activeDraft"]["blocks"][0]
    ending = copy.deepcopy(opening)
    ending.update(id=_stable_id("short-outro-row"), orderKey="z0")
    ending["tokens"][0]["id"] = _stable_id("short-outro-word")
    sequence = ending["primaryVisualSequence"]
    sequence["id"] = _stable_id("short-outro-sequence")
    slot = sequence["slots"][0]
    slot["id"] = _stable_id("short-outro-slot")
    slot["payload"]["payloadId"] = _stable_id("short-outro-picture")
    document["activeDraft"]["blocks"].append(ending)
    picture = copy.deepcopy(dependencies["occurrenceResolutions"][0])
    picture.update(
        payloadId=slot["payload"]["payloadId"],
        owner={
            "kind": "primary_slot",
            "sequenceId": sequence["id"],
            "slotId": slot["id"],
        },
    )
    dependencies["occurrenceResolutions"].append(picture)

    timing = copy.deepcopy(dependencies["narrationTimingMaps"][0])
    timing.update(
        blockId=ending["id"], narrationAssetId=_stable_id("short-outro-audio")
    )
    timing["tokens"][0]["tokenId"] = ending["tokens"][0]["id"]
    narration = tmp_path / "outro-narration.wav"
    with wave.open(str(narration), "wb") as writer:
        writer.setparams((1, 2, 48_000, 0, "NONE", "not compressed"))
        writer.writeframes(bytes(48_000 * 2))
    timing["audioHash"] = "sha256:" + sha256(narration)
    timing["audio"].update(
        narrationAssetId=timing["narrationAssetId"],
        audioHash=timing["audioHash"],
        durationSamples=48_000,
    )
    dependencies["narrationTimingMaps"].append(timing)
    case.media_paths[f"source:{timing['narrationAssetId']}"] = narration

    # The real compiler gets the same frozen minimum as an Outro prepared for 96
    # frames. Its narration is 24 frames and the first row is 96 frames.
    version = {"id": "test-show", "name": "Test show"}
    word = opening["tokens"][0]
    span = document["rowAudioSpans"][0]
    document["introOutro"] = [
        {
            "id": _stable_id("short-outro"),
            "kind": "outro",
            "rowId": ending["id"],
            "version": version,
            "musicStart": {
                "blockId": opening["id"],
                "tokenId": word["id"],
                "quotedWord": word["value"],
                "wordsBefore": 0,
                "followingTokenIds": [],
                "nextBlockId": ending["id"],
            },
        }
    ]
    dependencies["introOutro"] = {
        "items": [{"kind": "outro", "rowId": ending["id"], "version": version}],
        "musicSpanIds": [span["id"]],
        "outroMinimumFrames": 96,
    }
    dependencies["timeline"]["durationFrames"] = 192
    bed = case.media_paths[f"source:{source_id}"]
    with wave.open(str(bed), "wb") as writer:
        writer.setparams((2, 3, 48_000, 0, "NONE", "not compressed"))
        writer.writeframes(bytes(10 * 48_000 * 6))
    span["source"]["contentHash"] = "sha256:" + sha256(bed)
    binding = dependencies["musicBindings"][0]
    binding.update(source=span["source"], channels=2, durationSamples=10 * 48_000)
    span["settings"] = {"gainDb": 0}
    span["timing"] = {
        "sourceOutFrame": 192,
        "timelineIn": {
            "kind": "word",
            "anchor": {
                "blockId": opening["id"],
                "tokenId": word["id"],
                "quotedWord": word["value"],
                "affinity": "before",
                "anchorVersion": opening["version"],
            },
        },
        "timelineOut": {"kind": "frame", "frame": 192},
    }

    manifest = json.loads(case.manifest_path.read_bytes())
    report = json.loads(case.report_path.read_bytes())
    _refresh_document_closure(document, dependencies, manifest, report)
    case.document_path.write_bytes(canonical_json_bytes(document))
    case.dependencies_path.write_bytes(canonical_json_bytes(dependencies))
    compiled = invoke_bridge(
        "compile", case.document_path, case.dependencies_path
    ).result
    assert compiled["report"]["status"] == "ready", compiled["report"]["diagnostics"]
    case.manifest_path.write_text(compiled["manifestJson"])
    case.report_path.write_text(compiled["reportJson"])

    built = case.build()
    verified = verify_v2_package(built.project_root)
    view = json.loads(
        (
            built.project_root
            / BUILD_DIRECTORY
            / verified.build_id
            / "delivery-view.json"
        ).read_bytes()
    )
    music = next(event for event in view["events"] if event["id"] == event_id)
    outro_event_ids = {
        event["eventId"]
        for event in compiled["manifest"]["events"]
        if event["provenance"].get("blockId") == ending["id"]
    }
    outro = {
        event["kind"]: event["recordRange"]
        for event in view["events"]
        if event["id"] in outro_event_ids
    }
    assert outro["primary_visual"] == {"startFrame": 96, "durationFrames": 96}
    assert outro["narration"] == {"startFrame": 96, "durationFrames": 24}
    assert music["recordRange"] == {"startFrame": 0, "durationFrames": 192}
    assert music["gainDb"] == 0


@pytest.mark.parametrize("anchored", [False, True])
def test_music_package_roundtrip_is_attested_and_preserves_pcm(
    tmp_path: Path, anchored: bool
) -> None:
    case, event_id, source_id = _music_package_case(tmp_path, anchored=anchored)
    project_root = case.project_root
    if anchored:
        document = json.loads(case.document_path.read_bytes())
        dependencies = json.loads(case.dependencies_path.read_bytes())
        media = {key: str(path) for key, path in case.media_paths.items()}
        media[f"event:{event_id}"] = media.pop(f"source:{source_id}")
        del media[f"original:{source_id}"]
        resolved = resolve_music_bindings(document, dependencies, media)
        paths = tmp_path / "media-paths.json"
        paths.write_text(json.dumps(resolved.media_paths))
        preparations = tmp_path / "preparation-paths.json"
        preparations.write_text(
            json.dumps({key: str(path) for key, path in case.preparation_paths.items()})
        )
        inputs = PreparedInputs(
            case.document_path, case.dependencies_path, None, None, preparations, paths
        )
        compiled = CompileResult(
            inputs, tmp_path, case.manifest_path, case.report_path, {}, resolved
        )
        package, _, _ = package_compiled(compiled, timings=StageTimings())
        project_root = package.root
    else:
        case.build()
    verified = verify_v2_package(project_root)
    assert verified.event_count == 2
    assert verified.media_count == 2
    root = project_root / BUILD_DIRECTORY / verified.build_id
    view = json.loads((root / "delivery-view.json").read_text())
    music = next(item for item in view["events"] if item["kind"] == "music")
    assert music["sourceId"] == source_id
    start = 30 if anchored else 0
    assert music["recordRange"] == {"startFrame": start, "durationFrames": 75 - start}
    assert music["sourceRange"] == {"startFrame": start, "durationFrames": 75 - start}
    assert music["gainDb"] == -12
    assert music["musicTreatment"]["fadeInFrames"] == 6
    assert (
        root / f"Preparation/original/{source_id}.wav"
    ).read_bytes() == case.media_paths[f"source:{source_id}"].read_bytes()
    receipt = json.loads((root / VERIFICATION_FILENAME).read_text())
    assert receipt["sourceHashes"][source_id] == view["sources"][-1]["contentHash"]
    timeline = otio.adapters.read_from_file(str(root / OTIO_FILENAME))
    a5 = next(
        t for t in timeline.tracks if t.metadata["vera"]["track_id"] == "music-a5"
    )
    assert a5.metadata["vera"]["track_index"] == 5
    audio_tracks = [
        track for track in timeline.tracks if track.kind == otio.schema.Track.Kind.Audio
    ]
    assert [track.metadata["vera"]["track_index"] for track in audio_tracks] == [
        1,
        2,
        3,
        4,
        5,
    ]
    authored_audio = {
        track["index"]: track["name"]
        for track in view["tracks"]
        if track["kind"] == "audio"
    }
    for index, track in enumerate(audio_tracks[:4], start=1):
        assert track.name == authored_audio.get(index, f"VERA Empty A{index}")
        if index not in authored_audio:
            assert all(isinstance(child, otio.schema.Gap) for child in track)
    clip = next(c for c in a5 if isinstance(c, otio.schema.Clip))
    assert clip.metadata["vera"]["event_id"] == event_id
    assert clip.metadata["vera"]["music_treatment"]["gainDb"] == -12
    assert clip.source_range.start_time.value == start
    assert clip.source_range.duration.value == 75 - start
    # Native workflow attestation explicitly admits music in phase 4.
    assert receipt["status"] == "ready_to_import"


@pytest.mark.parametrize("missing,short", [(True, False), (False, True)])
def test_music_package_missing_or_short_is_not_looped(
    tmp_path: Path, missing: bool, short: bool
) -> None:
    case, _, source_id = _music_package_case(tmp_path, missing=missing, short=short)
    result = case.build()
    assert verify_v2_package(case.project_root)
    root = result.project_root / BUILD_DIRECTORY / result.build_id
    view = json.loads((root / "delivery-view.json").read_text())
    music = [event for event in view["events"] if event["kind"] == "music"]
    if missing:
        assert music == []
        assert (
            source_id
            not in json.loads((root / VERIFICATION_FILENAME).read_text())[
                "sourceHashes"
            ]
        )
        baseline = make_package_case(tmp_path / "baseline")
        baseline_root = baseline.build().project_root
        baseline_receipt = json.loads(
            (
                baseline_root
                / BUILD_DIRECTORY
                / result.build_id
                / VERIFICATION_FILENAME
            ).read_text()
        )
        receipt = json.loads((root / VERIFICATION_FILENAME).read_text())
        assert set(receipt["fileHashes"]) == set(baseline_receipt["fileHashes"])
    else:
        assert music[0]["recordRange"]["durationFrames"] == 25
        assert music[0]["sourceRange"]["durationFrames"] == 25
        assert (root / f"Preparation/original/{source_id}.wav").is_file()


@pytest.mark.parametrize(
    "mutation",
    [
        "input-tamper",
        "missing-wav",
        "changed-wav",
        "original-tamper",
        "extra-wav",
        "a5",
        "duration",
        "gain",
        "fade",
        "shifted-source-window",
    ],
)
def test_music_package_rejects_mutated_data(tmp_path: Path, mutation: str) -> None:
    case, _, source_id = _music_package_case(
        tmp_path, anchored=mutation == "shifted-source-window"
    )
    if mutation in {"a5", "duration", "gain", "fade", "shifted-source-window"}:
        document = json.loads(case.document_path.read_text())
        dependencies = json.loads(case.dependencies_path.read_text())
        manifest = json.loads(case.manifest_path.read_text())
        report = json.loads(case.report_path.read_text())
        music = next(event for event in manifest["events"] if event["kind"] == "music")
        if mutation == "a5":
            dependencies["tracks"][-1]["index"] = 4
            manifest["tracks"][-1]["index"] = 4
        elif mutation == "duration":
            music["recordRange"]["endFrame"] -= 1
            next(item for item in report["eventResults"] if item["kind"] == "music")[
                "recordRange"
            ] = music["recordRange"]
        elif mutation == "gain":
            music["music"]["gainDb"] = -3
        elif mutation == "shifted-source-window":
            music["sourceRange"]["startFrame"] -= 1
            music["sourceRange"]["endFrame"] -= 1
        else:
            music["music"]["fadeOutFrames"] = 0
        _refresh_document_closure(document, dependencies, manifest, report)
        for path, value in (
            (case.document_path, document),
            (case.dependencies_path, dependencies),
            (case.manifest_path, manifest),
            (case.report_path, report),
        ):
            path.write_bytes(canonical_json_bytes(value))
        with pytest.raises(V2PackageError, match=r"music|A5"):
            case.build()
    elif mutation == "input-tamper":
        case.media_paths[f"source:{source_id}"].write_bytes(b"changed before copy")
        with pytest.raises(V2PackageError, match="hash mismatch"):
            case.build()
    else:
        built = case.build()
        wav = case.project_root / "Media/Narration" / f"{source_id}.wav"
        if mutation == "missing-wav":
            wav.unlink()
        elif mutation == "changed-wav":
            wav.write_bytes(b"tamper")
        elif mutation == "original-tamper":
            (
                built.project_root
                / BUILD_DIRECTORY
                / built.build_id
                / f"Preparation/original/{source_id}.wav"
            ).write_bytes(b"tamper")
        else:
            extra = case.project_root / "Media/Narration/extra.wav"
            extra.write_bytes(b"extra")
        with pytest.raises(V2PackageError):
            verify_v2_package(built.project_root)


@pytest.mark.parametrize(
    "mutation", ["track", "gain", "duration", "fades", "remove-a3-pad"]
)
def test_music_otio_verifier_rejects_rehashed_tampering(
    tmp_path: Path, mutation: str
) -> None:
    case, _, _ = _music_package_case(tmp_path, fade_out=(3000, 68))
    built = case.build()
    root = built.project_root / BUILD_DIRECTORY / built.build_id
    otio_path = root / OTIO_FILENAME
    timeline = otio.adapters.read_from_file(str(otio_path))
    a5 = next(
        track
        for track in timeline.tracks
        if track.metadata["vera"]["track_id"] == "music-a5"
    )
    clip = next(item for item in a5 if isinstance(item, otio.schema.Clip))
    if mutation == "track":
        a5.metadata["vera"]["track_index"] = 4
    elif mutation == "remove-a3-pad":
        a3 = next(
            track
            for track in timeline.tracks
            if track.metadata["vera"]["track_id"] == "vera-native-a3-pad"
        )
        timeline.tracks.remove(a3)
    elif mutation == "gain":
        clip.metadata["vera"]["gain_db"] = -3
    elif mutation == "duration":
        clip.source_range = otio.opentime.TimeRange(
            otio.opentime.RationalTime(0, 25),
            otio.opentime.RationalTime(74, 25),
        )
    else:
        clip.metadata["vera"]["music_treatment"]["fadeOutFrames"] = 74
    otio.adapters.write_to_file(timeline, str(otio_path))
    receipt_path = root / VERIFICATION_FILENAME
    receipt = json.loads(receipt_path.read_text())
    receipt["fileHashes"][f"Builds/{built.build_id}/{OTIO_FILENAME}"] = (
        "sha256:" + hashlib.sha256(otio_path.read_bytes()).hexdigest()
    )
    receipt_path.write_bytes(canonical_json_bytes(receipt))
    with pytest.raises(V2PackageError, match="OTIO"):
        verify_v2_package(built.project_root)


def _issue88_signed_case() -> tuple[
    dict[str, Any], dict[str, Any], dict[str, Any], dict[str, Any]
]:
    """Small native-plan fixture independent of Resolve, with real phase-2 IDs."""
    golden = json.loads(
        (
            Path(__file__).parent
            / "data/authoring_v2/issue_88/two-row-24-frame.golden.json"
        ).read_text()
    )
    plan = golden["transitions"][0]
    first, second = plan["fromRowId"], plan["toRowId"]
    from_event, to_event = plan["outgoingEventId"], plan["incomingEventId"]
    src_a, src_b = "source-a", "source-b"
    payload_a, payload_b = "payload-a", "payload-b"

    def event(
        event_id: str,
        block: str,
        payload: str,
        source: str,
        start: int,
        end: int,
        source_start: int,
    ) -> dict[str, Any]:
        return {
            "eventId": event_id,
            "kind": "primary_visual",
            "trackId": "video-root",
            "trackRole": "primary_root",
            "recordRange": {"startFrame": start, "endFrame": end},
            "sourceRange": {
                "startFrame": source_start,
                "endFrame": source_start + end - start,
            },
            "provenance": {"blockId": block, "payloadId": payload, "sourceId": source},
        }

    document = {
        "activeDraft": {
            "blocks": [
                {"id": first, "state": "active", "type": "narration"},
                {"id": second, "state": "active", "type": "narration"},
            ]
        },
        "rowTransitions": [
            {
                "id": plan["id"],
                "fromRowId": first,
                "toRowId": second,
                "state": "active",
                "effect": "Cross Dissolve",
                "settings": {"durationFrames": 24},
            }
        ],
    }
    dependencies = {
        "preparedMedia": [
            {
                "requirementKey": key,
                "verification": {"decodedFrameCount": 108},
                "requestedRange": {
                    "preHandle": {
                        "numerator": 1 if n else 0,
                        "denominator": 2 if n else 1,
                    },
                    "postHandle": {
                        "numerator": 0 if n else 1,
                        "denominator": 1 if n else 2,
                    },
                },
            }
            for n, key in enumerate(["prep-a", "prep-b"])
        ],
        "occurrenceResolutions": [
            {
                "payloadId": payload,
                "occurrenceSourceInFrame": 15,
                "logicalSourceBounds": {
                    "startFrame": 0,
                    "endFrame": 240,
                    "frameRate": {"numerator": 24, "denominator": 1},
                },
            }
            for payload in (payload_a, payload_b)
        ],
    }
    manifest = {
        "transitions": [plan],
        "timeline": {"frameRate": {"numerator": 24, "denominator": 1}},
        "roles": {"primaryRootTrackId": "video-root"},
        "tracks": [{"id": "video-root", "kind": "video"}],
        "events": [
            event(from_event, first, payload_a, src_a, 0, 96, 0),
            event(to_event, second, payload_b, src_b, 96, 192, 12),
        ],
        "sources": [
            {"id": src_a, "preparationRequirementKey": "prep-a"},
            {"id": src_b, "preparationRequirementKey": "prep-b"},
        ],
    }
    report: dict[str, Any] = {"diagnostics": []}
    return document, dependencies, manifest, report


def test_issue817_parked_pair_is_not_part_of_draft_transition_accounting() -> None:
    document, deps, manifest, report = _issue88_signed_case()
    pair = copy.deepcopy(document["rowTransitions"][0])
    original_rows = copy.deepcopy(document["activeDraft"]["blocks"])
    original_plan = copy.deepcopy(manifest)
    document["stash"] = [{"rows": original_rows}]
    document["activeDraft"]["blocks"] = [{"id": "slate", "type": "visual_only"}]
    document = json.loads(json.dumps(document))
    draft = {**manifest, "events": [], "sources": []}
    draft.pop("transitions")
    assert validate_signed_transitions(document, {}, draft, report) == ()
    assert document["rowTransitions"] == [pair]

    document["activeDraft"]["blocks"] = (
        original_rows + document["activeDraft"]["blocks"]
    )
    del document["stash"]
    assert validate_signed_transitions(document, deps, original_plan, report) == tuple(
        original_plan["transitions"]
    )


def test_issue817_split_pair_requires_review_before_draft_accounting() -> None:
    document, deps, manifest, report = _issue88_signed_case()
    rows = document["activeDraft"]["blocks"]
    document["stash"] = [{"rows": [rows.pop(0)]}]
    draft = {**manifest, "events": [], "sources": []}
    draft.pop("transitions")
    with pytest.raises(TransitionRefusal):
        validate_signed_transitions(document, deps, draft, report)
    document["rowTransitions"][0]["state"] = "needs_review"
    assert validate_signed_transitions(document, deps, draft, report) == ()


def test_issue1318_omits_a_transition_only_with_missing_inventory_and_warning() -> None:
    document, deps, manifest, report = _issue88_signed_case()
    pair = document["rowTransitions"][0]
    deps["missingResolveTransitions"] = ["Cross Dissolve"]
    manifest.pop("transitions")
    report["diagnostics"] = [
        {
            "code": "ROW_TRANSITION_CUT_MISSING_EFFECT",
            "severity": "warning",
            "entity": {"id": pair["id"]},
            "message": (
                f"Cross Dissolve ({pair['fromRowId']} -> {pair['toRowId']}): "
                "missing from this computer's last Resolve check. Built as Cut."
            ),
        }
    ]
    assert validate_signed_transitions(document, deps, manifest, report) == ()
    with pytest.raises(TransitionRefusal):
        validate_signed_transitions(document, {}, manifest, report)
    with pytest.raises(TransitionRefusal):
        validate_signed_transitions(document, deps, manifest, {"diagnostics": []})


def test_issue88_signed_package_binds_exact_authored_pair_and_delivered_handles() -> (
    None
):
    document, deps, manifest, report = _issue88_signed_case()
    assert validate_signed_transitions(document, deps, manifest, report) == tuple(
        manifest["transitions"]
    )
    for mutation in (
        "forged",
        "fingerprint",
        "boundary",
        "handles",
        "dropped",
        "source",
    ):
        doc, dependencies, signed, ready_report = copy.deepcopy(
            (document, deps, manifest, report)
        )
        if mutation == "forged":
            doc["rowTransitions"] = []
        elif mutation == "fingerprint":
            signed["transitions"][0]["effectIdentity"]["category"] = "fusion"
        elif mutation == "boundary":
            signed["transitions"][0]["endFrame"] += 1
        elif mutation == "handles":
            dependencies["preparedMedia"][1]["verification"]["decodedFrameCount"] = 80
        elif mutation == "dropped":
            signed.pop("transitions")
        elif mutation == "source":
            signed["events"][1]["provenance"]["blockId"] = "changed-row"
        with pytest.raises(TransitionRefusal):
            validate_signed_transitions(doc, dependencies, signed, ready_report)


def test_issue1034_signed_edge_wipe_cannot_change_authored_angle() -> None:
    document, deps, manifest, report = _issue88_signed_case()
    pair = document["rowTransitions"][0]
    pair["effect"] = "Edge Wipe"
    pair["settings"]["angle"] = 180
    plan = manifest["transitions"][0]
    plan.update(angle=180, effectIdentity=QUALIFIED_EDGE_WIPE)
    assert validate_signed_transitions(document, deps, manifest, report) == (plan,)

    plan["angle"] = 90
    with pytest.raises(TransitionRefusal, match="signed Edge Wipe Angle"):
        validate_signed_transitions(document, deps, manifest, report)


@pytest.mark.parametrize("wordless", [False, True])
def test_issue590_signed_pair_crosses_sections_but_not_another_row(
    wordless: bool,
) -> None:
    doc, deps, manifest, report = _issue88_signed_case()
    blocks = doc["activeDraft"]["blocks"]
    if wordless:
        # Visual-only rows are inherently active and have no state field.
        blocks[0] = {"id": blocks[0]["id"], "type": "visual_only"}
    blocks.insert(1, {"id": "section", "type": "section"})
    assert validate_signed_transitions(doc, deps, manifest, report) == tuple(
        manifest["transitions"]
    )
    blocks.insert(2, {"id": "direction", "type": "direction"})
    with pytest.raises(TransitionRefusal, match="no longer adjacent"):
        validate_signed_transitions(doc, deps, manifest, report)


def test_issue590_signed_consumer_refuses_even_an_omitted_opening_fade() -> None:
    doc, deps, manifest, report = _issue88_signed_case()
    opening = {
        "id": "opening-fade",
        "toRowId": doc["activeDraft"]["blocks"][0]["id"],
        "state": "needs_review",
        "effect": "Cross Dissolve",
        "settings": {"durationFrames": 24, "alignment": "right"},
    }
    doc["rowTransitions"].append(opening)
    assert validate_signed_transitions(doc, deps, manifest, report) == tuple(
        manifest["transitions"]
    )
    opening["state"] = "active"
    with pytest.raises(TransitionRefusal, match="differs from authored"):
        validate_signed_transitions(doc, deps, manifest, report)
    (outgoing,) = (
        item
        for item in manifest["events"]
        if item["eventId"] == manifest["transitions"][0]["outgoingEventId"]
    )
    outgoing["sourceRange"] = {"startFrame": 24, "endFrame": 120}
    deps["preparedMedia"][0]["mode"] = "verified_reuse"
    deps["preparedMedia"][0]["verification"]["decodedFrameCount"] = 144
    doc["rowTransitions"] = [opening]
    plan = manifest["transitions"][0].copy()
    del plan["fromRowId"]
    del plan["outgoingEventId"]
    plan.update(
        id=opening["id"],
        toRowId=opening["toRowId"],
        incomingEventId=outgoing["eventId"],
        boundaryFrame=0,
        startFrame=0,
        endFrame=24,
        alignment="right",
    )
    manifest["transitions"] = [plan]
    assert validate_signed_transitions(doc, deps, manifest, report) == (plan,)
    plan["startFrame"] = 1
    with pytest.raises(TransitionRefusal, match="qualified frame-zero placement"):
        validate_signed_transitions(doc, deps, manifest, report)


def test_issue88_named_cut_has_real_known_short_extent_and_matching_warning() -> None:
    doc, dependencies, signed, report = _issue88_signed_case()
    plan = signed["transitions"][0]
    plan["disposition"] = "cut_insufficient_handles"
    plan["reason"] = (
        f"Transition {plan['id']} ({plan['fromRowId']} -> "
        f"{plan['toRowId']}) at frame 96: short handles"
    )
    report["diagnostics"] = [
        {
            "code": "ROW_TRANSITION_CUT_SHORT_HANDLES",
            "entity": {"id": plan["id"]},
            "severity": "warning",
            "message": plan["reason"],
        }
    ]
    with pytest.raises(TransitionRefusal, match="sufficient"):
        validate_signed_transitions(doc, dependencies, signed, report)
    dependencies["occurrenceResolutions"][1]["occurrenceSourceInFrame"] = 2
    assert validate_signed_transitions(doc, dependencies, signed, report)
    report["diagnostics"][0]["message"] = "unrelated warning"
    with pytest.raises(TransitionRefusal, match="warning"):
        validate_signed_transitions(doc, dependencies, signed, report)
    report["diagnostics"] = []
    with pytest.raises(TransitionRefusal, match="warning"):
        validate_signed_transitions(doc, dependencies, signed, report)


def test_issue847_overlong_named_cut_keeps_clamped_span_and_exact_apply() -> None:
    doc, dependencies, signed, report = _issue88_signed_case()
    golden = json.loads(
        (
            Path(__file__).parent
            / "data/authoring_v2/issue_88/two-row-overlong-cut.golden.json"
        ).read_text()
    )
    doc["rowTransitions"][0]["settings"] = {"durationFrames": 200}
    signed["transitions"] = golden["transitions"]
    report["diagnostics"] = golden["shortHandleWarnings"]
    dependencies["occurrenceResolutions"][0]["logicalSourceBounds"]["endFrame"] = 122
    dependencies["occurrenceResolutions"][1]["occurrenceSourceInFrame"] = 2
    plan = signed["transitions"][0]
    assert validate_signed_transitions(doc, dependencies, signed, report) == (plan,)

    for key, invalid in (
        ("startFrame", 1),
        ("startFrame", -4),
        ("endFrame", 195),
        ("requestedDurationFrames", 196),
        ("disposition", "apply"),
    ):
        mutated = copy.deepcopy(signed)
        mutated["transitions"][0][key] = invalid
        with pytest.raises(TransitionRefusal, match="duration or boundary span"):
            validate_signed_transitions(doc, dependencies, mutated, report)


def _issue336_case(
    case: Any, motion: dict[str, Any], *, project_default: dict[str, Any] | None = None
) -> None:
    """Write hash-closed authored input with a new frozen motion override."""
    document = json.loads(case.document_path.read_text())
    dependencies = json.loads(case.dependencies_path.read_text())
    manifest = json.loads(case.manifest_path.read_text())
    report = json.loads(case.report_path.read_text())
    document["activeDraft"]["blocks"][0]["payload"]["imageMotion"] = motion
    if motion.get("mode") == "native_dynamic_zoom":
        document["activeDraft"]["blocks"][0]["payload"]["framingPolicy"] = "cover"
        manifest["events"][0]["pictureTreatment"]["framingPolicy"] = "cover"
    if project_default is not None:
        dependencies["authoringDefaults"]["imageMotionDefault"] = project_default
        manifest["authoringDefaults"]["imageMotionDefault"] = project_default
    manifest["events"][0]["pictureTreatment"]["imageMotion"] = motion
    _refresh_document_closure(document, dependencies, manifest, report)
    for path, value in (
        (case.document_path, document),
        (case.dependencies_path, dependencies),
        (case.manifest_path, manifest),
        (case.report_path, report),
    ):
        path.write_bytes(canonical_json_bytes(value))


@pytest.mark.parametrize(
    ("key", "number", "js_number"),
    [
        ("focusX", 0.00005, "0.00005"),
        ("focusY", 1e-7, "1e-7"),
        ("scale", 1e-6, "0.000001"),
        ("scale", 1e20, "100000000000000000000"),
        ("scale", 1e21, "1e+21"),
        ("centerX", 0.55, "0.55"),
        ("centerY", 1e-7, "1e-7"),
        ("centerY", 1.0, "1"),
    ],
)
def test_compiler_decimal_hash_matches_js_number_to_string(
    key: str, number: float, js_number: str
) -> None:
    canonical = f'{{\n  "{key}": {js_number}\n}}\n'
    expected = "sha256:" + hashlib.sha256(canonical.encode()).hexdigest()
    assert _compiler_hash({key: number}) == expected


def _issue336_synthetic_qualification(monkeypatch: pytest.MonkeyPatch) -> None:
    """Only tests inject this fake; no fixture here is native output evidence."""

    def fake(
        motion: dict[str, Any], binding: Any, framing: str, **_verified: Any
    ) -> Any:
        enabled = motion["mode"] == "native_dynamic_zoom"
        start, start_scale = (
            native_image_motion.native_endpoint_from_focus(motion["start"])
            if enabled
            else (None, None)
        )
        end, end_scale = (
            native_image_motion.native_endpoint_from_focus(motion["end"])
            if enabled
            else (None, None)
        )
        return native_image_motion.Qualification(
            edition="studio",
            version=(
                "21.2.0.6"
                if _verified.get("frame_rate") in {(24000, 1001), (25, 1), (30, 1)}
                else "21.1.1.10"
            ),
            route="native_otio",
            binding=binding,
            motion_hash=native_image_motion.motion_hash(motion),
            framing=framing,
            background="#000000",
            source_width=1920,
            source_height=1080,
            focus_proven=enabled,
            native_start_center=start,
            native_end_center=end,
            native_start_scale=start_scale,
            native_end_scale=end_scale,
        )

    monkeypatch.setattr(native_image_motion, "production_qualification", fake)


_ISSUE336_NATIVE = {
    "mode": "native_dynamic_zoom",
    "start": {"focusX": 0.5, "focusY": 0.5, "scale": 1.25},
    "end": {"focusX": 0.53, "focusY": 0.52, "scale": 1.2},
    "easing": "linear",
}


class _Issue336NativeRouteAdapter:
    """Trace the one-use native route without claiming fake Studio pixels."""

    def __init__(
        self, *, collision: bool = False, unknown_import: bool = False
    ) -> None:
        self.calls: list[str] = []
        self.collision = collision
        self.unknown_import = unknown_import
        self._capture_row_map = False

    def connected_facts(self) -> Any:
        self.calls.append("connected")
        return SimpleNamespace(
            edition="studio",
            version="21.2.0",
            build="6",
            suffix="",
            scripting_available=True,
        )

    def probe(self, _settings: Any) -> tuple[str, ...]:
        self.calls.append("probe")
        return ()

    def check_project_name_available(self, _name: str) -> None:
        self.calls.append("collision")
        if self.collision:
            raise ValueError("named target has already been used")

    def assert_current_target(self) -> None:
        self.calls.append("target")

    def create_project(self, _name: str) -> None:
        self.calls.append("create_project")

    def configure_project(self, _settings: Any) -> None:
        self.calls.append("configure_project")

    def import_verified_otio(self, path: Path, view: Any, _name: str) -> None:
        self.calls.append("native_otio")
        assert path.is_file()
        assert len(view["events"]) > 0
        # The signed package keeps portable relative paths, but the actual
        # Studio import must receive an independently bound host-local file.
        native = json.loads(path.read_text())
        clips = [
            child
            for track in native["tracks"]["children"]
            for child in track["children"]
            if child.get("OTIO_SCHEMA") == "Clip.2"
        ]
        assert len(clips) == len(view["events"])
        for clip in clips:
            reference = clip["media_references"][clip["active_media_reference_key"]]
            resolved = Path(reference["target_url"])
            assert resolved.is_absolute() and resolved.is_file()
        if self.unknown_import:
            raise RuntimeError("uncertain Resolve timeline import")

    def add_v2_marker(self, _marker: Any) -> None:
        self.calls.append("marker")

    def save_close_reopen(self, _name: str) -> None:
        self.calls.append("save_close_reopen")

    def verify(self, _view: Any) -> tuple[str, ...]:
        self.calls.append("verify")
        self.verified_view = _view
        return ()

    def reopened_row_observation(self) -> dict[str, Any]:
        # The #522 build path requires actual post-reopen item observations;
        # model those explicitly rather than bypassing map validation here.
        assert self._capture_row_map is True
        assert self.calls[-1] == "verify"
        tracks = {track["id"]: track for track in self.verified_view["tracks"]}
        return {
            "resolveProjectId": "issue336-reopened-project",
            "timelineId": "issue336-reopened-timeline",
            "observed": [
                {
                    "eventId": event["id"],
                    "resolveItemId": f"issue336-reopened-item-{index}",
                    "trackId": event["trackId"],
                    "trackKind": tracks[event["trackId"]]["kind"],
                    "trackIndex": tracks[event["trackId"]]["index"],
                    "startFrame": event["recordRange"]["startFrame"],
                    "durationFrames": event["recordRange"]["durationFrames"],
                    "name": None,
                    "mediaId": None,
                    "sourceStartFrame": None,
                    "sourceEndFrame": None,
                }
                for index, event in enumerate(self.verified_view["events"])
            ],
        }


@pytest.mark.parametrize(
    "motion", [{"mode": "none"}, native_image_motion.DEFAULT_IMAGE_MOTION]
)
def test_issue336_uses_one_guarded_whole_native_otio_without_append_or_mutation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, motion: dict[str, Any]
) -> None:
    case = make_package_case(tmp_path, rate="25fps")
    _issue336_case(case, motion)
    _issue336_synthetic_qualification(monkeypatch)
    built = case.build()
    attestation = attest_package_v2(case.project_root, tmp_path / "delivery.json")
    view = json.loads(
        (
            case.project_root / "Builds" / built.build_id / "delivery-view.json"
        ).read_text()
    )
    bytes_before = {
        str(path): path.read_bytes()
        for path in case.project_root.rglob("*")
        if path.is_file()
    }
    adapter = _Issue336NativeRouteAdapter()
    result = run_workflow_delivery_v2(
        object(),
        attestation,
        sha256(attestation),
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=lambda _: adapter,
    )
    assert result["status"] == "verified", result
    assert result["rowTimelineMap"]["resolveProjectId"] == "issue336-reopened-project"
    assert {
        item["eventId"]
        for row in result["rowTimelineMap"]["rows"]
        for item in row["items"]
    } == {event["id"] for event in view["events"]}
    assert result["nativeOtioMotionRoute"] is True
    assert adapter.calls.count("native_otio") == 1
    assert adapter.calls.count("marker") == len(view["markers"])
    assert adapter.calls[-2:] == ["save_close_reopen", "verify"]
    assert "place_event" not in adapter.calls
    assert "import_media" not in adapter.calls
    assert "create_timeline" not in adapter.calls
    assert all(Path(path).read_bytes() == value for path, value in bytes_before.items())
    assert verify_v2_package(case.project_root).build_id == built.build_id

    collision = _Issue336NativeRouteAdapter(collision=True)
    duplicate = run_workflow_delivery_v2(
        object(),
        attestation,
        sha256(attestation),
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=lambda _: collision,
    )
    assert duplicate["status"] == "stopped_safely"
    assert collision.calls == ["connected", "probe", "collision"]

    unknown = _Issue336NativeRouteAdapter(unknown_import=True)
    failed = run_workflow_delivery_v2(
        object(),
        attestation,
        sha256(attestation),
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=lambda _: unknown,
    )
    assert failed["status"] == "mutation_failed"
    assert failed["partialTargetRetained"] is True
    assert unknown.calls.count("native_otio") == 1
    assert "verify" not in unknown.calls
    assert all(Path(path).read_bytes() == value for path, value in bytes_before.items())


def test_issue336_older_studio_must_refuse_native_motion_before_any_write(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = make_package_case(tmp_path, rate="25fps")
    _issue336_case(case, _ISSUE336_NATIVE)
    _issue336_synthetic_qualification(monkeypatch)
    case.build()
    attestation = attest_package_v2(case.project_root, tmp_path / "delivery.json")

    class PreviousStudio(_Issue336NativeRouteAdapter):
        def connected_facts(self) -> Any:
            self.calls.append("connected")
            return SimpleNamespace(
                edition="studio",
                version="21.1.0",
                build="14",
                suffix="",
                scripting_available=True,
            )

    adapter = PreviousStudio()
    result = run_workflow_delivery_v2(
        object(),
        attestation,
        sha256(attestation),
        action="build",
        authorize_new_nonproduction=True,
        external_scripting="None",
        adapter_factory=lambda _: adapter,
    )
    assert result["status"] == "stopped_safely", result
    assert result["partialTargetRetained"] is False
    assert result["verified"] is False
    assert adapter.calls == ["connected"]


@pytest.mark.parametrize(
    ("motion", "allowed"),
    [
        ({"mode": "none"}, True),
        (native_image_motion.DEFAULT_IMAGE_MOTION, True),
        (_ISSUE336_NATIVE, False),
    ],
)
def test_studio_212_admits_only_checked_image_motion_recipe(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    motion: dict[str, Any],
    allowed: bool,
) -> None:
    case = make_package_case(tmp_path, rate="25fps")
    _issue336_case(case, motion)
    _issue336_synthetic_qualification(monkeypatch)
    case.build()
    attestation = attest_package_v2(case.project_root, tmp_path / "delivery.json")

    class CurrentStudio(_Issue336NativeRouteAdapter):
        def connected_facts(self) -> Any:
            self.calls.append("connected")
            return SimpleNamespace(
                edition="studio",
                version="21.2.0",
                build="6",
                suffix="",
                scripting_available=True,
            )

    adapter = CurrentStudio()
    result = run_workflow_delivery_v2(
        object(), attestation, sha256(attestation), adapter_factory=lambda _: adapter
    )
    assert result["status"] == ("preflight_passed" if allowed else "stopped_safely")
    assert adapter.calls == (
        ["connected", "probe", "collision"] if allowed else ["connected"]
    )


def test_issue336_rechecks_otio_after_one_shot_import_before_saving(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = make_package_case(tmp_path, rate="25fps")
    _issue336_case(case, {"mode": "none"})
    _issue336_synthetic_qualification(monkeypatch)
    built = case.build()
    attestation = attest_package_v2(case.project_root, tmp_path / "delivery.json")
    path = case.project_root / BUILD_DIRECTORY / built.build_id / OTIO_FILENAME
    original = path.read_bytes()

    class SwappingAdapter(_Issue336NativeRouteAdapter):
        def import_verified_otio(self, path: Path, view: Any, name: str) -> None:
            super().import_verified_otio(path, view, name)
            path.write_bytes(path.read_bytes() + b"\n")

    adapter = SwappingAdapter()
    try:
        result = run_workflow_delivery_v2(
            object(),
            attestation,
            sha256(attestation),
            action="build",
            authorize_new_nonproduction=True,
            external_scripting="None",
            adapter_factory=lambda _: adapter,
        )
        assert result["status"] == "mutation_failed", result
        assert result["partialTargetRetained"] is True
        assert adapter.calls.count("native_otio") == 1
        assert "save_close_reopen" not in adapter.calls
    finally:
        path.write_bytes(original)
    assert verify_v2_package(case.project_root).build_id == built.build_id


def test_issue336_host_native_binding_cannot_be_modified_or_repaired_silently(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = make_package_case(tmp_path, rate="25fps")
    _issue336_case(case, {"mode": "none"})
    _issue336_synthetic_qualification(monkeypatch)
    built = case.build()
    attestation = attest_package_v2(case.project_root, tmp_path / "attestation.json")
    package = workflow_v2.load_verified_package_v2(attestation, sha256(attestation))
    signed = workflow_v2._verify_native_otio_plan(package)
    original = signed.read_bytes()
    bound, digest = workflow_v2._bind_native_otio_media_to_host(
        package, signed, attestation, sha256(attestation)
    )
    assert bound.is_file() and bound.parent == attestation.parent
    assert bound != signed and bound.is_relative_to(case.project_root) is False
    assert sha256(bound) == digest
    # The portable, hash-attested source never changes when deriving the
    # absolute host-local references consumed by Resolve.
    assert signed.read_bytes() == original
    bound.write_bytes(bound.read_bytes() + b"\n")
    with pytest.raises(workflow_v2.WorkflowV2Error, match="no overwrite"):
        workflow_v2._bind_native_otio_media_to_host(
            package, signed, attestation, sha256(attestation)
        )
    assert signed.read_bytes() == original
    assert verify_v2_package(case.project_root).build_id == built.build_id


@pytest.mark.parametrize(
    "mutation",
    ["effect", "source", "gap", "duplicate", "extent", "source-start", "marker"],
)
def test_issue336_injected_runtime_refuses_changed_attested_otio_before_resolve(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mutation: str
) -> None:
    case = make_package_case(
        tmp_path, rate="25fps", scenario="root-child-overlay-return"
    )
    case.build()
    attestation = attest_package_v2(case.project_root, tmp_path / "handoff.json")
    package = workflow_v2.load_verified_package_v2(attestation, sha256(attestation))
    path = workflow_v2._verify_native_otio_plan(package)
    original = path.read_bytes()
    otio = json.loads(original)
    tracks = otio["tracks"]["children"]
    clip = next(
        child
        for track in tracks
        for child in track["children"]
        if child["OTIO_SCHEMA"] == "Clip.2"
    )
    if mutation == "effect":
        clip["effects"].append(
            {"OTIO_SCHEMA": "Effect.1", "effect_name": "Resolve Effect"}
        )
    elif mutation == "source":
        clip["media_references"][clip["active_media_reference_key"]]["target_url"] = (
            "Media/other.mov"
        )
    elif mutation == "gap":
        gap = next(
            child
            for track in tracks
            for child in track["children"]
            if child["OTIO_SCHEMA"] == "Gap.1"
        )
        gap["source_range"]["duration"]["value"] += 1
    elif mutation == "duplicate":
        tracks.append(tracks[0])
    elif mutation == "source-start":
        clip["source_range"]["start_time"]["value"] += 1
    elif mutation == "marker":
        # This fixture has no timeline markers; adding one must be refused.
        otio["tracks"]["markers"].append({"OTIO_SCHEMA": "Marker.2"})
    else:
        clip["source_range"]["duration"]["value"] += 1
    path.write_text(json.dumps(otio), encoding="utf-8")
    with pytest.raises(workflow_v2.WorkflowV2Error, match="native OTIO"):
        workflow_v2._verify_native_otio_plan(package)
    # Independent attestation also refuses byte-changed inventory.
    assert (
        run_workflow_delivery_v2(
            object(),
            attestation,
            sha256(attestation),
            action="build",
            authorize_new_nonproduction=True,
            external_scripting="None",
            adapter_factory=lambda _: pytest.fail("tampering reached Resolve"),
        )["status"]
        == "stopped_safely"
    )
    path.write_bytes(original)
    assert workflow_v2._verify_native_otio_plan(package) == path


def test_issue336_release_closes_native_motion_runtime(tmp_path: Path) -> None:
    release_dir = tmp_path / "release"
    release_manifest = build_release_v2(release_dir)
    assert _verify_release(release_dir) == release_manifest
    module = (
        release_dir
        / "vera-delivery-v2/python/vera_timeline_agent/native_image_motion.py"
    )
    assert module.is_file()
    module.write_bytes(module.read_bytes() + b"# altered\n")
    with pytest.raises(ValueError, match="installed release differs"):
        _verify_release(release_dir)


@pytest.mark.parametrize("rate", ["25fps", "ntsc"])
@pytest.mark.parametrize("motion", [{"mode": "none"}, _ISSUE336_NATIVE])
def test_issue336_native_effect_roundtrip_and_exact_record_extent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, rate: str, motion: dict[str, Any]
) -> None:
    case = make_package_case(tmp_path, rate=rate)
    _issue336_case(case, motion)
    _issue336_synthetic_qualification(monkeypatch)
    result = case.build()
    assert verify_v2_package(case.project_root).build_id == result.build_id
    build_root = case.project_root / BUILD_DIRECTORY / result.build_id
    view = json.loads((build_root / "delivery-view.json").read_text())
    event = view["events"][0]
    assert event["pictureTreatment"]["imageMotion"] == motion
    assert (
        event["recordRange"]["durationFrames"] == event["sourceRange"]["durationFrames"]
    )
    timeline = otio.adapters.read_from_file(str(build_root / OTIO_FILENAME))
    clip = timeline.tracks[0][0]
    assert len(clip.effects) == 2
    assert clip.metadata["vera"]["motion_qualification"].startswith("sha256:")
    assert clip.effects[0].metadata["Resolve_OTIO"]["Type"] == 59
    assert clip.effects[0].metadata["Resolve_OTIO"]["Enabled"] == (
        motion["mode"] != "none"
    )
    assert clip.effects[1].metadata["Resolve_OTIO"]["Type"] == 22
    assert case.build().reused is True


def test_issue336_unqualified_motion_refuses_before_any_package_write(
    tmp_path: Path,
) -> None:
    case = make_package_case(tmp_path)
    _issue336_case(case, _ISSUE336_NATIVE)
    with pytest.raises(V2PackageError, match="no qualified output profile"):
        case.build()
    assert not case.project_root.exists()


def test_issue336_explicit_none_wins_frozen_native_default(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = make_package_case(tmp_path)
    _issue336_case(case, {"mode": "none"}, project_default=_ISSUE336_NATIVE)
    _issue336_synthetic_qualification(monkeypatch)
    built = case.build()
    build_root = case.project_root / BUILD_DIRECTORY / built.build_id
    clip = otio.adapters.read_from_file(str(build_root / OTIO_FILENAME)).tracks[0][0]
    assert clip.effects[0].metadata["Resolve_OTIO"]["Enabled"] is False
    assert verify_v2_package(case.project_root).build_id == built.build_id


@pytest.mark.parametrize(
    "tamper", ["drop_none", "substitute_native", "changed_override"]
)
def test_issue336_refuses_manifest_motion_divergence_from_authoring(
    tmp_path: Path, tamper: str
) -> None:
    case = make_package_case(tmp_path)
    if tamper == "changed_override":
        _issue336_case(case, {"mode": "none"}, project_default=_ISSUE336_NATIVE)
    else:
        _issue336_case(case, {"mode": "none"})
    document = json.loads(case.document_path.read_text())
    dependencies = json.loads(case.dependencies_path.read_text())
    manifest = json.loads(case.manifest_path.read_text())
    report = json.loads(case.report_path.read_text())
    if tamper == "drop_none":
        manifest["events"][0]["pictureTreatment"].pop("imageMotion")
    elif tamper == "substitute_native":
        manifest["events"][0]["pictureTreatment"]["imageMotion"] = _ISSUE336_NATIVE
    else:
        document["activeDraft"]["blocks"][0]["payload"].pop("imageMotion")
    _refresh_document_closure(document, dependencies, manifest, report)
    for path, value in (
        (case.document_path, document),
        (case.dependencies_path, dependencies),
        (case.manifest_path, manifest),
        (case.report_path, report),
    ):
        path.write_bytes(canonical_json_bytes(value))
    with pytest.raises(V2PackageError, match="motion differs from frozen authored"):
        case.build()
    assert not case.project_root.exists()


@pytest.mark.parametrize("tamper", ["type", "pointf", "double", "enabled", "extra"])
def test_issue336_native_otio_tamper_refused_even_with_rehashed_receipt(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, tamper: str
) -> None:
    case = make_package_case(tmp_path)
    _issue336_case(case, _ISSUE336_NATIVE)
    _issue336_synthetic_qualification(monkeypatch)
    built = case.build()
    build_root = case.project_root / BUILD_DIRECTORY / built.build_id
    path = build_root / OTIO_FILENAME
    timeline = otio.adapters.read_from_file(str(path))
    clip = timeline.tracks[0][0]
    effect = clip.effects[0].metadata["Resolve_OTIO"]
    if tamper == "type":
        effect["Type"] = 58
    elif tamper == "pointf":
        effect["Parameters"][0]["Key Frames"]["-86400"]["Variant Type"] = "Double"
    elif tamper == "double":
        effect["Parameters"][1]["Key Frames"]["-85400"]["Value"] = 500.0
    elif tamper == "enabled":
        effect["Enabled"] = False
    else:
        clip.effects.append(otio.schema.Effect(effect_name="Resolve Effect"))
    otio.adapters.write_to_file(timeline, str(path), adapter_name="otio_json")
    receipt_path = build_root / VERIFICATION_FILENAME
    receipt = json.loads(receipt_path.read_text())
    rel = (Path(BUILD_DIRECTORY) / built.build_id / OTIO_FILENAME).as_posix()
    receipt["fileHashes"][rel] = (
        "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()
    )
    receipt_path.write_bytes(canonical_json_bytes(receipt))
    with pytest.raises(V2PackageError, match=r"OTIO event .* native effect"):
        verify_v2_package(case.project_root)


@dataclass(frozen=True)
class _ConnectedFacts:
    edition: str = "studio"
    scripting_available: bool = True
    suffix: str = ""
    version: str = "21.1.1"
    build: str = "10"


class _ReadOnlyPreflightAdapter:
    def connected_facts(self) -> _ConnectedFacts:
        return _ConnectedFacts()

    def probe(self, _settings: Any) -> tuple[str, ...]:
        return ()

    def check_project_name_available(self, _name: str) -> None:
        return None


def test_build_verify_and_exact_retry(tmp_path: Path) -> None:
    case = make_package_case(tmp_path)

    created = case.build()

    assert created.project_root == case.project_root
    assert created.reused is False
    verification = verify_v2_package(case.project_root)
    assert verification == V2PackageVerification(
        build_id="00000000-0000-4000-8000-000000000003",
        event_count=1,
        marker_count=0,
        media_count=1,
    )
    package_root = case.project_root / "Builds" / verification.build_id
    package_dir = f"Builds/{verification.build_id}"
    expected_files = {
        f"{package_dir}/{name}"
        for name in (
            "timeline-manifest.json",
            "build-report.json",
            "script-document.json",
            "compiler-dependencies.json",
            "delivery-view.json",
            "timeline.otio",
            "package-verification.json",
        )
    }
    source_id = json.loads(case.manifest_path.read_text())["sources"][0]["id"]
    expected_files.update(
        {
            f"{package_dir}/Preparation/receipts/"
            "a8ba8b26cd56f0f2cbb282a939a4326d1434e4ef74ab84df83599a6ec174cc47/receipt.json",
            f"{package_dir}/Preparation/original/{source_id}.mov",
            f"Media/Resolved/{source_id}.mov",
        }
    )
    receipt = json.loads((package_root / "package-verification.json").read_text())
    assert receipt["schemaVersion"] == "v2-package-verification/v1"
    assert receipt["status"] == "ready_to_import"
    assert set(receipt["fileHashes"]) == expected_files - {
        f"{package_dir}/package-verification.json"
    }
    assert len(receipt["sourceHashes"]) == 1
    assert set(receipt["preparations"]) == {"prep:occurrence-1"}

    retried = case.build()

    assert retried.reused is True
    assert verify_v2_package(case.project_root) == verification


def _cached_build(
    case: Any,
    root: Path,
    cache_root: Path | None,
) -> tuple[dict[str, bytes], tuple[int, int]]:
    counts: list[tuple[int, int]] = []
    built = build_v2_package(
        case.manifest_path,
        case.report_path,
        case.document_path,
        case.dependencies_path,
        root,
        media_paths=case.media_paths,
        preparation_paths=case.preparation_paths,
        package_cache=cache_root,
        cache_observer=lambda reused, processed: counts.append((reused, processed)),
    )
    assert built.project_root == root
    assert verify_v2_package(root).build_id == built.build_id
    bytes_by_path = {
        path.relative_to(root).as_posix(): path.read_bytes()
        for path in root.rglob("*")
        if path.is_file()
    }
    return bytes_by_path, counts[-1] if counts else (0, 0)


def test_package_cache_is_byte_identical_and_skips_all_warm_source_reads(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = make_package_case(tmp_path / "fixture")
    cache_root = tmp_path / "cache"
    originals = set(case.media_paths.values())
    unique_count = len(originals)
    read_counts = {"hash": 0, "copy": 0}
    real_hash = v2_package._file_hash
    real_copy = v2_package._copy_input_file

    def tracked_hash(path: Path) -> str:
        if path in originals:
            read_counts["hash"] += 1
        return real_hash(path)

    def tracked_copy(
        source: Path, destination: Path, expected: str | None = None
    ) -> str:
        if source in originals:
            read_counts["copy"] += 1
        return real_copy(source, destination, expected)

    monkeypatch.setattr(v2_package, "_file_hash", tracked_hash)
    monkeypatch.setattr(v2_package, "_copy_input_file", tracked_copy)
    no_cache, _ = _cached_build(case, tmp_path / "no-cache", None)
    assert read_counts["hash"] >= unique_count
    read_counts.update(hash=0, copy=0)

    cold, cold_counts = _cached_build(case, tmp_path / "cold", cache_root)
    assert cold == no_cache
    assert cold_counts == (0, unique_count)
    read_counts.update(hash=0, copy=0)

    warm, warm_counts = _cached_build(case, tmp_path / "warm", cache_root)
    assert warm == no_cache
    assert warm_counts == (unique_count, 0)
    assert read_counts == {"hash": 0, "copy": 0}

    # Even an edit that preserves all bytes, length and path invalidates its
    # input's mtime identity and reprocesses only that physical input.
    edited = next(iter(originals))
    info = edited.stat()
    os.utime(edited, ns=(info.st_atime_ns, info.st_mtime_ns + 1_000_000))
    read_counts.update(hash=0, copy=0)
    changed, changed_counts = _cached_build(case, tmp_path / "one-edited", cache_root)
    assert changed == no_cache
    assert changed_counts == (unique_count - 1, 1)
    assert read_counts == {"hash": 0, "copy": 1}


def test_cache_corruption_retries_once_from_source_and_refuses_tampering(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = make_package_case(tmp_path / "fixture")
    cache_root = tmp_path / "cache"
    expected, _ = _cached_build(case, tmp_path / "cold", cache_root)
    original = next(iter(case.media_paths.values()))
    digest = "sha256:" + hashlib.sha256(original.read_bytes()).hexdigest()
    store = PackageCache(cache_root)
    entry = store.lookup(original, digest)
    assert entry is not None
    entry.blob.write_bytes(b"\xff" * entry.blob.stat().st_size)

    actual_build = v2_package._build_v2_package
    attempts: list[int] = []

    def counted_build(*args: Any, **kwargs: Any) -> Any:
        attempts.append(1)
        return actual_build(*args, **kwargs)

    monkeypatch.setattr(v2_package, "_build_v2_package", counted_build)

    recovered, counts = _cached_build(case, tmp_path / "recovered", cache_root)
    assert len(attempts) == 2  # bad cache plus exactly one source-only retry
    assert recovered == expected
    assert counts == (0, len(set(case.media_paths.values())))
    assert store.lookup(original, digest) is not None

    # A missing/unwritable or symlinked cache root is merely a miss.
    missing, counts = _cached_build(
        case, tmp_path / "missing-output", tmp_path / "missing-cache"
    )
    assert missing == expected
    assert counts[0] == 0
    target = tmp_path / "redirected-cache"
    target.mkdir()
    (tmp_path / "linked-cache").symlink_to(target, target_is_directory=True)
    linked, counts = _cached_build(
        case, tmp_path / "linked-output", tmp_path / "linked-cache"
    )
    assert linked == expected
    assert counts[0] == 0
    assert not list(target.iterdir())

    cached_media = next((tmp_path / "recovered" / "Media").rglob("*.mov"))
    cached_media.write_bytes(b"tampered published package")
    with pytest.raises(V2PackageError, match="file hash mismatch"):
        verify_v2_package(tmp_path / "recovered")

    # A same-length source edit with an unchanged manifest hash remains fatal.
    original.write_bytes(b"\x00" * original.stat().st_size)
    with pytest.raises(V2PackageError, match="media hash mismatch"):
        _cached_build(case, tmp_path / "stale-source", cache_root)

    # Source symlinks must refuse even if the cache has a previously valid hit.
    symlink_case = replace(case, media_paths=dict(case.media_paths))
    key = next(iter(symlink_case.media_paths))
    source = symlink_case.media_paths[key]
    link = source.with_name("linked-asset" + source.suffix)
    link.symlink_to(source)
    symlink_case.media_paths[key] = link
    with pytest.raises(V2PackageError, match="symbolic link"):
        _cached_build(symlink_case, tmp_path / "linked-source", cache_root)


def test_stale_media_cache_miss_removes_partial_staging(tmp_path: Path) -> None:
    case = make_package_case(tmp_path / "fixture")
    cache_root = tmp_path / "cache"
    _cached_build(case, tmp_path / "cold", cache_root)
    source = next(iter(case.media_paths.values()))
    source.write_bytes(b"X" * source.stat().st_size)
    output = tmp_path / "stale-output"
    with pytest.raises(V2PackageError, match="media hash mismatch"):
        _cached_build(case, output, cache_root)
    assert not output.exists()
    assert not list(tmp_path.glob(".stale-output.v2-staging-*"))


def test_cached_audio_source_drift_refuses_without_retry(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = make_package_case(tmp_path / "fixture", scenario="source-audio-quiet")
    cache_root = tmp_path / "cache"
    _cached_build(case, tmp_path / "cold", cache_root)
    real_build = v2_package._build_v2_package
    attempts: list[int] = []

    def drift(self: Any, source: Path, expected: str) -> str:
        # Simulate a source identity failure after cache-audio participation;
        # this must not turn a real source error into a cache retry.
        self.used_cached_audio = True
        raise V2PackageError("supplied media changed during package")

    def count(*args: Any, **kwargs: Any) -> Any:
        attempts.append(1)
        return real_build(*args, **kwargs)

    monkeypatch.setattr(v2_package._MediaCacheSession, "checked_hash", drift)
    monkeypatch.setattr(v2_package, "_build_v2_package", count)
    with pytest.raises(V2PackageError, match="supplied media changed"):
        _cached_build(case, tmp_path / "drift", cache_root)
    assert len(attempts) == 1


def test_recovered_cache_corruption_prints_successful_attempt_timings(
    tmp_path: Path,
) -> None:
    case = make_package_case(tmp_path / "fixture")
    cache_root = tmp_path / "cache"
    _cached_build(case, tmp_path / "cold", cache_root)
    source = next(iter(case.media_paths.values()))
    digest = "sha256:" + hashlib.sha256(source.read_bytes()).hexdigest()
    entry = PackageCache(cache_root).lookup(source, digest)
    assert entry is not None
    entry.blob.write_bytes(b"\xff" * entry.blob.stat().st_size)
    stages: list[tuple[str, bool]] = []
    built = build_v2_package(
        case.manifest_path,
        case.report_path,
        case.document_path,
        case.dependencies_path,
        tmp_path / "recovered",
        media_paths=case.media_paths,
        preparation_paths=case.preparation_paths,
        package_cache=cache_root,
        stage_observer=lambda name, _elapsed, passed: stages.append((name, passed)),
    )
    assert verify_v2_package(built.project_root).build_id == built.build_id
    assert len(stages) == 6
    assert all(passed for _, passed in stages)


def test_cached_source_drift_during_clone_refuses(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = make_package_case(tmp_path / "fixture")
    cache_root = tmp_path / "cache"
    _cached_build(case, tmp_path / "cold", cache_root)
    real_materialize = PackageCache.materialize

    def change_source(
        self: PackageCache, entry: Any, destination: Path, **kwargs: Any
    ) -> bool:
        copied = real_materialize(self, entry, destination, **kwargs)
        info = entry.source.stat()
        os.utime(
            entry.source,
            ns=(info.st_atime_ns, info.st_mtime_ns + 1_000_000),
        )
        return copied

    monkeypatch.setattr(PackageCache, "materialize", change_source)
    with pytest.raises(V2PackageError, match="changed while staging"):
        _cached_build(case, tmp_path / "racing-source", cache_root)


def test_cache_cannot_be_inside_immutable_package_root(tmp_path: Path) -> None:
    case = make_package_case(tmp_path / "fixture")
    destination = tmp_path / "output"
    with pytest.raises(V2PackageError, match="outside the package directory"):
        _cached_build(case, destination, destination / "media-cache")
    assert not destination.exists()
    disguised_inside = tmp_path / "uncreated" / ".." / "output" / "cache"
    with pytest.raises(V2PackageError, match="outside the package directory"):
        _cached_build(case, destination, disguised_inside)
    assert not destination.exists()
    with pytest.raises(V2PackageError, match="outside the package directory"):
        _cached_build(case, destination, tmp_path)
    assert not destination.exists()


@pytest.mark.parametrize("scenario", ["source-audio-quiet", "source-audio-full"])
def test_cached_source_audio_reuses_input_without_bypassing_endpoint_checks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, scenario: str
) -> None:
    case = make_package_case(tmp_path / "fixture", scenario=scenario)
    cache_root = tmp_path / "cache"
    originals = set(case.media_paths.values())
    original_read = Path.read_bytes
    original_hash = v2_package._file_hash
    original_copy = v2_package._copy_input_file
    source_reads: list[Path] = []

    def read_bytes(path: Path) -> bytes:
        if path in originals:
            source_reads.append(path)
        return original_read(path)

    def hash_file(path: Path) -> str:
        if path in originals:
            source_reads.append(path)
        return original_hash(path)

    def copy_source(path: Path, destination: Path, expected: str | None = None) -> str:
        if path in originals:
            source_reads.append(path)
        return original_copy(path, destination, expected)

    monkeypatch.setattr(Path, "read_bytes", read_bytes)
    monkeypatch.setattr(v2_package, "_file_hash", hash_file)
    monkeypatch.setattr(v2_package, "_copy_input_file", copy_source)
    cold, counts = _cached_build(case, tmp_path / "cold", cache_root)
    assert counts[1] >= 1
    source_reads.clear()
    warm, counts = _cached_build(case, tmp_path / "warm", cache_root)
    assert warm == cold
    assert counts == (len(originals), 0)
    assert not source_reads


def test_corrupted_cached_wav_is_rebuilt_before_audio_projection(
    tmp_path: Path,
) -> None:
    case = make_package_case(tmp_path / "fixture", scenario="source-audio-quiet")
    cache_root = tmp_path / "cache"
    cold, _ = _cached_build(case, tmp_path / "cold", cache_root)
    wav = next(path for path in case.media_paths.values() if path.suffix == ".wav")
    digest = "sha256:" + hashlib.sha256(wav.read_bytes()).hexdigest()
    entry = PackageCache(cache_root).lookup(wav, digest)
    assert entry is not None
    entry.blob.write_bytes(b"\x00" * entry.blob.stat().st_size)
    recovered, counts = _cached_build(case, tmp_path / "recovered", cache_root)
    assert recovered == cold
    assert counts == (0, len(set(case.media_paths.values())))


@pytest.mark.parametrize(
    "scenario",
    [
        "verified-reuse",
        "root-child-overlay-return",
        "source-audio-quiet",
        "source-audio-full",
    ],
)
def test_public_packages_attest_and_pass_read_only_preflight(
    tmp_path: Path, scenario: str
) -> None:
    case = make_package_case(tmp_path, scenario=scenario)
    built = case.build()
    verified = verify_v2_package(case.project_root)
    attestation = attest_package_v2(
        case.project_root, tmp_path / "package-attestation.json"
    )

    result = run_workflow_delivery_v2(
        object(),
        attestation,
        sha256(attestation),
        adapter_factory=lambda _resolve: _ReadOnlyPreflightAdapter(),
    )

    assert verified.build_id == built.build_id
    assert result["status"] == "preflight_passed"
    if scenario == "verified-reuse":
        package = case.project_root / "Builds" / built.build_id
        manifest = json.loads((package / "timeline-manifest.json").read_text())
        report = json.loads((package / "build-report.json").read_text())
        assert manifest["preparationBindings"][0]["mode"] == "verified_reuse"
        assert report["mediaPreparation"]["requirements"][0]["status"] == "reused"
    if scenario == "root-child-overlay-return":
        package = case.project_root / "Builds" / built.build_id
        manifest = json.loads((package / "timeline-manifest.json").read_text())
        view = json.loads((package / "delivery-view.json").read_text())
        child = next(
            event
            for event in view["events"]
            if event["v2Event"]["provenance"]["payloadId"]
            == "00000000-0000-4000-8000-000000000020"
        )
        assert manifest["composition"]["returns"]
        assert child["trackKind"] == "video"
    if scenario.startswith("source-audio-"):
        package = case.project_root / "Builds" / built.build_id
        view = json.loads((package / "delivery-view.json").read_text())
        assert any(event["kind"] == "source_audio" for event in view["events"])


def test_derived_preparation_cannot_claim_reuse_status(tmp_path: Path) -> None:
    case = make_package_case(tmp_path)
    report = json.loads(case.report_path.read_text())
    report["mediaPreparation"]["requirements"][0]["status"] = "reused"
    case.report_path.write_bytes(canonical_json_bytes(report))

    with pytest.raises(V2PackageError, match="build report preparation result differs"):
        case.build()


def test_child_role_lists_may_be_unsorted_when_track_layers_are_valid(
    tmp_path: Path,
) -> None:
    case = make_package_case(tmp_path, scenario="root-child-overlay-return")
    document = json.loads(case.document_path.read_text())
    dependencies = json.loads(case.dependencies_path.read_text())
    manifest = json.loads(case.manifest_path.read_text())
    child_ids = dependencies["roles"]["childTrackIds"]
    existing = next(
        track for track in dependencies["tracks"] if track["id"] == child_ids[0]
    )
    second_id = "video-child-second"
    second_index = existing["index"] + 1
    for track in dependencies["tracks"]:
        if track["kind"] == "video" and track["index"] >= second_index:
            track["index"] += 1
    dependencies["tracks"].append(
        {"id": second_id, "kind": "video", "index": second_index, "name": "Child 2"}
    )
    dependencies["roles"]["childTrackIds"] = [second_id, child_ids[0]]
    manifest["tracks"] = copy.deepcopy(dependencies["tracks"])
    manifest["roles"] = copy.deepcopy(dependencies["roles"])
    manifest["composition"]["childTrackIds"] = list(
        dependencies["roles"]["childTrackIds"]
    )

    _validate_manifest_semantics(document, dependencies, manifest)


def test_unsupported_slate_dimensions_use_package_error() -> None:
    with pytest.raises(V2PackageError, match="placeholder slate cannot be rendered"):
        _render_slate("oversized", 16_385, 1_080)


def test_build_requires_explicit_media_bytes_to_match_the_manifest(
    tmp_path: Path,
) -> None:
    case = make_package_case(tmp_path)
    delivered = case.media_paths[
        next(key for key in case.media_paths if key.startswith("source:"))
    ]
    delivered.write_bytes(b"different delivered bytes")

    with pytest.raises(V2PackageError, match="media hash mismatch"):
        case.build()

    assert not case.project_root.exists()


def test_verify_refuses_tampered_package_media(tmp_path: Path) -> None:
    case = make_package_case(tmp_path)
    case.build()
    media = next((case.project_root / "Media" / "Resolved").iterdir())
    media.write_bytes(b"tampered after publication")

    with pytest.raises(V2PackageError, match="file hash mismatch"):
        verify_v2_package(case.project_root)


def test_build_refuses_different_inputs_at_an_existing_build_root(
    tmp_path: Path,
) -> None:
    case = make_package_case(tmp_path)
    case.build()
    case.document_path.write_bytes(case.document_path.read_bytes() + b"\n")

    with pytest.raises(V2PackageError, match="not the same verified package"):
        case.build()


def test_build_rejects_symlinked_supplied_media(tmp_path: Path) -> None:
    case = make_package_case(tmp_path)
    key = next(key for key in case.media_paths if key.startswith("source:"))
    source = case.media_paths[key]
    link = source.with_name("media-link.mov")
    link.symlink_to(source)
    case.media_paths[key] = link

    with pytest.raises(V2PackageError, match="symbolic link"):
        case.build()


def test_build_round_trips_accepted_24000_over_1001_timeline(tmp_path: Path) -> None:
    case = make_package_case(tmp_path, rate="ntsc")

    created = case.build()
    verified = verify_v2_package(case.project_root)
    package_root = case.project_root / BUILD_DIRECTORY / created.build_id
    view = json.loads((package_root / "delivery-view.json").read_text())

    assert verified.build_id == created.build_id
    assert view["timeline"]["frameRate"] == {"numerator": 24000, "denominator": 1001}


def test_authored_marker_title_and_note_round_trip(tmp_path: Path) -> None:
    previous_origin: str | None = None
    previous_event: str | None = None
    for version, text, title in (
        (
            1,
            "\r\n\t\u2003\r\n  Café — 第一章\u00a0\r\nSecond line\r\n",
            "Café — 第一章",
        ),
        (2, "\u2003\n\t Revised — café \n\nMore detail ", "Revised — café"),
    ):
        case = make_package_case(
            tmp_path / f"version-{version}", scenario="editor-note-marker"
        )
        origin = set_editor_note(case, text, version=version)
        built = case.build()
        verified = verify_v2_package(case.project_root)
        root = case.project_root / BUILD_DIRECTORY / built.build_id
        manifest = json.loads(case.manifest_path.read_text())
        event = next(e for e in manifest["events"] if e["kind"] == "script_marker")
        view = json.loads((root / "delivery-view.json").read_text())
        timeline = otio.adapters.read_from_file(str(root / OTIO_FILENAME))
        assert verified.marker_count == 1
        assert event["marker"] == {"supportingItemId": origin, "text": text}
        expected = {
            "id": event["eventId"],
            "frame": event["recordRange"]["startFrame"],
            "color": "YELLOW",
            "name": title,
            "note": text,
            "provenance": event,
        }
        assert view["markers"] == [expected]
        (marker,) = timeline.tracks.markers
        assert marker.name == title
        assert marker.metadata["vera"] == expected
        assert marker.marked_range.start_time.to_frames() == expected["frame"]
        assert marker.marked_range.duration.to_frames() == 0
        if previous_origin is not None:
            assert origin == previous_origin
            assert event["eventId"] != previous_event
        previous_origin, previous_event = origin, event["eventId"]


@pytest.fixture(scope="module")
def signed_marker_packages(
    tmp_path_factory: pytest.TempPathFactory,
) -> tuple[Path, Path, str]:
    """Build two distinct notes and serialize the historical writer's exact names."""
    root = tmp_path_factory.mktemp("signed-marker-projections")
    case = make_package_case(root, scenario="editor-note-marker")
    set_editor_note(case, "\r\n  Café — 第一章 \r\nOpening detail")
    document = json.loads(case.document_path.read_text())
    dependencies = json.loads(case.dependencies_path.read_text())
    manifest = json.loads(case.manifest_path.read_text())
    report = json.loads(case.report_path.read_text())
    first = document["activeDraft"]["supportingItems"][0]
    second = copy.deepcopy(first)
    second.update(
        id=_stable_id("issue922-second-note"),
        orderKey="a2",
        content="\n  Second title \nSecond detail",
    )
    second["placement"]["anchor"]["kind"] = "audible_word_end"
    second["placement"]["anchor"]["anchor"]["affinity"] = "after"
    document["activeDraft"]["supportingItems"].append(second)
    event = copy.deepcopy(
        next(e for e in manifest["events"] if e["kind"] == "script_marker")
    )
    # The frozen audible end is 1/2 second at 24 fps, inside the programme.
    event.update(
        eventId=_stable_id(f"script-marker:{document['id']}:{second['id']}:1"),
        marker={"supportingItemId": second["id"], "text": second["content"]},
        recordRange={"startFrame": 12, "endFrame": 13},
    )
    _append_report_event(manifest, report, event)
    report["eventResults"][-1]["message"] = second["content"]
    result = copy.deepcopy(manifest["supportingItemResults"][0])
    result.update(itemId=second["id"], recordRange=event["recordRange"])
    manifest["supportingItemResults"].append(result)
    report["itemResults"].append(copy.deepcopy(result))
    report["summary"]["supportingItemCount"] = 2
    _refresh_document_closure(document, dependencies, manifest, report)
    for path, value in (
        (case.document_path, document),
        (case.dependencies_path, dependencies),
        (case.manifest_path, manifest),
        (case.report_path, report),
    ):
        path.write_bytes(canonical_json_bytes(value))

    current = case.build()
    legacy_case = replace(case, project_root=root / "legacy-package")
    original_writer = v2_package._build_staging

    def historical_writer(staging: Path, **kwargs: Any) -> dict[str, Any]:
        # Reproduce the pre-#922 writer rule independently of the compatibility
        # branch. The real serializer, receipt builder and verifier still run.
        view = copy.deepcopy(kwargs["view"])
        for marker in view["markers"]:
            marker["name"] = marker["provenance"]["marker"]["text"]
        kwargs["view"] = view
        return original_writer(staging, **kwargs)

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(v2_package, "_build_staging", historical_writer)
        legacy = legacy_case.build()
    assert legacy.build_id == current.build_id
    return current.project_root, legacy.project_root, current.build_id


@pytest.mark.slow
def test_signed_authored_marker_whole_view_compatibility(
    tmp_path: Path, signed_marker_packages: tuple[Path, Path, str]
) -> None:
    current, legacy, build_id = signed_marker_packages
    current_view: dict[str, Any] | None = None
    for root, historical in ((current, False), (legacy, True)):
        build = root / BUILD_DIRECTORY / build_id
        before = {
            path.relative_to(root): path.read_bytes()
            for path in root.rglob("*")
            if path.is_file()
        }
        attestation = attest_package_v2(root, tmp_path / f"{historical}.json")
        digest = sha256(attestation)
        package = workflow_v2.load_verified_package_v2(attestation, digest)
        assert verify_v2_package(root).marker_count == 2
        assert package.view == json.loads((build / "delivery-view.json").read_text())
        assert workflow_v2._verify_native_otio_plan(package) == build / OTIO_FILENAME
        markers = package.view["markers"]
        assert [marker["frame"] for marker in markers] == [0, 12]
        assert [marker["note"] for marker in markers] == [
            "\r\n  Café — 第一章 \r\nOpening detail",
            "\n  Second title \nSecond detail",
        ]
        assert [marker["name"] for marker in markers] == (
            [marker["note"] for marker in markers]
            if historical
            else ["Café — 第一章", "Second title"]
        )
        manifest_events = {
            event["eventId"]: event for event in package.manifest["events"]
        }
        for marker in markers:
            assert marker["provenance"] == manifest_events[marker["id"]]
        timeline = otio.adapters.read_from_file(str(build / OTIO_FILENAME))
        for actual, expected in zip(timeline.tracks.markers, markers, strict=True):
            assert actual.name == expected["name"]
            assert actual.metadata["vera"] == expected
            assert actual.marked_range.start_time.to_frames() == expected["frame"]
            assert actual.marked_range.duration.to_frames() == 0
        if not historical:
            current_view = copy.deepcopy(package.view)
        else:
            assert current_view is not None
            expected_legacy = copy.deepcopy(current_view)
            for marker in expected_legacy["markers"]:
                marker["name"] = marker["note"]
            assert package.view == expected_legacy
        assert all((root / path).read_bytes() == raw for path, raw in before.items())
        assert sha256(attestation) == digest
        with pytest.raises(workflow_v2.WorkflowV2Error, match="digest mismatch"):
            workflow_v2.load_verified_package_v2(attestation, "0" * 64)


@pytest.mark.slow
@pytest.mark.parametrize(
    ("variant", "error"),
    [
        ("mixed-first", "delivery view differs from the exact v2 manifest projection"),
        ("mixed-second", "delivery view differs from the exact v2 manifest projection"),
        ("title", "delivery view differs from the exact v2 manifest projection"),
        ("note", "delivery view differs from the exact v2 manifest projection"),
        ("origin", "delivery view differs from the exact v2 manifest projection"),
        ("otio-name", "OTIO marker differs from delivery view"),
        ("otio-provenance", "OTIO marker differs from delivery view"),
    ],
)
def test_signed_authored_marker_rejects_rehashed_variants(
    tmp_path: Path,
    signed_marker_packages: tuple[Path, Path, str],
    variant: str,
    error: str,
) -> None:
    current, legacy, build_id = signed_marker_packages
    # Exercise both whole-view compatibility directions, and otherwise retain
    # the historical name projection while changing one independently bound fact.
    source = current if variant.startswith("mixed") else legacy
    root = tmp_path / "package"
    shutil.copytree(source, root)
    attestation = attest_package_v2(root, tmp_path / "original.json")
    digest = sha256(attestation)
    build = root / BUILD_DIRECTORY / build_id
    view_path = build / "delivery-view.json"
    otio_path = build / OTIO_FILENAME
    view = json.loads(view_path.read_text())
    timeline = otio.adapters.read_from_file(str(otio_path))
    marker = view["markers"][1 if variant == "mixed-second" else 0]
    if variant.startswith("mixed"):
        marker["name"] = marker["note"]
    elif variant == "title":
        marker["name"] = "Unrelated title"
    elif variant == "note":
        marker["note"] = "Truncated description"
    elif variant == "origin":
        marker["provenance"]["marker"]["supportingItemId"] = view["markers"][1][
            "provenance"
        ]["marker"]["supportingItemId"]

    for actual, expected in zip(timeline.tracks.markers, view["markers"], strict=True):
        actual.name = expected["name"]
        actual.metadata["vera"] = expected
    if variant == "otio-name":
        timeline.tracks.markers[0].name = "Unrelated title"
    elif variant == "otio-provenance":
        timeline.tracks.markers[0].metadata["vera"]["provenance"]["marker"][
            "supportingItemId"
        ] = view["markers"][1]["provenance"]["marker"]["supportingItemId"]
    view_path.write_bytes(canonical_json_bytes(view))
    otio.adapters.write_to_file(timeline, str(otio_path), adapter_name="otio_json")
    receipt_path = build / VERIFICATION_FILENAME
    receipt = json.loads(receipt_path.read_text())
    for path in (view_path, otio_path):
        receipt["fileHashes"][path.relative_to(root).as_posix()] = "sha256:" + sha256(
            path
        )
    receipt_path.write_bytes(canonical_json_bytes(receipt))

    # The original attestation cannot be reused, even with a rehashed receipt.
    with pytest.raises(workflow_v2.WorkflowV2Error, match="inventory changed"):
        workflow_v2.load_verified_package_v2(attestation, digest)
    # Nor may a new attestation sign the semantically corrupted whole package.
    with pytest.raises(V2PackageError, match=error):
        verify_v2_package(root)
    refused = tmp_path / "refused.json"
    with pytest.raises(V2PackageError, match=error):
        attest_package_v2(root, refused)
    assert not refused.exists()
    assert sha256(attestation) == digest


def test_authored_marker_whitespace_only_refuses_new_package(tmp_path: Path) -> None:
    case = make_package_case(tmp_path, scenario="editor-note-marker")
    origin = set_editor_note(case, " \r\n\t\u2003\n")
    with pytest.raises(
        V2PackageError, match=f"authored marker {origin} has no nonblank title line"
    ):
        case.build()
    assert not case.project_root.exists()


@pytest.mark.parametrize("mismatch", ["manifest-version", "report-version"])
def test_authored_marker_requires_exact_frozen_item_version(
    tmp_path: Path, mismatch: str
) -> None:
    case = make_package_case(tmp_path, scenario="editor-note-marker")
    origin = set_editor_note(case, "Title\nDetails", version=2)
    document = json.loads(case.document_path.read_text())
    dependencies = json.loads(case.dependencies_path.read_text())
    manifest = json.loads(case.manifest_path.read_text())
    report = json.loads(case.report_path.read_text())
    results = (
        manifest["supportingItemResults"]
        if mismatch == "manifest-version"
        else report["itemResults"]
    )
    next(result for result in results if result["itemId"] == origin)["version"] = 1
    _refresh_document_closure(document, dependencies, manifest, report)
    case.manifest_path.write_bytes(canonical_json_bytes(manifest))
    case.report_path.write_bytes(canonical_json_bytes(report))
    with pytest.raises(
        V2PackageError,
        match=f"authored marker {origin} differs from its frozen placed note",
    ):
        case.build()
    assert not case.project_root.exists()


def test_music_warning_marker_keeps_existing_projection() -> None:
    origin = "synthetic-music-span"
    text = "Music source ended early.\r\nRemaining audio is silent."
    event = {
        "eventId": _stable_id(f"music-warning:doc:{origin}:MUSIC_SOURCE_SHORTER"),
        "kind": "script_marker",
        "recordRange": {"startFrame": 24, "endFrame": 25},
        "provenance": {"documentId": "doc"},
        "marker": {"supportingItemId": origin, "text": text},
    }
    manifest = {
        "document": {"documentId": "doc"},
        "timeline": {"frameRate": {"numerator": 24, "denominator": 1}},
        "events": [event],
        "tracks": [],
        "sources": [],
        "composition": {},
    }
    view = _delivery_view(
        manifest,
        {},
        {},
        {},
        document={"id": "doc", "activeDraft": {"supportingItems": []}},
        report={"itemResults": []},
        validate=False,
    )
    assert view["markers"] == [
        {
            "id": event["eventId"],
            "frame": 24,
            "color": "YELLOW",
            "name": "Music warning",
            "note": text,
            "provenance": event,
        }
    ]


def test_named_section_markers_round_trip_without_frame_drift(tmp_path: Path) -> None:
    case = make_package_case(tmp_path, scenario="named-section-markers")
    document = json.loads(case.document_path.read_text())
    manifest = json.loads(case.manifest_path.read_text())
    sections = [b for b in document["activeDraft"]["blocks"] if b["type"] == "section"]
    events = [e for e in manifest["events"] if e["kind"] == "script_marker"]
    built = case.build()
    verified = verify_v2_package(case.project_root)
    root = case.project_root / BUILD_DIRECTORY / built.build_id
    view = json.loads((root / "delivery-view.json").read_text())
    path = root / OTIO_FILENAME
    timeline = otio.adapters.read_from_file(str(path))

    assert verified.build_id == built.build_id
    assert verified.marker_count == 2
    assert verified.event_count == 3
    assert [m.name for m in timeline.tracks.markers] == ["Opening — 第一章", "Closing"]
    assert [m.marked_range.start_time.to_frames() for m in timeline.tracks.markers] == [
        0,
        144,
    ]
    assert len(sections) == len(events) == len(view["markers"]) == 2
    for section, event, marker, actual, frame in zip(
        sections,
        events,
        view["markers"],
        timeline.tracks.markers,
        [0, 144],
        strict=True,
    ):
        assert event["provenance"]["blockId"] == section["id"]
        assert event["marker"] == {
            "supportingItemId": section["id"],
            "text": section["title"],
        }
        assert event["recordRange"] == {"startFrame": frame, "endFrame": frame + 1}
        assert marker == {
            "id": event["eventId"],
            "frame": frame,
            "name": section["title"],
            "note": section["title"],
            "color": "YELLOW",
            "provenance": event,
        }
        assert actual.metadata["vera"] == marker
        assert actual.marked_range.duration.to_frames() == 0
    assert view["timeline"]["durationFrames"] == 168

    # A rehashed OTIO with a shifted marker must still fail semantic readback.
    actual = timeline.tracks.markers[1]
    actual.marked_range = otio.opentime.TimeRange(
        otio.opentime.RationalTime(145, 24), actual.marked_range.duration
    )
    otio.adapters.write_to_file(timeline, str(path), adapter_name="otio_json")
    receipt_path = root / VERIFICATION_FILENAME
    receipt = json.loads(receipt_path.read_text())
    receipt["fileHashes"][
        (Path(BUILD_DIRECTORY) / built.build_id / OTIO_FILENAME).as_posix()
    ] = "sha256:" + sha256(path)
    receipt_path.write_bytes(canonical_json_bytes(receipt))
    with pytest.raises(V2PackageError, match="OTIO marker differs from delivery view"):
        verify_v2_package(case.project_root)


def test_public_root_child_overlay_return_package_round_trip_without_source_audio(
    tmp_path: Path,
) -> None:
    case = make_package_case(tmp_path, scenario="root-child-overlay-return")

    built = case.build()
    verified = verify_v2_package(case.project_root)
    build_root = case.project_root / BUILD_DIRECTORY / built.build_id
    view = json.loads((build_root / "delivery-view.json").read_text())
    timeline = otio.adapters.read_from_file(str(build_root / OTIO_FILENAME))
    topology_events = {(event["kind"], event["trackId"]) for event in view["events"]}

    assert verified.event_count == 4
    assert {
        ("primary_visual", "video-root"),
        ("primary_visual", "video-child"),
        ("overlay_visual", "video-overlay"),
    } <= topology_events
    assert view["composition"]["returns"][0]["recordFrame"] == 48
    assert view["composition"]["returns"][0]["emitsNewSourceEvent"] is False
    track_ids = [track.metadata["vera"]["track_id"] for track in timeline.tracks]
    assert track_ids == [
        "video-root",
        "video-child",
        "video-overlay",
        "placeholder",
        "presenter",
        "markers",
        "narration",
    ]
    clips = [
        child
        for track in timeline.tracks
        for child in track
        if isinstance(child, otio.schema.Clip)
    ]
    assert any(
        clip.metadata["vera"]["v2_event"]["trackRole"] == "child" for clip in clips
    )


@pytest.mark.parametrize(
    ("scenario", "policy", "gain_db"),
    [
        ("source-audio-quiet", "quiet", -18),
        ("source-audio-full", "full", 0),
    ],
)
def test_public_package_build_verifies_aligned_source_audio(
    tmp_path: Path, scenario: str, policy: str, gain_db: int
) -> None:
    case = make_package_case(tmp_path, scenario=scenario)

    built = case.build()
    verified = verify_v2_package(case.project_root)
    build_root = case.project_root / BUILD_DIRECTORY / built.build_id
    view = json.loads((build_root / "delivery-view.json").read_text())
    audio_event = next(
        event for event in view["events"] if event["kind"] == "source_audio"
    )

    assert verified.event_count == 2
    assert verified.media_count == 2
    assert audio_event["gainDb"] == gain_db
    assert audio_event["v2Event"]["audio"]["audioPolicy"] == policy
    assert audio_event["sourceRange"] == {"startFrame": 0, "durationFrames": 240}


def test_public_package_build_preserves_no_source_audio_case(tmp_path: Path) -> None:
    case = make_package_case(tmp_path, scenario="source-audio-no")

    built = case.build()
    verified = verify_v2_package(case.project_root)
    build_root = case.project_root / BUILD_DIRECTORY / built.build_id
    view = json.loads((build_root / "delivery-view.json").read_text())

    assert verified.event_count == 1
    assert all(event["kind"] != "source_audio" for event in view["events"])


def test_package_build_and_verification_accept_occurrences_sharing_a_preparation(
    tmp_path: Path,
) -> None:
    case = make_package_case(tmp_path, scenario="shared-preparation")

    case.build()
    verified = verify_v2_package(case.project_root)
    manifest = json.loads(case.manifest_path.read_text())
    report = json.loads(case.report_path.read_text())
    media_sources = [
        source for source in manifest["sources"] if "mediaReferenceId" in source
    ]

    assert verified.event_count == 3
    assert len(media_sources) == 1
    assert len(manifest["preparationBindings"]) == 1
    assert len(report["mediaPreparation"]["requirements"]) == 1
    assert len(report["sourceSufficiency"]) == 2
    assert len(report["eventResults"]) == 3


def test_package_refuses_shared_preparation_with_conflicting_occurrence_identity(
    tmp_path: Path,
) -> None:
    case = make_package_case(tmp_path, scenario="shared-preparation")
    dependencies = json.loads(case.dependencies_path.read_text())
    first_occurrence = dependencies["occurrenceResolutions"][0]
    first_occurrence["sourceSnapshot"]["snapshotId"] = (
        "00000000-0000-4000-8000-000000000200"
    )
    case.dependencies_path.write_bytes(canonical_json_bytes(dependencies))
    report = json.loads(case.report_path.read_text())
    report["dependenciesHash"] = _compiler_hash(dependencies)
    case.report_path.write_bytes(canonical_json_bytes(report))

    with pytest.raises(V2PackageError, match="input mapping is stale"):
        case.build()

    assert not case.project_root.exists()


def test_public_package_build_refuses_cross_track_source_audio_overlap(
    tmp_path: Path,
) -> None:
    case = make_package_case(tmp_path, scenario="source-audio-overlap")

    with pytest.raises(V2PackageError, match="enabled source-audio events overlap"):
        case.build()

    assert not case.project_root.exists()


def test_package_renders_and_binds_authored_intentional_slate(tmp_path: Path) -> None:
    case = make_package_case(tmp_path, scenario="intentional-slate")

    built = case.build()
    verified = verify_v2_package(case.project_root)
    build_root = case.project_root / BUILD_DIRECTORY / built.build_id
    view = json.loads((build_root / "delivery-view.json").read_text())
    slate_event = next(
        event for event in view["events"] if event["kind"] == "placeholder"
    )

    assert verified.event_count == 1
    assert slate_event["pictureTreatment"] == {
        "kind": "slate",
        "purpose": "intentional",
        "text": "Intentional slate",
    }
    slate_source = next(
        source for source in view["sources"] if source["id"] == slate_event["sourceId"]
    )
    slate_path = case.project_root / slate_source["path"]
    assert hashlib.sha256(slate_path.read_bytes()).hexdigest() == slate_source[
        "contentHash"
    ].removeprefix("sha256:")


def test_build_rejects_preparation_status_mismatch_for_empty_binding_set(
    tmp_path: Path,
) -> None:
    case = make_package_case(tmp_path, scenario="intentional-slate")
    report = json.loads(case.report_path.read_text())
    report["mediaPreparation"]["status"] = "complete"
    case.report_path.write_bytes(canonical_json_bytes(report))

    with pytest.raises(
        V2PackageError,
        match="build report media preparation does not cover the exact binding set",
    ):
        case.build()

    assert not case.project_root.exists()


def test_root_child_overlay_same_track_overlap_is_refused() -> None:
    fixture = Path(__file__).parent / "data/authoring_v2/issue_173/compiler"
    stem = fixture / "root-child-overlay-return"
    inputs = json.loads(Path(f"{stem}.input.golden.json").read_text())
    manifest = json.loads(Path(f"{stem}.manifest.golden.json").read_text())
    _close_test_mapping_hashes(inputs["dependencies"], manifest)
    overlay = copy.deepcopy(
        next(event for event in manifest["events"] if event["kind"] == "overlay_visual")
    )
    overlay["eventId"] = "00000000-0000-4000-8000-000000000099"
    manifest["events"].append(overlay)

    with pytest.raises(V2PackageError, match="overlap on video-overlay"):
        _validate_manifest_semantics(
            inputs["document"], inputs["dependencies"], manifest
        )


@pytest.mark.parametrize(
    ("where", "reason"),
    [
        ("event", "prepared pages and the clips that play in them differ"),
        ("script", "plays inside a YouTube page it was not built with"),
    ],
)
def test_clip_inside_a_youtube_page_is_never_packaged_as_plain_footage(
    where: str, reason: str
) -> None:
    fixture = Path(__file__).parent / "data/authoring_v2/issue_173/compiler"
    stem = fixture / "flat"
    inputs = json.loads(Path(f"{stem}.input.golden.json").read_text())
    manifest = json.loads(Path(f"{stem}.manifest.golden.json").read_text())
    _close_test_mapping_hashes(inputs["dependencies"], manifest)
    _validate_manifest_semantics(inputs["document"], inputs["dependencies"], manifest)
    if where == "event":
        event = next(
            item for item in manifest["events"] if item["kind"] == "primary_visual"
        )
        event["youtubePageComposite"] = {"version": 1}
    else:
        row = inputs["document"]["activeDraft"]["blocks"][0]
        payload = row["primaryVisualSequence"]["slots"][0]["payload"]
        payload["youtubePresentation"] = {"enabled": True}

    with pytest.raises(V2PackageError, match=reason):
        _validate_manifest_semantics(
            inputs["document"], inputs["dependencies"], manifest
        )


def test_build_rejects_stale_preparation_inputs(tmp_path: Path) -> None:
    case = make_package_case(tmp_path)
    receipt_path = next(iter(case.preparation_paths.values()))
    receipt = json.loads(receipt_path.read_text())
    receipt["inputs"]["profile"]["profileVersion"] = "stale synthetic profile"
    receipt_path.write_bytes(canonical_json_bytes(receipt))

    with pytest.raises(V2PackageError, match="input mapping is stale"):
        case.build()

    assert not case.project_root.exists()


@pytest.mark.parametrize(("policy", "gain_db"), [("quiet", -18), ("full", 0)])
def test_delivery_view_maps_44100_source_samples_to_verified_wav(
    policy: str, gain_db: int
) -> None:
    fixture = (
        Path(__file__).parent
        / "data/authoring_v2/issue_173/compiler/selected-clip-ntsc.manifest.golden.json"
    )
    manifest_data = json.loads(fixture.read_text())
    event = copy.deepcopy(
        next(
            event
            for event in manifest_data["events"]
            if event["kind"] == "source_audio"
        )
    )
    event["recordRange"] = {"startFrame": 0, "endFrame": 25}
    event["audio"].update(
        {
            "audioPolicy": policy,
            "gainDb": gain_db,
            "sampleRange": {"startFrame": 44100, "endFrame": 88200},
        }
    )
    event["sourceTimeMapping"]["sourceFrameMap"]["sourceAudioStreamMappings"][0][
        "sampleRate"
    ] = 44100
    binding = {"syntheticBinding": True}
    event["preparationBindingHash"] = _compiler_hash(binding)
    wav_probe = {
        "streams": [{"codec_name": "pcm_s24le", "sample_rate": "48000", "channels": 1}]
    }
    audio_record = {
        "probe": wav_probe,
        "resampledFirstSample": 48000,
        "decodedSamples": 48000,
    }
    preparation = _Preparation(
        "prep:source-audio", {"binding": binding, "audio": audio_record}, b"", "", ""
    )
    event_id = event["eventId"]
    artifact = _InputArtifact(
        f"event:{event_id}",
        Path("."),
        f"Media/Resolved/{event_id}.wav",
        "sha256:" + "1" * 64,
        "audio",
    )
    manifest = {
        "timeline": {
            "frameRate": {"numerator": 25, "denominator": 1},
            "startFrame": 0,
            "durationFrames": 25,
        },
        "tracks": [
            {
                "id": event["trackId"],
                "index": 1,
                "kind": "audio",
                "name": "Source audio",
            }
        ],
        "sources": [],
        "events": [event],
        "composition": {},
    }

    view = _delivery_view(
        manifest,
        {},
        {preparation.requirement_key: preparation},
        {artifact.key: artifact},
        document={},
        report={},
        validate=False,
    )

    assert view["events"][0]["sourceRange"] == {
        "startFrame": 0,
        "durationFrames": 25,
    }
    assert view["events"][0]["gainDb"] == gain_db
    assert view["events"][0]["v2Event"]["audio"]["audioPolicy"] == policy


@pytest.mark.slow
def test_picture_transition_package_trims_generated_pcm_handles(tmp_path: Path) -> None:
    """Prepared WAV may contain audible handles; the placed range must not."""
    source = generate_synthetic_media(
        tmp_path / "source",
        extension=".mov",
        rate=Fraction(24),
        frame_count=144,
        flash_frames=(12, 16, 24, 48, 72, 120, 128, 132),
        mux_audio="pcm_s24le",
    )
    assert source.muxed_path is not None
    tools = MediaTools()
    inspection = inspect_media(
        source.muxed_path, video_stream_index=0, audio_stream_index=1, tools=tools
    )
    assert inspection.audio_hash is not None
    template = json.loads(
        (
            Path(__file__).parent
            / "data/authoring_v2/issue_173/compiler"
            / "selected-clip-ntsc.manifest.golden.json"
        ).read_text()
    )
    event = next(item for item in template["events"] if item["kind"] == "source_audio")
    event["audio"]["sampleRange"] = {"startFrame": 48000, "endFrame": 240000}
    event["audio"]["audioHash"] = inspection.audio_hash
    event["recordRange"] = {"startFrame": 96, "endFrame": 192}
    stream = event["sourceTimeMapping"]["sourceFrameMap"]["sourceAudioStreamMappings"][
        0
    ]
    stream.update({"sampleRate": 48000, "audioHash": inspection.audio_hash})
    with wave.open(str(source.audio_path), "rb") as original:
        original.setpos(48000)
        expected = original.readframes(192000)
    assert any(expected)

    # Cut, centered Swish and centered Dissolve/Wipe, outgoing and incoming.
    for pre, post in [(0, 0), (0, 8), (8, 0), (0, 12), (12, 0)]:
        attempt = tmp_path / f"prep-{pre}-{post}"
        attempt.mkdir()
        geometry = preparation_geometry(
            source_rate=Fraction(24),
            target_rate=Fraction(24),
            origin_frame=0,
            lower_frame=0,
            upper_frame=144,
            in_frame=24,
            duration=Fraction(4),
            pre_handle=Fraction(pre, 24),
            post_handle=Fraction(post, 24),
        )
        audio = _prepare_audio(
            source.muxed_path, attempt, inspection, geometry, "verified_reuse", tools
        )
        assert audio is not None
        assert audio["sourceFirstSample"] == (24 - pre) * 2000
        assert audio["sourceExclusiveSample"] == (120 + post) * 2000
        assert audio["decodedSamples"] == (96 + pre + post) * 2000
        binding = {"syntheticBinding": [pre, post]}
        event["preparationBindingHash"] = _compiler_hash(binding)
        prep = _Preparation(
            "prep:source-audio", {"binding": binding, "audio": audio}, b"", "", ""
        )
        event_id = event["eventId"]
        artifact = _InputArtifact(
            f"event:{event_id}",
            attempt / "audio.wav",
            f"Media/Resolved/{event_id}.wav",
            audio["contentHash"],
            "audio",
        )
        manifest = {
            "timeline": {
                "frameRate": {"numerator": 24, "denominator": 1},
                "startFrame": 0,
                "durationFrames": 192,
            },
            "tracks": [
                {
                    "id": event["trackId"],
                    "index": 1,
                    "kind": "audio",
                    "name": "Source audio",
                }
            ],
            "sources": [],
            "events": [event],
            "composition": {},
        }
        view = _delivery_view(
            manifest,
            {},
            {prep.requirement_key: prep},
            {artifact.key: artifact},
            document={},
            report={},
            validate=False,
        )
        native = view["events"][0]["sourceRange"]
        assert native == {"startFrame": pre, "durationFrames": 96}
        with wave.open(str(artifact.origin), "rb") as pcm:
            if pre:
                assert any(pcm.readframes(pre * 2000))
            pcm.setpos(native["startFrame"] * 2000)
            assert pcm.readframes(native["durationFrames"] * 2000) == expected
            if post:
                assert any(pcm.readframes(post * 2000))
        # Expanding the signed interval to include handles cannot silently
        # retain the original record duration.
        if pre or post:
            altered = copy.deepcopy(event)
            altered["audio"]["sampleRange"] = {
                "startFrame": audio["sourceFirstSample"],
                "endFrame": audio["sourceExclusiveSample"],
            }
            with pytest.raises(V2PackageError, match="duration differs"):
                _source_audio_range(altered, prep, Fraction(24))


def test_source_audio_refuses_fractional_timeline_frame_mapping() -> None:
    fixture = (
        Path(__file__).parent
        / "data/authoring_v2/issue_173/compiler/selected-clip-ntsc.manifest.golden.json"
    )
    manifest_data = json.loads(fixture.read_text())
    event = copy.deepcopy(
        next(
            event
            for event in manifest_data["events"]
            if event["kind"] == "source_audio"
        )
    )
    event["recordRange"] = {"startFrame": 0, "endFrame": 24}
    event["audio"]["sampleRange"] = {"startFrame": 44100, "endFrame": 88200}
    event["sourceTimeMapping"]["sourceFrameMap"]["sourceAudioStreamMappings"][0][
        "sampleRate"
    ] = 44100
    preparation = _Preparation(
        "prep:source-audio",
        {
            "audio": {
                "probe": {
                    "streams": [
                        {
                            "codec_name": "pcm_s24le",
                            "sample_rate": "48000",
                            "channels": 1,
                        }
                    ]
                },
                "resampledFirstSample": 48000,
                "decodedSamples": 48000,
            }
        },
        b"",
        "",
        "",
    )

    with pytest.raises(V2PackageError, match="does not map to exact timeline frames"):
        _source_audio_range(event, preparation, Fraction(24000, 1001))


def test_verify_checks_otio_metadata_after_receipt_hash_rebinding(
    tmp_path: Path,
) -> None:
    case = make_package_case(tmp_path)
    created = case.build()
    package_root = case.project_root / BUILD_DIRECTORY / created.build_id
    otio_path = package_root / OTIO_FILENAME
    timeline = otio.adapters.read_from_file(str(otio_path))
    clip = timeline.tracks[0][0]
    clip.metadata["vera"]["v2_event"] = {"tampered": True}
    otio.adapters.write_to_file(timeline, str(otio_path))

    receipt_path = package_root / VERIFICATION_FILENAME
    receipt = json.loads(receipt_path.read_text())
    package_relative_path = (
        Path(BUILD_DIRECTORY) / created.build_id / OTIO_FILENAME
    ).as_posix()
    receipt["fileHashes"][package_relative_path] = (
        "sha256:" + hashlib.sha256(otio_path.read_bytes()).hexdigest()
    )
    receipt_path.write_bytes(canonical_json_bytes(receipt))

    with pytest.raises(
        V2PackageError, match=r"OTIO event .* differs from delivery view"
    ):
        verify_v2_package(case.project_root)


def test_build_rejects_symlinked_output_ancestor_before_creating_files(
    tmp_path: Path,
) -> None:
    case = make_package_case(tmp_path)
    real_parent = tmp_path / "real-parent"
    real_parent.mkdir()
    linked_parent = tmp_path / "linked-parent"
    linked_parent.symlink_to(real_parent, target_is_directory=True)
    case.project_root = linked_parent / "v2-project"

    with pytest.raises(V2PackageError, match="symbolic link"):
        case.build()

    assert list(real_parent.iterdir()) == []


def test_build_preserves_failed_staging_for_inspection(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import vera_timeline_agent.v2_package as package_module

    case = make_package_case(tmp_path)

    def fail_after_staging(staging: Path, **kwargs: object) -> None:
        marker = staging / "partial-evidence.txt"
        marker.write_text("synthetic interrupted package build")
        raise V2PackageError("synthetic staging failure")

    monkeypatch.setattr(package_module, "_build_staging", fail_after_staging)

    with pytest.raises(V2PackageError, match="partial package retained at") as error:
        case.build()

    retained = Path(str(error.value).rsplit(" at ", maxsplit=1)[-1])
    assert (retained / "partial-evidence.txt").read_text() == (
        "synthetic interrupted package build"
    )


def _close_test_mapping_hashes(
    dependencies: dict[str, Any], manifest: dict[str, Any]
) -> None:
    """Rebind the accepted topology fixture's historical placeholder hashes."""
    bindings_by_requirement = {}
    for binding in manifest["preparationBindings"]:
        mapping = binding["timeMapping"]
        mapping["mappingHash"] = identity_hash(
            {key: value for key, value in mapping.items() if key != "mappingHash"}
        )
        bindings_by_requirement[binding["requirementKey"]] = binding
    dependencies["preparedMedia"] = copy.deepcopy(manifest["preparationBindings"])

    sources = {source["id"]: source for source in manifest["sources"]}
    for source in sources.values():
        if "narrationAudio" in source:
            continue
        binding = bindings_by_requirement[source["preparationRequirementKey"]]
        source["sourceTimeMapping"] = copy.deepcopy(binding["timeMapping"])
        source["sourceFrameMap"] = copy.deepcopy(
            binding["timeMapping"]["sourceFrameMap"]
        )
    for event in manifest["events"]:
        if event["kind"] not in {"primary_visual", "overlay_visual"}:
            continue
        source = sources[event["provenance"]["sourceId"]]
        binding = bindings_by_requirement[source["preparationRequirementKey"]]
        event["preparationBindingHash"] = _compiler_hash(binding)
        event["sourceTimeMapping"] = copy.deepcopy(binding["timeMapping"])


def test_presenter_crop_survives_manifest_and_delivery_projection() -> None:
    fixture = (
        Path(__file__).parent
        / "data/authoring_v2/issue_173/compiler/presenter-still-fallback"
    )
    manifest = json.loads(Path(f"{fixture}.manifest.golden.json").read_text())
    inputs = json.loads(Path(f"{fixture}.input.golden.json").read_text())
    report = json.loads(Path(f"{fixture}.report.golden.json").read_text())
    event = next(e for e in manifest["events"] if e["kind"] == "placeholder")
    treatment = event["pictureTreatment"]
    composition = treatment["composition"]
    crop = {"framing": "tight", "zoomPercent": 240, "centerX": 0.48, "centerY": 0.27}
    composition["presenterCrop"] = crop
    v2_package._validate_schema(
        manifest, "timeline-manifest-v2", "timeline manifest v2"
    )
    event_id = event["eventId"]
    source = manifest["sources"][0]
    artifacts = {
        f"event:{event_id}": _InputArtifact(
            f"event:{event_id}",
            Path("."),
            f"Media/Resolved/{event_id}.png",
            treatment["reference"]["contentHash"],
            "still",
        ),
        f"source:{source['id']}": _InputArtifact(
            f"source:{source['id']}",
            Path("."),
            f"Media/Narration/{source['id']}.wav",
            source["narrationAudio"]["audioHash"],
            "audio",
        ),
    }
    view = _delivery_view(
        manifest,
        inputs["dependencies"],
        {},
        artifacts,
        document=inputs["document"],
        report=report,
    )
    projected = next(e for e in view["events"] if e["id"] == event_id)
    assert projected["pictureTreatment"]["composition"]["presenterCrop"] == crop
    assert projected["v2Event"]["pictureTreatment"] == treatment
    assert workflow_v2._picture_supported(
        "placeholder", projected["pictureTreatment"], "still"
    )
    assert workflow_v2._native_otio_has_unqualified_plain_stills(view)
    tampered = copy.deepcopy(view)
    tampered_event = next(e for e in tampered["events"] if e["id"] == event_id)
    tampered_event["pictureTreatment"]["composition"]["presenterCrop"]["centerX"] = 0.1
    with pytest.raises(
        V2PackageError, match="differs from the exact v2 manifest projection"
    ):
        v2_package._validate_delivery_view(
            manifest,
            inputs["dependencies"],
            tampered,
            {},
            artifacts,
            document=inputs["document"],
            report=report,
        )
    composition["presenterCrop"] = {**crop, "zoomPercent": 301}
    with pytest.raises(V2PackageError):
        v2_package._validate_schema(
            manifest, "timeline-manifest-v2", "timeline manifest v2"
        )
    assert not workflow_v2._picture_supported("placeholder", treatment, "still")


def _trimmed_narration_case(tmp_path: Path, start: int, end: int) -> PackageCase:
    case = make_package_case(tmp_path, scenario="still-credit")
    manifest = json.loads(case.manifest_path.read_text())
    report = json.loads(case.report_path.read_text())
    event = next(e for e in manifest["events"] if e["kind"] == "narration")
    event["sourceRange"] = {"startFrame": start, "endFrame": end}
    event["recordRange"]["endFrame"] = 84
    result = next(r for r in report["eventResults"] if r["eventId"] == event["eventId"])
    result["recordRange"] = event["recordRange"]
    report["manifest"]["contentHash"] = _compiler_hash(manifest)
    case.manifest_path.write_bytes(canonical_json_bytes(manifest))
    case.report_path.write_bytes(canonical_json_bytes(report))

    return case


@pytest.mark.parametrize(
    "start,end,message",
    [
        (13, 97, "exceeds its verified audio asset"),
        (12, 95, "duration differs from record"),
    ],
)
def test_invalid_narration_trim_rejected(
    tmp_path: Path, start: int, end: int, message: str
) -> None:
    case = _trimmed_narration_case(tmp_path, start, end)
    with pytest.raises(V2PackageError, match=message):
        case.build()


def test_narration_head_trim_survives_otio_build(tmp_path: Path) -> None:
    case = _trimmed_narration_case(tmp_path, 12, 96)
    built = case.build()
    root = case.project_root / BUILD_DIRECTORY / built.build_id
    timeline = otio.adapters.read_from_file(str(root / OTIO_FILENAME))
    clip = next(
        c
        for c in timeline.find_clips()
        if c.metadata["vera"]["event_kind"] == "narration"
    )
    assert clip.source_range.start_time.to_frames() == 12
    assert clip.source_range.duration.to_frames() == 84
    verify_v2_package(case.project_root)
