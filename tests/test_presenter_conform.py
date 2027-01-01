"""Presenter timeline from approved takes (#48) against a stand-in for Resolve.

The stand-in copies what Studio 21.1.1 build 10 did in the live check: a
source placed with no media type lands its picture and linked sound on the
same track number, and only the picture answers for zoom.
"""

from __future__ import annotations

import copy
import json
from contextlib import nullcontext
from fractions import Fraction
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from test_recorded_conform_cli import _case, _invoke
from test_workflow_v2 import _FakeAdapter
from vera_timeline_agent import build_timeline_once, package_cache, workflow_v2
from vera_timeline_agent import presenter_conform as pc
from vera_timeline_agent import presenter_source as ps
from vera_timeline_agent.build_compiler_bridge import invoke_bridge
from vera_timeline_agent.presenter_setup import (
    Composition,
    SetupError,
    load_setup,
    save_setup,
)
from vera_timeline_agent.recorded_timing_adapter import (
    silent_carrier,
    write_silent_carrier,
)
from vera_timeline_agent.recorded_word_evidence import canonical_json, sha256
from vera_timeline_agent.v2_package import _compiler_hash
from vera_timeline_agent.workflow_package import sha256 as hash_file

START = 86400
NAMES = ps.Names.of("made-up")
NTSC_2997 = Fraction(30000, 1001)


def _no_manifest(_script: Path, _dependencies: Path) -> dict[str, Any]:
    return {"ready": False, "diagnostics": [{"code": "PREPARATION_HASH_MISMATCH"}]}


def _frozen(
    tmp_path: Path,
    rate: Fraction = Fraction(30),
    source_rate: Fraction = Fraction(30),
) -> tuple[dict[str, Path], Path]:
    """A #47 snapshot of the shared sample, with the timeline at the camera rate."""
    paths, data = _case(tmp_path, source_rate)
    data["dependencies"]["timeline"]["frameRate"] = {
        "numerator": rate.numerator,
        "denominator": rate.denominator,
    }
    prepared = paths["prepared"]
    (prepared / "compiler-dependencies.json").write_bytes(
        canonical_json(data["dependencies"])
    )
    old = [m["narrationAssetId"] for m in data["dependencies"]["narrationTimingMaps"]]
    (prepared / "media-paths.json").write_bytes(
        canonical_json({f"source:{asset}": f"/voice/{asset}.wav" for asset in set(old)})
    )
    out = paths["output_root"] / "frozen"
    framing = tmp_path / "framing.json"
    framing.write_text('{"row-3": "tight"}')
    _invoke(paths, out, _no_manifest, framing)
    return paths, out


def _recording(
    paths: dict[str, Path], frames: int = 360, rate: Fraction = Fraction(30)
) -> ps.Recording:
    return ps.Recording(
        paths["video"],
        paths["video"].with_name("clean.wav"),
        3840,
        2160,
        rate,
        frames,
    )


def _prepare(paths: dict[str, Path], frozen: Path, folder: Path, **more: Any) -> Any:
    return pc.prepare_inputs(
        frozen,
        paths["prepared"],
        more.pop("video", paths["video"]),
        paths["video"].with_name("clean.wav"),
        folder,
        probe_recording=lambda video, audio: _recording(paths, **more),
    )


def test_inputs_carry_recorded_timing_and_an_empty_presenter_track(
    tmp_path: Path,
) -> None:
    paths, frozen = _frozen(tmp_path)
    inputs = _prepare(paths, frozen, tmp_path / "build-inputs")

    built = json.loads((inputs.folder / "compiler-dependencies.json").read_bytes())
    by_id = {track["id"]: (track["kind"], track["index"]) for track in built["tracks"]}
    assert by_id[pc.PICTURE_TRACK] == ("video", 1)
    assert by_id[pc.SOUND_TRACK] == ("audio", 1)
    assert by_id["video-root"] == ("video", 2) and by_id["narration"] == ("audio", 2)
    assert "presenter" not in by_id  # the old empty presenter track is replaced
    assert built["roles"]["presenterTrackId"] == pc.PICTURE_TRACK
    assert built["roles"]["sourceAudioTrackIds"] == [pc.SOUND_TRACK]
    # row-1 is 60 camera frames, row-2 keeps its 4 s voice, row-3 is 90 frames.
    assert built["timeline"]["durationFrames"] == 60 + 120 + 90

    media = json.loads((inputs.folder / "media-paths.json").read_bytes())
    takes = [row for row in inputs.snapshot["rows"] if row["state"] == "take"]
    assert len(takes) == 2
    carriers = sorted((inputs.folder / "timing-carriers").glob("*.wav"))
    assert len(carriers) == 2 and set(map(str, carriers)) < set(media.values())
    kept = [
        row["oldNarrationAssetId"]
        for row in inputs.snapshot["rows"]
        if row["state"] == "temp_voice"
    ]
    assert [key for key in media if key.endswith(tuple(kept))] or not kept


def test_refuses_a_different_recording_by_name(tmp_path: Path) -> None:
    paths, frozen = _frozen(tmp_path)
    other = paths["video"].with_name("another-day.mov")
    other.write_bytes(b"not the approved recording")
    with pytest.raises(
        pc.ConformError, match=r'"another-day.mov" is not the recording'
    ):
        _prepare(paths, frozen, tmp_path / "build-inputs", video=other)
    assert not (tmp_path / "build-inputs").exists()


@pytest.mark.parametrize("source_rate", [Fraction(30), NTSC_2997])
def test_refuses_a_timeline_at_another_frame_rate(
    tmp_path: Path, source_rate: Fraction
) -> None:
    paths, frozen = _frozen(tmp_path, Fraction(24), source_rate)
    with pytest.raises(
        pc.ConformError,
        match=rf'24/1 fps and the recording "made-up\.mov" is {source_rate} fps',
    ):
        _prepare(paths, frozen, tmp_path / "build-inputs", rate=source_rate)
    assert not (tmp_path / "build-inputs").exists()


def test_names_recording_when_its_rate_differs_from_frozen_source(
    tmp_path: Path,
) -> None:
    paths, frozen = _frozen(tmp_path, NTSC_2997, NTSC_2997)
    with pytest.raises(
        pc.ConformError, match=r'"made-up\.mov" does not have the frame rate'
    ):
        _prepare(paths, frozen, tmp_path / "build-inputs", rate=Fraction(30))


def test_refuses_changed_snapshot_blocked_rows_and_other_prepared_inputs(
    tmp_path: Path,
) -> None:
    paths, frozen = _frozen(tmp_path)
    snapshot = json.loads((frozen / "snapshot.json").read_bytes())
    edited = copy.deepcopy(snapshot)
    edited["rows"][0]["framing"] = "tight"
    (frozen / "snapshot.json").write_bytes(canonical_json(edited))
    with pytest.raises(pc.ConformError, match="not an unchanged"):
        pc.load_snapshot(frozen)

    blocked = copy.deepcopy(snapshot)
    del blocked["snapshotSha256"]
    blocked["rows"][1]["state"] = "needs_pickup"
    blocked["snapshotSha256"] = sha256(canonical_json(blocked))
    (frozen / "snapshot.json").write_bytes(canonical_json(blocked))
    with pytest.raises(pc.ConformError, match=r"row-2 \(needs_pickup\)"):
        pc.load_snapshot(frozen)

    (frozen / "snapshot.json").write_bytes(canonical_json(snapshot))
    deps = paths["prepared"] / "compiler-dependencies.json"
    changed = json.loads(deps.read_bytes())
    changed["build"]["buildId"] = "00000000-0000-4000-8000-0000000000ff"
    deps.write_bytes(canonical_json(changed))
    with pytest.raises(pc.ConformError, match="not the ones the takes were frozen"):
        _prepare(paths, frozen, tmp_path / "build-inputs")


def test_names_a_clip_too_short_for_the_recorded_words(tmp_path: Path) -> None:
    paths, frozen = _frozen(tmp_path)
    impact = json.loads((frozen / "impact.json").read_bytes())
    impact["shortSources"] = [
        {
            "sourceId": "harbour-drone.mp4",
            "requiredRange": "0-90",
            "availableRange": "0-60",
        }
    ]
    (frozen / "impact.json").write_bytes(canonical_json(impact))
    with pytest.raises(pc.ConformError, match=r"harbour-drone.mp4.*Nothing is looped"):
        _prepare(paths, frozen, tmp_path / "build-inputs")


def test_take_outside_the_recording_is_refused(tmp_path: Path) -> None:
    paths, frozen = _frozen(tmp_path)
    with pytest.raises(pc.ConformError, match="row-3: the take is outside"):
        _prepare(paths, frozen, tmp_path / "build-inputs", frames=200)


# --- the Resolve step -------------------------------------------------------


class Clip:
    def __init__(self, name: str, kind: str = "Compound", frames: int = 360) -> None:
        self.name = name
        self.props = {"Type": kind, "Resolution": "3840x2160", "Frames": str(frames)}

    def GetName(self) -> str:
        return self.name

    def GetMediaId(self) -> str:
        return str(id(self))

    def GetClipProperty(self, key: str) -> str:
        return self.props[key]


class Item:
    count = 0

    def __init__(self, clip: Clip, kind: str, left: int, length: int, record: int):
        Item.count += 1
        self.uid = f"item-{Item.count}"
        self.clip, self.kind = clip, kind
        self.left, self.length, self.record = left, length, record
        self.name, self.color = clip.name, ""
        self.props = Composition(1.0, 1.0).properties()

    def GetUniqueId(self) -> str:
        return self.uid

    def GetStart(self, _subframe: bool) -> int:
        return self.record

    def GetDuration(self, _subframe: bool) -> int:
        return self.length

    def GetLeftOffset(self, _subframe: bool) -> int:
        return self.left

    def GetMediaPoolItem(self) -> Clip:
        return self.clip

    def GetName(self) -> str:
        return self.name

    def SetName(self, name: str) -> bool:
        self.name = name
        return True

    def GetClipColor(self) -> str:
        return self.color

    def SetClipColor(self, color: str) -> bool:
        self.color = color
        return True

    def GetProperty(self, key: str) -> Any:
        return self.props[key] if self.kind == "video" else False

    def SetProperty(self, key: str, value: float) -> bool:
        self.props[key] = value
        return self.kind == "video"


class Timeline:
    def __init__(self, name: str, start: int, size: tuple[int, int]) -> None:
        self.name, self.start = name, start
        self.settings = {
            "timelineResolutionWidth": str(size[0]),
            "timelineResolutionHeight": str(size[1]),
            "timelineInputResMismatchBehavior": "scaleToFit",
        }
        self.tracks: dict[str, list[list[Item]]] = {"video": [[]], "audio": [[]]}

    def GetName(self) -> str:
        return self.name

    def GetStartFrame(self) -> int:
        return self.start

    def GetSetting(self, key: str) -> str:
        return self.settings[key]

    def GetTrackCount(self, kind: str) -> int:
        return len(self.tracks[kind])

    def GetTrackSubType(self, _kind: str, _index: int) -> str:
        return "mono"

    def GetItemListInTrack(self, kind: str, index: int) -> list[Item]:
        return list(self.tracks[kind][index - 1])

    def DeleteClips(self, items: list[Item], _ripple: bool) -> bool:
        for lanes in self.tracks.values():
            for lane in lanes:
                lane[:] = [item for item in lane if item not in items]
        return True

    def add(
        self, kind: str, index: int, clip: Clip, left: int, length: int, at: int
    ) -> Item:
        lanes = self.tracks[kind]
        while len(lanes) < index:
            lanes.append([])
        item = Item(clip, kind, left, length, self.start + at)
        lanes[index - 1].append(item)
        return item


class Project:
    def __init__(self, name: str) -> None:
        self.name = name
        self.timelines: list[Timeline] = []
        self.current: Timeline | None = None
        self.lose = ""

    def GetName(self) -> str:
        return self.name

    def GetUniqueId(self) -> str:
        return str(id(self))

    def GetSetting(self, key: str) -> str:
        return self.timelines[1].GetSetting(key)

    def GetMediaPool(self) -> Project:
        return self

    def GetTimelineCount(self) -> int:
        return len(self.timelines)

    def GetTimelineByIndex(self, index: int) -> Timeline:
        return self.timelines[index - 1]

    def SetCurrentTimeline(self, timeline: Timeline) -> bool:
        self.current = timeline
        return True

    def AppendToTimeline(self, infos: list[dict[str, Any]]) -> list[Item]:
        info, timeline = infos[0], self.current
        assert timeline is not None
        return [
            timeline.add(
                kind,
                info["trackIndex"],
                info["mediaPoolItem"],
                info["startFrame"],
                info["endFrame"] - info["startFrame"],
                info["recordFrame"] - timeline.start,
            )
            for kind in ("video", "audio")
        ]


class Resolve:
    """Also the project manager."""

    def __init__(self, project: Project) -> None:
        self.project, self.saved = project, 0

    def GetProjectManager(self) -> Resolve:
        return self

    def GetCurrentProject(self) -> Project:
        return self.project

    def SaveProject(self) -> bool:
        self.saved += 1
        return True

    def CloseProject(self, _project: Project) -> bool:
        return True

    def LoadProject(self, _name: str) -> Project:
        project = self.project
        if project.lose == "zoom":
            for item in project.timelines[-1].tracks["video"][0]:
                item.props.update(ZoomX=1.0, ZoomY=1.0)
        if project.lose == "rotation":
            for item in project.timelines[-1].tracks["video"][0]:
                item.props["RotationAngle"] = 0.0
        if project.lose == "earlier":
            project.timelines[1].tracks["video"][0].pop()
        return project


SNAPSHOT: dict[str, Any] = {
    "rows": [
        {
            "rowId": "row-1",
            "blockId": "b1",
            "state": "take",
            "framing": "wide",
            "effectiveCut": {"startFrame": 60, "endFrame": 120},
        },
        {"rowId": "row-2", "blockId": "b2", "state": "temp_voice", "framing": "wide"},
        {
            "rowId": "row-3",
            "blockId": "b3",
            "state": "take",
            "framing": "tight",
            "effectiveCut": {"startFrame": 180, "endFrame": 270},
        },
    ]
}


def _event(
    event_id: str, kind: str, block: str, start: int, end: int, **more: Any
) -> dict[str, Any]:
    return {
        "eventId": event_id,
        "kind": kind,
        "provenance": {"blockId": block},
        "recordRange": {"startFrame": start, "endFrame": end},
        **more,
    }


STILL = {"pictureTreatment": {"kind": "still"}}
MANIFEST: dict[str, Any] = {
    "timeline": {"startFrame": 0},
    "events": [
        _event("n1", "narration", "b1", 0, 60),
        _event("oc1", "placeholder", "b1", 0, 25, **STILL),
        _event(
            "slate1", "placeholder", "b1", 25, 60, pictureTreatment={"kind": "slate"}
        ),
        _event("n2", "narration", "b2", 60, 180),
        _event("oc2", "placeholder", "b2", 60, 180, **STILL),
        _event("n3", "narration", "b3", 180, 270),
        _event("clip3", "primary_visual", "b3", 180, 270),
    ],
}
# event -> (kind, track) as the normal build delivers it after the relayout
WHERE = {"n": ("audio", 2), "o": ("video", 2), "s": ("video", 2), "c": ("video", 2)}


def _source_project() -> Project:
    project = Project("P")
    source = Clip(NAMES.source)
    grade = Timeline(NAMES.grade_timeline, START, (3840, 2160))
    grade.add("video", 1, source, 0, 360, 0)
    grade.add("audio", 1, source, 0, 360, 0)
    earlier = Timeline("Temp voice cut", 0, (1920, 1080))
    earlier.add("video", 1, Clip("old.mp4", "Video"), 0, 100, 0)
    project.timelines = [grade, earlier]
    return project


def _built() -> tuple[Resolve, Project, Timeline, dict[str, Any], ps.Recording]:
    """A project holding the source, an earlier edit and the normal build."""
    project = _source_project()
    edit = Timeline("New cut", 0, (1920, 1080))
    rows: dict[str, list[dict[str, Any]]] = {}
    for event in MANIFEST["events"]:
        kind, index = WHERE[event["eventId"][0]]
        span = event["recordRange"]
        item = edit.add(
            kind,
            index,
            Clip(event["eventId"], "Video"),
            0,
            span["endFrame"] - span["startFrame"],
            span["startFrame"],
        )
        rows.setdefault(event["provenance"]["blockId"], []).append(
            {
                "eventId": event["eventId"],
                "resolveItemId": item.uid,
                "trackKind": kind,
                "trackIndex": index,
                "startFrame": span["startFrame"],
                "durationFrames": item.length,
            }
        )
    project.timelines.append(edit)
    row_map = {"rows": [{"rowId": key, "items": items} for key, items in rows.items()]}
    recording = ps.Recording(
        Path("/media/made-up.mov"),
        Path("/media/clean.wav"),
        3840,
        2160,
        Fraction(30),
        360,
    )
    return Resolve(project), project, edit, row_map, recording


def test_plan_puts_each_take_on_its_row_and_replaces_only_its_stand_ins() -> None:
    plan = pc.plan_takes(SNAPSHOT, MANIFEST)
    assert [(take.label, take.piece) for take in plan.takes] == [
        ("OC WIDE row-1", ps.Piece(60, 120, 0, "wide")),
        ("OC TIGHT row-3", ps.Piece(180, 270, 180, "tight")),
    ]
    # The slate on a word, the picture over row 3 and the whole temp-voice row stay.
    assert plan.replaced == ("n1", "oc1", "n3")

    longer = copy.deepcopy(MANIFEST)
    longer["events"][0]["recordRange"]["endFrame"] = 61
    with pytest.raises(pc.ConformError, match="row-1: the built row is not the length"):
        pc.plan_takes(SNAPSHOT, longer)

    # On Camera in the middle of a picture (#2330): the take would stay hidden.
    middle = copy.deepcopy(MANIFEST)
    middle["events"][1]["trackRole"] = "child"
    with pytest.raises(pc.ConformError, match="row-1: On Camera is in the middle"):
        pc.plan_takes(SNAPSHOT, middle)


def test_takes_replace_the_stand_ins_and_survive_reopen(tmp_path: Path) -> None:
    paths, frozen = _frozen(tmp_path)
    inputs = _prepare(paths, frozen, tmp_path / "build-inputs")
    recording = inputs.recording
    deps = json.loads((inputs.folder / "compiler-dependencies.json").read_bytes())
    assert deps["timeline"]["frameRate"] == {"numerator": 30, "denominator": 1}
    assert deps["timeline"]["durationFrames"] == 270
    audio = deps["narrationTimingMaps"][0]["audio"]
    assert Fraction(audio["durationSamples"], audio["sampleRate"]) == 2
    resolve, project, edit, row_map, _ = _built()
    plan_manifest = copy.deepcopy(MANIFEST)
    plan_manifest["timeline"] = deps["timeline"]
    for event in plan_manifest["events"]:
        row_number = int(event["provenance"]["blockId"][-1])
        event["provenance"]["blockId"] = inputs.snapshot["rows"][row_number - 1][
            "blockId"
        ]
    plan = pc.plan_takes(inputs.snapshot, plan_manifest)
    pc.check_project(resolve, "P", recording)
    before = pc.other_timelines(project, "New cut")

    pc.conform_timeline(resolve, "P", "New cut", recording, plan, row_map, before)

    assert resolve.saved == 1 and project.current is edit
    picture, sound = edit.tracks["video"][0], edit.tracks["audio"][0]
    assert [
        (i.name, i.color, i.left, i.length, i.record, i.props["ZoomX"]) for i in picture
    ] == [
        ("OC WIDE row-1", "Blue", 60, 60, 0, 1.0),
        ("OC TIGHT row-3", "Orange", 180, 90, 180, 2.0),
    ]
    assert [(i.clip.name, i.left, i.record) for i in sound] == [
        (NAMES.source, 60, 0),
        (NAMES.source, 180, 180),
    ]
    assert [i.clip.name for i in edit.tracks["video"][1]] == ["slate1", "oc2", "clip3"]
    assert [i.clip.name for i in edit.tracks["audio"][1]] == ["n2"]


def _prepared_2997(tmp_path: Path) -> tuple[dict[str, Path], Path]:
    paths, data = _case(tmp_path, NTSC_2997)
    prepared = paths["prepared"]
    doc, deps = data["document"], data["dependencies"]
    for block in doc["activeDraft"]["blocks"]:
        block["primaryVisualSequence"]["slots"][0]["payload"] = {
            "kind": "on_camera",
            "presenterChoiceId": None,
        }
    doc.pop("liveContentHash")
    doc["liveContentHash"] = deps["document"]["contentHash"] = _compiler_hash(doc)
    deps["occurrenceResolutions"] = []
    deps["timeline"].update(
        frameRate={"numerator": 30000, "denominator": 1001}, durationFrames=360
    )
    torso = (
        Path(__file__).resolve().parents[1]
        / "packages/contracts/src/assets/generic-torso-v1.svg"
    )
    deps["authoringDefaults"]["presenterStill"] = json.loads(
        torso.with_suffix(".json").read_bytes()
    )
    carrier = silent_carrier(48000, 4 * 48000)
    write_silent_carrier(carrier, prepared)
    media = {}
    for timing in deps["narrationTimingMaps"]:
        timing["audioHash"] = timing["audio"]["audioHash"] = (
            f"sha256:{carrier['sha256']}"
        )
        media[f"source:{timing['narrationAssetId']}"] = str(prepared / carrier["name"])
    paths["script"].write_bytes(canonical_json(doc))
    dependencies = prepared / "compiler-dependencies.json"
    dependencies.write_bytes(canonical_json(deps))
    # Prepare the still bindings from the authored cut. Its picture identities
    # are carried through to the recorded cut, even as their spans change.
    manifest = invoke_bridge("compile", paths["script"], dependencies).result[
        "manifest"
    ]
    for event in manifest["events"]:
        if event["kind"] == "placeholder":
            media[f"event:{event['eventId']}"] = str(torso)
    (prepared / "media-paths.json").write_bytes(canonical_json(media))
    (prepared / "preparation-paths.json").write_text("{}")
    frozen = paths["output_root"] / "frozen"
    framing = tmp_path / "framing.json"
    framing.write_text('{"row-3": "tight"}')
    _invoke(paths, frozen, _no_manifest, framing)
    return paths, frozen


@pytest.mark.slow
def test_presenter_build_delivers_a_2997_package_and_replaces_its_stand_ins(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    paths, frozen = _prepared_2997(tmp_path)
    project = _source_project()
    resolve = Resolve(project)
    recording = _recording(paths, rate=NTSC_2997)
    monkeypatch.setattr(
        pc,
        "prepare_inputs",
        partial(pc.prepare_inputs, probe_recording=lambda *_: recording),
    )
    monkeypatch.setattr(build_timeline_once, "_external_resolve", lambda *_: resolve)
    monkeypatch.setattr(build_timeline_once, "exclusive_resolve_build", nullcontext)
    monkeypatch.setattr(package_cache, "default_cache_root", lambda: tmp_path / "cache")

    class ExistingAdapter(_FakeAdapter):
        _v2_tracks: tuple[dict[str, Any], ...]

        def preflight_existing_project(
            self,
            name: str,
            settings: dict[str, str],
            timeline: str,
            *,
            expected_project_id: str,
        ) -> None:
            assert name == project.name and settings["timelineFrameRate"] == "29.97"
            assert expected_project_id == project.GetUniqueId()
            assert timeline not in {item.name for item in project.timelines}

        def create_timeline(self, name: str) -> None:
            self.edit = Timeline(name, 0, (1920, 1080))
            project.timelines.append(self.edit)
            self.items: dict[str, Item] = {}

        def place_event(self, event: dict[str, Any]) -> None:
            track = next(t for t in self._v2_tracks if t["id"] == event["trackId"])
            span = event["recordRange"]
            self.items[event["id"]] = self.edit.add(
                track["kind"],
                track["index"],
                Clip(event["id"], "Video"),
                0,
                span["durationFrames"],
                span["startFrame"],
            )

        def reopened_row_observation(self) -> dict[str, Any]:
            readback = super().reopened_row_observation()
            for observed in readback["observed"]:
                item = self.items[observed["eventId"]]
                observed.update(
                    resolveItemId=item.uid,
                    startFrame=item.GetStart(False),
                    durationFrames=item.GetDuration(False),
                )
            return readback

    monkeypatch.setattr(
        workflow_v2, "PublicResolveAdapter", lambda _: ExistingAdapter()
    )
    output = tmp_path / "conformed"
    conformed = pc.build(
        frozen,
        paths["prepared"],
        recording.video,
        recording.audio,
        output,
        project.name,
        allow_unverified_2997=True,
    )

    assert conformed.temp_voice_rows == ("row-2",)
    edit = project.timelines[-1]
    assert conformed.timeline == edit.name
    assert resolve.saved == 1 and project.current is edit
    assert [
        (item.left, item.length, item.record) for item in edit.tracks["video"][0]
    ] == [(60, 60, 0), (180, 90, 180)]
    assert [
        (item.clip.name, item.left, item.length) for item in edit.tracks["audio"][0]
    ] == [(NAMES.source, 60, 60), (NAMES.source, 180, 90)]
    assert [item.props["ZoomX"] for item in edit.tracks["video"][0]] == [1.0, 2.0]
    for kind in ("video", "audio"):
        assert [(item.record, item.length) for item in edit.tracks[kind][1]] == [
            (60, 120)
        ]
    manifest = json.loads((output / "build" / "timeline-manifest.json").read_bytes())
    assert manifest["timeline"]["frameRate"] == {
        "numerator": 30000,
        "denominator": 1001,
    }
    assert manifest["timeline"]["durationFrames"] == 270
    deps = json.loads((output / "inputs" / "compiler-dependencies.json").read_bytes())
    audio = deps["narrationTimingMaps"][0]["audio"]
    assert Fraction(audio["durationSamples"], audio["sampleRate"]) == 60 / NTSC_2997


@pytest.mark.parametrize(
    ("lose", "message"),
    [("zoom", "row-3: the take did not read back"), ("earlier", "earlier timeline")],
)
def test_a_result_that_does_not_read_back_is_refused_and_named(
    lose: str, message: str
) -> None:
    resolve, project, _, row_map, recording = _built()
    project.lose = lose
    plan = pc.plan_takes(SNAPSHOT, MANIFEST)
    before = pc.other_timelines(project, "New cut")
    with pytest.raises(pc.ConformError, match=message) as refused:
        pc.conform_timeline(resolve, "P", "New cut", recording, plan, row_map, before)
    assert 'timeline "New cut" is left in "P"' in str(refused.value)


def test_a_project_without_the_recording_source_is_refused_before_building() -> None:
    resolve, project, _, _, recording = _built()
    project.timelines.pop(0)
    with pytest.raises(pc.ConformError, match=r'no source for "made-up\.mov"'):
        pc.check_project(resolve, "P", recording)
    project.name = "Other"
    with pytest.raises(pc.ConformError, match='Open the project "P"'):
        pc.check_project(resolve, "P", recording)


def test_a_same_named_project_switch_during_conform_refuses_before_selecting(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    resolve, project, edit, row_map, recording = _built()
    _, replacement, _, _, _ = _built()
    project_id, before = pc.check_project(resolve, "P", recording)
    get_setting = edit.GetSetting

    def switch_project(key: str) -> str:
        resolve.project = replacement
        return get_setting(key)

    monkeypatch.setattr(edit, "GetSetting", switch_project)

    with pytest.raises(pc.ConformError, match="differs from the pinned project"):
        pc.conform_timeline(
            resolve,
            "P",
            edit.name,
            recording,
            pc.plan_takes(SNAPSHOT, MANIFEST),
            row_map,
            before,
            project_id=project_id,
        )

    assert project.current is replacement.current is None
    assert edit.tracks["video"][1][0].clip.name == "oc1"
    assert resolve.saved == 0


def test_report_lists_takes_and_rows_left_on_the_temporary_voice() -> None:
    plan = pc.plan_takes(SNAPSHOT, MANIFEST)
    text = pc.report(pc.Conformed("P", "New cut", plan.takes, ("row-2",)))
    assert "row-3: recording frames 180-270 at timeline frame 180, tight" in text
    assert "Still on the temporary voice: row-2." in text


@pytest.mark.parametrize("lose", ["", "rotation", "wrong compound", "wrong geometry"])
def test_configured_conform_pins_recording_framings_before_delivery(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, lose: str
) -> None:
    from contextlib import nullcontext
    from dataclasses import replace
    from types import SimpleNamespace

    from vera_timeline_agent import build_timeline_once as normal_build

    resolve, project, edit, row_map, recording = _built()
    video, audio = tmp_path / recording.video.name, tmp_path / recording.audio.name
    video.write_text("fake video")
    audio.write_text("fake audio")
    recording = replace(recording, video=video, audio=audio)
    profile_path = tmp_path / "setup.json"
    profile: dict[str, Any] = {
        "day": "2026-12-23",
        "project": project.GetUniqueId(),
        "source": project.timelines[0].tracks["video"][0][0].clip.GetMediaId(),
        "files": {"video": hash_file(video), "audio": hash_file(audio)},
        "context": {
            "source_size": [3840, 2160],
            "edit_size": [1920, 1080],
            "rate": "30",
        },
        "framings": {
            "wide": Composition(1.1, 1.05, 5, -6, 2.5).properties(),
            "tight": Composition(2, 2, -50, 25, -1).properties(),
        },
        "grade": "confirmed",
    }
    setup = load_setup(profile_path, project.GetUniqueId(), create=True)
    setup["recordings"][recording.stem] = profile
    save_setup(profile_path, setup)
    output = tmp_path / "out"

    def prepare(*args: Path) -> pc.Inputs:
        args[-1].mkdir(parents=True)
        return pc.Inputs(SNAPSHOT, recording, args[-1])

    def compile_build(*args: Any, **kwargs: Any) -> Any:
        manifest = output / "manifest.json"
        manifest.write_bytes(canonical_json(MANIFEST))
        # A later capture changes the sidecar while this build compiles.
        updated = copy.deepcopy(setup)
        updated["recordings"][recording.stem]["framings"]["wide"]["RotationAngle"] = 9
        save_setup(profile_path, updated)
        return SimpleNamespace(manifest=manifest)

    def deliver(*args: Any, **kwargs: Any) -> Any:
        project.timelines.append(edit)
        build = output / "build"
        build.mkdir()
        (build / "row-timeline-map.json").write_bytes(canonical_json(row_map))
        if lose == "wrong geometry":
            edit.settings["timelineResolutionWidth"] = "1280"
        return SimpleNamespace(timeline_name=edit.name)

    project.timelines.remove(edit)

    monkeypatch.setattr(pc, "prepare_inputs", prepare)
    monkeypatch.setattr(normal_build, "_external_resolve", lambda _: resolve)
    monkeypatch.setattr(normal_build, "exclusive_resolve_build", nullcontext)
    monkeypatch.setattr(normal_build, "compile_prepared", compile_build)
    monkeypatch.setattr(normal_build, "deliver_compiled", deliver)

    if lose == "wrong compound":
        grade = project.timelines[0]
        replacement = Clip(NAMES.source)
        for kind in ("video", "audio"):
            grade.tracks[kind][0][0].clip = replacement
        with pytest.raises(SetupError, match="different Resolve project or source"):
            pc.build(
                tmp_path, tmp_path, video, audio, output, "P", setup_file=profile_path
            )
        assert not output.exists()
        assert edit not in project.timelines
        return

    project.lose = lose
    if lose:
        message = (
            "row-1: the take did not read back"
            if lose == "rotation"
            else "edit size differs"
        )
        with pytest.raises(pc.ConformError, match=message):
            pc.build(
                tmp_path, tmp_path, video, audio, output, "P", setup_file=profile_path
            )
        if lose == "wrong geometry":
            assert edit.tracks["video"][1][0].clip.name == "oc1"
            assert resolve.saved == 0
        return

    pc.build(tmp_path, tmp_path, video, audio, output, "P", setup_file=profile_path)
    assert (output / "presenter-recording-setup.json").read_bytes() == canonical_json(
        profile
    )
    assert [item.props for item in edit.tracks["video"][0]] == [
        profile["framings"]["wide"],
        profile["framings"]["tight"],
    ]
    assert all(
        item.props == Composition(1.0, 1.0).properties()
        for item in edit.tracks["audio"][0]
    )
