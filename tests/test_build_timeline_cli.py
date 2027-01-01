"""One-command product entry: offline compile, source identity and refusal guards."""

from __future__ import annotations

import hashlib
import json
import os
import wave
from collections.abc import Callable
from copy import deepcopy
from dataclasses import replace
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from issue177_package_fixture import PackageCase, make_package_case
from vera_timeline_agent import (
    build_timeline_cli,
    build_timeline_once,
    quote_box_inputs,
    resolve_studio_versions,
    studio_spike,
)
from vera_timeline_agent.build_compiler_bridge import BlockedBuildReport, BridgeOutput
from vera_timeline_agent.build_jobs import (
    BuildJobError,
    NeedsAction,
    UncertainResult,
    publish_immutable_output,
)
from vera_timeline_agent.build_stage_receipt import hash_file
from vera_timeline_agent.build_timeline_once import (
    BuildOptions,
    CompileResult,
    DeliveryResult,
    PreparedInputs,
    StageTimings,
    compile_prepared,
    deliver_compiled,
    exclusive_resolve_build,
    package_compiled,
    select_prepared_inputs,
)
from vera_timeline_agent.music_input import music_event_id
from vera_timeline_agent.prep_media import prepare_project
from vera_timeline_agent.row_timeline_map import make_row_timeline_map
from vera_timeline_agent.v2_package import _compiler_hash, verify_v2_package
from vera_timeline_agent.workflow_v2 import load_verified_package_v2
from vera_timeline_agent.workflow_v2_cli import attest_package_v2

FIXTURES = Path(__file__).parent / "data/authoring_v2/issue_173/compiler"


def _inputs(root: Path, name: str = "selected-clip-ntsc") -> BuildOptions:
    fixture = json.loads((FIXTURES / f"{name}.input.golden.json").read_bytes())
    root.mkdir(parents=True)
    (root / "script-document.json").write_text(json.dumps(fixture["document"]))
    (root / "compiler-dependencies.json").write_text(
        json.dumps(fixture["dependencies"])
    )
    return BuildOptions(
        script=root / "script-document.json",
        inputs=root,
        output=root.parent / "compiled",
    )


def _fake_bridge(
    *,
    needs: dict[str, Any] | None = None,
    calls: list[tuple[str, Path, Path]] | None = None,
    bad_hash: bool = False,
) -> Callable[[str, Path, Path], BridgeOutput]:
    requirements = needs or {
        "ok": True,
        "requirements": [
            {"requirementKey": "prep:occurrence-1", "sourceSufficiency": "sufficient"}
        ],
    }

    def bridge(kind: str, document: Path, dependencies: Path) -> BridgeOutput:
        if calls is not None:
            calls.append((kind, document, dependencies))
        manifest = {"schemaVersion": "timeline-manifest/v2", "events": []}
        report = {"status": "ready"}
        return BridgeOutput(
            kind,
            "0" * 64 if bad_hash else hash_file(document),
            hash_file(dependencies),
            {
                "needs": requirements,
                "result": {
                    "ok": True,
                    "manifest": manifest,
                    "report": report,
                    "manifestJson": json.dumps(manifest, sort_keys=True),
                    "reportJson": json.dumps(report, sort_keys=True),
                },
            },
        )

    return bridge


def _add_music(options: BuildOptions, *, missing: bool = False) -> Path:
    root = options.inputs
    assert root is not None
    doc = json.loads(options.script.read_bytes())
    # This legacy source-audio fixture places its old track on A5. Construct a
    # valid music-ready fixture with source audio moved to the unused A2 slot;
    # production must reject an unrelated audio occupant of A5.
    dependencies_path = root / "compiler-dependencies.json"
    deps = json.loads(dependencies_path.read_bytes())
    for track in deps["tracks"]:
        if track["id"] == "source-audio":
            track["index"] = 2
    dependencies_path.write_text(json.dumps(deps))
    path = root / "small-synthetic-bed.wav"
    if not missing:
        with wave.open(str(path), "wb") as writer:
            writer.setnchannels(1)
            writer.setsampwidth(2)
            writer.setframerate(48000)
            writer.writeframes(b"\0\0" * 48000)
    digest = (
        "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()
        if path.exists()
        else "sha256:" + "a" * 64
    )
    span_id = "00000000-0000-4000-8000-00000000fffd"
    artifact_id = "00000000-0000-4000-8000-00000000fffc"
    doc["rowAudioSpans"] = [
        {
            "id": span_id,
            "startRowId": doc["activeDraft"]["blocks"][0]["id"],
            "endRowId": doc["activeDraft"]["blocks"][0]["id"],
            "source": {
                "mediaReferenceId": "00000000-0000-4000-8000-00000000fffb",
                "artifactId": artifact_id,
                "artifactVersion": 1,
                "contentHash": digest,
            },
            "settings": {},
        }
    ]
    options.script.write_text(json.dumps(doc))
    key = "event:" + music_event_id(doc["id"], span_id, artifact_id)
    (root / "media-paths.json").write_text(json.dumps({key: str(path)}))
    return path


@pytest.mark.parametrize("missing", [False, True])
def test_music_freezes_effective_dependencies_without_mutating_original_files(
    tmp_path: Path, missing: bool
) -> None:
    options = _inputs(tmp_path / "inputs")
    _add_music(options, missing=missing)
    original_doc = options.script.read_bytes()
    original_deps = (options.inputs / "compiler-dependencies.json").read_bytes()  # type: ignore[operator]
    original_paths = (options.inputs / "media-paths.json").read_bytes()  # type: ignore[operator]
    calls: list[tuple[str, Path, Path]] = []
    result = compile_prepared(options, bridge=_fake_bridge(calls=calls))
    assert [kind for kind, _, _ in calls] == ["needs", "compile"]
    assert all(deps == result.inputs.dependencies for _, _, deps in calls)
    assert result.inputs.dependencies.name == "effective-compiler-dependencies.json"
    frozen = json.loads(result.inputs.dependencies.read_bytes())
    assert frozen["musicBindings"][0]["status"] == ("missing" if missing else "ready")
    assert ("musicTrackId" in frozen["roles"]) is (not missing)
    effective_paths = json.loads(result.inputs.media_paths.read_bytes())  # type: ignore[union-attr]
    assert bool(effective_paths) is (not missing)
    assert options.script.read_bytes() == original_doc
    assert (options.inputs / "compiler-dependencies.json").read_bytes() == original_deps  # type: ignore[operator]
    assert (options.inputs / "media-paths.json").read_bytes() == original_paths  # type: ignore[operator]


def test_music_change_during_needs_and_compile_refuses_before_publish(
    tmp_path: Path,
) -> None:
    options = _inputs(tmp_path / "inputs")
    wav = _add_music(options)
    original_bridge = _fake_bridge()

    def swapped(kind: str, doc: Path, deps: Path) -> BridgeOutput:
        if kind == "compile":
            with wave.open(str(wav), "wb") as writer:
                writer.setnchannels(1)
                writer.setsampwidth(2)
                writer.setframerate(48000)
                writer.writeframes(b"\x01\0" * 48000)
        return original_bridge(kind, doc, deps)

    with pytest.raises(BuildJobError, match="music content hash mismatch"):
        compile_prepared(options, bridge=swapped)
    assert not (options.output / "timeline-manifest.json").exists()


def test_wrong_music_hash_refuses_before_any_compiler_bridge(tmp_path: Path) -> None:
    options = _inputs(tmp_path / "inputs")
    wav = _add_music(options)
    wav.write_bytes(wav.read_bytes() + b"tamper")

    def forbidden(*_: Any) -> BridgeOutput:
        pytest.fail("hash mismatch must stop before Node")

    with pytest.raises(BuildJobError, match="music content hash mismatch"):
        compile_prepared(options, bridge=forbidden)


@pytest.mark.parametrize("missing", [False, True])
def test_real_node_compiler_sees_same_frozen_music_as_media_needs(
    tmp_path: Path, missing: bool
) -> None:
    options = _inputs(tmp_path / "inputs")
    _add_music(options, missing=missing)
    result = compile_prepared(options)
    manifest = json.loads(result.manifest.read_bytes())
    report = json.loads(result.report.read_bytes())
    music_events = [event for event in manifest["events"] if event["kind"] == "music"]
    assert len(music_events) == (0 if missing else 1)
    assert report["status"] == "ready"
    if missing:
        assert any(
            warning["code"] == "MUSIC_FILE_MISSING"
            and "small-synthetic-bed.wav" in warning["message"]
            for warning in report["diagnostics"]
        )
    else:
        assert music_events[0]["trackId"] == "music-a5"
        assert music_events[0]["sourceRange"]["startFrame"] == 0
        assert any(
            warning["code"] == "MUSIC_SOURCE_SHORTER"
            for warning in report["diagnostics"]
        )


def test_real_node_compiler_freezes_effects_on_a7(tmp_path: Path) -> None:
    options = _inputs(tmp_path / "inputs", "narrated-image-still-holds")
    _add_music(options)
    doc = json.loads(options.script.read_bytes())
    row = doc["activeDraft"]["blocks"][0]
    word = row["tokens"][0]
    span = doc["rowAudioSpans"][0]
    span["role"] = "effects"
    span["timing"] = {
        "sourceInFrame": 2,
        "sourceOutFrame": 8,
        "timelineIn": {
            "kind": "word",
            "anchor": {
                "blockId": row["id"],
                "tokenId": word["id"],
                "quotedWord": word["value"],
                "anchorVersion": row["version"],
                "affinity": "before",
            },
        },
    }
    options.script.write_text(json.dumps(doc))
    result = compile_prepared(options)
    manifest = json.loads(result.manifest.read_bytes())
    report = json.loads(result.report.read_bytes())
    assert report["status"] == "ready"
    (effect,) = [event for event in manifest["events"] if event["kind"] == "row_audio"]
    assert effect["trackId"] == "effects-a7"
    assert effect["recordRange"] == {"startFrame": 0, "endFrame": 6}
    assert effect["sourceRange"] == {"startFrame": 2, "endFrame": 8}


@pytest.mark.slow
def test_generated_effect_and_legacy_music_through_prep_and_signed_package(
    tmp_path: Path,
) -> None:
    options = _inputs(tmp_path / "inputs", "narrated-image-still-holds")
    wav = _add_music(options)
    inputs = options.inputs
    assert inputs is not None
    deps_path = inputs / "compiler-dependencies.json"
    paths_path = inputs / "media-paths.json"
    doc = json.loads(options.script.read_bytes())
    deps = json.loads(deps_path.read_bytes())
    paths = json.loads(paths_path.read_bytes())
    row = doc["activeDraft"]["blocks"][0]
    row["overlayEvents"] = []
    payload = row["primaryVisualSequence"]["slots"][0]["payload"]
    payload.update(
        pictureKind="intentional_placeholder",
        source={"kind": "intentional_placeholder", "text": "Synthetic Effects"},
    )
    deps["occurrenceResolutions"] = []
    deps["preparedMedia"] = []
    # Use the ordinary frozen narration map and a locally generated PCM asset.
    timing = deps["narrationTimingMaps"][0]
    narration = tmp_path / "narration.wav"
    with wave.open(str(narration), "wb") as writer:
        writer.setparams((1, 3, 48000, 0, "NONE", "not compressed"))
        writer.writeframes(b"\0" * 3 * timing["audio"]["durationSamples"])
    timing["audioHash"] = timing["audio"]["audioHash"] = (
        "sha256:" + hashlib.sha256(narration.read_bytes()).hexdigest()
    )
    paths[f"source:{timing['narrationAssetId']}"] = str(narration)
    music = doc["rowAudioSpans"][0]
    effect = {
        **music,
        "id": "00000000-0000-4000-8000-00000000ffef",
        "role": "effects",
        "settings": {"gainDb": -12},
        "timing": {
            "sourceInFrame": 2,
            "sourceOutFrame": 8,
            "timelineIn": {
                "kind": "word",
                "anchor": {
                    "blockId": row["id"],
                    "tokenId": row["tokens"][0]["id"],
                    "quotedWord": row["tokens"][0]["value"],
                    "anchorVersion": row["version"],
                    "affinity": "before",
                },
            },
        },
    }
    doc["rowAudioSpans"].append(effect)
    event_id = music_event_id(doc["id"], effect["id"], effect["source"]["artifactId"])
    key = f"event:{event_id}"
    paths[key] = str(wav)
    doc.pop("liveContentHash")
    doc["liveContentHash"] = deps["document"]["contentHash"] = _compiler_hash(doc)
    options.script.write_text(json.dumps(doc))
    deps_path.write_text(json.dumps(deps))
    paths_path.write_text(json.dumps(paths))
    original = tuple(p.read_bytes() for p in (options.script, deps_path, paths_path))

    def prepare() -> Path:
        return prepare_project(
            options.script,
            inputs,
            tmp_path,
            acquire=lambda _: pytest.fail("unexpected acquisition"),
            narration=lambda *_: None,
        )

    handoff = prepare()
    assert prepare() == handoff
    assert (
        tuple(p.read_bytes() for p in (options.script, deps_path, paths_path))
        == original
    )
    frozen = json.loads((handoff / "compiler-dependencies.json").read_bytes())
    assert frozen["roles"]["musicTrackId"] == "music-a5"
    assert frozen["roles"]["effectsTrackId"] == "effects-a7"
    assert [binding["source"] for binding in frozen["musicBindings"]] == [
        music["source"],
        effect["source"],
    ]
    assert all(
        binding["durationSamples"] == 48000 for binding in frozen["musicBindings"]
    )
    assert json.loads((handoff / "media-paths.json").read_bytes())[key] == str(wav)
    compiled = compile_prepared(
        BuildOptions(handoff / "script.json", tmp_path / "build", handoff)
    )
    package, _, _ = package_compiled(compiled, timings=StageTimings())
    verify_v2_package(package.root)
    events = {event["kind"]: event for event in package.manifest["events"]}
    assert events["music"]["trackId"] == "music-a5"
    assert (
        events["music"]["sourceRange"]
        == events["music"]["recordRange"]
        == {
            "startFrame": 0,
            "endFrame": 24,
        }
    )
    placed = events["row_audio"]
    assert placed["trackId"] == "effects-a7"
    assert placed["trackRole"] == "effects"
    assert placed["sourceRange"] == {"startFrame": 2, "endFrame": 8}
    assert placed["recordRange"] == {"startFrame": 0, "endFrame": 6}
    assert placed["music"]["audioHash"] == effect["source"]["contentHash"]
    assert placed["music"]["gainDb"] == -12
    # The Producer's defaults: an effect has no fade; a short bed fades at half.
    assert placed["music"]["fadeInFrames"] == placed["music"]["fadeOutFrames"] == 0
    bed = events["music"]["music"]
    # Resolve holds both fades only up to one frame less than the sound.
    assert (bed["fadeInFrames"], bed["fadeOutFrames"]) == (12, 11)
    assert placed["eventId"] != events["music"]["eventId"]
    source_id = placed["provenance"]["sourceId"]
    verified = next(s for s in package.view["sources"] if s["id"] == source_id)
    assert (package.root / verified["path"]).read_bytes() == wav.read_bytes()
    # A previously frozen binding is not allowed to silently change provenance.
    frozen["musicBindings"][1]["source"]["artifactVersion"] += 1
    deps_path.write_text(json.dumps(frozen))
    with pytest.raises(BuildJobError, match="source identity mismatch"):
        prepare()
    deps_path.write_bytes(original[1])
    wav.write_bytes(wav.read_bytes() + b"changed")
    with pytest.raises(BuildJobError, match="hash mismatch"):
        prepare()


def test_compiles_prepared_input_offline_without_provider_or_resolve(
    tmp_path: Path,
) -> None:
    options = _inputs(tmp_path / "inputs")
    calls: list[tuple[str, Path, Path]] = []
    result = compile_prepared(options, bridge=_fake_bridge(calls=calls))
    assert [name for name, _, _ in calls] == ["needs", "compile"]
    assert all(path == result.inputs.dependencies for _, _, path in calls)
    assert json.loads(result.manifest.read_bytes())["events"] == []
    assert json.loads(result.report.read_bytes()) == {"status": "ready"}
    assert result.output.is_dir()


@pytest.mark.slow
def test_build_cli_explains_a_music_pin_outside_the_verified_source(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    options = _inputs(tmp_path / "inputs")
    _add_music(options)
    doc = json.loads(options.script.read_bytes())
    doc["rowAudioSpans"][0]["timing"] = {
        "sourceOutFrame": 240,
        "timelineIn": {"kind": "frame", "frame": 0},
        "timelineOut": {"kind": "frame", "frame": 12},
    }
    options.script.write_text(json.dumps(doc))
    frozen = options.script.read_bytes()

    assert (
        build_timeline_cli.main(
            ["--script", str(options.script), "--output", str(options.output)]
        )
        == 2
    )
    assert "A pinned audio point falls outside the source" in capsys.readouterr().err
    assert options.script.read_bytes() == frozen


@pytest.mark.parametrize("name", ["selected-clip-ntsc", "narrated-image-still-holds"])
def test_actual_pinned_compiler_fixture_preserves_golden_manifest_and_report(
    tmp_path: Path, name: str
) -> None:
    options = _inputs(tmp_path / "inputs", name)
    result = compile_prepared(options)
    assert json.loads(result.manifest.read_bytes()) == json.loads(
        (FIXTURES / f"{name}.manifest.golden.json").read_bytes()
    )
    assert json.loads(result.report.read_bytes()) == json.loads(
        (FIXTURES / f"{name}.report.golden.json").read_bytes()
    )


def test_issue590_refuses_invalid_opening_alignment_before_resolve(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    options = _inputs(tmp_path / "inputs", "flat")
    doc = json.loads(options.script.read_bytes())
    doc["rowTransitions"] = [
        {
            "id": "00000000-0000-4000-8000-000000000590",
            "toRowId": doc["activeDraft"]["blocks"][0]["id"],
            "state": "active",
            "effect": "Cross Dissolve",
            "settings": {"durationFrames": 24, "alignment": "center"},
        }
    ]
    options.script.write_text(json.dumps(doc))

    def forbidden(*_args: Any, **_kwargs: Any) -> None:
        pytest.fail("an unqualified opening fade must stop before native delivery")

    monkeypatch.setattr(build_timeline_once, "deliver_compiled", forbidden)
    assert (
        build_timeline_cli.main(
            ["--script", str(options.script), "--output", str(options.output)]
        )
        == 2
    )
    assert (
        "An opening fade must extend right from frame zero." in capsys.readouterr().err
    )
    assert not (options.output / "timeline-manifest.json").exists()


def test_absent_prepared_companion_refuses_before_output(tmp_path: Path) -> None:
    options = _inputs(tmp_path / "inputs")
    options.inputs.joinpath("compiler-dependencies.json").unlink()  # type: ignore[union-attr]
    with pytest.raises(NeedsAction, match="prepared compiler-dependencies"):
        compile_prepared(options, bridge=_fake_bridge())
    assert not options.output.exists()


def test_malformed_or_unprepared_companion_refuses(tmp_path: Path) -> None:
    options = _inputs(tmp_path / "inputs")
    deps = options.inputs / "compiler-dependencies.json"  # type: ignore[operator]
    deps.write_text(
        '{"schemaVersion":"compiler-dependencies/v2","preparedMedia":[],"preparedMedia":[]}'
    )
    with pytest.raises(BuildJobError, match="duplicate key"):
        select_prepared_inputs(options)
    assert not options.output.exists()
    fixture = json.loads(
        (FIXTURES / "selected-clip-ntsc.input.golden.json").read_bytes()
    )
    fixture["dependencies"]["preparedMedia"] = []
    deps.write_text(json.dumps(fixture["dependencies"]))
    with pytest.raises(NeedsAction, match="prepared media does not match"):
        compile_prepared(options, bridge=_fake_bridge())


def test_malformed_prepared_media_identity_has_clear_refusal(tmp_path: Path) -> None:
    options = _inputs(tmp_path / "inputs")
    deps = options.inputs / "compiler-dependencies.json"  # type: ignore[operator]
    value = json.loads(deps.read_bytes())
    value["preparedMedia"][0]["requirementKey"] = ["not-a-key"]
    deps.write_text(json.dumps(value))
    with pytest.raises(BuildJobError, match="invalid prepared media binding"):
        compile_prepared(options, bridge=_fake_bridge())


def test_saved_media_plan_cannot_drift_from_compiler(tmp_path: Path) -> None:
    options = _inputs(tmp_path / "inputs")
    (options.inputs / "media-needs.json").write_text(  # type: ignore[operator]
        json.dumps({"ok": True, "requirements": []})
    )
    with pytest.raises(BuildJobError, match="saved media-needs"):
        compile_prepared(options, bridge=_fake_bridge())


def test_preparation_needs_input_cannot_change_temporal_plan(tmp_path: Path) -> None:
    options = _inputs(tmp_path / "inputs")
    (options.inputs / "media-needs.dependencies.json").write_text(  # type: ignore[operator]
        (options.inputs / "compiler-dependencies.json").read_text()  # type: ignore[operator]
    )
    calls: list[tuple[str, Path, Path]] = []
    original = _fake_bridge(calls=calls)

    def changed(kind: str, doc: Path, deps: Path) -> BridgeOutput:
        value = original(kind, doc, deps)
        if deps.name == "media-needs.dependencies.json":
            value.data["needs"] = {"ok": True, "requirements": []}
        return value

    with pytest.raises(BuildJobError, match="temporal plan"):
        compile_prepared(options, bridge=changed)
    assert [name for name, _, _ in calls] == ["needs", "needs"]


def test_compiler_input_hash_mismatch_never_publishes_results(tmp_path: Path) -> None:
    options = _inputs(tmp_path / "inputs")
    with pytest.raises(BuildJobError, match="inputs changed"):
        compile_prepared(options, bridge=_fake_bridge(bad_hash=True))
    assert not (options.output / "timeline-manifest.json").exists()


def test_output_collision_is_refused_without_invoking_compiler(tmp_path: Path) -> None:
    options = _inputs(tmp_path / "inputs")
    options.output.mkdir()
    sentinel = options.output / "leave-untouched"
    sentinel.write_text("saved")

    def forbidden(*_: Any) -> BridgeOutput:
        pytest.fail("no compiler call is permitted on output collision")

    with pytest.raises(BuildJobError, match="output already exists"):
        compile_prepared(options, bridge=forbidden)
    assert sentinel.read_text() == "saved"


def test_symlink_and_ambiguous_companion_refused(tmp_path: Path) -> None:
    options = _inputs(tmp_path / "inputs")
    nested = options.inputs / "resolving_media"  # type: ignore[operator]
    nested.mkdir()
    (nested / "compiler-dependencies.json").write_text(
        (options.inputs / "compiler-dependencies.json").read_text()  # type: ignore[operator]
    )
    with pytest.raises(BuildJobError, match="ambiguous"):
        select_prepared_inputs(options)
    (nested / "compiler-dependencies.json").unlink()
    (nested / "compiler-dependencies.json").symlink_to(
        options.inputs / "compiler-dependencies.json"  # type: ignore[operator]
    )
    with pytest.raises(BuildJobError, match="ambiguous"):
        select_prepared_inputs(options)


@pytest.mark.parametrize("change_input", [False, True])
def test_compile_keeps_blocked_report_with_actionable_reason(
    tmp_path: Path, change_input: bool
) -> None:
    options = _inputs(tmp_path / "inputs")
    fake = _fake_bridge()
    report = {
        "status": "blocked",
        "diagnostics": [
            {"severity": "blocking", "message": "The installed quote title is missing."}
        ],
    }
    raw = json.dumps(report)

    def bridge(kind: str, document: Path, dependencies: Path) -> BridgeOutput:
        response = fake(kind, document, dependencies)
        if kind == "compile":
            if change_input:
                document.write_bytes(document.read_bytes() + b"\n")
            raise BlockedBuildReport(raw, report, response)
        return response

    if change_input:
        with pytest.raises(BuildJobError, match="compiler inputs changed"):
            compile_prepared(options, bridge=bridge)
        assert not (options.output / "build-report.json").exists()
        return
    with pytest.raises(BlockedBuildReport, match="quote title is missing"):
        compile_prepared(options, bridge=bridge)
    assert (options.output / "build-report.json").read_text() == raw
    assert not (options.output / "timeline-manifest.json").exists()


def test_cli_reports_delivery_failure_as_non_success(
    tmp_path: Path, capsys: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    options = _inputs(tmp_path / "inputs")

    def fail(_options: BuildOptions, *, timings: StageTimings) -> None:
        with timings.span("Resolve step + check"):
            timings.run("build", lambda: (_ for _ in ()).throw(NeedsAction("offline")))

    monkeypatch.setattr(build_timeline_cli, "build_once", fail)
    exit_code = build_timeline_cli.main(
        ["--script", str(options.script), "--output", str(options.output)]
    )
    assert exit_code != 0
    output = capsys.readouterr()
    assert "Build refused: offline" in output.err
    assert "build: FAIL" in output.out
    assert "Resolve step + check: FAIL" in output.out
    assert "FAIL: timeline was not delivered" in output.out


@pytest.mark.parametrize(
    "warning",
    [
        "MUSIC_FILE_MISSING: optional-bed.wav could not be found",
        "MUSIC_SOURCE_SHORTER: optional-bed.wav ended before the selected rows",
    ],
)
def test_standalone_build_with_music_warnings_remains_successful(
    tmp_path: Path, capsys: Any, monkeypatch: pytest.MonkeyPatch, warning: str
) -> None:
    options = _inputs(tmp_path / "inputs")

    def delivered(_options: BuildOptions, *, timings: StageTimings) -> DeliveryResult:
        return DeliveryResult(
            project_name="VERA fresh",
            timeline_name="VERA timeline",
            frames=75,
            numerator=25,
            denominator=1,
            music_warnings=(warning,),
        )

    monkeypatch.setattr(build_timeline_cli, "build_once", delivered)
    monkeypatch.delenv("VERA_STT_QA_AUTHORING_TOKEN", raising=False)
    code = build_timeline_cli.main(
        ["--script", str(options.script), "--output", str(options.output)]
    )
    output = capsys.readouterr()
    assert code == 0
    assert f"Music warning: {warning}" in output.out
    assert "PASS" in output.out
    assert output.err == ""
    assert "saved and independently verified" in output.out


def test_build_says_when_an_accepted_narration_trim_was_left_out(
    tmp_path: Path, capsys: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    options = _inputs(tmp_path / "inputs")

    def delivered(_options: BuildOptions, *, timings: StageTimings) -> DeliveryResult:
        return DeliveryResult(
            "Studio Project",
            "New Timeline",
            25,
            25,
            1,
            narration_trim_warnings=("row row-2: It plays in full.",),
        )

    monkeypatch.setattr(build_timeline_cli, "build_once", delivered)
    monkeypatch.delenv("VERA_STT_QA_AUTHORING_TOKEN", raising=False)
    code = build_timeline_cli.main(
        ["--script", str(options.script), "--output", str(options.output)]
    )
    assert code == 0
    said = capsys.readouterr().out
    assert "Narration trim not used: row row-2: It plays in full." in said


def test_cli_publishes_latest_report_when_local_authoring_is_configured(
    tmp_path: Path, capsys: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    options = _inputs(tmp_path / "inputs")
    published: list[Path] = []

    def delivered(_options: BuildOptions, *, timings: StageTimings) -> DeliveryResult:
        return DeliveryResult("Studio Project", "New Timeline", 25, 25, 1)

    def publish(path: Path) -> tuple[bool, str]:
        published.append(path)
        return True, ""

    monkeypatch.setattr(build_timeline_cli, "build_once", delivered)
    monkeypatch.setattr(build_timeline_cli, "publish_latest_music_warnings", publish)
    monkeypatch.setenv("VERA_STT_QA_AUTHORING_TOKEN", "a" * 64)

    code = build_timeline_cli.main(
        ["--script", str(options.script), "--output", str(options.output)]
    )

    output = capsys.readouterr()
    assert code == 0
    assert published == [options.output / "build-report.json"]
    assert "Latest build warnings published in VERA." in output.out
    assert output.err == ""


def test_standalone_build_without_music_warnings_remains_successful(
    tmp_path: Path, capsys: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    options = _inputs(tmp_path / "inputs")

    def delivered(_options: BuildOptions, *, timings: StageTimings) -> DeliveryResult:
        return DeliveryResult("Studio Project", "New Timeline", 25, 25, 1)

    monkeypatch.setattr(build_timeline_cli, "build_once", delivered)
    monkeypatch.delenv("VERA_STT_QA_AUTHORING_TOKEN", raising=False)
    code = build_timeline_cli.main(
        ["--script", str(options.script), "--output", str(options.output)]
    )

    output = capsys.readouterr()
    assert code == 0
    assert "saved and independently verified" in output.out
    assert output.err == ""


def test_publish_failure_reports_verified_build_and_offers_publish_retry(
    tmp_path: Path, capsys: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    options = _inputs(tmp_path / "inputs")

    def delivered(_options: BuildOptions, *, timings: StageTimings) -> DeliveryResult:
        return DeliveryResult(
            "Studio Project",
            "New Timeline",
            25,
            25,
            1,
            music_warnings=("MUSIC_SOURCE_SHORTER: bed.wav ended early",),
        )

    monkeypatch.setattr(build_timeline_cli, "build_once", delivered)
    monkeypatch.setattr(
        build_timeline_cli,
        "publish_latest_music_warnings",
        lambda _path: (False, "local host unavailable"),
    )
    monkeypatch.setenv("VERA_STT_QA_AUTHORING_TOKEN", "a" * 64)
    code = build_timeline_cli.main(
        ["--script", str(options.script), "--output", str(options.output)]
    )

    output = capsys.readouterr()
    assert code == 0
    assert "local host unavailable" in output.err
    assert "--publish-report" in output.err
    assert "saved and independently verified" in output.out
    assert "Latest build warnings published" not in output.out


def test_package_subtimings_are_explicitly_opt_in() -> None:
    arguments = ["--script", "script.json", "--output", "fresh-output"]
    assert build_timeline_cli.parser().parse_args(arguments).package_timings is False
    assert (
        build_timeline_cli.parser()
        .parse_args([*arguments, "--package-timings"])
        .package_timings
        is True
    )


def test_cli_package_cache_override_reaches_build_options(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    options = _inputs(tmp_path / "inputs")
    submitted: list[BuildOptions] = []

    def fake_build(value: BuildOptions, *, timings: StageTimings) -> DeliveryResult:
        submitted.append(value)
        return DeliveryResult("Studio Project", "New Timeline", 25, 25, 1)

    monkeypatch.setattr(build_timeline_cli, "build_once", fake_build)
    cache = tmp_path / "custom-cache"
    assert (
        build_timeline_cli.main(
            [
                "--script",
                str(options.script),
                "--output",
                str(options.output),
                "--package-cache",
                str(cache),
            ]
        )
        == 0
    )
    assert submitted[0].package_cache == cache


def test_package_cache_summary_precedes_native_connection(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    compiled = _package_inputs(tmp_path)
    cache = tmp_path / "media-cache"
    monkeypatch.setattr(
        build_timeline_once,
        "_external_resolve",
        lambda: (_ for _ in ()).throw(NeedsAction("no Resolve")),
    )
    results: list[list[str]] = []
    for index in range(2):
        selected = CompileResult(
            compiled.inputs,
            tmp_path / f"compiled-cache-{index}",
            compiled.manifest,
            compiled.report,
            compiled.needs,
        )
        lines: list[str] = []
        with pytest.raises(NeedsAction, match="no Resolve"):
            deliver_compiled(
                selected,
                timings=StageTimings(emit=lines.append),
                package_cache=cache,
            )
        results.append(lines)
    assert any("package cache: reused=0 processed=" in line for line in results[0])
    assert any(
        "package cache: reused=" in line and "processed=0" in line
        for line in results[1]
    )
    assert all(
        next(i for i, line in enumerate(lines) if line.startswith("package cache:"))
        < next(i for i, line in enumerate(lines) if line.startswith("connect: FAIL"))
        for lines in results
    )


def test_cache_override_inside_build_output_refuses_without_writing(
    tmp_path: Path,
) -> None:
    compiled = _package_inputs(tmp_path)
    inside = compiled.output / "cache"
    with pytest.raises(BuildJobError, match="outside the build output"):
        deliver_compiled(
            compiled,
            timings=StageTimings(emit=lambda _: None),
            package_cache=inside,
        )
    assert not inside.exists()
    disguised_inside = tmp_path / "uncreated" / ".." / compiled.output.name / "cache"
    with pytest.raises(BuildJobError, match="outside the build output"):
        deliver_compiled(
            compiled,
            timings=StageTimings(emit=lambda _: None),
            package_cache=disguised_inside,
        )
    assert not inside.exists()
    with pytest.raises(BuildJobError, match="outside the build output"):
        deliver_compiled(
            compiled,
            timings=StageTimings(emit=lambda _: None),
            package_cache=tmp_path,
        )


def test_timing_tracks_fractional_duration_and_failed_stage() -> None:
    times = iter([0.0, 2.0, 2.25, 3.0])
    lines: list[str] = []
    timing = StageTimings(clock=lambda: next(times), emit=lines.append)
    assert timing.run("compile", lambda: 11) == 11
    assert timing.finish(
        frames=1107, numerator=24000, denominator=1001, passed=True
    ) == ("PASS: 1107 frames (46.171s timeline); total 3.00s")
    assert lines[0] == "compile: PASS (0.25s)"
    times = iter([0.0, 1.0, 1.75])
    failures: list[str] = []
    reporter = StageTimings(clock=lambda: next(times), emit=failures.append)
    with pytest.raises(RuntimeError, match="uncertain"):
        reporter.run("build", lambda: (_ for _ in ()).throw(RuntimeError("uncertain")))
    assert failures == ["build: FAIL (0.75s)"]


def test_timing_span_records_elapsed_on_success_and_failure() -> None:
    now = [0.0]
    lines: list[str] = []
    reporter = StageTimings(clock=lambda: now[0], emit=lines.append)
    now[0] = 3.0
    with reporter.span("Resolve step + check"):
        now[0] = 15.5
    assert lines == ["Resolve step + check: PASS (12.50s)"]
    assert reporter.stages == [("Resolve step + check", 12.5)]

    with (
        pytest.raises(UncertainResult, match="unknown native write"),
        reporter.span("Resolve step + check"),
    ):
        now[0] = 18.0
        raise UncertainResult("unknown native write")
    assert lines[-1] == "Resolve step + check: FAIL (2.50s)"

    with pytest.raises(KeyboardInterrupt), reporter.span("Resolve step + check"):
        now[0] = 20.0
        raise KeyboardInterrupt
    assert lines[-1] == "Resolve step + check: FAIL (2.00s)"


def _package_inputs(
    tmp_path: Path, *, rate: str = "25fps", case: PackageCase | None = None
) -> CompileResult:
    if case is None:
        case = make_package_case(tmp_path / "fixture", rate=rate)
    companions = tmp_path / "companions"
    companions.mkdir()
    preparation_file = companions / "preparation-paths.json"
    media_file = companions / "media-paths.json"
    preparation_file.write_text(
        json.dumps({key: str(path) for key, path in case.preparation_paths.items()})
    )
    media_file.write_text(
        json.dumps({key: str(path) for key, path in case.media_paths.items()})
    )
    output = tmp_path / "compiled"
    output.mkdir()
    return CompileResult(
        inputs=PreparedInputs(
            script=case.document_path,
            dependencies=case.dependencies_path,
            needs_input=None,
            recorded_needs=None,
            preparation_paths=preparation_file,
            media_paths=media_file,
        ),
        output=output,
        manifest=case.manifest_path,
        report=case.report_path,
        needs={},
    )


def _verified_native_map(
    attestation: Path, digest: str, *, existing_project: str | None = None
) -> dict[str, Any]:
    checked = load_verified_package_v2(attestation, digest)
    tracks = {track["id"]: track for track in checked.view["tracks"]}
    observations = [
        {
            "eventId": event["id"],
            "resolveItemId": f"reopened-uid-{index}",
            "trackId": event["trackId"],
            "trackKind": tracks[event["trackId"]]["kind"],
            "trackIndex": tracks[event["trackId"]]["index"],
            "startFrame": event["recordRange"]["startFrame"],
            "durationFrames": event["recordRange"]["durationFrames"],
            "name": event["id"],
            "mediaId": None,
            "sourceStartFrame": None,
            "sourceEndFrame": None,
        }
        for index, event in enumerate(checked.view["events"])
    ]
    return make_row_timeline_map(
        checked.manifest,
        checked.view,
        observations,
        project_name=existing_project or checked.attestation["projectName"],
        resolve_project_id="reopened-project-uid",
        timeline_name=checked.attestation["timelineName"],
        timeline_id="reopened-timeline-uid",
        version=2,
    )


@pytest.mark.slow
def test_2997_package_preserves_samples_and_word_frames_after_ten_minutes(
    tmp_path: Path,
) -> None:
    options = _inputs(tmp_path / "inputs", "presenter-still-fallback")
    root = options.script.parent
    dependencies_path = root / "compiler-dependencies.json"
    deps = json.loads(dependencies_path.read_bytes())
    rate = {"numerator": 30000, "denominator": 1001}
    deps["timeline"].update(frameRate=rate, durationFrames=18011)
    torso = (
        Path(__file__).resolve().parents[1]
        / "packages/contracts/src/assets/generic-torso-v1.svg"
    )
    deps["authoringDefaults"]["presenterStill"] = json.loads(
        torso.with_suffix(".json").read_bytes()
    )
    timing = deps["narrationTimingMaps"][0]
    audio = timing["audio"]
    audio_path = tmp_path / "synthetic-voice.wav"
    # Each five frames at 30000/1001 spans exactly 8008 samples at 48 kHz.
    # Add one sample to the frame boundaries to catch a rounded-down 29.97 clock.
    samples = 3602 * 8008 + 1
    with wave.open(str(audio_path), "wb") as wav:
        wav.setparams((1, 2, 48000, 0, "NONE", "not compressed"))
        wav.writeframes(bytes(samples * 2))
    audio["durationSamples"] = samples
    timing["audioHash"] = audio["audioHash"] = "sha256:" + hash_file(audio_path)
    document = json.loads(options.script.read_bytes())
    block = document["activeDraft"]["blocks"][0]
    block["text"] = "hello again"
    timing["textHash"] = deps["document"]["textHash"] = (
        "sha256:" + hashlib.sha256(block["text"].encode()).hexdigest()
    )
    token_id = "00000000-0000-4000-8000-000000000050"
    block["tokens"].append(
        dict(
            block["tokens"][0], id=token_id, value="again", startOffset=6, endOffset=11
        )
    )
    timing["tokens"].append(
        dict(
            timing["tokens"][0],
            tokenId=token_id,
            quotedText="again",
            startOffset=6,
            endOffset=11,
        )
    )
    for token, start_sample in zip(
        timing["tokens"], (3600 * 8008 + 1, 3601 * 8008 + 1), strict=True
    ):
        for key, sample in (
            ("startTime", start_sample),
            ("audibleEnd", start_sample + 1000),
        ):
            seconds = Fraction(sample, 48000)
            token[key] = {
                "numerator": seconds.numerator,
                "denominator": seconds.denominator,
            }

    note_fixture = json.loads(
        (FIXTURES / "editor-note-marker.input.golden.json").read_bytes()
    )
    onset = note_fixture["document"]["activeDraft"]["supportingItems"][0]
    second = deepcopy(onset)
    second.update(id="00000000-0000-4000-8000-000000000047", orderKey="a2")
    second["placement"]["anchor"]["anchor"].update(tokenId=token_id, quotedWord="again")
    document["activeDraft"]["supportingItems"] = [onset, second]
    del document["liveContentHash"]
    document["liveContentHash"] = deps["document"]["contentHash"] = _compiler_hash(
        document
    )
    options.script.write_text(json.dumps(document))
    dependencies_path.write_text(json.dumps(deps))
    (root / "preparation-paths.json").write_text("{}")
    media_paths = root / "media-paths.json"
    paths = {f"source:{audio['narrationAssetId']}": str(audio_path)}
    media_paths.write_text(json.dumps(paths))

    timings = StageTimings(emit=lambda _: None)
    compiled = compile_prepared(options, timings=timings)
    manifest = json.loads(compiled.manifest.read_bytes())
    stand_in = next(e for e in manifest["events"] if e["kind"] == "placeholder")
    paths[f"event:{stand_in['eventId']}"] = str(torso)
    media_paths.write_text(json.dumps(paths))
    checked, _, _ = package_compiled(compiled, timings=timings)
    assert checked.manifest["timeline"]["frameRate"] == rate
    assert checked.manifest["timeline"]["durationFrames"] == 18011
    narration = next(e for e in checked.view["events"] if e["kind"] == "narration")
    assert narration["recordRange"] == {"startFrame": 0, "durationFrames": 18011}
    assert [m["frame"] for m in checked.view["markers"]] == [18001, 18006]
    delivered_audio = next(s for s in checked.view["sources"] if s["kind"] == "audio")
    with wave.open(str(checked.root / delivered_audio["path"]), "rb") as wav:
        assert (wav.getframerate(), wav.getnframes()) == (48000, samples)


def test_real_package_and_attestation_precede_external_preflight_and_native_build(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    compiled = _package_inputs(tmp_path, rate="ntsc")
    resolve = object()
    calls: list[str] = []
    created: dict[str, tuple[str, ...]] = {}
    monkeypatch.setattr(build_timeline_once, "_external_resolve", lambda: resolve)

    def fake_workflow(
        connected: Any, attestation: Path, digest: str, **kwargs: Any
    ) -> dict[str, Any]:
        assert connected is resolve
        checked = load_verified_package_v2(attestation, digest)
        name = checked.attestation["projectName"]
        assert checked.manifest["timeline"]["frameRate"] == {
            "numerator": 24000,
            "denominator": 1001,
        }
        assert kwargs["external_scripting"] == "Local"
        assert kwargs["allow_fractional_native"] is True
        if kwargs.get("action") != "build":
            calls.append("preflight")
            assert name not in created
            return {"status": "preflight_passed"}
        calls.append("build")
        assert kwargs["authorize_new_nonproduction"] is True
        assert name not in created
        before = dict(created)
        created[name] = (name,)
        assert all(created[key] == value for key, value in before.items())
        for stage in ("build", "save/reopen", "verify"):
            kwargs["stage_observer"](stage, 0.1, True)
        return {
            "status": "verified",
            "verified": True,
            "discrepancies": [],
            "partialTargetRetained": False,
            "rowTimelineMap": _verified_native_map(attestation, digest),
        }

    monkeypatch.setattr(build_timeline_once, "run_workflow_delivery_v2", fake_workflow)
    reporter = StageTimings(emit=lambda line: calls.append(line.split(":")[0]))
    first = deliver_compiled(compiled, timings=reporter)
    assert (first.numerator, first.denominator) == (24000, 1001)
    saved_map = json.loads((compiled.output / "row-timeline-map.json").read_text())
    assert saved_map == _verified_native_map(
        compiled.output / "v2-attestation.json",
        hash_file(compiled.output / "v2-attestation.json").removeprefix("sha256:"),
    )
    assert sum(len(row["items"]) for row in saved_map["rows"]) > 0
    assert first.project_name == first.timeline_name
    assert calls == [
        "package",
        "attest",
        "connect",
        "preflight",
        "preflight",
        "build",
        "build",
        "save/reopen",
        "verify",
        "Resolve step + check",
    ]

    # The CLI must register the actual verified package for the next app plan.
    from vera_timeline_agent import update_plan_job

    registry = update_plan_job.UpdateBaselines(tmp_path / "baseline-index")
    monkeypatch.setattr(update_plan_job, "UpdateBaselines", lambda: registry)
    monkeypatch.setattr(build_timeline_cli, "build_once", lambda *_args, **_kw: first)
    monkeypatch.delenv("VERA_STT_QA_AUTHORING_TOKEN", raising=False)
    assert (
        build_timeline_cli.main(
            ["--script", str(compiled.inputs.script), "--output", str(compiled.output)]
        )
        == 0
    )
    document = json.loads(compiled.inputs.script.read_bytes())
    baseline = registry.get(document["projectId"], document["id"])
    assert baseline is not None
    assert baseline.folder == compiled.output
    assert baseline.timeline_name == first.timeline_name

    first_snapshot = dict(created)
    compiled2 = CompileResult(
        compiled.inputs,
        tmp_path / "compiled-second",
        compiled.manifest,
        compiled.report,
        compiled.needs,
    )
    detail_lines: list[str] = []
    result2 = deliver_compiled(
        compiled2,
        timings=StageTimings(emit=detail_lines.append, package_detail=True),
    )
    for stage in (
        "source hash",
        "copy + streamed hash",
        "slates",
        "audio",
        "receipt hash",
        "verification",
    ):
        assert any(line.startswith(f"package/{stage}: PASS (") for line in detail_lines)
    assert any(
        line.startswith("package/outer verification: PASS (") for line in detail_lines
    )
    assert next(
        i for i, line in enumerate(detail_lines) if line.startswith("package: PASS")
    ) > next(
        i
        for i, line in enumerate(detail_lines)
        if line.startswith("package/verification: PASS")
    )
    assert (compiled2.output / "row-timeline-map.json").is_file()
    assert first.project_name != result2.project_name
    assert {key: created[key] for key in first_snapshot} == first_snapshot


@pytest.mark.slow
@pytest.mark.parametrize(
    "research", [False, True], ids=["onscreen-placeholder", "research-need-to-find"]
)
def test_prepared_quote_placeholder_attests_before_resolve_connection(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, research: bool
) -> None:
    from test_quote_box_package import _compile_intentional_quote_case

    monkeypatch.setattr(
        quote_box_inputs,
        "verify_installed_quote_box_setting",
        lambda path=None: tmp_path / "EV24 Quote Box.setting",
    )
    case = make_package_case(tmp_path / "fixture", scenario="quote-background")
    result = _compile_intentional_quote_case(case, research=research)
    compiled = _package_inputs(tmp_path, case=case)
    report = result["report"]
    assert len(report["diagnostics"]) == 3
    assert {row["code"] for row in report["diagnostics"]} == {"VISUAL_UNDEFINED"}
    assert [row["kind"] for row in report["recoveryActions"]] == ["repair_document"]
    assert report["manualCompletionItems"] == []
    connections: list[str] = []
    stages: list[str] = []

    def connect() -> object:
        package = compiled.output / "package"
        attestation = compiled.output / "v2-attestation.json"
        verified = verify_v2_package(package)
        assert verified.event_count == len(result["manifest"]["events"])
        checked = load_verified_package_v2(
            attestation, hash_file(attestation).removeprefix("sha256:")
        )
        assert checked.attestation["status"] == "ready_to_import"
        assert checked.manifest == result["manifest"]
        retained = package / "Builds" / verified.build_id / "build-report.json"
        assert retained.read_bytes() == compiled.report.read_bytes()
        assert stages[:2] == ["package", "attest"]
        connections.append("verified")
        raise NeedsAction("controlled connector: no Resolve")

    def native_workflow(*args: Any, **kwargs: Any) -> Any:
        pytest.fail("native workflow must not run")

    monkeypatch.setattr(build_timeline_once, "_external_resolve", connect)
    monkeypatch.setattr(
        build_timeline_once, "run_workflow_delivery_v2", native_workflow
    )
    with pytest.raises(NeedsAction, match="controlled connector: no Resolve"):
        deliver_compiled(
            compiled,
            timings=StageTimings(emit=lambda line: stages.append(line.split(":")[0])),
        )
    assert connections == ["verified"]


def test_resolve_step_plus_check_includes_preflight_and_readback_not_packaging(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    compiled = _package_inputs(tmp_path)
    now = [0.0]
    lines: list[str] = []
    original_attest = attest_package_v2

    def slow_attest(*args: Any, **kwargs: Any) -> Any:
        now[0] += 20.0  # Upstream package work is not part of the Resolve speed bar.
        return original_attest(*args, **kwargs)

    def connect() -> object:
        now[0] += 2.0
        return object()

    def fake_workflow(
        _resolve: Any, attestation: Path, digest: str, **kwargs: Any
    ) -> dict[str, Any]:
        if kwargs.get("action") != "build":
            now[0] += 3.0  # Separate read-only preflight also takes time.
            return {"status": "preflight_passed"}
        for label, elapsed in (("build", 4.0), ("save/reopen", 5.0), ("verify", 1.0)):
            now[0] += elapsed
            kwargs["stage_observer"](label, elapsed, True)
        return {
            "status": "verified",
            "verified": True,
            "discrepancies": [],
            "partialTargetRetained": False,
            "rowTimelineMap": _verified_native_map(attestation, digest),
        }

    monkeypatch.setattr(build_timeline_once, "attest_package_v2", slow_attest)
    monkeypatch.setattr(build_timeline_once, "_external_resolve", connect)
    monkeypatch.setattr(build_timeline_once, "run_workflow_delivery_v2", fake_workflow)
    reporter = StageTimings(clock=lambda: now[0], emit=lines.append)
    result = deliver_compiled(compiled, timings=reporter)
    reporter.finish(
        frames=result.frames,
        numerator=result.numerator,
        denominator=result.denominator,
        passed=True,
    )
    assert "attest: PASS (20.00s)" in lines
    assert "Resolve step + check: PASS (15.00s)" in lines
    assert lines.index("Resolve step + check: PASS (15.00s)") > next(
        i for i, line in enumerate(lines) if line.startswith("verify: PASS")
    )
    assert lines[-1].endswith("total 35.00s")


@pytest.mark.parametrize(
    ("failure_at", "exception", "expected_seconds"),
    [("preflight", NeedsAction, 5.0), ("native", UncertainResult, 14.0)],
)
def test_resolve_step_plus_check_fails_on_refusal_or_uncertain_native_write(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    failure_at: str,
    exception: type[Exception],
    expected_seconds: float,
) -> None:
    compiled = _package_inputs(tmp_path)
    now = [0.0]
    lines: list[str] = []

    def connect() -> object:
        now[0] += 2.0
        return object()

    def fake_workflow(
        _resolve: Any, attestation: Path, digest: str, **kwargs: Any
    ) -> dict[str, Any]:
        if kwargs.get("action") != "build":
            now[0] += 3.0
            if failure_at == "preflight":
                return {"status": "stopped_safely", "refusal": "wrong project"}
            return {"status": "preflight_passed"}
        now[0] += 9.0
        kwargs["stage_observer"]("build", 9.0, False)
        return {"status": "mutation_failed", "partialTargetRetained": True}

    monkeypatch.setattr(build_timeline_once, "_external_resolve", connect)
    monkeypatch.setattr(build_timeline_once, "run_workflow_delivery_v2", fake_workflow)
    reporter = StageTimings(clock=lambda: now[0], emit=lines.append)
    with pytest.raises(exception):
        deliver_compiled(compiled, timings=reporter)
    reporter.fail()
    assert f"Resolve step + check: FAIL ({expected_seconds:.2f}s)" in lines
    assert lines[-1].startswith("FAIL: timeline was not delivered")


@pytest.mark.parametrize("allow_2997", [False, True])
def test_named_existing_project_is_used_only_by_explicit_opt_in(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, allow_2997: bool
) -> None:
    compiled = _package_inputs(tmp_path)
    monkeypatch.setattr(build_timeline_once, "_external_resolve", object)
    calls: list[tuple[str, str | None]] = []

    def fake_workflow(
        _resolve: Any, attestation: Path, digest: str, **kwargs: Any
    ) -> dict[str, Any]:
        assert kwargs["allow_fractional_native"] is False
        assert kwargs["allow_unverified_2997"] is allow_2997
        calls.append(
            (kwargs.get("action", "preflight"), kwargs.get("existing_project"))
        )
        if kwargs.get("action") != "build":
            return {"status": "preflight_passed"}
        for stage in ("build", "save/reopen", "verify"):
            kwargs["stage_observer"](stage, 0.01, True)
        return {
            "status": "verified",
            "verified": True,
            "discrepancies": [],
            "partialTargetRetained": False,
            "rowTimelineMap": _verified_native_map(
                attestation, digest, existing_project="Review Project"
            ),
        }

    monkeypatch.setattr(build_timeline_once, "run_workflow_delivery_v2", fake_workflow)
    result = deliver_compiled(
        compiled,
        timings=StageTimings(emit=lambda _: None),
        existing_project="Review Project",
        allow_unverified_2997=allow_2997,
    )
    assert result.project_name == "Review Project"
    assert result.timeline_name != result.project_name
    assert calls == [("preflight", "Review Project"), ("build", "Review Project")]


def test_build_says_when_a_table_highlight_word_is_not_applied(
    tmp_path: Path, capsys: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    compiled = _package_inputs(tmp_path)
    message = "The Table highlight word is not applied yet."
    monkeypatch.setattr(build_timeline_once, "_external_resolve", object)

    def workflow(
        _resolve: Any, attestation: Path, digest: str, **kwargs: Any
    ) -> dict[str, Any]:
        if kwargs.get("action") != "build":
            return {"status": "preflight_passed"}
        # The package is already checked; two Tables give the same report message.
        report = json.loads(compiled.report.read_bytes())
        report["diagnostics"] += [
            {"code": "TABLE_HIGHLIGHT_WORD_UNAPPLIED", "message": message}
        ] * 2
        compiled.report.write_text(json.dumps(report))
        for stage in ("build", "save/reopen", "verify"):
            kwargs["stage_observer"](stage, 0.01, True)
        return {
            "status": "verified",
            "verified": True,
            "discrepancies": [],
            "partialTargetRetained": False,
            "rowTimelineMap": _verified_native_map(attestation, digest),
        }

    monkeypatch.setattr(build_timeline_once, "run_workflow_delivery_v2", workflow)
    monkeypatch.setattr(
        build_timeline_cli,
        "build_once",
        lambda _options, *, timings: deliver_compiled(compiled, timings=timings),
    )
    monkeypatch.delenv("VERA_STT_QA_AUTHORING_TOKEN", raising=False)
    options = _inputs(tmp_path / "inputs")
    code = build_timeline_cli.main(
        ["--script", str(options.script), "--output", str(options.output)]
    )
    assert code == 0
    assert capsys.readouterr().out.splitlines().count(message) == 1


def test_failed_existing_build_publishes_receipt_and_explicit_retry_passes_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    compiled = _package_inputs(tmp_path)
    monkeypatch.setattr(build_timeline_once, "_external_resolve", object)
    monkeypatch.setattr(
        build_timeline_once,
        "package_compiled",
        lambda *_args, **_kwargs: (None, tmp_path / "attestation.json", "digest"),
    )
    receipt = {"assemblyBinId": "created-bin"}
    calls: list[tuple[str, Any]] = []

    def fake_workflow(*_args: Any, **kwargs: Any) -> dict[str, Any]:
        calls.append(
            (kwargs.get("action", "preflight"), kwargs.get("assembly_recovery"))
        )
        if kwargs.get("action") == "build":
            if kwargs.get("assembly_recovery") is not None:
                return {"status": "mutation_failed", "partialTargetRetained": True}
            return {
                "status": "mutation_failed",
                "partialTargetRetained": True,
                "failedAssemblyRecovery": receipt,
            }
        return {"status": "preflight_passed"}

    monkeypatch.setattr(build_timeline_once, "run_workflow_delivery_v2", fake_workflow)
    with pytest.raises(UncertainResult, match="--recover-assembly"):
        deliver_compiled(
            compiled,
            timings=StageTimings(emit=lambda _: None),
            existing_project="Review Project",
        )
    receipt_path = compiled.output / "failed-assembly-recovery.json"
    assert json.loads(receipt_path.read_text()) == receipt
    assert calls == [("preflight", None), ("build", None)]
    compiled = replace(compiled, output=tmp_path / "retry")
    compiled.output.mkdir()
    with pytest.raises(UncertainResult, match="named existing project retained"):
        deliver_compiled(
            compiled,
            timings=StageTimings(emit=lambda _: None),
            existing_project="Review Project",
            recover_assembly=receipt_path,
        )
    assert calls[-2:] == [("preflight", receipt), ("build", receipt)]
    assert not (compiled.output / receipt_path.name).exists()


def test_cli_existing_project_output_and_bad_name(
    tmp_path: Path, capsys: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    options = _inputs(tmp_path / "inputs")
    observed: list[BuildOptions] = []

    def fake_build(submitted: BuildOptions, *, timings: StageTimings) -> DeliveryResult:
        observed.append(submitted)
        return DeliveryResult("Review Project", "VERA New", 250, 25, 1)

    monkeypatch.setattr(build_timeline_cli, "build_once", fake_build)
    arguments = ["--script", str(options.script), "--output", str(options.output)]
    assert (
        build_timeline_cli.main([*arguments, "--existing-project", "Review Project"])
        == 0
    )
    output = capsys.readouterr()
    assert "New timeline in named Studio project" in output.out
    assert "PASS: 250 frames" in output.out
    assert observed[0].existing_project == "Review Project"
    assert observed[0].allow_unverified_2997 is False
    receipt = tmp_path / "failed-assembly-recovery.json"
    assert (
        build_timeline_cli.main(
            [
                *arguments,
                "--existing-project",
                "Review Project",
                "--recover-assembly",
                str(receipt),
                "--allow-unverified-2997",
            ]
        )
        == 0
    )
    assert observed[1].recover_assembly == receipt
    assert observed[1].allow_unverified_2997 is True
    with pytest.raises(SystemExit):
        build_timeline_cli.main([*arguments, "--allow-unverified-2997"])
    assert (
        "--allow-unverified-2997 requires --existing-project" in capsys.readouterr().err
    )
    with pytest.raises(SystemExit):
        build_timeline_cli.main([*arguments, "--recover-assembly", str(receipt)])
    assert (
        build_timeline_cli.main([*arguments, "--existing-project", " Review Project "])
        == 2
    )
    assert len(observed) == 2
    assert "invalid existing project name" in capsys.readouterr().err


def test_attested_manifest_drift_refuses_before_resolve_connects(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    compiled = _package_inputs(tmp_path)

    def attest_then_change_manifest(package: Path, output: Path) -> Path:
        result = attest_package_v2(package, output)
        manifest = json.loads(compiled.manifest.read_bytes())
        manifest["timeline"]["durationFrames"] += 1
        compiled.manifest.write_text(json.dumps(manifest))
        return result

    monkeypatch.setattr(
        build_timeline_once, "attest_package_v2", attest_then_change_manifest
    )
    monkeypatch.setattr(
        build_timeline_once,
        "_external_resolve",
        lambda: pytest.fail("changed manifest must refuse before connecting"),
    )
    with pytest.raises(BuildJobError, match="attested package does not match"):
        deliver_compiled(compiled, timings=StageTimings(emit=lambda _: None))


def test_issue88_cli_prints_exact_named_cut_without_claiming_a_dissolve(
    tmp_path: Path, capsys: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    options = _inputs(tmp_path / "inputs")

    def fake_build(
        _submitted: BuildOptions, *, timings: StageTimings
    ) -> DeliveryResult:
        return DeliveryResult(
            "New Studio",
            "Rough Cut",
            192,
            24,
            1,
            ("Transition pair-88 (row-A -> row-B) at frame 96: short handles",),
        )

    monkeypatch.setattr(build_timeline_cli, "build_once", fake_build)
    assert (
        build_timeline_cli.main(
            ["--script", str(options.script), "--output", str(options.output)]
        )
        == 0
    )
    output = capsys.readouterr().out
    assert "cut_insufficient_handles" in output
    assert "row-A -> row-B" in output and "frame 96" in output
    assert "verified" in output


def test_absent_resolve_refuses_after_packaging_without_any_native_write(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    compiled = _package_inputs(tmp_path)
    monkeypatch.setattr(
        build_timeline_once,
        "_external_resolve",
        lambda: (_ for _ in ()).throw(
            NeedsAction(
                "DaVinci Resolve Studio is not running or external scripting "
                "is unavailable"
            )
        ),
    )
    monkeypatch.setattr(
        build_timeline_once,
        "run_workflow_delivery_v2",
        lambda *_args, **_kwargs: pytest.fail("closed Resolve must not reach workflow"),
    )
    with pytest.raises(NeedsAction, match="not running"):
        deliver_compiled(compiled, timings=StageTimings(emit=lambda _: None))


def test_exclusive_native_lock_rejects_contention_and_releases(tmp_path: Path) -> None:
    lock_path = tmp_path / "resolve.lock"
    with (
        exclusive_resolve_build(lock_path),
        pytest.raises(NeedsAction, match="already building"),
        exclusive_resolve_build(lock_path),
    ):
        pytest.fail("contending call acquired native lock")
    with exclusive_resolve_build(lock_path):
        pass


def test_foreground_and_installed_delivery_share_one_native_lock() -> None:
    from vera_timeline_agent import resolve_native_owner

    with exclusive_resolve_build():
        with pytest.raises(resolve_native_owner.NativeOwnerError) as error:
            resolve_native_owner.acquire_native_owner()
        assert error.value.reason == "owner_busy"
    with (
        resolve_native_owner.native_owner(),
        pytest.raises(NeedsAction, match="already building"),
        exclusive_resolve_build(),
    ):
        pytest.fail("foreground entered while installed route holds Resolve")


@pytest.mark.parametrize("marker", ["parent", "issue328"])
def test_foreground_refuses_unresolved_previous_native_write(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, marker: str
) -> None:
    from vera_timeline_agent import resolve_native_owner

    monkeypatch.setattr(
        resolve_native_owner, "OWNER_LOCK_PATH", tmp_path / "native-owner.lock"
    )
    monkeypatch.setattr(
        resolve_native_owner, "PARENT_ACTIVE_PATH", tmp_path / "active.json"
    )
    monkeypatch.setattr(
        resolve_native_owner, "ISSUE328_ACTIVE_PATH", tmp_path / "issue328.json"
    )
    marker_path = (
        resolve_native_owner.PARENT_ACTIVE_PATH
        if marker == "parent"
        else resolve_native_owner.ISSUE328_ACTIVE_PATH
    )
    marker_path.write_text("unresolved operation")
    with (
        pytest.raises(UncertainResult, match="unresolved prior native operation"),
        exclusive_resolve_build(),
    ):
        pytest.fail("a retained uncertain native marker must prevent foreground writes")
    marker_path.unlink()
    with exclusive_resolve_build():
        pass


def test_native_partial_write_uncertainty_never_retries(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    compiled = _package_inputs(tmp_path)
    monkeypatch.setattr(build_timeline_once, "_external_resolve", object)
    calls: list[str] = []

    def fake_workflow(*_args: Any, **kwargs: Any) -> dict[str, Any]:
        action = kwargs.get("action", "preflight")
        calls.append(action)
        if action == "build":
            kwargs["stage_observer"]("build", 0.1, False)
            return {"status": "mutation_failed", "partialTargetRetained": True}
        return {"status": "preflight_passed"}

    monkeypatch.setattr(build_timeline_once, "run_workflow_delivery_v2", fake_workflow)
    with pytest.raises(UncertainResult, match="partial disposable project retained"):
        deliver_compiled(compiled, timings=StageTimings(emit=lambda _: None))
    assert calls == ["preflight", "build"]


@pytest.mark.parametrize(
    "outcome",
    [
        "preflight-refusal",
        "verify-failed",
        "native-uncertain",
        "missing-map",
        "altered-map",
        "publish-failed",
    ],
)
def test_row_map_publishes_only_once_after_verified_native_readback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, outcome: str
) -> None:
    compiled = _package_inputs(tmp_path)
    monkeypatch.setattr(build_timeline_once, "_external_resolve", object)
    actions: list[str] = []

    def workflow(
        _resolve: Any, attestation: Path, digest: str, **kwargs: Any
    ) -> dict[str, Any]:
        action = kwargs.get("action", "preflight")
        actions.append(action)
        if action == "preflight":
            if outcome == "preflight-refusal":
                return {"status": "stopped_safely", "refusal": "wrong current project"}
            return {"status": "preflight_passed"}
        if outcome == "native-uncertain":
            return {"status": "mutation_failed", "partialTargetRetained": True}
        if outcome == "verify-failed":
            return {"status": "verification_failed", "partialTargetRetained": True}
        native_map = _verified_native_map(attestation, digest)
        if outcome == "altered-map":
            native_map["rows"][0]["items"][0]["startFrame"] += 1
        return {
            "status": "verified",
            "verified": True,
            "discrepancies": [],
            "partialTargetRetained": False,
            **({} if outcome == "missing-map" else {"rowTimelineMap": native_map}),
        }

    monkeypatch.setattr(build_timeline_once, "run_workflow_delivery_v2", workflow)
    if outcome == "publish-failed":
        original_publish = publish_immutable_output

        def fail_map_publish(path: Path, content: bytes) -> None:
            if path.name == "row-timeline-map.json":
                raise OSError("simulated disk write failure")
            original_publish(path, content)

        monkeypatch.setattr(
            build_timeline_once, "publish_immutable_output", fail_map_publish
        )

    error_type: type[Exception] = (
        NeedsAction if outcome == "preflight-refusal" else UncertainResult
    )
    with pytest.raises(error_type):
        deliver_compiled(compiled, timings=StageTimings(emit=lambda _: None))
    assert actions == (
        ["preflight"] if outcome == "preflight-refusal" else ["preflight", "build"]
    )
    assert not (compiled.output / "row-timeline-map.json").exists()


def _temporary_resolve_app(tmp_path: Path) -> tuple[Path, Path]:
    app = tmp_path.resolve() / "DaVinci Resolve.app"
    library = app / "Contents/Libraries/Fusion/fusionscript.so"
    library.parent.mkdir(parents=True)
    library.write_bytes(b"inert test library")
    return app, library


def test_external_adapter_uses_raw_sdk_resolve_and_closed_app_refuses(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app, _ = _temporary_resolve_app(tmp_path)
    monkeypatch.setattr(studio_spike, "DEFAULT_APP_PATH", app)
    sdk_resolve = object()
    facts = SimpleNamespace(
        app_installed=True,
        scripting_module_installed=True,
        bundle_identifier=studio_spike.BLACKMAGIC_BUNDLE_ID,
        bundle_version="21.1.1",
        bundle_build="21.1.10010",
        mas_receipt=False,
    )
    monkeypatch.setattr(
        studio_spike, "detect_local_capabilities", lambda **_kwargs: facts
    )
    monkeypatch.setattr(
        studio_spike,
        "load_resolve_adapter",
        lambda observed, *, scripting_library: (
            SimpleNamespace(
                resolve=sdk_resolve,
                connected_facts=lambda: studio_spike.ConnectedFacts(
                    "DaVinci Resolve Studio", "studio", "21.1.1", "10", True
                ),
            )
            if observed is facts
            and scripting_library
            == studio_spike.DEFAULT_APP_PATH
            / "Contents/Libraries/Fusion/fusionscript.so"
            else None
        ),
    )
    assert build_timeline_once._external_resolve() is sdk_resolve
    monkeypatch.setattr(
        studio_spike,
        "load_resolve_adapter",
        lambda _facts, **_kwargs: (_ for _ in ()).throw(RuntimeError("closed SDK")),
    )
    with pytest.raises(NeedsAction, match="DaVinci Resolve Studio is not running"):
        build_timeline_once._external_resolve()


def _set_scripting_preference(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, mode: str | None
) -> Path:
    preferences = tmp_path / "resolve-config.dat"
    if mode is not None:
        preferences.write_text(
            f"Local.GPU.Scopes = 1\nSystem.Scripting.Mode = {mode}\n"
        )
    monkeypatch.setattr(build_timeline_once, "RESOLVE_PREFERENCES_FILE", preferences)
    return preferences


@pytest.mark.parametrize(
    (
        "version",
        "bundle_build",
        "runtime_version",
        "runtime_build",
        "mode",
        "allowed",
        "widen_policy",
    ),
    [
        ("21.2.0", "21.2.00006", "21.2.0", "6", "1", True, False),
        ("21.2.0", "21.2.00006", "21.2.0", "6", "2", False, False),  # Network
        ("21.2.0", "21.2.00006", "21.2.0", "6", "0", False, False),
        ("21.2.0", "21.2.00006", "21.2.0", "6", "bogus", False, False),
        ("21.2.0", "21.2.00006", "21.2.0", "6", None, False, False),  # unreadable
        ("21.1.1", "21.1.10010", "21.1.1", "10", "2", True, False),
        ("21.1.1", "21.1.10010", "21.1.1", "10", None, True, False),
        pytest.param(
            "21.1.1",
            "21.1.10010",
            "21.1.1",
            "10",
            "2",
            False,
            True,
            id="newly-qualified-transition-build",
        ),
    ],
)
def test_studio_212_requires_local_scripting_preference_before_any_write(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    version: str,
    bundle_build: str,
    runtime_version: str,
    runtime_build: str,
    mode: str | None,
    allowed: bool,
    widen_policy: bool,
) -> None:
    if widen_policy:
        monkeypatch.setattr(
            resolve_studio_versions,
            "RESTRICTED_TRANSITION_IDENTITIES",
            (
                *resolve_studio_versions.RESTRICTED_TRANSITION_IDENTITIES,
                (runtime_version, runtime_build),
            ),
        )
    app, _ = _temporary_resolve_app(tmp_path)
    monkeypatch.setattr(studio_spike, "DEFAULT_APP_PATH", app)
    resolve = object()
    facts = SimpleNamespace(
        app_installed=True,
        scripting_module_installed=True,
        bundle_identifier=studio_spike.BLACKMAGIC_BUNDLE_ID,
        bundle_version=version,
        bundle_build=bundle_build,
        mas_receipt=False,
    )
    monkeypatch.setattr(
        studio_spike, "detect_local_capabilities", lambda **_kwargs: facts
    )
    monkeypatch.setattr(
        studio_spike,
        "load_resolve_adapter",
        lambda _facts, **_kwargs: SimpleNamespace(
            resolve=resolve,
            connected_facts=lambda: studio_spike.ConnectedFacts(
                "DaVinci Resolve Studio", "studio", runtime_version, runtime_build, True
            ),
        ),
    )
    _set_scripting_preference(monkeypatch, tmp_path, mode)
    if allowed:
        assert build_timeline_once._external_resolve() is resolve
    else:
        with pytest.raises(
            NeedsAction, match="External scripting set to Local"
        ) as refused:
            build_timeline_once._external_resolve()
        assert str(refused.value).startswith(
            f"Studio {runtime_version} build {runtime_build} "
        )


def test_scripting_preference_conflicting_values_are_not_local(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    preferences = _set_scripting_preference(monkeypatch, tmp_path, "1")
    preferences.write_text("System.Scripting.Mode = 1\nSystem.Scripting.Mode = 2\n")
    assert build_timeline_once._resolve_scripting_mode_is_local() is False


@pytest.mark.parametrize("explicit_app", [False, True])
@pytest.mark.parametrize(
    ("version", "bundle_build", "runtime_version", "runtime_build", "allowed"),
    [
        ("21.2.0", "21.2.00006", "21.2.0", "6", True),
        ("21.1.1", "21.1.10010", "21.1.1", "10", True),
        ("21.2.0", "21.2.00006", "21.1.1", "10", False),
        ("21.1.1", "21.1.10010", "21.2.0", "6", False),
        ("21.2.0", "21.2.00006", "21.2.0", "7", False),
    ],
)
def test_resolve_app_routes_matching_library_and_refuses_mismatch(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    version: str,
    bundle_build: str,
    runtime_version: str,
    runtime_build: str,
    allowed: bool,
    explicit_app: bool,
) -> None:
    app, library = _temporary_resolve_app(tmp_path)
    monkeypatch.setattr(studio_spike, "DEFAULT_APP_PATH", app)
    facts = SimpleNamespace(
        app_installed=True,
        scripting_module_installed=True,
        bundle_identifier=studio_spike.BLACKMAGIC_BUNDLE_ID,
        bundle_version=version,
        bundle_build=bundle_build,
        mas_receipt=False,
    )
    seen: list[Path] = []
    resolve = object()

    def detect(*, app_path: Path) -> SimpleNamespace:
        seen.append(app_path)
        return facts

    monkeypatch.setattr(
        studio_spike,
        "detect_local_capabilities",
        detect,
    )

    def load(observed: object, *, scripting_library: Path) -> Any:
        assert observed is facts
        assert scripting_library == library
        return SimpleNamespace(
            resolve=resolve,
            connected_facts=lambda: studio_spike.ConnectedFacts(
                "DaVinci Resolve Studio", "studio", runtime_version, runtime_build, True
            ),
        )

    monkeypatch.setattr(studio_spike, "load_resolve_adapter", load)
    _set_scripting_preference(monkeypatch, tmp_path, "1")
    selected = app if explicit_app else None
    if allowed:
        assert build_timeline_once._external_resolve(selected) is resolve
    else:
        with pytest.raises(NeedsAction, match="does not match selected app"):
            build_timeline_once._external_resolve(selected)
    assert seen == [app]


@pytest.mark.parametrize("explicit_app", [False, True])
@pytest.mark.parametrize(
    "kind", ["outside", "outside-parent", "missing", "dangling", "directory"]
)
def test_resolve_app_refuses_invalid_library_before_loading(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, explicit_app: bool, kind: str
) -> None:
    app, library = _temporary_resolve_app(tmp_path)
    library.unlink()
    if kind == "outside":
        other = tmp_path.resolve() / "outside.so"
        other.write_bytes(b"inert fixture")
        library.symlink_to(other)
    elif kind == "outside-parent":
        other_dir = tmp_path.resolve() / "outside"
        other_dir.mkdir()
        (other_dir / library.name).write_bytes(b"inert fixture")
        library.parent.rmdir()
        library.parent.symlink_to(other_dir, target_is_directory=True)
    elif kind == "dangling":
        library.symlink_to(tmp_path.resolve() / "missing.so")
    elif kind == "directory":
        library.mkdir()

    monkeypatch.setattr(studio_spike, "DEFAULT_APP_PATH", app)
    monkeypatch.setattr(
        studio_spike,
        "detect_local_capabilities",
        lambda **_kwargs: SimpleNamespace(
            app_installed=True,
            scripting_module_installed=True,
            bundle_identifier=studio_spike.BLACKMAGIC_BUNDLE_ID,
            bundle_version="21.1.1",
            bundle_build="21.1.10010",
            mas_receipt=False,
        ),
    )
    monkeypatch.setattr(
        studio_spike,
        "load_resolve_adapter",
        lambda *_args, **_kwargs: pytest.fail("invalid library must not reach loader"),
    )
    with pytest.raises(NeedsAction, match="no matching Fusion scripting library"):
        build_timeline_once._external_resolve(app if explicit_app else None)


@pytest.mark.parametrize("explicit_app", [False, True])
def test_default_and_explicit_app_refuse_library_from_another_bundle(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, explicit_app: bool
) -> None:
    """A RESOLVE_SCRIPT_LIB pointing at another bridge never earns the token."""
    app, _ = _temporary_resolve_app(tmp_path)
    other = tmp_path / "other-bundle-fusionscript.so"
    other.write_bytes(b"another bridge")
    script = tmp_path / "DaVinciResolveScript.py"
    script.write_text(
        "import sys, types\n"
        "bridge = types.ModuleType('bridge')\n"
        f"bridge.__file__ = {str(other)!r}\n"
        "bridge.scriptapp = lambda name: object()\n"
        "sys.modules[__name__] = bridge\n"
    )
    facts = SimpleNamespace(
        app_installed=True,
        scripting_module_installed=True,
        scripting_module_path=str(script),
        bundle_identifier=studio_spike.BLACKMAGIC_BUNDLE_ID,
        bundle_version="21.2.0",
        bundle_build="21.2.00006",
        mas_receipt=False,
    )
    monkeypatch.setattr(
        studio_spike, "detect_local_capabilities", lambda **_kwargs: facts
    )
    monkeypatch.setattr(studio_spike, "DEFAULT_APP_PATH", app)
    monkeypatch.setenv("RESOLVE_SCRIPT_LIB", str(other))
    with pytest.raises(NeedsAction, match="not running or external scripting"):
        build_timeline_once._external_resolve(app if explicit_app else None)
    assert os.environ["RESOLVE_SCRIPT_LIB"] == str(other)


def test_explicit_resolve_app_refuses_untrusted_bundle_before_connect(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = tmp_path.resolve() / "Resolve.app"
    app.mkdir()
    monkeypatch.setattr(
        studio_spike,
        "detect_local_capabilities",
        lambda *, app_path: SimpleNamespace(
            app_installed=True,
            scripting_module_installed=True,
            bundle_identifier="untrusted.app",
            bundle_version="21.2.0",
            bundle_build="21.2.00006",
            mas_receipt=False,
        ),
    )
    monkeypatch.setattr(
        studio_spike,
        "load_resolve_adapter",
        lambda *_args, **_kwargs: pytest.fail("must never import untrusted API"),
    )
    with pytest.raises(NeedsAction, match="invalid Studio bundle identity"):
        build_timeline_once._external_resolve(app)
    with pytest.raises(NeedsAction, match="non-symlink"):
        link = tmp_path.resolve() / "other.app"
        link.symlink_to(app)
        build_timeline_once._external_resolve(link)


def test_build_cli_passes_selected_resolve_app(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[BuildOptions] = []

    def capture(options: BuildOptions, *, timings: StageTimings) -> DeliveryResult:
        seen.append(options)
        return DeliveryResult("test", "timeline", 96, 24000, 1001)

    monkeypatch.setattr(build_timeline_cli, "build_once", capture)
    app = tmp_path / "DaVinci Resolve.app"
    assert (
        build_timeline_cli.main(
            [
                "--script",
                str(tmp_path / "script.json"),
                "--output",
                str(tmp_path / "out"),
                "--resolve-app",
                str(app),
            ]
        )
        == 0
    )
    assert seen[0].resolve_app == app


def test_only_real_audio_and_fractional_refusals_get_specific_messages() -> None:
    refused = {
        "status": "stopped_safely",
        "failureStage": "package validation",
        "sourceAudioPresent": True,
        "sourceAudioNativeQualified": False,
        "nativeRateQualified": True,
    }
    with pytest.raises(NeedsAction, match="source-audio"):
        build_timeline_once._require_workflow_status(refused, "verified")
    refused["sourceAudioPresent"] = False
    with pytest.raises(BuildJobError, match="package validation refused"):
        build_timeline_once._require_workflow_status(refused, "verified")
    refused["nativeRateQualified"] = False
    with pytest.raises(NeedsAction, match="fractional"):
        build_timeline_once._require_workflow_status(refused, "verified")
    with pytest.raises(NeedsAction, match="project rate or settings"):
        build_timeline_once._require_workflow_status(
            {
                "status": "stopped_safely",
                "refusal": "existing project rate or settings differ from script",
            },
            "preflight_passed",
        )
    with pytest.raises(UncertainResult, match="named existing project retained"):
        build_timeline_once._require_workflow_status(
            {"status": "mutation_failed", "partialTargetRetained": True},
            "verified",
            existing_project=True,
        )
    with pytest.raises(
        UncertainResult,
        match=r"retained.*\(verify: event-source-range, track-name\); placeholder at",
    ):
        build_timeline_once._require_workflow_status(
            {
                "status": "verification_failed",
                "partialTargetRetained": True,
                "failureStage": "verify",
                "discrepancies": ["track-name", "event-source-range", "track-name"],
                "sourceRangeDetails": ["placeholder at frame 216 for 72"],
            },
            "verified",
            existing_project=True,
        )


def test_native_verified_status_without_independent_verification_is_uncertain() -> None:
    with pytest.raises(UncertainResult, match="verification is incomplete"):
        build_timeline_once._require_workflow_status(
            {
                "status": "verified",
                "verified": False,
                "discrepancies": [],
                "partialTargetRetained": False,
            },
            "verified",
        )
