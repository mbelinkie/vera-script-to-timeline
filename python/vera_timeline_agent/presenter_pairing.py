"""Pair separately recorded sound with the clips it belongs to (#1957).

    uv run python -m vera_timeline_agent.presenter_pairing FILE [FILE ...]

Give it a shoot's files in any order, whatever they are called. Every sound
file is compared with every clip's camera sound (`presenter_sync`), and each
clip comes back as:

- `paired`: one sound file clearly matches, at a measured offset.
- `unsure`: there was sound to compare, but none of it could be trusted: it
  was too quiet, belonged to something else, drifted, or multiple files
  matched equally well. Shown as "check sync". Any offset it carries is
  only a starting point for a person; a tie has no chosen file.
- `unpaired`: there was no separate sound to compare.

One sound file may serve several clips. A file that cannot be read is listed
and does not stop the others. A camera track that cannot be decoded is skipped;
the clip counts as unreadable only when none of its sound decodes. A person's
nudge or choice of the camera's own sound is kept beside what was measured and
never replaces it.
"""

from __future__ import annotations

import argparse
import json
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Literal

from .presenter_sync import RefusalReason, Samples, SyncRefused, find_offset
from .presenter_takes import RATE, TakesError, decode_audio, probe_video, run_tool

PairState = Literal["paired", "unsure", "unpaired"]

# When nothing can be trusted, the most informative failure is the one shown.
_CLOSEST_FIRST: tuple[RefusalReason, ...] = (
    "drift",
    "weak",
    "short-overlap",
    "no-clear-match",
    "silent",
    "too-short",
    "other",
)

# Recorders are never started and stopped together, so a hair is not a gap.
_GAP_S = 0.1


def _covers(
    offset_s: float, clip_s: float, sound_s: float
) -> tuple[float, float] | None:
    """The part of the clip, in clip seconds, that the sound file reaches."""
    start, end = max(0.0, -offset_s), min(clip_s, sound_s - offset_s)
    return (start, end) if end > start else None


@dataclass(frozen=True)
class SoundCheck:
    """How one sound file compared with one clip.

    `offset_s` has the meaning it has in `SyncResult`: the time in the sound
    file at which the clip starts. `covers` is the part of the compared camera
    track, in clip seconds, that the sound file reaches. `problem` is None for
    a clear match.
    """

    sound: str
    offset_s: float | None
    covers: tuple[float, float] | None
    peak_ratio: float
    match: float
    problem: RefusalReason | None
    detail: str
    clip_s: float = 0.0  # length of the camera track it was compared with
    sound_s: float = 0.0  # length of the sound file


@dataclass(frozen=True)
class ClipPairing:
    clip: str
    fps: tuple[int, int]
    state: PairState
    chosen: SoundCheck | None  # match or closest guess; None for a tie
    checks: tuple[SoundCheck, ...]  # every sound file, best first
    nudge_frames: int = 0
    camera_sound: bool = False  # a person chose the camera's own sound
    picture_s: float | None = None  # picture length, not sync evidence

    @property
    def duration_s(self) -> float:
        if self.picture_s is not None:
            return self.picture_s
        return self.chosen.clip_s if self.chosen is not None else 0.0

    @property
    def offset_s(self) -> float | None:
        """Where the clip starts in the chosen sound file, with any nudge.

        None when the clip plays its camera sound or nothing was measured.
        For an `unsure` clip this is a guess that still needs a person.
        """
        if self.camera_sound or self.chosen is None or self.chosen.offset_s is None:
            return None
        return self.chosen.offset_s - self.nudge_frames * self.fps[1] / self.fps[0]

    @property
    def covers(self) -> tuple[float, float] | None:
        """The part of the clip the chosen sound reaches, with any nudge."""
        if self.chosen is None or self.offset_s is None:
            return None
        return _covers(self.offset_s, self.duration_s, self.chosen.sound_s)


@dataclass(frozen=True)
class UnreadableFile:
    path: Path
    detail: str


@dataclass(frozen=True)
class PairingResult:
    clips: tuple[ClipPairing, ...]
    unused_sounds: tuple[str, ...]  # sound files no clip is paired with
    unreadable: tuple[UnreadableFile, ...]


def nudge(pairing: ClipPairing, frames: int) -> ClipPairing:
    """Play the separate sound `frames` later (negative: earlier).

    Nudges add up, and one frame is one frame of this clip. The state is kept:
    nudging alone does not say that an unsure match is now right.
    """
    if pairing.chosen is None or pairing.chosen.offset_s is None:
        raise ValueError(f"{pairing.clip} has no separate sound to nudge.")
    return replace(pairing, nudge_frames=pairing.nudge_frames + frames)


def use_camera_sound(pairing: ClipPairing, use: bool = True) -> ClipPairing:
    """Choose the camera's own sound, or go back to the separate sound."""
    return replace(pairing, camera_sound=use)


def _compare(track: Samples, name: str, sound: Samples, rate: int) -> SoundCheck:
    clip_s, sound_s = len(track) / rate, len(sound) / rate
    try:
        found = find_offset(track, sound, rate)
    except SyncRefused as refused:
        at = refused.offset_s
        return SoundCheck(
            name,
            at,
            None if at is None else _covers(at, clip_s, sound_s),
            refused.peak_ratio,
            0.0,
            refused.reason,
            str(refused),
            clip_s,
            sound_s,
        )
    matches = sorted(window.match for window in found.windows)
    return SoundCheck(
        name,
        found.offset_s,
        _covers(found.offset_s, clip_s, sound_s),
        found.peak_ratio,
        matches[len(matches) // 2],
        None,
        "",
        clip_s,
        sound_s,
    )


def _rank(check: SoundCheck) -> tuple[float, ...]:
    """Lowest is best: a clear match, then most of the clip, then likeness."""
    if check.problem is not None:
        return (1, _CLOSEST_FIRST.index(check.problem), -check.peak_ratio)
    start, end = check.covers or (0.0, 0.0)
    # Two recorders that both ran throughout differ by a hair, not a second.
    return (0, -round(end - start), -check.match)


def pair_clip(
    clip: str,
    fps: tuple[int, int],
    tracks: Sequence[Samples],
    sounds: Mapping[str, Samples],
    rate: int = RATE,
) -> ClipPairing:
    """Compare every sound with every camera track of one clip."""
    if not sounds:
        return ClipPairing(clip, fps, "unpaired", None, ())
    if not tracks:
        checks = [
            SoundCheck(
                name, None, None, 0.0, 0.0, "silent", "The clip has no camera sound."
            )
            for name in sounds
        ]
    else:
        checks = [
            min((_compare(track, name, sound, rate) for track in tracks), key=_rank)
            for name, sound in sounds.items()
        ]
    checks.sort(key=_rank)
    # Each check represents a different sound file, not another track of the
    # same file. Equal best accepted evidence cannot justify choosing either.
    if (
        checks[0].problem is None
        and len(checks) > 1
        and _rank(checks[0]) == _rank(checks[1])
    ):
        return ClipPairing(clip, fps, "unsure", None, tuple(checks))
    state: PairState = "paired" if checks[0].problem is None else "unsure"
    return ClipPairing(clip, fps, state, checks[0], tuple(checks))


def _streams(path: Path) -> tuple[bool, int]:
    """(has a moving picture, number of audio streams). Cover art is no picture."""
    raw = run_tool(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type:stream_disposition=attached_pic",
            "-of",
            "json",
            str(path),
        ]
    )
    try:
        streams = json.loads(raw).get("streams", [])
    except ValueError as error:
        raise TakesError(f"{path.name} could not be read.") from error
    picture = any(
        s.get("codec_type") == "video"
        and not s.get("disposition", {}).get("attached_pic")
        for s in streams
    )
    return picture, sum(s.get("codec_type") == "audio" for s in streams)


def _camera_tracks(path: Path, count: int) -> list[Samples]:
    """Every audio track that decodes. Raises only when there are some and none do.

    A phone can add a spatial track that ffmpeg cannot decode beside an ordinary one.
    """
    tracks: list[Samples] = []
    first_error: TakesError | None = None
    for n in range(count):
        try:
            tracks.append(decode_audio(path, n))
        except TakesError as error:
            first_error = first_error or error
    if first_error is not None and not tracks:
        raise first_error
    return tracks


def pair_files(paths: Iterable[Path]) -> PairingResult:
    """Sort the files into clips and sounds, and pair them. Reads only.

    Clips and sounds are named by their path as given, since two cards can
    hold the same file name. Clips are decoded one at a time.
    """
    clips: list[tuple[Path, int]] = []
    sounds: dict[str, Samples] = {}
    unreadable: list[UnreadableFile] = []
    for path in dict.fromkeys(paths):
        try:
            picture, audio = _streams(path)
            if picture:
                clips.append((path, audio))
            else:
                sounds[str(path)] = decode_audio(path)
        except TakesError as error:
            unreadable.append(UnreadableFile(path, str(error)))
    paired: list[ClipPairing] = []
    for path, audio in clips:
        try:
            picture_s, fps = probe_video(path)
            # With nothing to compare there is no need to decode the clip.
            tracks = _camera_tracks(path, audio if sounds else 0)
        except TakesError as error:
            unreadable.append(UnreadableFile(path, str(error)))
            continue
        paired.append(
            replace(
                pair_clip(str(path), (fps[0], fps[1]), tracks, sounds),
                picture_s=picture_s,
            )
        )
    used = {p.chosen.sound for p in paired if p.state == "paired" and p.chosen}
    return PairingResult(
        tuple(paired),
        tuple(name for name in sounds if name not in used),
        tuple(unreadable),
    )


def describe(pairing: ClipPairing) -> str:
    """One plain line about a clip."""
    if pairing.camera_sound:
        return f"{pairing.clip}: camera sound."
    chosen = pairing.chosen
    if pairing.state == "unsure":
        detail = (
            chosen.detail
            if chosen is not None
            else "Multiple sound files match equally well."
        )
        return f"{pairing.clip}: check sync. {detail}"
    if chosen is None:
        return f"{pairing.clip}: no separate sound."
    offset = pairing.offset_s or 0.0
    order = "before" if offset >= 0 else "after"
    line = (
        f"{pairing.clip}: paired with {chosen.sound}, which starts "
        f"{abs(offset):.3f} seconds {order} the clip."
    )
    coverage = pairing.covers
    if coverage is None:
        return f"{line} It covers none of the clip."
    start, end = coverage
    if start > _GAP_S or pairing.duration_s - end > _GAP_S:
        line += (
            f" It covers only {start:.1f} to {end:.1f} seconds"
            f" of the {pairing.duration_s:.1f}-second clip."
        )
    return line


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Pair separately recorded sound with the clips it belongs to."
    )
    parser.add_argument("files", nargs="+", type=Path)
    result = pair_files(parser.parse_args(argv).files)
    for clip in result.clips:
        print(describe(clip))
    for sound in result.unused_sounds:
        print(f"{sound}: not paired with any clip.")
    for file in result.unreadable:
        print(f"{file.path}: can't read. {file.detail}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
