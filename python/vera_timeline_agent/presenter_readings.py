"""Report every take's reading of every sentence of VERA's script (#1961).

    python -m vera_timeline_agent.presenter_readings MEDIA --script SCRIPT.json
        [--audio SEPARATE_AUDIO] [--frame-rate N/D] --out FOLDER

`presenter_takes` finds the takes and suggests one read of each passage. This
uses the same engines, take rules and cuts, but reads VERA's own script and
hands over everything it found: for each take and sentence, the cut, the words
said, how they differ from the script, a time for every word, and the quiet
gaps. The result is a `presenter-analysis-submission/v1` (#1956). It suggests
and approves nothing.

A word gets a time only from the engines. A word nobody said, one that could
not be placed, or one whose place among changed words is unclear is `missing`.
"""

from __future__ import annotations

import argparse
import itertools
import json
import math
import re
import sys
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass, replace
from fractions import Fraction
from functools import cache
from pathlib import Path
from typing import Any, cast

import jsonschema  # type: ignore[import-untyped]
from vera_word_timing.adapters.local_engines import EngineConfig, ParakeetRecognizer
from vera_word_timing.artifacts import AudioRef, file_hash
from vera_word_timing.normalize import normalise_token
from vera_word_timing.ports import (
    Capabilities,
    PortRefusal,
    ProjectPolicy,
    RecognizerPort,
)

from experiments.issue45.take_rules import refine
from experiments.issue53.takes import discover, tokens
from vera_timeline_agent.generated.contracts import PresenterAnalysisSubmissionV1
from vera_timeline_agent.presenter_sync import SyncRefused, find_offset
from vera_timeline_agent.presenter_takes import (
    EDGE_WORDS,
    RATE,
    Passage,
    TakesError,
    decode_audio,
    deliveries,
    hear,
    load_dictionary,
    matched_attempts,
    probe_video,
    quiet_cut,
    quiet_intervals,
    run_tool,
    shift_to_video,
    take_packet,
    timed_words,
)

Json = dict[str, Any]
Progress = Callable[[Json], None]
SCRIPT_SCHEMA = "presenter-script/v1"
CAMERA_STATES = ("on", "off", "unknown")
CUT_MARGIN_S = 0.02  # a cut sits this far inside measured quiet (the #53 rule)
ROUNDING_MS = Fraction(1, 1000)
SHORTEST_WORD_S = 0.05  # less sound than this cannot hold a word
NO_CUT = {
    "the first word could not be placed in time": "word_not_placed",
    "the last word could not be placed in time": "word_not_placed",
    "the cut could not be worked out from these times": "not_worked_out",
    "too close to the start or end of the recording": "recording_edge",
    "the presenter runs straight on from what comes before": "runs_on_before",
    "the presenter runs straight on into what comes next": "runs_on_after",
    "the presenter runs straight on from what comes before and into what "
    "comes next": "runs_on_both",
    "no quiet gap next to the speech": "no_quiet_gap",
}


# --------------------------------------------------------------------------
# VERA's script


@dataclass(frozen=True)
class Word:
    id: str
    text: str
    camera: str
    spoken: tuple[str, ...]  # empty for a dash standing on its own


@dataclass(frozen=True)
class Sentence:
    index: int  # position in the whole script's sentences
    row_id: str
    words: tuple[Word, ...]


@dataclass(frozen=True)
class VeraScript:
    project_id: str
    reference: Json
    rows: tuple[tuple[Sentence, ...], ...]

    @property
    def sentences(self) -> list[Sentence]:
        return [sentence for row in self.rows for sentence in row]


def _spoken(text: str) -> tuple[str, ...]:
    return tuple(tokens(" ".join(["and"] if text == "&" else normalise_token(text))))


def parse_vera_script(data: Any) -> VeraScript:
    """Read a `presenter-script/v1` (see docs/presenter-takes.md)."""
    try:
        if data["schemaVersion"] != SCRIPT_SCHEMA:
            raise TakesError(f"The script is not a {SCRIPT_SCHEMA} file.")
        rows: list[tuple[Sentence, ...]] = []
        ids: set[str] = set()
        row_ids: set[str] = set()
        index = 0
        for number, row in enumerate(data["rows"], 1):
            words: list[Word] = []
            for word in row["words"]:
                if word["camera"] not in CAMERA_STATES:
                    raise TakesError(f"Script row {number}: unknown camera state.")
                if word["id"] in ids:
                    raise TakesError(f"Script row {number}: a word ID is repeated.")
                ids.add(word["id"])
                words.append(
                    Word(
                        word["id"],
                        word["text"],
                        word["camera"],
                        _spoken(word["text"]),
                    )
                )
            if row["rowId"] in row_ids:
                raise TakesError(f"Script row {number}: the row ID is repeated.")
            row_ids.add(row["rowId"])
            sentences: list[Sentence] = []
            at = 0
            for span in row["sentences"]:
                if span["from"] != at or not at < span["to"] <= len(words):
                    break
                at = span["to"]
                sentences.append(
                    Sentence(index, row["rowId"], tuple(words[span["from"] : at]))
                )
                index += 1
            if at != len(words) or len(sentences) != len(row["sentences"]):
                raise TakesError(
                    f"Script row {number}: the sentences must cover every word once, "
                    "in order."
                )
            rows.append(tuple(sentences))
        script = VeraScript(data["projectId"], data["script"], tuple(rows))
    except (KeyError, TypeError, AttributeError) as error:
        raise TakesError(f"The script is not a valid {SCRIPT_SCHEMA} file.") from error
    if not any(word.spoken for s in script.sentences for word in s.words):
        raise TakesError("The script has no words.")
    return script


def read_vera_script(path: Path) -> VeraScript:
    try:
        return parse_vera_script(json.loads(path.read_bytes()))
    except OSError as error:
        raise TakesError(f"The script could not be read: {path.name}") from error
    except ValueError as error:
        raise TakesError(f"The script is not valid JSON: {path.name}") from error


def script_text(script: VeraScript) -> str:
    """The words as prompter text, one row a line, for the speech engines.

    They use it only to spell names, so brackets that would read as cues go.
    """
    return "".join(
        re.sub(r"[()\[\]]", " ", " ".join(w.text for s in row for w in s.words)) + "\n"
        for row in script.rows
    )


def vera_passages(script: VeraScript) -> dict[str, tuple[Passage, list[Sentence]]]:
    """One passage per script row, keyed by its passage ID.

    A full stop follows each of VERA's sentences and nothing else, so the take
    rules see VERA's sentences and never a second opinion about them.
    """
    out: dict[str, tuple[Passage, list[Sentence]]] = {}
    for number, row in enumerate(script.rows, 1):
        cameras = tuple(w.camera for s in row for w in s.words for _ in w.spoken)
        if not cameras:
            continue
        said = [" ".join(t for w in s.words for t in w.spoken) for s in row]
        passage = Passage(
            f"row-{number}",
            number,
            cameras[0] if len(set(cameras)) == 1 else "mixed",
            cameras,
            " ".join(w.text for s in row for w in s.words),
            " ".join(f"{text}." for text in said if text),
        )
        out[passage.id] = passage, list(row)
    return out


# --------------------------------------------------------------------------
# Readings


def _ms(seconds: float) -> float:
    return round(seconds * 1000, 3)


@dataclass(frozen=True)
class Heard:
    """Everything heard in the recording, one entry per spoken word."""

    words: list[Json]
    quiet: list[list[float]]
    duration_s: float
    fps: list[int]

    def timing(self, first: int, last: int) -> Json:
        """The engines' time for heard words first..last, or a missing mark."""
        words = self.words
        whole = (  # part of a unit the engines timed as one has no time of its own
            first == 0 or words[first - 1]["input_index"] != words[first]["input_index"]
        ) and (
            last + 1 == len(words)
            or words[last + 1]["input_index"] != words[last]["input_index"]
        )
        start, end = words[first]["start"], words[last]["end"]
        if not whole or start is None or end is None:
            return {"timing": "missing", "startMs": None, "endMs": None}
        exact = all(w["precision"] == "acoustic" for w in words[first : last + 1])
        return {
            "timing": "measured" if exact else "estimated",
            "startMs": _ms(start),
            "endMs": _ms(end),
        }

    def gaps(
        self, start: int, end: int, tied: Iterable[tuple[int, int]]
    ) -> Iterator[Json]:
        """Measured quiet between neighbouring words that both have times.

        Beside a word with no time, quiet might be that word, so none is given.
        Nor is quiet inside one script word ("three ... point five").
        """
        fps = Fraction(*self.fps)
        joined = {k for first, last in tied for k in range(first, last)}
        for k in range(start, end - 1):
            a, b = self.words[k], self.words[k + 1]
            if k in joined or a["end"] is None or b["start"] is None:
                continue
            for quiet_start, quiet_end in self.quiet:
                lo, hi = max(a["end"], quiet_start), min(b["start"], quiet_end)
                first = math.ceil(Fraction(str(lo + CUT_MARGIN_S)) * fps)
                last = math.floor(Fraction(str(hi - CUT_MARGIN_S)) * fps)
                if lo < hi and first <= last:
                    yield {"startMs": _ms(lo), "endMs": _ms(hi)}


def _could_hold_unplaced(h: Heard, start: int, end: int, cut: Json) -> bool:
    """Whether a cut may take in a neighbouring word that has no time.

    The word is somewhere just outside the reading. Only sound between the cut
    and the speech could be it, so a cut made wholly through quiet is safe.
    """
    sides = []
    if start and h.words[start - 1]["start"] is None:
        sides.append((cut["startS"], h.words[start]["start"]))
    if end < len(h.words) and h.words[end]["start"] is None:
        sides.append((h.words[end - 1]["end"], cut["endS"]))
    for at, stop in sides:
        for quiet_start, quiet_end in [*h.quiet, [stop, stop]]:
            if quiet_end <= at:
                continue
            if min(quiet_start, stop) - at >= SHORTEST_WORD_S:
                return True
            at = quiet_end
    return False


def _as_written(
    word: Word, heard: list[int | None], words: list[Json]
) -> tuple[int, int] | None:
    """The heard words of a script word said as written, or None.

    The words between a number's digits ("three point five", "one hundred and
    five") belong to it.
    """
    placed = [h for h in heard if h is not None]
    if not heard or len(placed) != len(heard):
        return None
    links = set()
    if re.search(r"\d", word.text):
        links.add("and")
    if re.search(r"\d\.\d", word.text):
        links.add("point")
    between = set(range(placed[0], placed[-1] + 1)) - set(placed)
    if any(words[h]["token"] not in links for h in between):
        return None
    return placed[0], placed[-1]


def _changed(
    words: tuple[Word, ...],
    heard_of: list[list[int | None]],
    script: range,
    said: range,
) -> tuple[list[tuple[str, int, int, int, int]], dict[int, tuple[int, int]]]:
    """Differences between two neighbouring words said as written.

    Returns them with the heard words each changed script word can be tied to:
    all of them for a single word, one each when the counts agree and no part of
    a word was heard elsewhere. Otherwise which is which is unknown, and no word
    is tied to anything.
    """
    out: list[tuple[str, int, int, int, int]] = []
    tied: dict[int, tuple[int, int]] = {}
    sayable = [i for i in script if words[i].spoken]
    if said and len(sayable) == 1:
        tied[sayable[0]] = said.start, said.stop - 1
    elif len(sayable) == len(said) and all(
        x in (None, h) for i, h in zip(sayable, said, strict=True) for x in heard_of[i]
    ):
        tied = {i: (h, h) for i, h in zip(sayable, said, strict=True)}
    elif sayable and said:
        return [("changed", script.start, script.stop, said.start, said.stop)], {}
    at = said.start
    for i in script:
        if i in tied:
            first, last = tied[i]
            out.append(("changed", i, i + 1, first, last + 1))
            at = last + 1
        else:
            out.append(("omitted", i, i + 1, at, at))
    if at < said.stop:
        out.append(("added", script.stop, script.stop, at, said.stop))
    merged: list[tuple[str, int, int, int, int]] = []
    for item in out:
        if merged and merged[-1][0] == item[0]:
            kind, script_from, _, said_from, _ = merged[-1]
            merged[-1] = kind, script_from, item[2], said_from, item[4]
        else:
            merged.append(item)
    return merged, tied


def _heard_words(h: Heard, start: int, end: int) -> Json:
    return {"firstHeard": start, "words": [w["said"] for w in h.words[start:end]]}


def _reading(
    sentence: Sentence, heard_of: list[list[int | None]], start: int, end: int, h: Heard
) -> Json:
    """One take's reading of one sentence: heard words [start, end)."""
    words = sentence.words
    places = [
        _as_written(w, heard, h.words) for w, heard in zip(words, heard_of, strict=True)
    ]
    differences: list[tuple[str, int, int, int, int]] = []
    script_at, said_at = 0, start
    tied: dict[int, tuple[int, int]] = {}
    for i, place in enumerate([*places, (end, end)]):
        if place is None:
            continue
        found, more = _changed(
            words, heard_of, range(script_at, i), range(said_at, place[0])
        )
        differences += found
        tied |= more
        script_at, said_at = i + 1, place[1] + 1
        if i < len(words):
            tied[i] = place
    out_words = [
        {
            "scriptWordId": word.id,
            "camera": word.camera,
            "heard": {"first": tied[i][0], "last": tied[i][1]} if i in tied else None,
            **(
                h.timing(*tied[i])
                if i in tied
                else {"timing": "missing", "startMs": None, "endMs": None}
            ),
        }
        for i, word in enumerate(words)
    ]
    timed = [w for w in out_words if w["startMs"] is not None]
    located = quiet_cut(h.words, [start, end], h.quiet, h.duration_s, h.fps)
    cut = located["cut"]
    problem = None if cut else NO_CUT[located["cutProblem"]]
    if cut and _could_hold_unplaced(h, start, end, cut):
        cut, problem = None, "word_not_placed"
    return {
        "sentenceIndex": sentence.index,
        "cut": cut and {"startFrame": cut["startFrame"], "endFrame": cut["endFrame"]},
        "noCutReason": problem,
        "said": _heard_words(h, start, end),
        "words": out_words,
        "differences": [
            {
                "kind": kind,
                "scriptFrom": a,
                "scriptTo": b,
                "saidFrom": c - start,
                "saidTo": d - start,
            }
            for kind, a, b, c, d in differences
        ],
        "reachesStart": places[0] is not None,
        "reachesEnd": places[-1] is not None,
        "quietGaps": [
            gap
            for gap in h.gaps(start, end, tied.values())
            if timed
            and gap["startMs"] >= timed[0]["startMs"]
            and gap["endMs"] <= timed[-1]["endMs"]
        ],
    }


def _readings(
    delivery: Json, sentences: list[Sentence], h: Heard
) -> tuple[list[Json], list[int]]:
    """A take's readings, and the sentences it mostly said other words for."""
    heard_at: dict[int, int] = dict(delivery["pairs"])
    found: list[tuple[Sentence, list[list[int | None]], list[int]]] = []
    at = 0
    for sentence in sentences:
        heard_of: list[list[int | None]] = []
        first = at
        for word in sentence.words:
            heard_of.append([heard_at.get(e) for e in range(at, at + len(word.spoken))])
            at += len(word.spoken)
        inside = [e for e in range(first, at) if e in heard_at]
        if not inside:
            continue
        # One changed word at either end is still part of the reading. Beyond
        # that the take did not reach the end, and what it said there is not
        # claimed to be the script's words.
        lead, trail = inside[0] - first, at - 1 - inside[-1]
        found.append(
            (
                sentence,
                heard_of,
                [
                    heard_at[inside[0]] - (lead if lead < EDGE_WORDS else 0),
                    heard_at[inside[-1]] + 1 + (trail if trail < EDGE_WORDS else 0),
                ],
            )
        )
    if not found:
        return [], []
    found[0][2][0] = max(found[0][2][0], delivery["range"][0])
    found[-1][2][1] = min(found[-1][2][1], delivery["range"][1])
    for (_, before, a), (_, after, b) in itertools.pairwise(found):
        # Words two sentences could both claim belong to neither.
        last = max(x for word in before for x in word if x is not None) + 1
        first = min(x for word in after for x in word if x is not None)
        a_end, b_start = min(a[1], first), max(b[0], last)
        a[1], b[0] = (b_start, a_end) if a_end > b_start else (a_end, b_start)
    readings, rejected = [], []
    starts = [delivery["range"][0], *(b[1] for _, _, b in found[:-1])]
    ends = [*(b[0] for _, _, b in found[1:]), delivery["range"][1]]
    for (sentence, heard_of, (start, end)), low, high in zip(
        found, starts, ends, strict=True
    ):
        # The same guard as a whole take: more words as written than replaced.
        # Two words or more from the sentence's very start or end are a read that
        # was abandoned or picked up; what was said beyond them does not count.
        flat = [x for word in heard_of for x in word]
        placed = [(i, x) for i, x in enumerate(flat) if x is not None]
        reaches = flat[0] is not None or flat[-1] is not None
        if len(placed) >= 2 and reaches:
            low, high = start, end
        bounds = [(-1, low - 1), *placed, (len(flat), high)]
        replaced = sum(
            min(e2 - e1, s2 - s1) - 1
            for (e1, s1), (e2, s2) in itertools.pairwise(bounds)
        )
        if len(placed) > replaced:
            readings.append(_reading(sentence, heard_of, start, end, h))
        else:
            rejected.append(sentence.index)
    return readings, rejected


def _withhold_repeated_sentences(
    sentences: list[Sentence], readings: list[Json]
) -> tuple[list[Json], list[Json]]:
    """An incomplete repeat does not identify which identical sentence was said."""
    groups: dict[tuple[str, ...], list[int]] = {}
    for sentence in sentences:
        signature = tuple(t for word in sentence.words for t in word.spoken)
        if signature:
            groups.setdefault(signature, []).append(sentence.index)

    by_index = {r["sentenceIndex"]: r for r in readings}
    withheld: set[int] = set()
    notes: list[Json] = []
    for indices in groups.values():
        if len(indices) < 2:
            continue
        present = [by_index[i] for i in indices if i in by_index]
        if not present:
            continue
        ranges = [
            [
                r["said"]["firstHeard"],
                r["said"]["firstHeard"] + len(r["said"]["words"]),
            ]
            for r in present
        ]
        # Ordered, separate readings of every occurrence establish identity,
        # even with differences from the script. A pickup alone does not.
        complete = len(present) == len(indices) and all(
            a[1] <= b[0] for a, b in itertools.pairwise(ranges)
        )
        if complete:
            continue
        withheld.update(indices)
        notes.append({"sentenceIndices": indices, "heardRanges": ranges})
    return [r for r in readings if r["sentenceIndex"] not in withheld], notes


def _span(delivery: Json, readings: list[Json], h: Heard) -> Json:
    """Frames that hold the whole take.

    When its first or last word has no time, the nearest timed word outside it
    is the limit: the take is somewhere inside, and nothing is guessed.
    """
    fps = Fraction(*h.fps)
    start, end = delivery["range"]
    before = [0.0, *(w["end"] for w in h.words[:start] if w["end"] is not None)]
    after = [w["start"] for w in h.words[end:] if w["start"] is not None]
    lo = h.words[start]["start"]
    hi = h.words[end - 1]["end"]
    lo = before[-1] if lo is None else lo
    hi = [*after, h.duration_s][0] if hi is None else hi
    # The service allows for the same rounding when it checks the last frame.
    limit = math.ceil((Fraction(str(_ms(h.duration_s))) - ROUNDING_MS) / 1000 * fps)
    cuts = [r["cut"] for r in readings if r["cut"]]
    first = min(
        math.floor(Fraction(str(lo)) * fps), limit - 1, *(c["startFrame"] for c in cuts)
    )
    last = max(
        min(math.ceil(Fraction(str(hi)) * fps), limit),
        first + 1,
        *(c["endFrame"] for c in cuts),
    )
    return {"startFrame": first, "endFrame": last}


def build_readings(
    script: VeraScript,
    timed: list[Json],
    recognition: Json,
    alignment: Json,
    quiet: list[list[float]],
    duration_s: float,
    fps: list[int],
    recording_sha256: str,
) -> tuple[list[Json], Json]:
    """Every take's readings, and what the shared format has no place for."""
    # A time past the end of the recording is not a time.
    timed = [
        {**w, "start": None, "end": None, "precision": "missing"}
        if w["end"] is not None and w["end"] > duration_s
        else w
        for w in timed
    ]
    rows = vera_passages(script)
    passages = [passage for passage, _ in rows.values()]
    report = refine(discover(take_packet(timed, alignment, passages, duration_s, fps)))
    heard = Heard(
        [
            {
                **w,
                "precision": timed[w["input_index"]]["precision"],
                "said": w["token"] or re.sub(r"\s", "", w["text"]),
            }
            for w in report["words"]
        ],
        quiet,
        duration_s,
        fps,
    )
    display = {t["index"]: t["display"] for t in recognition["tokens"]}

    def said(start: int, end: int) -> str:
        used = [
            alignment["words"][w["input_index"]]["tokenIndex"]
            for w in heard.words[start:end]
        ]
        return " ".join(display[i] for i, _ in itertools.groupby(used))

    attempts: dict[str, list[Json]] = {ident: [] for ident in rows}
    options: dict[str, set[str]] = {}
    off_script: list[Json] = []
    for candidate, pairs in matched_attempts(report, passages):
        start, end = candidate["word_range"]
        if pairs is None:
            off_script.append(
                {
                    "firstHeard": start,
                    "said": said(start, end),
                    **heard.timing(start, end - 1),
                }
            )
            continue
        attempts[candidate["row"]].append(
            {"id": candidate["id"], "_range": [start, end], "_pairs": pairs}
        )
        options[candidate["id"]] = {*candidate["row_options"]} - {candidate["row"]}
    found = sorted(
        (
            (delivery["range"][0], ident, delivery)
            for ident, takes in attempts.items()
            for delivery in deliveries(takes, heard.words)
        ),
        key=lambda item: item[0],
    )
    takes: list[Json] = []
    ambiguous: list[Json] = []
    ambiguous_sentences: list[Json] = []
    mostly_different: list[Json] = []
    read: set[int] = set()
    for order, (_, ident, delivery) in enumerate(found, 1):
        sentences = rows[ident][1]
        readings, rejected = _readings(delivery, sentences, heard)
        readings, repeated = _withhold_repeated_sentences(sentences, readings)
        ambiguous_sentences.extend(
            {"order": order, "rowId": sentences[0].row_id, **note} for note in repeated
        )
        read |= {r["sentenceIndex"] for r in readings}
        takes.append(
            {
                "rowId": sentences[0].row_id,
                "recordingSha256": recording_sha256,
                "order": order,
                "span": _span(delivery, readings, heard),
                "said": _heard_words(heard, *delivery["range"]),
                "readings": readings,
            }
        )
        others = set().union(*(options[i] for i in delivery["takes"]))
        if others:
            ambiguous.append(
                {
                    "order": order,
                    "otherRowIds": [rows[i][1][0].row_id for i in rows if i in others],
                }
            )
        mostly_different += [{"order": order, "sentenceIndex": i} for i in rejected]
    notes = {
        "sentencesNotRead": [s.index for s in script.sentences if s.index not in read],
        "takesThatFitOtherRows": ambiguous,
        "takesThatFitOtherSentences": ambiguous_sentences,
        "mostlyDifferentWords": mostly_different,
        "wordsWithNothingToSay": [
            w.id for s in script.sentences for w in s.words if not w.spoken
        ],
        "offScript": off_script,
    }
    return takes, notes


# --------------------------------------------------------------------------
# The recording


@dataclass(frozen=True)
class Media:
    size: tuple[int, int] | None  # as shown, or None for sound only
    fps: list[int]
    duration_s: float | None  # None for sound only: the decoded length counts


def probe_media(path: Path, frame_rate: str | None) -> Media:
    raw = run_tool(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,width,height:stream_disposition=attached_pic"
            ":stream_side_data=rotation",
            "-of",
            "json",
            str(path),
        ]
    )
    pictures = [
        s
        for s in json.loads(raw).get("streams", [])
        if s.get("codec_type") == "video"
        and not s.get("disposition", {}).get("attached_pic")  # cover art
    ]
    if pictures:
        if frame_rate is not None:
            raise TakesError("--frame-rate is only for recordings without a picture.")
        duration_s, fps = probe_video(path)
        width, height = pictures[0]["width"], pictures[0]["height"]
        turned = any(
            round(float(data.get("rotation", 0))) % 180
            for data in pictures[0].get("side_data_list", [])
        )
        return Media((height, width) if turned else (width, height), fps, duration_s)
    if frame_rate is None:
        raise TakesError(
            f"{path.name} has no picture. Give --frame-rate, such as 24000/1001: "
            "its cuts are counted on that frame grid."
        )
    # Exact, because the recording keeps this grid for good: 23.976 is not 24000/1001.
    if not re.fullmatch(r"[1-9]\d{0,8}/[1-9]\d{0,8}", frame_rate, re.ASCII):
        raise TakesError("--frame-rate must look like 24000/1001.")
    rate = Fraction(frame_rate)
    return Media(None, [rate.numerator, rate.denominator], None)


def _media_file(path: Path, sha256: str) -> Json:
    return {"name": path.name, "sha256": sha256, "byteSize": path.stat().st_size}


@cache
def _submission_validator() -> Any:
    schema = json.loads(
        (
            Path(__file__).resolve().parents[2]
            / "contracts/presenter-recordings-v1.schema.json"
        ).read_text(encoding="utf-8")
    )
    return jsonschema.Draft202012Validator(
        {
            "$defs": schema["$defs"],
            "$ref": "#/$defs/PresenterAnalysisSubmissionV1",
        },
        format_checker=jsonschema.FormatChecker(),
    )


def checked(submission: Json) -> PresenterAnalysisSubmissionV1:
    """Refuse to hand over anything the shared format would not accept."""
    error = next(_submission_validator().iter_errors(submission), None)
    if error is not None:
        where = "/".join(map(str, error.absolute_path)) or "the whole file"
        raise TakesError(f"The result does not fit the shared format at {where}.")
    return cast(PresenterAnalysisSubmissionV1, submission)


@dataclass(frozen=True)
class _ReportingRecognizer:
    """The engines run in one call; this marks where recognition ends."""

    inner: RecognizerPort
    recognised: Callable[[], None]

    def capabilities(self) -> Capabilities:
        return self.inner.capabilities()

    def recognise(
        self, audio: AudioRef, *, language: str, policy: ProjectPolicy
    ) -> Json:
        result = self.inner.recognise(audio, language=language, policy=policy)
        self.recognised()
        return result


def find_readings(
    media: Path,
    script_path: Path,
    out: Path,
    *,
    separate_audio: Path | None = None,
    offset_s: float | None = None,
    frame_rate: str | None = None,
    shot_on: str | None = None,
    shot_at: str | None = None,
    engine_timeout_s: float | None = None,
    progress: Progress = lambda event: None,
) -> PresenterAnalysisSubmissionV1:
    """`offset_s` is where the recording starts in the separate audio, when that
    has already been measured or a person has set it. It is then used as given."""
    stages = [
        "reading_files",
        *(["lining_up_sound"] if separate_audio else []),
        "recognising_words",
        "timing_words",
        "finding_readings",
    ]

    def step(stage: str) -> None:
        progress(
            {
                "event": "progress",
                "stage": stage,
                "step": stages.index(stage) + 1,
                "steps": len(stages),
            }
        )

    if offset_s is not None and separate_audio is None:
        raise TakesError("An offset needs separate sound.")
    if shot_at is not None and shot_on is None:
        raise TakesError("--shot-at needs --shot-on.")
    step("reading_files")
    script = read_vera_script(script_path)
    config = EngineConfig.from_env()
    if engine_timeout_s is not None:
        config = replace(config, timeout_s=engine_timeout_s)
    dictionary_text = load_dictionary(config)
    probed = probe_media(media, frame_rate)
    if separate_audio is not None and probed.size is None:
        raise TakesError(
            "Separate sound can only be added to a recording with a picture."
        )
    try:
        hashes = {path: file_hash(path) for path in (media, separate_audio) if path}
    except OSError as error:
        name = Path(str(error.filename)).name
        raise TakesError(f"The file could not be read: {name}") from error
    if separate_audio and hashes[media] == hashes[separate_audio]:
        raise TakesError("The separate sound is the same file as the recording.")
    sound = decode_audio(media)
    media_s = probed.duration_s or len(sound) / RATE
    sync: Json = {"state": "not_needed", "offsetMs": None}
    if separate_audio is not None:
        step("lining_up_sound")
        separate = decode_audio(separate_audio)
        if offset_s is None:
            offset_s = find_offset(sound, separate, RATE).offset_s
        sound, _ = shift_to_video(separate, offset_s, sound)
        sync = {"state": "paired", "offsetMs": _ms(offset_s)}
    duration_s = min(media_s, len(sound) / RATE)
    step("recognising_words")
    heard = hear(
        sound,
        script_text(script),
        dictionary_text,
        config,
        _ReportingRecognizer(ParakeetRecognizer(config), lambda: step("timing_words")),
        out / "work",
    )
    step("finding_readings")
    takes, notes = build_readings(
        script,
        timed_words(heard.recognition, heard.alignment),
        heard.recognition,
        heard.alignment,
        quiet_intervals(sound, duration_s),
        duration_s,
        probed.fps,
        hashes[media],
    )
    submission = checked(
        {
            "schemaVersion": "presenter-analysis-submission/v1",
            "projectId": script.project_id,
            "script": script.reference,
            "recordings": [
                {
                    "file": _media_file(media, hashes[media]),
                    "separateSound": separate_audio
                    and _media_file(separate_audio, hashes[separate_audio]),
                    "hasPicture": probed.size is not None,
                    "pictureSize": probed.size
                    and {"width": probed.size[0], "height": probed.size[1]},
                    "frameRate": f"{probed.fps[0]}/{probed.fps[1]}",
                    "durationMs": _ms(media_s),
                    "shotOn": shot_on,
                    "shotAt": shot_at,
                    "sync": sync,
                }
            ],
            "sentences": [
                {
                    "rowId": s.row_id,
                    "words": [{"id": w.id, "text": w.text} for w in s.words],
                }
                for s in script.sentences
            ],
            "takes": takes,
        }
    )
    for path, sha256 in hashes.items():
        if file_hash(path) != sha256:
            raise TakesError(f"{path.name} changed while it was being analysed.")
    for name, content in (
        ("presenter-analysis.json", submission),
        ("analysis-notes.json", notes),
    ):
        (out / name).write_text(
            json.dumps(content, indent=1, ensure_ascii=False), encoding="utf-8"
        )
    progress(
        {
            "event": "finished",
            "takes": len(takes),
            "readings": sum(len(take["readings"]) for take in takes),
            "sentences": len(script.sentences),
            "sentencesNotRead": len(notes["sentencesNotRead"]),
        }
    )
    return submission


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="presenter_readings",
        description="Report every take's reading of every sentence of VERA's script. "
        "Progress is printed as one JSON object a line.",
    )
    parser.add_argument("media", type=Path, help="video, or sound on its own")
    parser.add_argument("--script", type=Path, required=True, help=SCRIPT_SCHEMA)
    parser.add_argument("--out", type=Path, required=True, help="output folder")
    parser.add_argument("--audio", type=Path, help="separately recorded sound")
    parser.add_argument("--frame-rate", help="for sound on its own, e.g. 24000/1001")
    parser.add_argument("--shot-on", help="shoot date, YYYY-MM-DD, when known")
    parser.add_argument("--shot-at", help="shoot time, HH:MM:SS, when known")
    args = parser.parse_args(argv)
    try:
        find_readings(
            args.media,
            args.script,
            args.out,
            separate_audio=args.audio,
            frame_rate=args.frame_rate,
            shot_on=args.shot_on,
            shot_at=args.shot_at,
            progress=lambda event: print(json.dumps(event), flush=True),
        )
    except (TakesError, SyncRefused) as error:
        print(f"Stopped: {error}", file=sys.stderr)
        return 1
    except PortRefusal as error:
        print(f"Stopped ({error.port}, {error.code}): {error}", file=sys.stderr)
        return 3
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
