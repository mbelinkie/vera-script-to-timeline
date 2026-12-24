"""#519: name the script rows an editor changed, with the change to make in each."""

from __future__ import annotations

import json
from collections.abc import Callable
from copy import copy, deepcopy
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from issue177_package_fixture import make_package_case
from test_build_timeline_cli import _package_inputs
from test_readback_timeline_cli import FakeProject, FakeResolve, FakeTimeline
from vera_timeline_agent import build_timeline_once
from vera_timeline_agent import changed_rows_cli as cli
from vera_timeline_agent.build_timeline_once import (
    StageTimings,
    deliver_compiled,
    exclusive_resolve_build,
)
from vera_timeline_agent.row_timeline_map import make_row_timeline_map
from vera_timeline_agent.timeline_baseline import Baseline
from vera_timeline_agent.workflow_v2 import _stamp, load_verified_package_v2

SAMPLE = Path(__file__).parent / "data/changed_rows/sample.json"


class Clip:
    """A fake TimelineItem that reports what Resolve reports."""

    def __init__(self, uid: str, name: str, start: int, length: int, source: int):
        self.uid, self.name, self.stamp = uid, name, ""
        self.start, self.length, self.source = start, length, source
        self.speed, self.zoom = 1, 1.0

    def GetUniqueId(self) -> str:
        return self.uid

    def GetType(self) -> str:
        return "clip"

    def GetMarkers(self) -> dict[int, dict[str, str]]:
        return {0: {"customData": self.stamp}} if self.stamp else {}

    def GetStart(self, _subframes: bool) -> int:
        return self.start

    def GetDuration(self, _subframes: bool) -> int:
        return self.length

    def GetName(self) -> str:
        return self.name

    def GetMediaPoolItem(self) -> Any:
        return SimpleNamespace(GetMediaId=lambda: f"media {self.name}")

    def GetSourceStartFrame(self) -> int:
        return self.source

    def GetSourceEndFrame(self) -> int:
        return self.source + self.length * self.speed

    def GetProperty(self) -> dict[str, float]:
        return {"ZoomX": self.zoom}

    @property
    def end(self) -> int:
        return self.start + self.length


class Editor:
    """The hand edits, made the way Resolve was recorded making them (#141, #149)."""

    def __init__(self, tracks: dict[tuple[str, int], list[Clip]]) -> None:
        self.tracks = tracks

    def at(self, kind: str, index: int, start: int) -> Clip:
        return next(c for c in self.tracks[kind, index] if c.start == start)

    def split(self, frame: int, only: tuple[str, int] | None = None) -> None:
        """The left half keeps its ID; the right gets a new one and the marker."""
        for track, clips in self.tracks.items():
            for clip in list(clips):
                if only in (None, track) and clip.start < frame < clip.end:
                    right = copy(clip)
                    right.uid += f" right {frame}"
                    right.start, right.length = frame, clip.end - frame
                    right.source += frame - clip.start
                    clip.length = frame - clip.start
                    clips.append(right)

    def lift(self, start: int, end: int, only: tuple[str, int] | None = None) -> None:
        self.split(start, only)
        self.split(end, only)
        for track, clips in self.tracks.items():
            if only in (None, track):
                clips[:] = [c for c in clips if not start <= c.start < end]

    def ripple(self, start: int, end: int) -> None:
        self.lift(start, end)
        self.slide(end, start - end)

    def slide(self, start: int, by: int) -> None:
        for clips in self.tracks.values():
            for clip in clips:
                clip.start += by if clip.start >= start else 0

    def roll(self, frame: int, by: int) -> None:
        left = next(c for c in self.tracks["video", 1] if c.end == frame)
        right = self.at("video", 1, frame)
        left.length += by
        right.start, right.length = right.start + by, right.length - by
        right.source += by

    def add(self, index: int, start: int, length: int) -> Clip:
        clip = Clip("by hand", "new", start, length, 0)
        self.tracks.setdefault(("video", index), []).append(clip)
        return clip

    def state(self) -> Any:
        return {key: [vars(copy(c)) for c in v] for key, v in self.tracks.items()}


def _open(
    manifest: dict[str, Any], view: dict[str, Any], sources: dict[str, int]
) -> tuple[Editor, FakeResolve, list[dict[str, Any]]]:
    """A fake Resolve showing this build, and what the build read back from it."""
    timeline = FakeTimeline({**view, "events": []})
    tracks = {t["id"]: t for t in view["tracks"]}
    observed = []
    for number, event in enumerate(view["events"]):
        track = tracks[event["trackId"]]
        record = event["recordRange"]
        clip = Clip(
            f"uid {number}",
            f"clip {number}",
            record["startFrame"],
            record["durationFrames"],
            sources.get(event["id"], 0),
        )
        clip.stamp = _stamp(event)
        timeline.items[track["kind"], track["index"]].append(clip)
        observed.append(
            {
                "eventId": event["id"],
                "trackId": event["trackId"],
                "trackKind": track["kind"],
                "trackIndex": track["index"],
                "resolveItemId": clip.uid,
                "startFrame": clip.start,
                "durationFrames": clip.length,
                "name": clip.name,
                "mediaId": f"media {clip.name}",
                "sourceStartFrame": clip.source,
                "sourceEndFrame": clip.GetSourceEndFrame(),
                "framing": clip.GetProperty(),
            }
        )
    return Editor(timeline.items), FakeResolve(FakeProject(timeline)), observed


Report = Callable[[], list[str]]


@pytest.fixture(autouse=True)
def _own_lock(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    lock = tmp_path / "resolve.lock"
    monkeypatch.setattr(
        cli, "exclusive_resolve_build", lambda: exclusive_resolve_build(lock)
    )


@pytest.fixture
def sample(
    request: pytest.FixtureRequest,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> tuple[Editor, Report]:
    """The 1,107-frame sample: five rows, 200/111/641/92/63 frames long."""
    data = json.loads(SAMPLE.read_text())
    manifest = data["manifest"] | {
        "buildId": "build",
        "id": "manifest",
        "document": {"documentId": "doc", "revision": 1, "contentHash": "hash"},
    }
    variant = getattr(request, "param", None)
    first = manifest["events"][2]["provenance"]["blockId"]
    tokens = data["wordTiming"][first]["tokens"]
    if variant == "pause":
        # "Token3" is audible for one frame only; the rest is silence.
        tokens[3]["audibleEnd"] = {"numerator": 34 * 1001, "denominator": 24000}
    if variant == "trimmed":
        # The build's narration already stopped at frame 163, before "Token16".
        manifest["events"][2]["recordRange"]["endFrame"] = 163
        del tokens[-1]["audibleEnd"]
    if variant == "two pictures":
        # The last two clips are both pictures of the fourth row.
        for event in manifest["events"][-2:]:
            owner = manifest["events"][9]["provenance"]["blockId"]
            event["provenance"]["blockId"] = owner
    if variant == "music":
        # A bed over the first two rows, and an effect inside the first.
        bed = {"id": "music", "kind": "audio", "index": 3, "name": "Music"}
        manifest["tracks"].append(bed)
        manifest["events"].append(
            {
                "eventId": "bed",
                "kind": "music",
                "trackId": "music",
                "recordRange": {"startFrame": 0, "endFrame": 311},
                "provenance": manifest["events"][2]["provenance"],
            }
        )
        manifest["tracks"].append(bed | {"id": "effects", "index": 4})
        manifest["events"].append(
            manifest["events"][-1]
            | {
                "eventId": "effect",
                "kind": "row_audio",
                "trackId": "effects",
                "recordRange": {"startFrame": 150, "endFrame": 170},
            }
        )
    events = []
    for event in manifest["events"]:
        span = event["recordRange"]
        length = span["endFrame"] - span["startFrame"]
        events.append(
            {
                "id": event["eventId"],
                "trackId": event["trackId"],
                "recordRange": {
                    "startFrame": span["startFrame"],
                    "durationFrames": length,
                },
                "v2Event": event,
            }
        )
    view = manifest | {"events": events, "markers": []}
    editor, resolve, observed = _open(manifest, view, data["sourceStarts"])
    saved = make_row_timeline_map(
        manifest,
        view,
        observed,
        project_name="P",
        resolve_project_id="p-uid",
        timeline_name="T",
        timeline_id="t-uid",
        version=2,
    )
    baseline = Baseline(Path(), manifest, view, saved, data["document"], False)
    monkeypatch.setattr(cli, "load_baseline", lambda *_, **__: baseline)
    monkeypatch.setattr(cli, "word_timing", lambda _: data["wordTiming"])
    frozen = deepcopy((manifest, saved, data["document"]))

    def report() -> list[str]:
        before = editor.state()
        assert cli.main(["--output", "x"], resolve_factory=lambda: resolve) == 0
        # Neither the timeline nor the script is touched, whatever was found.
        assert editor.state() == before
        assert (manifest, saved, data["document"]) == frozen
        return _rows(capsys.readouterr().out)

    return editor, report


def _rows(output: str) -> list[str]:
    *rows, coverage, took = output.splitlines()
    assert coverage.startswith("Not checked: ")
    assert took.startswith("Nothing was changed. Took ")
    assert float(took.split()[-2]) < 30
    return rows


def _only(lines: list[str], number: int) -> str:
    """The one row reported as changed, when every other row is unchanged."""
    (line,) = [line for line in lines if not line.endswith(": unchanged")]
    assert line.startswith(f"Row {number} ")
    assert len(lines) == 5
    return line


def test_untouched_timeline_has_five_unchanged_rows(
    sample: tuple[Editor, Report],
) -> None:
    lines = sample[1]()
    assert len(lines) == 5
    assert all(line.endswith(": unchanged") for line in lines)


def test_split_still_reframe_is_not_hidden(sample: tuple[Editor, Report]) -> None:
    editor, report = sample
    editor.split(500, only=("video", 1))
    assert len(lines := report()) == 5
    assert all(line.endswith(": unchanged") for line in lines)

    right = editor.at("video", 1, 500)
    right.zoom = 2.0
    line = _only(report(), 3)
    assert "edit not understood" in line
    assert "reframed" in line
    assert "Proposed:" not in line

    right.zoom = 1.0
    assert all(line.endswith(": unchanged") for line in report())


def test_split_still_checks_last_of_multiple_pieces(
    sample: tuple[Editor, Report],
) -> None:
    editor, report = sample
    editor.split(500, only=("video", 1))
    editor.split(550, only=("video", 1))
    assert all(line.endswith(": unchanged") for line in report())
    editor.at("video", 1, 550).zoom = 2.0
    line = _only(report(), 3)
    assert "edit not understood" in line and "reframed" in line
    assert "Proposed:" not in line


def test_split_still_unreadable_and_legacy_framing(
    sample: tuple[Editor, Report], monkeypatch: pytest.MonkeyPatch
) -> None:
    editor, report = sample
    editor.split(500, only=("video", 1))
    right = editor.at("video", 1, 500)
    monkeypatch.setattr(
        right,
        "GetProperty",
        lambda: {"ZoomX": 1.0, "Scaling": 0, "DynamicZoomEnabled": False},
    )
    assert all(line.endswith(": unchanged") for line in report())
    monkeypatch.setattr(right, "GetProperty", lambda: {})
    line = _only(report(), 3)
    assert "edit not understood" in line and "framing" in line
    assert "Proposed:" not in line


def test_moved_picture_boundary_names_the_word_it_now_starts_on(
    sample: tuple[Editor, Report],
) -> None:
    editor, report = sample
    editor.roll(456, 113)
    # Resolve's source frames for a still say nothing about the edit.
    editor.at("video", 1, 569).source = 0
    line = _only(report(), 3)
    assert "Proposed: start picture 2 “clip 7” on “Token34” (word 35)" in line
    assert "instead of on “Token20” (word 21)" in line


def test_boundary_between_words_is_reported_exactly_not_snapped(
    sample: tuple[Editor, Report],
) -> None:
    editor, report = sample
    editor.roll(456, 110)
    assert "5 frames after “Token33” (word 34) starts" in _only(report(), 3)


@pytest.mark.parametrize("ripple", [True, False])
@pytest.mark.parametrize("head", [True, False])
def test_trimmed_clip_names_its_row_and_new_length(
    sample: tuple[Editor, Report], ripple: bool, head: bool
) -> None:
    editor, report = sample
    cut = (952, 977) if head else (1019, 1044)
    (editor.ripple if ripple else editor.lift)(*cut)
    line = _only(report(), 4)
    assert "for 2.79 s instead of 3.84 s" in line
    assert ("starting 25 frames later in its footage" in line) == head


@pytest.mark.parametrize("ripple", [True, False])
@pytest.mark.parametrize(
    ("start", "end", "words"),
    [
        (121, 127, "“Token11” (word 12)"),
        (122, 137, "“Token11” (word 12), “Token12” (word 13)"),
        (0, 11, "“Token0” (word 1)"),
        (194, 200, "“Token20” (word 21)"),
    ],
)
def test_cut_words_are_named_and_later_rows_only_slide(
    sample: tuple[Editor, Report], ripple: bool, start: int, end: int, words: str
) -> None:
    editor, report = sample
    if ripple:
        editor.ripple(start, end)
    else:
        editor.lift(start, end, only=("audio", 1))
    assert _only(report(), 1).endswith(f"delete {words} from the narration")


def test_edits_in_three_rows_are_each_named(sample: tuple[Editor, Report]) -> None:
    editor, report = sample
    editor.ripple(1019, 1044)
    editor.roll(456, 113)
    editor.ripple(121, 127)
    lines = report()
    assert ["Proposed: " in line for line in lines] == [True, False, True, True, False]
    assert "Token11" in lines[0] and "Token34" in lines[2] and "2.79 s" in lines[3]


def _reframe(editor: Editor) -> None:
    editor.at("video", 1, 952).zoom = 1.5


def _retime(editor: Editor) -> None:
    editor.at("video", 1, 952).speed = 2


def _unlink(editor: Editor) -> None:
    editor.at("video", 1, 952).length -= 25


def _slip(editor: Editor) -> None:
    editor.at("video", 1, 952).source += 10
    editor.at("audio", 2, 952).source += 10


def _delete_picture(editor: Editor) -> None:
    editor.lift(952, 1044, only=("video", 1))


def _other_track(editor: Editor) -> None:
    clip = editor.at("video", 1, 952)
    editor.tracks["video", 1].remove(clip)
    editor.tracks["video", 2].append(clip)


@pytest.mark.parametrize(
    "edit", [_reframe, _retime, _unlink, _slip, _delete_picture, _other_track]
)
def test_unsupported_edit_says_so_on_its_own_row(
    sample: tuple[Editor, Report], edit: Callable[[Editor], None]
) -> None:
    editor, report = sample
    edit(editor)
    line = _only(report(), 4)
    assert "edit not understood" in line and "Proposed" not in line


def test_half_a_word_or_two_edits_in_one_row_are_not_guessed(
    sample: tuple[Editor, Report],
) -> None:
    editor, report = sample
    editor.lift(121, 124, only=("audio", 1))
    assert "edit not understood" in _only(report(), 1)
    editor.lift(124, 127, only=("audio", 1))
    editor.at("video", 1, 0).length -= 30
    editor.at("audio", 2, 0).length -= 30
    assert "edit not understood" in _only(report(), 1)


@pytest.mark.parametrize("ripple", [True, False])
def test_deleted_row_is_blamed_and_its_neighbours_are_not(
    sample: tuple[Editor, Report], ripple: bool
) -> None:
    editor, report = sample
    (editor.ripple if ripple else editor.lift)(200, 311)
    assert _only(report(), 2).endswith("This row's clips were deleted")


def test_a_move_is_still_seen_after_a_row_that_was_not_understood(
    sample: tuple[Editor, Report],
) -> None:
    editor, report = sample
    _reframe(editor)
    assert "reframed" in _only(report(), 4)
    editor.slide(1044, 48)
    *_, fourth, fifth = report()
    assert "edit not understood" in fourth and "edit not understood" in fifth


@pytest.mark.parametrize("ripple", [True, False])
def test_cutting_the_first_word_also_cuts_the_still_over_it(
    sample: tuple[Editor, Report], ripple: bool
) -> None:
    editor, report = sample
    (editor.ripple if ripple else editor.lift)(311, 319)
    assert "delete “Token0” (word 1) from" in _only(report(), 3)


@pytest.mark.parametrize("sample", ["pause"], indirect=True)
def test_a_pause_cut_beside_a_word_is_not_swallowed(
    sample: tuple[Editor, Report],
) -> None:
    editor, report = sample
    editor.ripple(121, 127)
    assert "delete “Token11”" in _only(report(), 1)
    # 10 of the 11 silent frames after "Token3", 33 to 44.
    editor.ripple(34, 44)
    assert "edit not understood" in _only(report(), 1)


@pytest.mark.parametrize("sample", ["trimmed"], indirect=True)
def test_words_an_earlier_trim_left_out_are_not_deleted_again(
    sample: tuple[Editor, Report],
) -> None:
    editor, report = sample
    editor.lift(121, 127, only=("audio", 1))
    line = _only(report(), 1)
    assert line.endswith("delete “Token11” (word 12) from the narration")


@pytest.mark.parametrize("sample", ["two pictures"], indirect=True)
def test_two_pictures_in_one_wordless_row_are_two_pictures(
    sample: tuple[Editor, Report],
) -> None:
    editor, report = sample
    for clips in (editor.tracks["video", 1], editor.tracks["audio", 2]):
        for clip in clips:
            clip.length -= 10 if clip.start >= 952 else 0
    assert "edit not understood" in report()[3]


def test_moved_row_is_blamed_and_the_rows_that_slid_are_not(
    sample: tuple[Editor, Report],
) -> None:
    editor, report = sample
    # The 111-frame second row goes to the end; the rows after it close up.
    editor.slide(200, 2000)
    editor.slide(2311, -2111)
    editor.slide(2200, -1204)
    assert _only(report(), 2).endswith("This row was moved")


def test_a_row_dragged_away_from_its_neighbours_is_named(
    sample: tuple[Editor, Report],
) -> None:
    editor, report = sample
    editor.slide(1044, 48)
    assert "edit not understood" in _only(report(), 5)


@pytest.mark.parametrize("pasted", [False, True])
def test_hand_added_clip_is_named_where_it_lies(
    sample: tuple[Editor, Report], pasted: bool
) -> None:
    editor, report = sample
    added = editor.add(2, 960, 40)
    if pasted:
        # A copy of the first row's picture still carries that clip's marker.
        original = editor.at("video", 1, 0)
        added.stamp, added.name = original.stamp, original.name
    assert _only(report(), 4).endswith("A clip was added by hand")


def test_clip_inserted_between_rows_or_over_two_belongs_to_neither(
    sample: tuple[Editor, Report],
) -> None:
    editor, report = sample
    editor.slide(952, 50)
    clip = editor.add(1, 952, 50)
    *rows, extra = report()
    assert len(rows) == 5 and all(row.endswith(": unchanged") for row in rows)
    assert extra.startswith("After Row 3 ") and "added by hand" in extra
    editor.tracks["video", 1].remove(clip)
    editor.slide(1002, -50)
    editor.add(2, 932, 40)
    *rows, extra = report()
    assert all(row.endswith(": unchanged") for row in rows)
    assert extra.startswith("Over Row 3 ") and " and Row 4 " in extra


@pytest.mark.parametrize("sample", ["music"], indirect=True)
def test_music_follows_a_cut_under_it_but_its_own_edit_is_reported(
    sample: tuple[Editor, Report],
) -> None:
    editor, report = sample
    editor.ripple(121, 127)
    assert "delete “Token11”" in _only(report(), 1)
    # An edit nobody can explain in the next row is not blamed on the music.
    editor.at("video", 1, 305).zoom = 2
    assert "reframed" in report()[2]
    assert len(report()) == 5
    editor.at("video", 1, 305).zoom = 1
    editor.tracks["audio", 3][0].length -= 40
    *rows, music = report()
    assert "delete “Token11”" in _only(rows, 1)
    assert music.startswith("Sound starting in Row 1 ")
    assert "edit not understood" in music


def test_real_signed_build_reports_all_three_edits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """The build command's own package, attestation and row map, then hand edits."""
    case = make_package_case(
        tmp_path / "fixture", scenario="root-child-overlay-return", recompile_ready=True
    )
    compiled = _package_inputs(tmp_path, case=case)
    opened: list[tuple[Editor, FakeResolve]] = []

    def fake_workflow(_: Any, path: Path, digest: str, **kwargs: Any) -> dict[str, Any]:
        if kwargs.get("action") != "build":
            return {"status": "preflight_passed"}
        built = load_verified_package_v2(path, digest)
        editor, resolve, observed = _open(built.manifest, built.view, {})
        assert resolve.project is not None
        resolve.project.name = built.attestation["projectName"]
        resolve.project.timeline.name = built.attestation["timelineName"]
        opened.append((editor, resolve))
        return {
            "status": "verified",
            "verified": True,
            "discrepancies": [],
            "partialTargetRetained": False,
            "rowTimelineMap": make_row_timeline_map(
                built.manifest,
                built.view,
                observed,
                project_name=built.attestation["projectName"],
                resolve_project_id="p-uid",
                timeline_name=built.attestation["timelineName"],
                timeline_id="t-uid",
                version=2,
            ),
        }

    monkeypatch.setattr(build_timeline_once, "_external_resolve", object)
    monkeypatch.setattr(build_timeline_once, "run_workflow_delivery_v2", fake_workflow)
    deliver_compiled(compiled, timings=StageTimings(emit=lambda _: None))
    editor, resolve = opened[0]

    def report() -> str:
        output = ["--output", str(compiled.output)]
        assert cli.main(output, resolve_factory=lambda: resolve) == 0
        (row,) = _rows(capsys.readouterr().out)
        return row

    assert report() == "Row 1 “alpha beta gamma”: unchanged"
    overlay = next(
        c for clips in editor.tracks.values() for c in clips if c.length == 60
    )
    overlay.length = 24
    assert "end picture 3" in report() and "on “gamma” (word 3)" in report()
    overlay.length = 60
    editor.ripple(24, 48)
    assert report().endswith("Proposed: delete “beta” (word 2) from the narration")


def test_wrong_timeline_is_refused(
    sample: tuple[Editor, Report], capsys: pytest.CaptureFixture[str]
) -> None:
    empty = FakeResolve(None)
    assert cli.main(["--output", "x"], resolve_factory=lambda: empty) == 2
    assert "Cannot list changed rows" in capsys.readouterr().err


def test_a_row_with_an_untimed_word_has_no_words() -> None:
    """The word's end is known, but nothing says where it starts."""
    end = {"numerator": 1, "denominator": 1}
    timing = {"tokens": [{"tokenId": "w", "quotedText": "word", "audibleEnd": end}]}
    event = {"recordRange": {"startFrame": 0, "endFrame": 48}}
    assert cli._words(timing, event, Fraction(24)) == []
