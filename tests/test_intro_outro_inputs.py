"""#2559: an Intro and Outro become ordinary clips, Swishes and music."""

from __future__ import annotations

import copy
import hashlib
import json
import shutil
import subprocess
import wave
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from vera_timeline_agent import intro_outro_inputs
from vera_timeline_agent.build_jobs import BuildJobError
from vera_timeline_agent.intro_outro_inputs import IntroOutroBuild, ShowFilesError
from vera_timeline_agent.media_preparation import MediaTools
from vera_timeline_agent.music_input import (
    inspect_music,
    music_event_id,
    resolve_music_bindings,
)
from vera_timeline_agent.v2_package import V2PackageError, _validate_intro_outro

Json = dict[str, Any]
PIN = {"id": "made-up-show", "name": "Made-up Show"}
# Frames and rate of each stand-in animation, by the bytes that name it.
SHOTS = {b"shot-1": (161, 30), b"shot-2": (101, 30), b"closing": (100, 30)}


def _sha(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def _wav(path: Path, frames: int, channels: int = 2, width: int = 3) -> str:
    with wave.open(str(path), "wb") as wav:
        wav.setparams((channels, width, 48_000, 0, "NONE", "not compressed"))
        wav.writeframes(bytes(frames * channels * width))
    return _sha(path.read_bytes())


def _row(label: str, words: int) -> Json:
    tokens = [{"id": f"{label}-{n}", "value": f"word{n}"} for n in range(words)]
    return {
        "type": "narration",
        "id": label,
        "orderKey": label,
        "state": "active",
        "version": 2,
        "text": " ".join(token["value"] for token in tokens),
        "tokens": tokens,
        "primaryVisualSequence": {"id": f"{label}-seq", "version": 1, "slots": []},
    }


@pytest.fixture
def show(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    """A made-up show on disk, with the media tools replaced by plain arithmetic."""
    files = tmp_path / "show"
    files.mkdir()
    records = {}
    for data in SHOTS:
        path = files / f"{data.decode()}.mov"
        path.write_bytes(data)
        records[data] = {"path": str(path), "sha256": _sha(data)}
    intro, outro = files / "opening.wav", files / "ending.wav"
    music = {
        "intro": {"path": str(intro), "sha256": _wav(intro, 9 * 48_000)},
        "outro": {"path": str(outro), "sha256": _wav(outro, 110 * 48_000)},
    }
    version = {
        **PIN,
        "intro": {"musicLeadSeconds": 32 / 30, "bubble": {"width": 50}},
        "outro": {"musicSeconds": 110, "hitSeconds": 96.0075},
        "resolve": {
            "title": "Made-up Bubble",
            "shotSeconds": [119 / 30, 2.6],
            "shots": [records[b"shot-1"], records[b"shot-2"]],
            "closing": records[b"closing"],
            "introMusic": music["intro"],
            "outroMusic": music["outro"],
            "outroFadeInSeconds": 1,
        },
    }
    assets = tmp_path / "assets"
    (assets / "intro-outro").mkdir(parents=True)
    listing = assets / "intro-outro/versions.json"
    listing.write_text(json.dumps({"current": PIN["id"], "versions": [version]}))
    picture = assets / "project/intro-pictures/picture.png"
    picture.parent.mkdir(parents=True)
    picture.write_bytes(b"picture")
    (tmp_path / "Media").mkdir()

    def inspect(path: Path, **_: Any) -> SimpleNamespace:
        name, _separator, held = path.read_bytes().partition(b"|")
        frames, rate = SHOTS[name]
        if held:
            lead, target_frames = map(int, held.split(b","))
            frames, rate = (target_frames or -(-frames * 24 // rate)) + lead, 24
        return SimpleNamespace(
            content_hash=_sha(path.read_bytes()),
            probe_hash=_sha(b"probe"),
            video_frames=range(frames),
            rate=Fraction(rate),
            pts_origin=Fraction(0),
            time_base=Fraction(1, 12_288),
        )

    def conform(
        source: Path, path: Path, _fps: Fraction, lead: int, frames: int, _tools: Any
    ) -> None:
        path.write_bytes(source.read_bytes() + f"|{lead},{frames}".encode())

    monkeypatch.setattr(intro_outro_inputs, "inspect_media", inspect)
    monkeypatch.setattr(intro_outro_inputs, "_conform", conform)
    return SimpleNamespace(root=tmp_path, assets=assets, files=files, listing=listing)


def _script(outro_words: int = 3) -> tuple[Json, Json]:
    document: Json = {
        "id": "00000000-0000-4000-8000-000000000001",
        "projectId": "project",
        "liveContentHash": "old",
        "activeDraft": {
            "blocks": [_row("a", 4), _row("b", 0), _row("c", 5), _row("d", outro_words)]
        },
        "rowTransitions": [
            {
                "id": "saved",
                "fromRowId": "b",
                "toRowId": "c",
                "effect": "Swish",
                "settings": {"durationFrames": 16, "alignment": "center"},
                "state": "active",
            }
        ],
        "introOutro": [
            {
                "id": "intro",
                "kind": "intro",
                "rowId": "b",
                "version": PIN,
                "picture": {
                    "contentHash": _sha(b"picture"),
                    "projectRelativeLocator": "intro-pictures/picture.png",
                },
                "placement": {
                    "size": 120,
                    "x": 5,
                    "y": -10,
                    "rotation": 15,
                    "photoBoost": 40,
                },
            },
            {
                "id": "outro",
                "kind": "outro",
                "rowId": "d",
                "version": PIN,
                "musicStart": {
                    "blockId": "c",
                    "tokenId": "c-1",
                    "quotedWord": "word1",
                    "wordsBefore": 1,
                    "followingTokenIds": ["c-2", "c-3"],
                    "nextBlockId": None,
                },
            },
        ],
    }
    audio = {"durationSamples": 10 * 48_000, "sampleRate": 48_000}
    dependencies: Json = {
        "document": {"contentHash": "old", "textHash": "old"},
        "timeline": {"frameRate": {"numerator": 24, "denominator": 1}},
        "occurrenceResolutions": [],
        "tracks": [],
        "roles": {},
        "narrationTimingMaps": [{"blockId": key, "audio": audio} for key in "abcd"],
    }
    return document, dependencies


def _build(show: Any, document: Json, dependencies: Json) -> IntroOutroBuild:
    tools: Any = SimpleNamespace()
    return IntroOutroBuild(
        document, dependencies, {}, show.assets, show.root / "Media", tools
    )


def _place(build: IntroOutroBuild, cut: int, outro: int, total: int) -> list[Json]:
    """Pin the music as if the compiler put the two pictures at these frames."""
    starts = {"intro": cut, "outro": outro}
    build.place_music(
        {
            "durationFrames": total,
            "requirements": [
                {"payloadId": payload, "recordRange": {"startFrame": starts[kind]}}
                for kind, payload in build._cuts.items()
            ],
        }
    )
    spans: list[Json] = build.document["rowAudioSpans"]
    return spans


def test_the_intro_is_two_shots_with_a_swish_between_and_the_saved_one_after(
    show: Any,
) -> None:
    document, dependencies = _script()
    build = _build(show, document, dependencies)
    first, second = document["activeDraft"]["blocks"][1:3]
    # Finland's lengths at real speed: about 3.97 and 2.6 seconds of 24 fps.
    assert first["visualOnlyTiming"]["selectedSourceRange"] == {
        "startFrame": 0,
        "durationFrames": 95,
    }
    # Three spare frames feed the Swish into the second shot.
    assert second["visualOnlyTiming"]["selectedSourceRange"] == {
        "startFrame": 3,
        "durationFrames": 62,
    }
    # The second shot keeps the row's ID, so everything saved about the row still fits.
    assert second["id"] == "b"
    assert [
        (pair["fromRowId"], pair["toRowId"], pair["settings"]["durationFrames"])
        for pair in document["rowTransitions"]
    ] == [("b", "c", 16), (first["id"], "b", 6)]
    assert "b" not in {
        entry["blockId"] for entry in dependencies["narrationTimingMaps"]
    }
    assert dependencies["introOutro"]["bubble"] == {
        "blockId": first["id"],
        "title": "Made-up Bubble",
        "animationHash": _sha(b"shot-1"),
        "animationRate": {"numerator": 30, "denominator": 1},
        "animationFrames": 161,
        "pictureHash": _sha(b"picture"),
        "size": 1.2,
        # Right and up on the page, and turned clockwise there.
        "centerX": 0.6,
        "centerY": 0.7,
        "angle": -15,
        "photoBoost": 0.4,
    }
    assert Path(build.media_paths["intro-picture"]).read_bytes() == b"picture"
    assert Path(build.media_paths["intro-animation"]).read_bytes() == b"shot-1"
    assert document["liveContentHash"] == dependencies["document"]["contentHash"]


def test_the_ending_plays_once_then_holds_past_its_row(show: Any) -> None:
    document, dependencies = _script()
    build = _build(show, document, dependencies)
    build.bind_spoken_outro()
    slot = document["activeDraft"]["blocks"][-1]["primaryVisualSequence"]["slots"]
    payload_id = slot[0]["payload"]["payloadId"]
    descriptor = next(
        item
        for item in dependencies["occurrenceResolutions"]
        if item["payloadId"] == payload_id
    )
    # 8 held frames before it, then at least the 240-frame row and spare after.
    assert slot[0]["payload"]["sourceUsage"] == {"sourceInFrame": 8}
    assert descriptor["logicalSourceBounds"]["endFrame"] == 8 + 240 + 48


def test_short_spoken_outro_prepares_the_complete_closing_animation(show: Any) -> None:
    document, dependencies = _script()
    dependencies["narrationTimingMaps"][-1]["audio"] = {
        "durationSamples": 48_000,
        "sampleRate": 48_000,
    }
    build = _build(show, document, dependencies)
    build.bind_spoken_outro()
    assert dependencies["introOutro"]["outroMinimumFrames"] == 81
    descriptor = dependencies["occurrenceResolutions"][-1]
    assert descriptor["logicalSourceBounds"]["endFrame"] == 8 + 81 + 48


@pytest.mark.slow
def test_24_fps_outro_holds_the_true_last_30_fps_frame(tmp_path: Path) -> None:
    ffmpeg = shutil.which("ffmpeg")
    assert ffmpeg is not None, "The media regression requires FFmpeg"
    source = tmp_path / "closing.mkv"
    target = tmp_path / "held.mov"
    # Only frame 99 is bright. Frames 0-98 are dark, with no show assets involved.
    subprocess.run(
        [
            ffmpeg,
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "nullsrc=s=64x64:r=30,geq=lum='if(eq(N,99),220,32)':cb=128:cr=128",
            "-frames:v",
            "100",
            "-c:v",
            "ffv1",
            str(source),
        ],
        check=True,
    )
    intro_outro_inputs._conform(
        source, target, Fraction(24), 8, 129, MediaTools(ffmpeg=ffmpeg)
    )
    frames = subprocess.check_output(
        [
            ffmpeg,
            "-v",
            "error",
            "-i",
            str(target),
            "-vf",
            "scale=1:1",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "gray",
            "-threads",
            "1",
            "-",
        ],
    )
    assert len(frames) == 137
    assert max(frames[:88]) < 60
    assert min(frames[88:]) > 180


@pytest.mark.parametrize(
    ("filename", "change"), [("opening.wav", False), ("ending.wav", True)]
)
def test_repeat_preparation_rechecks_original_music(
    show: Any, filename: str, change: bool
) -> None:
    _build(show, *_script())
    assert list((show.root / "Media" / "Show").glob("*.wav"))
    original = show.files / filename
    if change:
        original.write_bytes(b"changed music")
    else:
        original.unlink()
    with pytest.raises(ShowFilesError, match=filename):
        _build(show, *_script())


def test_repeat_preparation_rechecks_the_spoken_outros_original_animation(
    show: Any,
) -> None:
    first = _build(show, *_script())
    first.bind_spoken_outro()
    (show.files / "closing.mov").unlink()
    with pytest.raises(ShowFilesError, match=r"closing\.mov is missing"):
        _build(show, *_script())


def test_a_silent_outro_lasts_until_its_music_ends(show: Any) -> None:
    document, dependencies = _script(outro_words=0)
    _build(show, document, dependencies)
    row = document["activeDraft"]["blocks"][-1]
    assert row["type"] == "visual_only"
    # 110 seconds of music, less the 96.0075 before its hit.
    assert row["visualOnlyTiming"]["selectedSourceRange"]["durationFrames"] == 335


def test_each_hit_lands_in_the_first_frame_of_its_picture(show: Any) -> None:
    document, dependencies = _script()
    build = _build(show, document, dependencies)
    build.bind_spoken_outro()
    intro, outro = _place(build, cut=240, outro=4_000, total=4_240)
    # The file's hit is 25.6 frames in, so the cut's own frame holds it.
    assert intro["timing"] == {
        "sourceInFrame": 0,
        "sourceOutFrame": 216,
        "timelineIn": {"kind": "frame", "frame": 215},
    }
    # Frame 2304 of the ending is on the cut, whatever word the music starts on.
    assert outro["timing"]["sourceOutFrame"] - 2_304 == 240
    assert outro["timing"]["timelineOut"] == {"kind": "frame", "frame": 4_240}
    assert outro["timing"]["timelineIn"]["anchor"]["tokenId"] == "c-1"
    assert [span["settings"] for span in (intro, outro)] == [
        {"gainDb": 0, "fadeInMs": 0, "fadeOutMs": 0},
        {"gainDb": 0, "fadeInMs": 1000, "fadeOutMs": 0},
    ]


def test_an_intro_at_the_very_start_begins_its_music_partway_in(show: Any) -> None:
    document, dependencies = _script()
    build = _build(show, document, dependencies)
    build.bind_spoken_outro()
    intro, _ = _place(build, cut=10, outro=4_000, total=4_240)
    assert intro["timing"]["sourceInFrame"] == 15
    assert intro["timing"]["timelineIn"] == {"kind": "frame", "frame": 0}


def test_a_deleted_start_word_moves_to_the_next_one(show: Any) -> None:
    document, dependencies = _script()
    del document["activeDraft"]["blocks"][2]["tokens"][1:3]
    build = _build(show, document, dependencies)
    build.bind_spoken_outro()
    _, outro = _place(build, cut=240, outro=4_000, total=4_240)
    assert outro["timing"]["timelineIn"]["anchor"]["tokenId"] == "c-3"


@pytest.mark.parametrize(("starts_at", "fade"), [(0, 0), (12, 1000)])
def test_music_from_its_very_first_sample_has_no_fade(
    show: Any, starts_at: int, fade: int
) -> None:
    document, dependencies = _script()
    build = _build(show, document, dependencies)
    build.bind_spoken_outro()
    _, outro = _place(build, cut=240, outro=4_000, total=4_240)
    manifest = {
        "events": [
            {
                "music": {"spanId": outro["id"]},
                "sourceRange": {"startFrame": starts_at},
            }
        ]
    }
    assert build.without_fade_at_file_start(manifest) is (starts_at == 0)
    assert outro["settings"]["fadeInMs"] == fade


@pytest.mark.parametrize(
    ("breaks", "message"),
    [
        ("missing", "show file shot-2.mov is missing"),
        ("changed", "show file shot-2.mov changed after it was set up"),
        ("version", 'version "Made-up Show" is not set up'),
        ("nothing", "files are not set up"),
        ("picture", "no picture in its bubble"),
    ],
)
def test_stops_with_the_name_of_what_is_missing(
    show: Any, breaks: str, message: str
) -> None:
    document, dependencies = _script()
    if breaks == "missing":
        (show.files / "shot-2.mov").unlink()
    elif breaks == "changed":
        (show.files / "shot-2.mov").write_bytes(b"another")
    elif breaks == "version":
        show.listing.write_text(json.dumps({"current": None, "versions": []}))
    elif breaks == "nothing":
        show.listing.unlink()
    else:
        del document["introOutro"][0]["picture"]
    with pytest.raises(ShowFilesError, match=message):
        _build(show, document, dependencies)


def test_only_show_music_may_be_stereo_and_it_stays_stereo(tmp_path: Path) -> None:
    path = tmp_path / "theme.wav"
    digest = _wav(path, 48_000)
    assert inspect_music(path, digest, stereo=True) == 48_000
    with pytest.raises(BuildJobError, match="48kHz mono PCM16"):
        inspect_music(path, digest)
    source = {"artifactId": "artifact", "contentHash": digest}
    document = {"id": "doc", "rowAudioSpans": [{"id": "span", "source": source}]}
    key = music_event_id("doc", "span", "artifact")
    dependencies: Json = {
        "introOutro": {"items": [], "musicSpanIds": ["span"]},
        "roles": {},
        "tracks": [],
    }
    paths = {f"event:{key}": str(path)}
    resolved = resolve_music_bindings(document, dependencies, paths)
    assert resolved.dependencies["musicBindings"][0]["channels"] == 2
    del dependencies["introOutro"]
    with pytest.raises(BuildJobError, match="48kHz mono PCM16"):
        resolve_music_bindings(document, dependencies, paths)


def test_a_package_refuses_a_bubble_the_script_does_not_have() -> None:
    pin = {"kind": "intro", "rowId": "b", "version": PIN}
    bubble = {"blockId": "first", "pictureHash": _sha(b"picture")}
    picture = {"contentHash": bubble["pictureHash"]}
    document: Json = {"introOutro": [{**pin, "picture": picture}]}
    dependencies: Json = {"introOutro": {"items": [pin], "bubble": bubble}}
    event = {
        "kind": "primary_visual",
        "provenance": {"blockId": "first"},
        "introBubble": bubble,
    }
    manifest: Json = {"events": [event]}
    _validate_intro_outro(document, dependencies, manifest)
    for path, value in (
        (("document", "introOutro", 0, "rowId"), "c"),
        (("document", "introOutro", 0, "picture", "contentHash"), _sha(b"other")),
        (("manifest", "events", 0, "provenance", "blockId"), "b"),
        (("manifest", "events"), []),
        (("dependencies", "introOutro"), {}),
    ):
        case: Any = copy.deepcopy(
            {
                "document": document,
                "dependencies": dependencies,
                "manifest": manifest,
            }
        )
        at = case
        for key in path[:-1]:
            at = at[key]
        at[path[-1]] = value
        with pytest.raises(V2PackageError):
            _validate_intro_outro(**case)
