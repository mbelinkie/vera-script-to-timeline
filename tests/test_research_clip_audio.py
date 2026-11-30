"""Generated authorized logged cut through the shared Dialogue package path."""

from __future__ import annotations

import copy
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
)
from vera_timeline_agent.v2_package import _compiler_hash


@pytest.mark.slow
def test_logged_clip_audio_preparation_and_signed_dialogue_package(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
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
        event for event in package.manifest["events"] if event["kind"] == "row_audio"
    ]
    assert len(audio) == 1
    assert audio[0]["trackId"] == "dialogue-a8"
    assert (
        audio[0]["sourceRange"]
        == audio[0]["recordRange"]
        == {
            "startFrame": 0,
            "endFrame": 48,
        }
    )
    assert [
        event["eventId"]
        for event in package.manifest["events"]
        if event["kind"] != "row_audio"
    ] == [event["eventId"] for event in baseline["events"]]
    manifest_source = next(
        item
        for item in package.manifest["sources"]
        if item["id"] == audio[0]["provenance"]["sourceId"]
    )
    assert manifest_source["musicAudio"]["source"] == source
