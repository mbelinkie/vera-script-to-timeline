"""Generated kept Music through ordinary Prep Media, compiler and signed package."""

from __future__ import annotations

import hashlib
import json
import wave
from fractions import Fraction
from io import BytesIO
from pathlib import Path
from shutil import copytree
from typing import Any

import pytest
from PIL import Image
from test_issue603_still_preparation import _descriptor
from vera_timeline_agent import prep_media_inputs
from vera_timeline_agent.build_jobs import BuildJobError
from vera_timeline_agent.build_timeline_once import (
    BuildOptions,
    StageTimings,
    compile_prepared,
    package_compiled,
)
from vera_timeline_agent.local_media_import import FFmpegDecoder
from vera_timeline_agent.music_input import (
    DEFAULT_ROW_AUDIO_TREATMENT,
    music_event_id,
    resolve_music_bindings,
    verify_music_pins,
)
from vera_timeline_agent.prep_media import prepare_project
from vera_timeline_agent.research_music import locate_research_music, prepare_selection
from vera_timeline_agent.timeline_baseline import finished_row_audio_treatment
from vera_timeline_agent.update_timeline_cli import UpdateOptions, prepare_current
from vera_timeline_agent.v2_package import _compiler_hash

_FIXTURE = (
    Path(__file__).parent
    / "data/authoring_v2/issue_173/compiler"
    / "visual-only-image-still-25fps-default.input.golden.json"
)


def prepare_fixture(
    root: Path,
    *,
    repeated: bool = False,
    rate: tuple[int, int] = (24, 1),
    fades: dict[str, int] | None = None,
) -> tuple[Path, dict[str, Any], Path]:
    case = json.loads(_FIXTURE.read_bytes())
    document, deps = case["document"], case["dependencies"]
    media = root / "Media"
    media.mkdir(parents=True)
    buffer = BytesIO()
    with wave.open(buffer, "wb") as writer:
        writer.setparams((1, 2, 48000, 0, "NONE", "not compressed"))
        writer.writeframes(
            b"\0\0" * 48_000 + b"\x34\x12" * 192_000 + b"\xff\x00" * 48_000
        )
    raw = buffer.getvalue()
    selection = {
        "researchProjectId": "20000000-0000-4000-8000-000000000001",
        "itemId": "20000000-0000-4000-8000-000000000002",
        "sourceId": "20000000-0000-4000-8000-000000000003",
        "itemVersion": 3,
        "sourceVersion": 2,
        "title": "Generated music",
        "startMs": 1000,
        "endMs": 5000,
        "playbackHash": "sha256:" + hashlib.sha256(raw).hexdigest(),
    }
    request = {
        "projectId": document["projectId"],
        "selection": selection,
        "mimeType": "audio/wav",
    }
    prepared = prepare_selection(media, request, BytesIO(raw))
    assert prepare_selection(media, request, BytesIO(raw)) == prepared
    source = prepared["source"]
    row = document["activeDraft"]["blocks"][0]
    row["payload"]["imageMotion"] = {"mode": "none"}
    original_still = media / "still.png"
    Image.new("RGB", (1600, 900), (84, 46, 124)).save(original_still)
    with original_still.open("rb") as still:
        still_facts = FFmpegDecoder().decode(still.fileno(), "image")
    previous = deps["occurrenceResolutions"][0]
    descriptor = _descriptor(original_still, still_facts, Fraction(*rate))
    for key in ("payloadId", "owner", "mediaReferenceId"):
        descriptor[key] = previous[key]
    deps["occurrenceResolutions"] = [descriptor]
    deps["preparedMedia"] = []
    span_id = "20000000-0000-4000-8000-000000000004"
    document["rowAudioSpans"] = [
        {
            "id": span_id,
            "startRowId": row["id"],
            "endRowId": row["id"],
            "source": source,
            "settings": {"gainDb": -12, **(fades or {})},
        }
    ]
    if repeated:
        first = document["rowAudioSpans"][0]
        first["timing"] = {
            "sourceInFrame": 0,
            "sourceOutFrame": 24,
            "timelineIn": {"kind": "frame", "frame": 0},
        }
        document["rowAudioSpans"].append(
            {
                **first,
                "id": "20000000-0000-4000-8000-000000000005",
                "timing": {
                    "sourceInFrame": 24,
                    "sourceOutFrame": 60,
                    "timelineIn": {"kind": "frame", "frame": 36},
                },
            }
        )
    document.pop("liveContentHash")
    document["liveContentHash"] = _compiler_hash(document)
    deps["document"]["contentHash"] = document["liveContentHash"]
    deps["timeline"]["frameRate"] = {"numerator": rate[0], "denominator": rate[1]}
    inputs = root / "settings"
    inputs.mkdir()
    script = inputs / "script.json"
    script.write_text(json.dumps(document))
    (inputs / "compiler-dependencies.json").write_text(json.dumps(deps))
    (inputs / "media-paths.json").write_text(
        json.dumps({f"source:{descriptor['mediaReferenceId']}": str(original_still)})
    )
    handoff = prepare_project(
        script, inputs, root, acquire=lambda _: None, narration=lambda *_: None
    )
    locator = f"event:{music_event_id(document['id'], span_id, source['artifactId'])}"
    audio = Path(json.loads((handoff / "media-paths.json").read_bytes())[locator])
    assert audio.is_relative_to(media)
    with wave.open(str(audio), "rb") as wav:
        assert (
            wav.getframerate(),
            wav.getnchannels(),
            wav.getsampwidth(),
            wav.getnframes(),
        ) == (48000, 1, 2, 192000)
        assert wav.readframes(192000) == b"\x34\x12" * 192000
    return handoff, source, audio


def _prepare_near_end(media: Path, short: int) -> dict[str, Any]:
    """Keep 1,000-2,000 ms of a file that ends ``short`` samples before 2,000 ms."""
    buffer = BytesIO()
    with wave.open(buffer, "wb") as writer:
        writer.setparams((1, 2, 48000, 0, "NONE", "not compressed"))
        writer.writeframes(b"\x34\x12" * (96_000 - short))
    raw = buffer.getvalue()
    identity = "20000000-0000-4000-8000-00000000000"
    selection = {
        "researchProjectId": identity + "1",
        "itemId": identity + "2",
        "sourceId": identity + "3",
        "itemVersion": 3,
        "sourceVersion": 2,
        "title": "Generated music",
        "startMs": 1000,
        "endMs": 2000,
        "playbackHash": "sha256:" + hashlib.sha256(raw).hexdigest(),
    }
    request = {
        "projectId": identity + "4",
        "selection": selection,
        "mimeType": "audio/wav",
    }
    prepared = prepare_selection(media, request, BytesIO(raw))
    return {
        "durationSamples": prepared["durationSamples"],
        "document": {
            "id": identity + "5",
            "projectId": identity + "4",
            "rowAudioSpans": [{"id": identity + "6", "source": prepared["source"]}],
        },
    }


@pytest.mark.slow
@pytest.mark.parametrize("short", [1, 47])
def test_selection_ending_under_a_millisecond_late_uses_the_real_end(
    tmp_path: Path, short: int
) -> None:
    media = tmp_path.resolve() / "Media"
    prepared = _prepare_near_end(media, short)
    document = prepared["document"]
    paths: dict[str, Any] = {}
    assert locate_research_music(document, media, paths)
    (path,) = paths.values()
    with wave.open(path, "rb") as wav:
        assert wav.getnframes() == prepared["durationSamples"] == 48_000 - short
    resolved = resolve_music_bindings(document, {"roles": {}, "tracks": []}, paths)
    (binding,) = resolved.dependencies["musicBindings"]
    assert binding["durationSamples"] == 48_000 - short
    verify_music_pins(resolved)


@pytest.mark.slow
def test_selection_ending_a_whole_millisecond_late_is_refused(tmp_path: Path) -> None:
    with pytest.raises(BuildJobError, match="cannot supply the exact saved range"):
        _prepare_near_end(tmp_path.resolve() / "Media", 48)


@pytest.mark.slow
def test_research_music_freezes_exact_saved_selection_and_packages_a5(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The generated picture uses Linux's test FFmpeg. Native acceptance uses
    # the qualified workstation toolchain with the normal gate enabled.
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    handoff, source, audio = prepare_fixture(tmp_path)
    frozen = json.loads((handoff / "compiler-dependencies.json").read_bytes())
    assert frozen["musicBindings"][0]["source"] == source
    assert frozen["musicBindings"][0]["durationSamples"] == 192000
    options = BuildOptions(handoff / "script.json", tmp_path / "build", handoff)
    compiled = compile_prepared(options)
    package, _, _ = package_compiled(compiled, timings=StageTimings())
    event = next(
        event for event in package.manifest["events"] if event["kind"] == "music"
    )
    assert event["trackId"] == "music-a5"
    assert (
        event["sourceRange"]
        == event["recordRange"]
        == {"startFrame": 0, "endFrame": 72}
    )
    assert event["music"]["audioHash"] == source["contentHash"]
    manifest_source = next(
        s
        for s in package.manifest["sources"]
        if s["id"] == event["provenance"]["sourceId"]
    )
    assert manifest_source["musicAudio"] == frozen["musicBindings"][0]

    settings = tmp_path / "settings"
    script = settings / "script.json"
    document = json.loads(script.read_bytes())
    deps_path = settings / "compiler-dependencies.json"
    deps = json.loads(deps_path.read_bytes())
    document["rowAudioSpans"][0]["source"]["researchSelection"]["itemVersion"] += 1
    document.pop("liveContentHash")
    document["liveContentHash"] = deps["document"]["contentHash"] = _compiler_hash(
        document
    )
    script.write_text(json.dumps(document))
    deps_path.write_text(json.dumps(deps))
    with pytest.raises(BuildJobError, match="provenance"):
        prepare_project(
            script,
            settings,
            tmp_path,
            acquire=lambda _: None,
            narration=lambda *_: None,
        )

    audio.unlink()
    with pytest.raises(
        BuildJobError, match="previously ready music disappeared"
    ) as error:
        compile_prepared(
            BuildOptions(handoff / "script.json", tmp_path / "missing", handoff)
        )
    assert "Generated music" in str(error.value)
    assert document["rowAudioSpans"][0]["id"] in str(error.value)
    assert "Resolve the saved selection again" in str(error.value)


@pytest.mark.slow
def test_repeated_research_music_shares_pin_but_keeps_occurrence_geometry(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Same Linux still-tool qualification shim as the single-cue fixture;
    # Research Music provenance, PCM validation and packaging remain strict.
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    handoff, source, audio = prepare_fixture(tmp_path, repeated=True)
    document = json.loads((handoff / "script.json").read_bytes())
    frozen = json.loads((handoff / "compiler-dependencies.json").read_bytes())
    paths = json.loads((handoff / "media-paths.json").read_bytes())
    spans = document["rowAudioSpans"]
    ids = [music_event_id(document["id"], s["id"], source["artifactId"]) for s in spans]
    assert len(set(ids)) == 2
    bindings = frozen["musicBindings"]
    assert [b["spanId"] for b in bindings] == [s["id"] for s in spans]
    assert all(b["source"] == source and b["status"] == "ready" for b in bindings)
    assert [b["durationSamples"] for b in bindings] == [192000, 192000]
    assert [Path(paths[f"event:{event_id}"]) for event_id in ids] == [audio, audio]

    compiled = compile_prepared(
        BuildOptions(handoff / "script.json", tmp_path / "build", handoff)
    )
    package, _, _ = package_compiled(compiled, timings=StageTimings())
    events = {
        e["eventId"]: e for e in package.manifest["events"] if e["kind"] == "music"
    }
    assert set(events) == set(ids)
    manifest_sources = {s["id"]: s for s in package.manifest["sources"]}
    verified_sources = {s["id"]: s for s in package.view["sources"]}
    raw = audio.read_bytes()
    for index, (record, trim) in enumerate([((0, 24), (0, 24)), ((36, 72), (24, 60))]):
        event = events[ids[index]]
        assert event["trackId"] == "music-a5"
        assert event["music"]["spanId"] == spans[index]["id"]
        assert event["recordRange"] == {"startFrame": record[0], "endFrame": record[1]}
        assert event["sourceRange"] == {"startFrame": trim[0], "endFrame": trim[1]}
        assert event["music"]["audioHash"] == source["contentHash"]
        source_id = event["provenance"]["sourceId"]
        # The package inventory is occurrence-specific; both entries must
        # nevertheless carry the same immutable Research pin and PCM bytes.
        assert manifest_sources[source_id]["musicAudio"] == bindings[index]
        verified = verified_sources[source_id]
        assert verified["contentHash"] == source["contentHash"]
        assert (package.root / verified["path"]).read_bytes() == raw

    fresh = tmp_path / "fresh-settings"
    copytree(tmp_path / "settings", fresh)
    audio.unlink()
    with pytest.raises(
        BuildJobError, match="Prepared Research Music is missing"
    ) as error:
        prepare_project(
            fresh / "script.json",
            fresh,
            tmp_path,
            acquire=lambda _: None,
            narration=lambda *_: None,
        )

    assert "Generated music" in str(error.value)
    assert f"cue 1 (span {spans[0]['id']})" in str(error.value)
    assert "Resolve the saved selection again" in str(error.value)
    assert str(tmp_path) not in str(error.value)
    assert audio.name not in str(error.value)


@pytest.mark.slow
@pytest.mark.parametrize(
    "damage,reason", [("missing", "missing"), ("changed", "bytes changed")]
)
def test_prep_media_refuses_damaged_saved_research_cue_before_build(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, damage: str, reason: str
) -> None:
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    _, _, audio = prepare_fixture(tmp_path)
    settings = tmp_path / "settings"
    script = settings / "script.json"
    original = script.read_bytes()
    document = json.loads(original)
    span = document["rowAudioSpans"][0]
    prior_handoffs = set((tmp_path / "Media" / "Build Inputs").iterdir())
    if damage == "missing":
        audio.unlink()
    else:
        audio.write_bytes(audio.read_bytes()[:-2] + b"AB")

    def unexpected(*_args: Any) -> None:
        pytest.fail("Prep Media continued past an unverified required cue")

    with pytest.raises(BuildJobError, match=reason) as error:
        prepare_project(
            script, settings, tmp_path, acquire=unexpected, narration=unexpected
        )
    message = str(error.value)
    assert "Generated music" in message
    assert f"cue 1 (span {span['id']})" in message
    assert "Resolve the saved selection again" in message
    assert str(tmp_path) not in message
    assert audio.name not in message
    assert script.read_bytes() == original
    assert set((tmp_path / "Media" / "Build Inputs").iterdir()) == prior_handoffs


def _music_fades(handoff: Path, output: Path) -> tuple[int, int]:
    compiled = compile_prepared(BuildOptions(handoff / "script.json", output, handoff))
    package, _, _ = package_compiled(compiled, timings=StageTimings())
    (event,) = [e for e in package.manifest["events"] if e["kind"] == "music"]
    return event["music"]["fadeInFrames"], event["music"]["fadeOutFrames"]


@pytest.mark.slow
@pytest.mark.parametrize("rate", [(24, 1), (24000, 1001), (25, 1), (30, 1)])
def test_library_music_gets_the_default_fades_through_prepare_and_build(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, rate: tuple[int, int]
) -> None:
    """The Producer's December 21 rule (#646): one second in and out."""
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    handoff, _, _ = prepare_fixture(tmp_path, rate=rate)
    second = -(-rate[0] // rate[1])
    assert _music_fades(handoff, tmp_path / "build") == (second, second)


@pytest.mark.slow
def test_saved_fades_and_earlier_prepared_inputs_keep_their_own_fades(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    by_hand = tmp_path / "by-hand"
    by_hand.mkdir()
    handoff, _, _ = prepare_fixture(by_hand, fades={"fadeInMs": 0, "fadeOutMs": 500})
    assert _music_fades(handoff, by_hand / "build") == (0, 12)

    # Inputs prepared before the rule carry none, so repeating them adds none.
    current = tmp_path / "current"
    current.mkdir()
    handoff, _, _ = prepare_fixture(current)
    deps_path = handoff / "compiler-dependencies.json"
    earlier = json.loads(deps_path.read_bytes())
    earlier.pop("rowAudioTreatment", None)
    deps_path.write_text(json.dumps(earlier))
    assert _music_fades(handoff, current / "build") == (6, 6)
    built = json.loads(
        (current / "build/effective-compiler-dependencies.json").read_bytes()
    )
    assert "rowAudioTreatment" not in built


@pytest.mark.slow
def test_update_of_an_earlier_build_keeps_its_unedited_music(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """New default fades must not look like edits to an older timeline."""
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    handoff, _, _ = prepare_fixture(tmp_path)
    earlier = tmp_path / "earlier-inputs"
    copytree(handoff, earlier)
    deps_path = earlier / "compiler-dependencies.json"
    deps = json.loads(deps_path.read_bytes())
    deps.pop("rowAudioTreatment", None)
    deps_path.write_text(json.dumps(deps))
    assert _music_fades(earlier, tmp_path / "finished") == (6, 6)

    current = prepare_current(
        UpdateOptions(
            tmp_path / "finished",
            handoff / "script.json",
            tmp_path / "updated",
            inputs=handoff,
            package_cache=tmp_path / "cache",
        ),
        StageTimings(),
    )
    (event,) = [e for e in current.manifest["events"] if e["kind"] == "music"]
    assert (event["music"]["fadeInFrames"], event["music"]["fadeOutFrames"]) == (6, 6)

    # The finished build's rules stay readable after its media has moved away.
    _music_fades(handoff, tmp_path / "newer")
    media = list((tmp_path / "newer/package/Media").rglob("*.wav"))
    assert media
    for path in media:
        path.unlink()
    assert (
        finished_row_audio_treatment(tmp_path / "newer") == DEFAULT_ROW_AUDIO_TREATMENT
    )
