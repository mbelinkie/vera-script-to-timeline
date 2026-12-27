"""Audio and source-clock inspection for logged Research clips.

Logged-clip audio is not qualified media preparation: it never reads the tool
fingerprint, so this file is outside it.
"""

from __future__ import annotations

from fractions import Fraction
from pathlib import Path
from typing import Any

from vera_timeline_agent.media_preparation import (
    MediaInspection,
    MediaTools,
    _inspect_media_checked,
)
from vera_timeline_agent.media_preparation_support import MediaPreparationError

Json = dict[str, Any]


def _audio_tick(value: Any) -> int:
    if type(value) is int:
        return value
    if isinstance(value, str):
        digits = value.removeprefix("-")
        if digits.isascii() and digits.isdecimal():
            return int(value)
    raise ValueError("expected integral audio timestamp")


def logged_audio_timestamp_end(audio: Json, frames: list[Json]) -> Fraction:
    """Exclusive file-PTS endpoint of the selected, cadence-checked MP4 audio."""
    try:
        raw_base = audio["time_base"]
        if not isinstance(raw_base, str):
            raise ValueError("expected rational audio timebase")
        base = Fraction(raw_base)
        if not 0 < base <= Fraction(1, 1000) or not frames:
            raise ValueError("invalid audio timebase or empty decoded frames")
        start = _audio_tick(audio["start_pts"])
        duration = _audio_tick(audio["duration_ts"])
        first_pts = _audio_tick(frames[0]["pts"])
        last = frames[-1]
        last_pts = _audio_tick(last["pts"])
        end_tick = start + duration
        if duration <= 0 or last_pts < first_pts or end_tick <= last_pts:
            raise ValueError("invalid timestamped audio extent")
        # ffprobe versions expose duration or pkt_duration. Decoded nb_samples
        # is not a timestamp duration: the final AAC frame can include padding.
        terminal_duration = last.get("duration")
        if terminal_duration is None or terminal_duration == "N/A":
            terminal_duration = last.get("pkt_duration")
        if terminal_duration is not None and terminal_duration != "N/A":
            ticks = _audio_tick(terminal_duration)
            if ticks <= 0:
                raise ValueError("invalid terminal audio duration")
            end_tick = min(end_tick, last_pts + ticks)
        return end_tick * base
    except (KeyError, TypeError, ValueError, ZeroDivisionError, OverflowError) as error:
        raise MediaPreparationError(
            "unsupported_audio_offset", "timestamped audio end could not be verified"
        ) from error


def inspect_logged_cut_audio(path: Path, *, tools: MediaTools) -> MediaInspection:
    """Inspect the Research cutter's fixed streams for audio and source timing.

    The returned picture metadata is raw, not qualified for visual insertion.
    Actual decoded video cadence is still required for the committed source clock.
    """
    return _inspect_media_checked(
        path,
        video_stream_index=0,
        audio_stream_index=1,
        tools=tools,
        require_picture_profile=False,
    )
