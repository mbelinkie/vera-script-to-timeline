"""Generated authorized logged cut through the shared Dialogue package path."""

from __future__ import annotations

import copy
import hashlib
import io
import json
import struct
import subprocess
import sys
import wave
from pathlib import Path
from typing import Any

import pytest
from issue177_package_fixture import make_package_case
from test_prep_media_research import (
    CLIP_ID,
    PROJECT_ID,
    VIDEO_ID,
    _catalog_record,
    _cut_response,
    _generated_audio_cut,
    _serve,
    _ServerState,
    _snapshot,
)
from vera_timeline_agent import prep_media_inputs, workflow_v2
from vera_timeline_agent.build_jobs import BuildJobError
from vera_timeline_agent.build_timeline_once import (
    BuildOptions,
    StageTimings,
    compile_prepared,
    package_compiled,
)
from vera_timeline_agent.music_input import DEFAULT_ROW_AUDIO_TREATMENT
from vera_timeline_agent.prep_media import prepare_project
from vera_timeline_agent.research_authoring_media import (
    saved_audio_peaks,
    saved_audio_range_preview,
    saved_clip_audio_duration,
)
from vera_timeline_agent.research_music import (
    _artifact_path,
    _logged_clip_source_pin,
    locate_research_music,
    prepare_clip_audio,
    prepare_selection,
)
from vera_timeline_agent.v2_package import _compiler_hash


def test_saved_clip_audio_duration_without_frozen_binding(tmp_path: Path) -> None:
    project_id = "20000000-0000-4000-8000-000000000001"
    cue_id = "20000000-0000-4000-8000-000000000002"
    snapshot = _snapshot()
    snapshot["loggedSelection"]["exportStartMs"] = 1000
    snapshot["loggedSelection"]["exportEndMs"] = 2000
    evidence = {"snapshot": snapshot, "firstSample": 48000, "endSample": 96000}
    stream = io.BytesIO()
    with wave.open(stream, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(48000)
        wav.writeframes(b"\0\0" * 48000)
    data = stream.getvalue()
    source = _logged_clip_source_pin(
        project_id, evidence, "sha256:" + hashlib.sha256(data).hexdigest()
    )
    path = _artifact_path(tmp_path, project_id, source["artifactId"])
    path.parent.mkdir(parents=True)
    path.write_bytes(data)
    cue = {"id": cue_id, "role": "dialogue", "source": source, "settings": {}}
    document = {"id": project_id, "projectId": project_id, "rowAudioSpans": [cue]}
    request = {"document": document, "cueId": cue_id}
    assert saved_clip_audio_duration(tmp_path, request) == {"durationSamples": 48000}
    assert document["rowAudioSpans"] == [cue]
    path.unlink()
    with pytest.raises(BuildJobError, match="missing"):
        saved_clip_audio_duration(tmp_path, request)


def test_saved_audio_preview_uses_delivered_range_gain_and_fades(
    tmp_path: Path,
) -> None:
    project_id = "20000000-0000-4000-8000-000000000001"
    cue_id = "20000000-0000-4000-8000-000000000002"
    snapshot = _snapshot()
    snapshot["loggedSelection"]["exportStartMs"] = 1000
    snapshot["loggedSelection"]["exportEndMs"] = 2000
    evidence = {"snapshot": snapshot, "firstSample": 48000, "endSample": 96000}
    stream = io.BytesIO()
    with wave.open(stream, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(48000)
        wav.writeframes(
            struct.pack("<h", 1000) * 12000 + struct.pack("<h", 10000) * 36000
        )
    data = stream.getvalue()
    source = _logged_clip_source_pin(
        project_id, evidence, "sha256:" + hashlib.sha256(data).hexdigest()
    )
    path = _artifact_path(tmp_path, project_id, source["artifactId"])
    path.parent.mkdir(parents=True)
    path.write_bytes(data)
    (tmp_path / "media-paths.json").write_text("{}")
    cue = {"id": cue_id, "role": "dialogue", "source": source, "settings": {}}
    document = {"id": project_id, "projectId": project_id, "rowAudioSpans": [cue]}
    request = {
        "document": document,
        "cueId": cue_id,
        "preparedInputs": str(tmp_path),
        "geometry": {
            "frameRate": {"numerator": 24, "denominator": 1},
            "sourceRange": {"startFrame": 6, "endFrame": 18},
            "fadeInFrames": 2,
            "fadeOutFrames": 2,
            "gainDb": -20,
        },
    }
    output = saved_audio_range_preview(tmp_path, request)
    with wave.open(io.BytesIO(output), "rb") as wav:
        assert wav.getnframes() == 24000
        samples = struct.unpack("<24000h", wav.readframes(24000))
    assert samples[0] == samples[-1] == 0
    assert samples[2000] == 500
    assert samples[12000] == 1000
    assert samples[21999] == 500
    # The waveform is the file itself, without this cue's gain and fades.
    peaks = struct.unpack("<960b", saved_audio_peaks(tmp_path, request))
    assert set(peaks[:240]) == {4}
    assert set(peaks[240:]) == {39}
    # A project that was never built has no prepared inputs; the file is the same one.
    unbuilt = {key: value for key, value in request.items() if key != "preparedInputs"}
    assert saved_audio_peaks(tmp_path, unbuilt) == saved_audio_peaks(tmp_path, request)
    assert saved_audio_range_preview(tmp_path, unbuilt) == output
    path.write_bytes(data[:-2] + b"\x00\x00")
    with pytest.raises(BuildJobError, match="bytes changed"):
        saved_audio_range_preview(tmp_path, request)
    with pytest.raises(BuildJobError, match="bytes changed"):
        saved_audio_peaks(tmp_path, request)


@pytest.mark.slow
@pytest.mark.parametrize(
    "mixed", [False, True], ids=["logged-dialogue", "mixed-five-uses"]
)
def test_logged_clip_audio_preparation_and_signed_dialogue_package(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mixed: bool
) -> None:
    case = make_package_case(
        tmp_path, scenario="root-child-overlay-return", recompile_ready=True
    )
    document = json.loads(case.document_path.read_text())
    dependencies = json.loads(case.dependencies_path.read_text())
    baseline = json.loads(case.manifest_path.read_text())
    snapshot = _snapshot()
    snapshot["video"].update(
        canonicalUrl=f"https://www.youtube.com/watch?v={VIDEO_ID}",
        title="Generated logged clip",
    )
    snapshot["englishText"] = "Generated caption"
    snapshot["loggedSelection"].update(
        firstSegmentId="20000000-0000-4000-8000-000000000010",
        lastSegmentId="20000000-0000-4000-8000-000000000011",
        transcriptStartMs=12000,
        transcriptEndMs=14000,
        exportEndMs=14000,
        text="Generated caption",
        timingPrecision="cue",
    )
    export = tmp_path / "exports"
    export.mkdir()
    generated = _generated_audio_cut(tmp_path / "generated", snapshot)
    state = _ServerState(
        [_catalog_record(snapshot)],
        cut_body=_cut_response(export),
        package_path=export / f"{CLIP_ID}-v7",
        package_source=generated,
    )
    project_root = tmp_path / "project"
    media = project_root / "Media"
    media.mkdir(parents=True)
    monkeypatch.setenv("VERA_RESEARCH_BEARER", "synthetic-test-bearer")
    with _serve(state) as origin:
        prepared = prepare_clip_audio(
            media,
            export,
            {"projectId": document["projectId"], "pin": snapshot},
            research_origin=origin,
            catalog_origin=origin,
        )
    assert state.catalog_reads == 2
    source = prepared["source"]
    evidence = source["researchClipAudio"]
    assert evidence["snapshot"] == snapshot
    assert (evidence["firstSample"], evidence["endSample"]) == (6000, 102000)
    assert prepared["durationSamples"] == 96000
    row = document["activeDraft"]["blocks"][0]
    cue_id = "20000000-0000-4000-8000-000000000020"

    def anchor(index: int, affinity: str) -> dict[str, Any]:
        token = row["tokens"][index]
        return {
            "kind": "word",
            "anchor": {
                "blockId": row["id"],
                "tokenId": token["id"],
                "quotedWord": token["value"],
                "anchorVersion": row["version"],
                "affinity": affinity,
            },
        }

    document["rowAudioSpans"] = [
        {
            "id": cue_id,
            "role": "dialogue",
            "startRowId": row["id"],
            "endRowId": row["id"],
            "source": source,
            "timing": {
                "sourceInFrame": 0,
                "sourceOutFrame": 48,
                "timelineIn": anchor(0, "before"),
                "timelineOut": anchor(1, "after"),
            },
            "settings": {"gainDb": -6, "narrationOverlapAcknowledged": True},
        }
    ]
    paths = {key: str(path) for key, path in case.media_paths.items()}
    original_paths = set(paths)
    assert locate_research_music(document, media, paths)
    (locator,) = set(paths) - original_paths
    with wave.open(paths[locator], "rb") as wav:
        assert (wav.getframerate(), wav.getnchannels(), wav.getnframes()) == (
            48000,
            1,
            96000,
        )
    altered = copy.deepcopy(document)
    altered["rowAudioSpans"][0]["source"]["researchClipAudio"]["snapshot"][
        "clipVersion"
    ] += 1
    bad_document = altered
    bad_document.pop("liveContentHash")
    bad_document["liveContentHash"] = _compiler_hash(bad_document)
    bad_dependencies = copy.deepcopy(dependencies)
    bad_dependencies["document"]["contentHash"] = bad_document["liveContentHash"]
    bad_inputs = tmp_path / "bad-inputs"
    bad_inputs.mkdir()
    (bad_inputs / "script.json").write_text(json.dumps(bad_document))
    (bad_inputs / "compiler-dependencies.json").write_text(json.dumps(bad_dependencies))
    (bad_inputs / "media-paths.json").write_text(json.dumps(paths))
    (bad_inputs / "preparation-paths.json").write_text(
        json.dumps({key: str(path) for key, path in case.preparation_paths.items()})
    )
    with pytest.raises(BuildJobError, match="provenance"):
        prepare_project(
            bad_inputs / "script.json",
            bad_inputs,
            project_root,
            acquire=lambda _: None,
            narration=lambda *_: None,
            report=lambda _: None,
        )
    expected = {cue_id: ("dialogue-a8", 0, 48, 0, 48, source)}
    if mixed:
        # Two adjacent Dialogue uses on A8, with independent Music, Effects and
        # Ambience on their own lanes. Reuse the exact kept WAV preparation
        # and locator; the role belongs to the occurrence, not the artifact.
        logged_cue = document["rowAudioSpans"][0]
        del logged_cue["timing"]["sourceOutFrame"]
        logged_cue["timing"]["timelineOut"] = anchor(0, "after")
        logged_cue["settings"] = {
            "gainDb": -9,
            "level": "low",
            "fadeInMs": 125,
            "fadeOutMs": 0,
            "overlapPolicy": "allow_overlap",
        }
        expected[cue_id] = ("dialogue-a8", 0, 24, 0, 24, source)
        raw = Path(paths[locator]).read_bytes()
        for index, (role, start, end, duration, gain) in enumerate(
            [
                ("music", 0, 48, 2000, -12),
                ("ambience", 0, 48, 2000, -18),
                ("effects", 24, 48, 1000, -12),
                ("dialogue", 24, 48, 1000, -6),
            ],
            start=1,
        ):
            occurrence_id = f"20000000-0000-4000-8000-{30 + index:012d}"
            pin = {
                "researchProjectId": snapshot["researchProjectId"],
                "sourceId": f"20000000-0000-4000-8000-{40 + index:012d}",
                "itemId": f"20000000-0000-4000-8000-{50 + index:012d}",
                "itemVersion": 1,
                "sourceVersion": 1,
                "title": f"Generated {role}",
                "startMs": 0,
                "endMs": duration,
                "playbackHash": "sha256:" + hashlib.sha256(raw).hexdigest(),
            }
            kept = prepare_selection(
                media,
                {
                    "projectId": document["projectId"],
                    "selection": pin,
                    "mimeType": "audio/wav",
                },
                io.BytesIO(raw),
            )
            assert kept["durationSamples"] == duration * 48
            timing = {
                "sourceInFrame": 0,
                "timelineIn": anchor(start // 24, "before"),
            }
            if role in {"ambience", "dialogue"}:
                timing["timelineOut"] = anchor(end // 24 - 1, "after")
            if role != "ambience":
                timing["sourceOutFrame"] = end - start
            # Speech saves no acknowledgment: Prep Media and the Build both warn.
            settings = {"gainDb": gain}
            span = {
                "id": occurrence_id,
                "startRowId": row["id"],
                "endRowId": row["id"],
                "source": kept["source"],
                "timing": timing,
                "settings": settings,
            }
            if role != "music":
                span["role"] = role
            document["rowAudioSpans"].append(span)
            lane_number = {"music": 5, "ambience": 6, "effects": 7, "dialogue": 8}[role]
            expected[occurrence_id] = (
                f"{role}-a{lane_number}",
                start,
                end,
                0,
                end - start,
                kept["source"],
            )
        assert locate_research_music(document, media, paths)
    document.pop("liveContentHash")
    document["liveContentHash"] = _compiler_hash(document)
    dependencies["document"]["contentHash"] = document["liveContentHash"]
    case.document_path.write_text(json.dumps(document))
    case.dependencies_path.write_text(json.dumps(dependencies))
    inputs = case.document_path.parent
    (inputs / "media-paths.json").write_text(json.dumps(paths))
    (inputs / "preparation-paths.json").write_text(
        json.dumps({key: str(path) for key, path in case.preparation_paths.items()})
    )
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    handoff = prepare_project(
        case.document_path,
        inputs,
        project_root,
        acquire=lambda _: None,
        narration=lambda *_: None,
        report=lambda _: None,
    )
    frozen = json.loads((handoff / "compiler-dependencies.json").read_bytes())
    prepared_paths = json.loads((handoff / "media-paths.json").read_bytes())
    assert frozen["musicBindings"][0]["source"] == source
    # Prep Media freezes the sound defaults; Build uses what it was handed.
    assert frozen["rowAudioTreatment"] == DEFAULT_ROW_AUDIO_TREATMENT
    assert prepared_paths[locator] == paths[locator]
    compiled = compile_prepared(
        BuildOptions(handoff / "script.json", tmp_path / "build", handoff)
    )
    package, _, _ = package_compiled(compiled, timings=StageTimings())
    if mixed:
        effective = compiled.music_resolution
        assert effective is not None
        assert effective.dependencies["rowAudioLowAttenuationDb"] == -15
    audio = [
        event
        for event in package.manifest["events"]
        if event["kind"] in {"row_audio", "music"}
    ]
    assert len(audio) == len(expected)
    for occurrence_id, geometry in expected.items():
        lane, start, end, source_start, source_end, pin = geometry
        binding = next(
            binding
            for binding in frozen["musicBindings"]
            if binding["spanId"] == occurrence_id
        )
        manifest_source = next(
            item
            for item in package.manifest["sources"]
            if (item.get("musicAudio") or {}).get("spanId") == occurrence_id
        )
        assert manifest_source["musicAudio"] == binding
        event = next(
            event
            for event in audio
            if event["provenance"]["sourceId"] == manifest_source["id"]
        )
        assert event["trackId"] == lane
        assert event["recordRange"] == {"startFrame": start, "endFrame": end}
        assert event["sourceRange"] == {
            "startFrame": source_start,
            "endFrame": source_end,
        }
        span = next(
            span for span in document["rowAudioSpans"] if span["id"] == occurrence_id
        )
        role = span.get("role", "music")
        delivery_event = next(
            item for item in package.view["events"] if item["id"] == event["eventId"]
        )
        assert event["kind"] == ("music" if role == "music" else "row_audio")
        assert event["trackRole"] == role
        assert event.get("pictureTreatment") is None
        assert event["music"]["audioHash"] == pin["contentHash"]
        gain = span["settings"]["gainDb"]
        if span["settings"].get("level") == "low":
            gain -= 15
            assert event["music"]["fadeInFrames"] == 3
            assert event["music"]["fadeOutFrames"] == 0
        assert event["music"]["gainDb"] == gain
        assert delivery_event["gainDb"] == gain
        assert manifest_source["musicAudio"]["source"] == pin
    unchanged_fields = ("eventId", "kind", "trackId", "recordRange", "sourceRange")
    assert [
        {key: event[key] for key in unchanged_fields}
        for event in package.manifest["events"]
        if event["kind"] not in {"row_audio", "music", "script_marker"}
    ] == [{key: event[key] for key in unchanged_fields} for event in baseline["events"]]

    # Every logged clip here plays over narration: warned and marked, not muted.
    speech = {
        event["music"]["spanId"] for event in audio if event["trackRole"] == "dialogue"
    }
    markers = [e for e in package.manifest["events"] if e["kind"] == "script_marker"]
    assert {marker["marker"]["supportingItemId"] for marker in markers} == speech
    report = json.loads(compiled.report.read_bytes())
    assert report["status"] == "ready"
    warned = [
        item["entity"]["id"]
        for item in report["diagnostics"]
        if item["code"] == "SPEECH_OVER_NARRATION"
    ]
    assert sorted(warned) == sorted(speech)
    fades = {
        event["music"]["spanId"]: (
            event["music"]["fadeInFrames"],
            event["music"]["fadeOutFrames"],
        )
        for event in audio
    }
    lengths = {
        event["music"]["spanId"]: event["recordRange"]["endFrame"]
        - event["recordRange"]["startFrame"]
        for event in audio
    }
    defaults = {"music": 24, "ambience": 12, "effects": 0, "dialogue": 0}
    for span in document["rowAudioSpans"]:
        default = defaults[span.get("role", "music")]
        by_hand = span["settings"]
        fade_in = by_hand.get("fadeInMs", default * 1000 // 24) * 24 // 1000
        fade_out = by_hand.get("fadeOutMs", default * 1000 // 24) * 24 // 1000
        # Resolve holds both fades only up to one frame less than the sound.
        room = lengths[span["id"]] - 1 - fade_in
        assert fades[span["id"]] == (fade_in, max(0, min(fade_out, room)))

    if mixed:
        # The attested package above admits Ambience on A6. Exercise the
        # signed-view role predicate directly so a topology or hash mismatch
        # cannot mask an incorrectly admitted alternate audio lane.
        ambience = next(
            event
            for event in package.view["events"]
            if event["trackId"] == "ambience-a6"
        )
        audio_tracks = {
            track["index"]: track["id"]
            for track in package.view["tracks"]
            if track["kind"] == "audio"
        }
        assert ambience["trackId"] == audio_tracks[6]
        assert {5, 7, 8} <= audio_tracks.keys()
        inventory = {item["path"]: item for item in package.attestation["packageFiles"]}

        # The independent signed-view verifier must reject a source ID that
        # no longer agrees with the saved row-audio provenance.
        dialogue = next(
            event
            for event in package.manifest["events"]
            if event["kind"] == "row_audio" and event["trackRole"] == "dialogue"
        )
        wrong_provenance_manifest = copy.deepcopy(package.manifest)
        wrong_provenance_view = copy.deepcopy(package.view)
        wrong_provenance_event = next(
            event
            for event in wrong_provenance_manifest["events"]
            if event["eventId"] == dialogue["eventId"]
        )
        wrong_source_id = next(
            item["id"]
            for item in wrong_provenance_manifest["sources"]
            if item["id"] != dialogue["provenance"]["sourceId"]
        )
        wrong_provenance_event["provenance"]["sourceId"] = wrong_source_id
        wrong_provenance_delivery = next(
            event
            for event in wrong_provenance_view["events"]
            if event["id"] == dialogue["eventId"]
        )
        wrong_provenance_delivery["v2Event"] = copy.deepcopy(wrong_provenance_event)
        with pytest.raises(
            workflow_v2.WorkflowV2Error,
            match="a sound must be bound exclusively to signed audio A5-A8",
        ):
            workflow_v2._validate_view(
                wrong_provenance_view,
                wrong_provenance_manifest,
                package.root,
                inventory,
            )

        # The two Dialogue uses are adjacent on A8 in the accepted package.
        # Introduce a real overlap while keeping the signed event and view in
        # agreement, so the independent occupied-track guard is the failure.
        dialogue_events = sorted(
            (
                event
                for event in package.manifest["events"]
                if event["kind"] == "row_audio" and event["trackRole"] == "dialogue"
            ),
            key=lambda event: event["recordRange"]["startFrame"],
        )
        assert [event["recordRange"] for event in dialogue_events] == [
            {"startFrame": 0, "endFrame": 24},
            {"startFrame": 24, "endFrame": 48},
        ]
        collision_manifest = copy.deepcopy(package.manifest)
        collision_view = copy.deepcopy(package.view)
        collision_event = next(
            event
            for event in collision_manifest["events"]
            if event["eventId"] == dialogue_events[1]["eventId"]
        )
        collision_event["recordRange"] = {"startFrame": 12, "endFrame": 36}
        collision_delivery = next(
            event
            for event in collision_view["events"]
            if event["id"] == dialogue_events[1]["eventId"]
        )
        collision_delivery["recordRange"] = {"startFrame": 12, "durationFrames": 24}
        collision_delivery["v2Event"] = copy.deepcopy(collision_event)
        with pytest.raises(
            workflow_v2.WorkflowV2Error,
            match="delivery events collide on a native track",
        ):
            workflow_v2._validate_view(
                collision_view, collision_manifest, package.root, inventory
            )

        for lane_number, track_id in audio_tracks.items():
            if lane_number == 6:
                continue
            changed = copy.deepcopy(package.view)
            event = next(
                event for event in changed["events"] if event["id"] == ambience["id"]
            )
            event["trackId"] = track_id
            with pytest.raises(
                workflow_v2.WorkflowV2Error,
                match="a sound must be bound exclusively to signed audio A5-A8",
            ):
                workflow_v2._validate_view(
                    changed, package.manifest, package.root, inventory
                )


@pytest.mark.slow
@pytest.mark.parametrize("removed", [False, True], ids=["expiry", "removal"])
def test_clip_audio_worker_requests_fresh_credentials_during_cut(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, removed: bool
) -> None:
    snapshot = _snapshot()
    snapshot["loggedSelection"]["exportEndMs"] = 14000
    export = tmp_path / "exports"
    export.mkdir()
    media = tmp_path / "Media"
    media.mkdir()
    state = _ServerState(
        [_catalog_record(snapshot)],
        cut_body=_cut_response(export),
        package_path=export / f"{CLIP_ID}-v7",
        package_source=_generated_audio_cut(tmp_path / "generated", snapshot),
    )
    # The cut expires its incoming credential before returning the package.
    state.authorize = lambda bearer: bearer == f"Bearer person-{len(state.requests)}"
    monkeypatch.setenv("VERA_RESEARCH_BEARER", "ambient-host-bearer")
    with (
        _serve(state) as origin,
        subprocess.Popen(
            [
                sys.executable,
                "-m",
                "vera_timeline_agent.research_authoring_media",
                str(media),
                str(export),
            ],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        ) as worker,
    ):
        assert worker.stdin and worker.stderr
        try:
            worker.stdin.write(
                json.dumps(
                    {
                        "action": "prepare_clip_audio",
                        "projectId": PROJECT_ID,
                        "pin": snapshot,
                        "privateResearchOrigin": origin,
                    }
                )
                + "\n"
            )
            worker.stdin.flush()
            for ordinal in range(1, 4):
                assert worker.stderr.readline() == "request-research-credential\n"
                credential = (
                    {"denied": True}
                    if removed and ordinal == 3
                    else {"bearer": f"person-{ordinal}"}
                )
                worker.stdin.write(json.dumps(credential) + "\n")
                worker.stdin.flush()
            output, _ = worker.communicate(timeout=15)
        finally:
            if worker.poll() is None:
                worker.kill()
    assert state.package_path and state.package_path.is_dir()
    assert [(r["method"], r["authorization"]) for r in state.requests] == (
        [("GET", "Bearer person-1"), ("POST", "Bearer person-2")]
        + ([] if removed else [("GET", "Bearer person-3")])
    )
    assert worker.returncode == (5 if removed else 0)
    if not removed:
        assert json.loads(output)["durationSamples"] == 96_000
