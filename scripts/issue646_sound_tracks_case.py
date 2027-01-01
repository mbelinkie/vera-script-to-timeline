"""Check A for #646: do sounds on A5-A8 survive a real Resolve save and reopen?

Generates every sound and picture, builds one new disposable 24 fps project
through the normal Build command, which saves, closes and reopens it, then
reads every clip back directly. Nothing here uses or changes existing media or
projects. The run stops before creating anything unless Resolve is on its Edit
page and is Studio 21.2.0 build 6.

--overlap is the #1194 check: two sounds with the same label play at once, so
the second one must land on a track the build adds.

--prepare-only makes the same media and signed package without Resolve.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
# The generated logged-clip cut is the one the preparation tests already use.
sys.path[:0] = [str(ROOT / "scripts"), str(ROOT / "tests")]

import issue1034_edge_wipe_case as pictures  # noqa: E402
from issue326_prepare_music_probe import _refresh_bindings, _write_pcm_wav  # noqa: E402
from issue600_native_prepare import NODE_BIN, _id, _write  # noqa: E402
from test_prep_media_research import (  # noqa: E402
    VIDEO_ID,
    _generated_audio_cut,
    _snapshot,
)
from vera_timeline_agent.build_timeline_once import (  # noqa: E402
    BuildOptions,
    StageTimings,
    _external_resolve,
    compile_prepared,
    exclusive_resolve_build,
    package_compiled,
)
from vera_timeline_agent.music_input import (  # noqa: E402
    DEFAULT_ROW_AUDIO_TREATMENT,
    freeze_row_audio_treatment,
    music_event_id,
)
from vera_timeline_agent.prep_media_research import (  # noqa: E402
    prepare_logged_clip_audio,
)
from vera_timeline_agent.research_music import _logged_clip_source_pin  # noqa: E402
from vera_timeline_agent.workflow_package import sha256  # noqa: E402
from vera_timeline_agent.workflow_v2 import (  # noqa: E402
    _assert_readback_target,
    _current_readback_target,
    load_verified_package_v2,
)

Json = dict[str, Any]
SCRATCH = Path.home() / ".local/share/vera/issue-646"
RATE = 24
ROW = 72
# name: track, record start, record end, source start, gain, fade in, fade out.
# Fades are the accepted defaults: music 1 s, ambience 1/2 s, others none.
EXPECTED: dict[str, tuple[int, int, int, int, float, int, int]] = {
    "music": (5, 12, 180, 24, -12, 24, 24),
    "ambience": (6, 0, 108, 12, -18, 12, 12),
    "effect": (7, 144, 168, 6, -12, 0, 0),
    "logged-clip": (8, 72, 108, 5, -6, 0, 0),
    "speech": (8, 216, 228, 9, -6, 0, 0),
}
# Two music cues at once, and no effect: A5, A6 and later A8 are in use, so the
# second one takes A7, which no label in this script has declared.
# Its one second is as long as both default fades, so the fade-out gives up a
# frame: Resolve holds at most length - 1 frames of fades.
SECOND_MUSIC = (7, 24, 48, 0, -12, 12, 11)
# Both speech cues play over narration. The second starts on a section marker's
# frame, so only the first gets a timeline marker of its own.
SPEECH_WARNINGS = 2
MARKERS = {72: "Speech warning", 216: "Act two"}


def use_overlap() -> None:
    """Replace the effect with a second music cue that overlaps the first."""
    del EXPECTED["effect"]
    EXPECTED["second-music"] = SECOND_MUSIC


def _word(row: Json, affinity: str) -> Json:
    token = row["tokens"][0]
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


def _logged_clip(root: Path, project_id: str) -> tuple[Path, Json]:
    """Run the product's own audio preparation on a generated logged cut."""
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
    cut = _generated_audio_cut(root / "cut", snapshot)
    wav = root / "media/logged-clip.wav"
    evidence = prepare_logged_clip_audio(snapshot, cut, wav)
    digest = evidence.pop("contentHash")
    del evidence["durationSamples"]
    return wav, _logged_clip_source_pin(project_id, evidence, digest)


def prepare(root: Path) -> None:
    """Four pictures and narration clips, then five sounds over them."""
    pictures.prepare(root, wipes=False)
    inputs = root / "inputs"
    script, dependencies = (
        inputs / "script-document.json",
        inputs / "compiler-dependencies.json",
    )
    document = json.loads(script.read_bytes())
    deps = json.loads(dependencies.read_bytes())
    paths = json.loads((inputs / "media-paths.json").read_bytes())
    # The picture template keeps its unused source-audio track on A5.
    (spare,) = (t for t in deps["tracks"] if t["kind"] == "audio" and t["index"] == 5)
    spare["index"] = 2
    a, b, c, d = (
        row for row in document["activeDraft"]["blocks"] if row["type"] == "narration"
    )

    def generated(name: str, hertz: int, seconds: int) -> tuple[Path, Json]:
        wav = root / f"media/{name}.wav"
        _write_pcm_wav(wav, [(hertz, seconds * 48_000)], 0.2)
        return wav, {
            "mediaReferenceId": _id(f"{root.name}:{name}:reference"),
            "artifactId": _id(f"{root.name}:{name}:artifact"),
            "artifactVersion": 1,
            "contentHash": f"sha256:{sha256(wav)}",
        }

    # Only the gains differ from what the product saves; no cue saves a fade.
    cues: list[tuple[str, str | None, Json, Json, tuple[Path, Json], Json, Json]] = [
        (
            "music",
            None,
            a,
            c,
            generated("music", 220, 12),
            {
                "sourceInFrame": 24,
                "sourceOutFrame": 192,
                "timelineIn": {"kind": "frame", "frame": 12},
            },
            {},
        ),
        (
            "ambience",
            "ambience",
            a,
            b,
            generated("ambience", 110, 8),
            {
                "sourceInFrame": 12,
                "timelineIn": _word(a, "before"),
                "timelineOut": _word(b, "after"),
            },
            {},
        ),
        (
            "effect",
            "effects",
            c,
            c,
            generated("effect", 880, 3),
            {
                "sourceInFrame": 6,
                "sourceOutFrame": 30,
                "timelineIn": _word(c, "before"),
            },
            {},
        ),
        (
            "logged-clip",
            "dialogue",
            b,
            b,
            _logged_clip(root, document["projectId"]),
            {
                "sourceInFrame": 5,
                "timelineIn": _word(b, "before"),
                "timelineOut": _word(b, "after"),
            },
            {"overlapPolicy": "allow_overlap"},
        ),
        (
            "speech",
            "dialogue",
            d,
            d,
            generated("speech", 660, 3),
            {
                "sourceInFrame": 9,
                "timelineIn": _word(d, "before"),
                "timelineOut": _word(d, "after"),
            },
            {},
        ),
    ]
    if "second-music" in EXPECTED:
        cues = [cue for cue in cues if cue[0] != "effect"]
        cues.append(
            (
                "second-music",
                None,
                a,
                a,
                generated("second-music", 330, 3),
                {
                    "sourceInFrame": 0,
                    "sourceOutFrame": 24,
                    "timelineIn": {"kind": "frame", "frame": 24},
                },
                {},
            )
        )
    document["rowAudioSpans"] = []
    for name, role, first, last, (wav, source), timing, settings in cues:
        span: Json = {
            "id": _id(f"{root.name}:{name}:cue"),
            "startRowId": first["id"],
            "endRowId": last["id"],
            "source": source,
            "settings": {"gainDb": EXPECTED[name][4], **settings},
            "timing": timing,
        }
        if role is not None:
            span["role"] = role
        document["rowAudioSpans"].append(span)
        event = music_event_id(document["id"], span["id"], source["artifactId"])
        paths[f"event:{event}"] = str(wav)
    # These inputs skip Prep Media, so freeze the sound rules it would freeze.
    freeze_row_audio_treatment(deps, DEFAULT_ROW_AUDIO_TREATMENT)
    _refresh_bindings(document, deps)
    _write(script, document)
    _write(dependencies, deps)
    _write(inputs / "media-paths.json", paths)


def check_package(root: Path, view: Json, report: Json) -> None:
    """The signed package must already ask Resolve for exactly EXPECTED."""
    tracks = {track["id"]: track["index"] for track in view["tracks"]}
    sources = {source["id"]: source for source in view["sources"]}
    names = {f"sha256:{sha256(root / f'media/{name}.wav')}": name for name in EXPECTED}
    actual = {}
    for event in view["events"]:
        if event["kind"] not in {"music", "row_audio"}:
            continue
        record, treatment = event["recordRange"], event["musicTreatment"]
        actual[names[sources[event["sourceId"]]["contentHash"]]] = (
            tracks[event["trackId"]],
            record["startFrame"],
            record["startFrame"] + record["durationFrames"],
            event["sourceRange"]["startFrame"],
            treatment["gainDb"],
            treatment["fadeInFrames"],
            treatment["fadeOutFrames"],
        )
    if actual != EXPECTED:
        raise SystemExit(f"The package differs from the plan before Resolve: {actual}")
    warnings = [
        item
        for item in report["diagnostics"]
        if item["code"] == "SPEECH_OVER_NARRATION"
    ]
    if report["status"] != "ready" or len(warnings) != SPEECH_WARNINGS:
        raise SystemExit("The package lacks its two speech-over-narration warnings")


def package_only(root: Path) -> Any:
    """Compile and sign the same Build offline."""
    inputs = root / "inputs"
    timings = StageTimings()
    compiled = compile_prepared(
        BuildOptions(inputs / "script-document.json", root / "offline", inputs),
        timings=timings,
    )
    package, _, _ = package_compiled(
        compiled, timings=timings, package_cache=root / "package-cache"
    )
    check_package(root, package.view, json.loads(compiled.report.read_bytes()))
    return package


def _near(actual: object, expected: float) -> bool:
    return (
        type(actual) in (int, float) and abs(actual - expected) < 1e-4  # type: ignore[operator]
    )


def compare_timeline(timeline: Any, root: Path) -> tuple[list[str], list[str]]:
    """Read every clip directly. Returns the readings and any differences."""
    readings: list[str] = []
    wrong: list[str] = []

    def check(label: str, actual: object, expected: object) -> None:
        same = (
            _near(actual, expected)
            if isinstance(expected, (int, float)) and not isinstance(expected, bool)
            else actual == expected
        )
        if not same:
            wrong.append(f"{label}: expected {expected!r}, read {actual!r}")

    def bytes_match(item: Any, wav: Path) -> bool:
        source = Path(item.GetMediaPoolItem().GetClipProperty("File Path"))
        return source.is_file() and sha256(source) == sha256(wav)

    def items(kind: str, index: int) -> list[Any]:
        return sorted(
            timeline.GetItemListInTrack(kind, index) or [],
            key=lambda item: item.GetStart(True),
        )

    check("audio track count", timeline.GetTrackCount("audio"), 8)
    by_track: dict[int, list[str]] = {}
    for name, values in sorted(EXPECTED.items(), key=lambda pair: pair[1][1]):
        by_track.setdefault(values[0], []).append(name)
    for index in range(2, 9):
        placed, names = items("audio", index), by_track.get(index, [])
        check(f"A{index} clip count", len(placed), len(names))
        for name, item in zip(names, placed, strict=False):
            _, start, end, source, gain, fade_in, fade_out = EXPECTED[name]
            levels, fades = item.GetProperties() or {}, item.GetFades() or {}
            check(f"{name} media", bytes_match(item, root / f"media/{name}.wav"), True)
            check(f"{name} start", item.GetStart(True), start)
            check(f"{name} length", item.GetDuration(True), end - start)
            check(f"{name} source start", item.GetSourceStartFrame(), source)
            check(f"{name} source start time", item.GetSourceStartTime(), source / RATE)
            check(
                f"{name} source end time",
                item.GetSourceEndTime(),
                (source + end - start) / RATE,
            )
            check(f"{name} level enabled", levels.get("AudioVolumeEnabled"), True)
            check(f"{name} level", levels.get("AudioVolume"), gain)
            check(f"{name} fade in", fades.get("FadeIn"), fade_in)
            check(f"{name} fade out", fades.get("FadeOut"), fade_out)
            # Audio only: nothing pictured may be linked to it.
            check(f"{name} linked clips", len(item.GetLinkedItems() or []), 0)
            readings.append(
                f"A{index} {name}: frames {item.GetStart(True)} for "
                f"{item.GetDuration(True)}, source {item.GetSourceStartFrame()}-"
                f"{item.GetSourceEndFrame()}, {levels.get('AudioVolume')} dB, "
                f"fades {fades.get('FadeIn')}/{fades.get('FadeOut')}"
            )
    narration = items("audio", 1)
    check("A1 clip count", len(narration), 4)
    for position, (label, item) in enumerate(zip("ABCD", narration, strict=False)):
        wav = root / f"media/narration-{label}.wav"
        check(f"narration {label} media", bytes_match(item, wav), True)
        check(f"narration {label} start", item.GetStart(True), position * ROW)
        check(f"narration {label} length", item.GetDuration(True), ROW)
        check(
            f"narration {label} level",
            (item.GetProperties() or {}).get("AudioVolume"),
            0,
        )
        fades = item.GetFades() or {}
        check(f"narration {label} fade in", fades.get("FadeIn", 0), 0)
        check(f"narration {label} fade out", fades.get("FadeOut", 0), 0)
    pictured = [
        item
        for index in range(1, timeline.GetTrackCount("video") + 1)
        for item in items("video", index)
    ]
    check("picture clip count", len(pictured), 4)
    for position, item in enumerate(pictured):
        check(f"picture {position + 1} start", item.GetStart(True), position * ROW)
        check(f"picture {position + 1} length", item.GetDuration(True), ROW)
    notes = {
        int(frame): marker["name"]
        for frame, marker in (timeline.GetMarkers() or {}).items()
    }
    check("markers", notes, MARKERS)
    return readings, wrong


def preflight(app: Path) -> None:
    """Read-only: stop here rather than part-way through a Build."""
    with exclusive_resolve_build():
        resolve = _external_resolve(app)
        version = resolve.GetVersion()[:4]
        if not resolve.IsStudio() or version != [21, 2, 0, 6]:
            raise SystemExit(f"Needs Studio 21.2.0 build 6; this is {version}.")
        if resolve.GetCurrentPage() != "edit":
            raise SystemExit("Open Resolve's Edit page, then run this again.")


def verify_reopened(root: Path, app: Path) -> int:
    build = root / "built"
    saved = json.loads((build / "row-timeline-map.json").read_bytes())
    attestation = build / "v2-attestation.json"
    package = load_verified_package_v2(attestation, sha256(attestation))
    check_package(
        root, package.view, json.loads((build / "build-report.json").read_bytes())
    )
    with exclusive_resolve_build():
        manager, timeline, project_uid, timeline_uid = _current_readback_target(
            _external_resolve(app),
            project_name=saved["projectName"],
            timeline_name=saved["timelineName"],
            project_uid=saved["resolveProjectId"],
            timeline_uid=saved["timelineId"],
        )
        readings, wrong = compare_timeline(timeline, root)
        _assert_readback_target(manager, project_uid, timeline_uid)
    (build / "check-a.json").write_text(
        json.dumps({"readings": readings, "differences": wrong}, indent=2) + "\n"
    )
    print("\nCheck A readings after save, close and reopen:")
    print("\n".join(f"  {line}" for line in readings))
    if wrong:
        print("\nCHECK A FAILED:")
        print("\n".join(f"  {line}" for line in wrong))
    else:
        print("\nCHECK A PASSED.")
    print(f"Project left open: {saved['projectName']!r}. Evidence: {build}")
    return 1 if wrong else 0


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    route = parser.add_mutually_exclusive_group(required=True)
    route.add_argument("--prepare-only", action="store_true")
    route.add_argument("--resolve-app", type=Path)
    parser.add_argument("--overlap", action="store_true", help="the #1194 check")
    args = parser.parse_args()
    if args.overlap:
        use_overlap()
    if Path(NODE_BIN).is_dir():
        os.environ["PATH"] = f"{NODE_BIN}{os.pathsep}{os.environ['PATH']}"
    app = None
    if args.resolve_app is not None:
        app = args.resolve_app.resolve(strict=True)
        preflight(app)
    root = SCRATCH.resolve() / f"check-a-{datetime.now():%Y%m%d-%H%M%S}"
    root.mkdir(parents=True)
    tempfile.tempdir = str(root)
    prepare(root)
    if app is None:
        package_only(root)
        print(f"Prepared and signed without Resolve: {root}")
        return 0
    env = {**os.environ, "TMPDIR": str(root)}
    env.pop("VERA_STT_QA_AUTHORING_TOKEN", None)
    built = subprocess.run(
        [
            sys.executable,
            "-m",
            "vera_timeline_agent.build_timeline_cli",
            "--script",
            str(root / "inputs/script-document.json"),
            "--inputs",
            str(root / "inputs"),
            "--output",
            str(root / "built"),
            "--package-cache",
            str(root / "package-cache"),
            "--resolve-app",
            str(app),
        ],
        cwd=ROOT,
        env=env,
    )
    if built.returncode:
        print(
            "\nCHECK A FAILED during the Build above. Do not run it again until "
            f"the message is understood. Evidence: {root}"
        )
        return built.returncode
    return verify_reopened(root, app)


if __name__ == "__main__":
    raise SystemExit(main())
