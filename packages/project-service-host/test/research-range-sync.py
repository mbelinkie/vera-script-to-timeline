"""Check that packaged Research cuts keep picture and sound together (#688).

Reads one JSON request on stdin and prints one JSON result. The ranges, the
generated media and the comparison are those of tests/test_issue1962_early_sound.py.
"""

from __future__ import annotations

import json
import sys
from fractions import Fraction
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "tests"))

import opentimelineio as otio
from issue174_media_fixture import decode_frame_ordinals, generate_synthetic_media
from test_issue1962_early_sound import (
    CASES,
    DURATION_MS,
    RATES,
    SOURCE_FRAMES,
    _compile,
    _package,
    assert_clip_sync,
)
from vera_timeline_agent.media_preparation import MediaTools, inspect_media

Json = dict[str, Any]


def _sources(root: Path) -> Json:
    clicks = tuple(range(8, SOURCE_FRAMES, 8))
    sources = {}
    for index, rate in enumerate(RATES):
        made = generate_synthetic_media(
            root / f"rate-{index}",
            rate=rate,
            frame_count=SOURCE_FRAMES,
            flash_frames=clicks,
            mux_aac=True,
        )
        sources[str(rate)] = str(made.muxed_path)
    return {
        "clickFrames": clicks,
        "sources": sources,
        "cases": [
            {
                "rate": str(rate),
                "startMs": start,
                "endMs": start + DURATION_MS,
                "early": early,
            }
            for rate, start, early in CASES
        ],
    }


def _check(request: Json) -> Json:
    prepared = Path(request["prepared"])
    events = _compile(prepared)["manifest"]["events"]
    build = _package(prepared, Path(request["root"]))
    timeline = otio.adapters.read_from_file(str(build / "timeline.otio"))

    def placed(tracks: Any) -> dict[int, tuple[Path, Any]]:
        """Every delivered clip by the timeline frame where it starts."""
        return {
            int(track.range_of_child(clip).start_time.value): (
                build.parents[1] / clip.media_reference.target_url,
                clip.source_range,
            )
            for track in tracks
            for clip in track.find_clips()
            if not clip.media_reference.is_missing_reference
        }

    pictures = placed(timeline.video_tracks())
    sounds = placed(t for t in timeline.audio_tracks() if t.name == "Source audio")
    compared = []
    early = 0
    for clip in request["clips"]:
        own = [e for e in events if e["provenance"]["blockId"] == clip["rowId"]]
        [picture] = [e for e in own if e["kind"] == "primary_visual"]
        [sound] = [e for e in own if e["kind"] == "source_audio"]
        assert picture["recordRange"] == sound["recordRange"]
        start = picture["recordRange"]["startFrame"]
        cut = Path(clip["cut"])
        media = inspect_media(
            cut, video_stream_index=0, audio_stream_index=1, tools=MediaTools()
        )
        # It is the revised range: its first picture is the one saved, to a frame.
        rate = Fraction(clip["rate"])
        assert media.rate == rate
        wanted = Fraction(clip["startMs"], 1000) * rate
        assert abs(decode_frame_ordinals(cut)[0] - wanted) < 1
        assert media.audio_origin is not None
        lead = media.pts_origin - media.audio_origin
        assert 0 <= lead <= 1 / rate
        assert (lead > 0) is clip["early"], clip
        early += lead > 0
        compared.append(
            assert_clip_sync(
                cut,
                media,
                tuple(request["clickFrames"]),
                pictures[start],
                sounds[start],
            )
        )
    assert len(sounds) == len(compared)
    return {
        "clips": len(compared),
        "early": early,
        "clicksCompared": sum(compared),
        "fewestClicks": min(compared),
    }


def main() -> None:
    request = json.load(sys.stdin)
    if request["action"] == "sources":
        result = _sources(Path(request["root"]))
    else:
        result = _check(request)
    print(json.dumps(result))


if __name__ == "__main__":
    main()
