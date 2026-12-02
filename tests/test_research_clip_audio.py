"""Generated authorized logged cut through the shared Dialogue package path."""

from __future__ import annotations

import copy
import hashlib
import io
import json
import wave
from pathlib import Path
from typing import Any

import pytest
from issue177_package_fixture import make_package_case
from test_prep_media_research import (
    CLIP_ID,
    VIDEO_ID,
    _catalog_record,
    _cut_response,
    _generated_audio_cut,
    _serve,
    _ServerState,
    _snapshot,
)
from vera_timeline_agent import workflow_v2
from vera_timeline_agent.build_jobs import BuildJobError
from vera_timeline_agent.build_timeline_once import (
    BuildOptions,
    StageTimings,
    compile_prepared,
    package_compiled,
)
from vera_timeline_agent.music_input import resolve_music_bindings
from vera_timeline_agent.research_music import (
    locate_research_music,
    prepare_clip_audio,
    prepare_selection,
)
from vera_timeline_agent.v2_package import _compiler_hash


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
        package_path=export / CLIP_ID,
        package_source=generated,
    )
    media = tmp_path / "Media"
    media.mkdir()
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
    with pytest.raises(BuildJobError, match="provenance"):
        locate_research_music(altered, media, {})
    expected = {cue_id: ("dialogue-a8", 0, 48, 0, 48, source)}
    if mixed:
        # Two adjacent Dialogue uses on A8, with independent Music, Effects and
        # Ambience on their own lanes. Reuse the exact kept WAV preparation
        # and locator; the role belongs to the occurrence, not the artifact.
        document["rowAudioSpans"][0]["timing"].update(
            sourceOutFrame=24, timelineOut=anchor(0, "after")
        )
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
            settings = {"gainDb": gain}
            if role == "dialogue":
                settings["narrationOverlapAcknowledged"] = True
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
    frozen = resolve_music_bindings(document, dependencies, paths)
    assert frozen.dependencies["musicBindings"][0]["source"] == source
    case.document_path.write_text(json.dumps(document))
    case.dependencies_path.write_text(json.dumps(frozen.dependencies))
    inputs = case.document_path.parent
    (inputs / "media-paths.json").write_text(json.dumps(paths))
    (inputs / "preparation-paths.json").write_text(
        json.dumps({key: str(path) for key, path in case.preparation_paths.items()})
    )
    compiled = compile_prepared(
        BuildOptions(case.document_path, tmp_path / "build", inputs)
    )
    package, _, _ = package_compiled(compiled, timings=StageTimings())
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
            for binding in frozen.dependencies["musicBindings"]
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
        assert manifest_source["musicAudio"]["source"] == pin
    unchanged_fields = ("eventId", "kind", "trackId", "recordRange", "sourceRange")
    assert [
        {key: event[key] for key in unchanged_fields}
        for event in package.manifest["events"]
        if event["kind"] not in {"row_audio", "music"}
    ] == [{key: event[key] for key in unchanged_fields} for event in baseline["events"]]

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
                match="row audio must be bound exclusively to its signed role lane",
            ):
                workflow_v2._validate_view(
                    changed, package.manifest, package.root, inventory
                )
