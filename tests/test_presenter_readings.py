"""Every take's reading of every sentence of VERA's script (#1961)."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
import vera_timeline_agent.presenter_readings as pr
import vera_timeline_agent.presenter_takes as pt
from vera_word_timing.adapters.local_engines import ParakeetRecognizer

Json = dict[str, Any]
ROOT = Path(__file__).resolve().parents[1]
EXAMPLE: Json = json.loads(
    (ROOT / "tests/data/presenter_recordings/example.v1.json").read_text()
)
FPS = [30, 1]
DURATION = 60.0
QUIET = [[0.0, DURATION]]


def _id(n: int) -> str:
    return f"00000000-0000-4000-8000-{n:012}"


def _script(*rows: list[str], camera: str = "on") -> Json:
    """A presenter-script/v1 from rows of sentences."""
    out, number = [], 0
    for row_number, row in enumerate(rows, 1):
        words: list[Json] = []
        sentences: list[Json] = []
        for sentence in row:
            start = len(words)
            for text in sentence.split():
                number += 1
                words.append({"id": _id(number), "text": text, "camera": camera})
            sentences.append({"from": start, "to": len(words)})
        out.append(
            {"rowId": _id(9000 + row_number), "words": words, "sentences": sentences}
        )
    return {
        "schemaVersion": "presenter-script/v1",
        "projectId": _id(1),
        "script": {
            "documentId": _id(2),
            "revision": 0,
            "digest": "sha256:" + "a" * 64,
        },
        "rows": out,
    }


def _said(text: str, start: float) -> list[tuple[str, float, float]]:
    return [
        (word, start + 0.3 * n, start + 0.3 * n + 0.25)
        for n, word in enumerate(text.split())
    ]


def _artifacts(spoken: list[tuple[str, float, float]]) -> tuple[Json, Json]:
    tokens = [{"index": i, "display": w} for i, (w, _, _) in enumerate(spoken)]
    units = [{"tokenIndex": i} for i in range(len(spoken))]
    return {"tokens": tokens}, {"artifactId": "test", "words": units}


def _timed(spoken: list[tuple[str, float, float]]) -> list[Json]:
    return [
        {
            "text": w.strip(".,").casefold(),
            "start": a,
            "end": b,
            "precision": "acoustic",
        }
        for w, a, b in spoken
    ]


def _submission(script: Json, takes: list[Json], recording: Json) -> Json:
    parsed = pr.parse_vera_script(script)
    return {
        "schemaVersion": "presenter-analysis-submission/v1",
        "projectId": script["projectId"],
        "script": script["script"],
        "recordings": [recording],
        "sentences": [
            {
                "rowId": s.row_id,
                "words": [{"id": w.id, "text": w.text} for w in s.words],
            }
            for s in parsed.sentences
        ],
        "takes": takes,
    }


def _find(
    script: Json,
    spoken: list[tuple[str, float, float]],
    *,
    quiet: list[list[float]] | None = None,
    untimed: tuple[int, ...] = (),
    rough: tuple[int, ...] = (),
) -> tuple[list[Json], Json]:
    timed = _timed(spoken)
    for i in untimed:
        timed[i].update(start=None, end=None, precision="missing")
    for i in rough:
        timed[i]["precision"] = "derived"
    takes, notes = pr.build_readings(
        pr.parse_vera_script(script),
        timed,
        *_artifacts(spoken),
        QUIET if quiet is None else quiet,
        DURATION,
        FPS,
        "sha256:" + "b" * 64,
    )
    recording = {
        **EXAMPLE["submissions"][0]["recordings"][1],
        "file": {"name": "a.wav", "sha256": "sha256:" + "b" * 64, "byteSize": 1},
        "frameRate": "30/1",
        "durationMs": DURATION * 1000,
    }
    pr.checked(_submission(script, takes, recording))
    return takes, notes


SCRIPT = _script(
    ["The harbor gate opened at dawn.", "Nobody could explain the bell."],
    ["The ferry left empty."],
)
FIRST, SECOND = "The harbor gate opened at dawn.", "Nobody could explain the bell."


REPEAT = "The ferry left empty."


def test_single_pickup_of_identical_sentences_is_not_definite() -> None:
    (take,), notes = _find(_script([REPEAT, REPEAT]), _said(REPEAT, 2.0))
    assert take["readings"] == []
    assert take["rowId"] == _id(9001) and take["order"] == 1
    assert take["recordingSha256"] == "sha256:" + "b" * 64
    assert take["span"] == {"startFrame": 60, "endFrame": 95}
    assert notes["sentencesNotRead"] == [0, 1]
    assert notes["takesThatFitOtherSentences"] == [
        {
            "order": 1,
            "rowId": _id(9001),
            "sentenceIndices": [0, 1],
            "heardRanges": [[0, 4]],
        }
    ]
    assert notes["takesThatFitOtherRows"] == []


def test_distinct_sentences_still_allow_a_single_pickup() -> None:
    (take,), notes = _find(_script([REPEAT, SECOND]), _said(REPEAT, 2.0))
    assert [r["sentenceIndex"] for r in take["readings"]] == [0]
    assert notes["sentencesNotRead"] == [1]
    assert notes["takesThatFitOtherSentences"] == []


def test_full_repeat_has_separate_definite_readings() -> None:
    (take,), notes = _find(_script([REPEAT, REPEAT]), _said(f"{REPEAT} {REPEAT}", 2.0))
    a, b = take["readings"]
    assert [a["sentenceIndex"], b["sentenceIndex"]] == [0, 1]
    assert [a["said"]["firstHeard"], b["said"]["firstHeard"]] == [0, 4]
    assert len(a["said"]["words"]) == len(b["said"]["words"]) == 4
    assert {w["scriptWordId"] for w in a["words"]}.isdisjoint(
        w["scriptWordId"] for w in b["words"]
    )
    assert notes["sentencesNotRead"] == []
    assert notes["takesThatFitOtherSentences"] == []


@pytest.mark.parametrize(
    "second",
    ["The ferry left um empty.", "The ferry left vacant."],
)
def test_full_repeat_with_a_slip_has_separate_definite_readings(second: str) -> None:
    (take,), notes = _find(_script([REPEAT, REPEAT]), _said(f"{REPEAT} {second}", 2.0))
    a, b = take["readings"]
    assert [a["sentenceIndex"], b["sentenceIndex"]] == [0, 1]
    assert [a["said"]["firstHeard"], b["said"]["firstHeard"]] == [0, 4]
    assert a["said"]["words"] == ["the", "ferry", "left", "empty"]
    assert b["said"]["words"] == second.rstrip(".").lower().split()
    assert a["differences"] == [] and b["differences"]
    assert notes["sentencesNotRead"] == []
    assert notes["takesThatFitOtherSentences"] == []


def test_normalized_repeats_use_global_indices_for_each_pickup() -> None:
    takes, notes = _find(
        _script([FIRST], [REPEAT, "THE ferry left empty!"]),
        [*_said(REPEAT, 2.0), *_said(REPEAT, 20.0)],
    )
    assert [(t["order"], t["readings"]) for t in takes] == [(1, []), (2, [])]
    assert notes["sentencesNotRead"] == [0, 1, 2]
    assert notes["takesThatFitOtherSentences"] == [
        {
            "order": 1,
            "rowId": _id(9002),
            "sentenceIndices": [1, 2],
            "heardRanges": [[0, 4]],
        },
        {
            "order": 2,
            "rowId": _id(9002),
            "sentenceIndices": [1, 2],
            "heardRanges": [[4, 8]],
        },
    ]


def test_incomplete_repeat_preserves_distinct_reading_in_same_delivery() -> None:
    (take,), notes = _find(
        _script([REPEAT, REPEAT, SECOND]), _said(f"{REPEAT} {SECOND}", 2.0)
    )
    assert [r["sentenceIndex"] for r in take["readings"]] == [2]
    assert notes["sentencesNotRead"] == [0, 1]
    assert notes["takesThatFitOtherSentences"] == [
        {
            "order": 1,
            "rowId": _id(9001),
            "sentenceIndices": [0, 1],
            "heardRanges": [[0, 4]],
        }
    ]


def test_two_of_three_repeats_do_not_identify_their_positions() -> None:
    script = _script([REPEAT, REPEAT, REPEAT])
    takes, notes = _find(script, _said(f"{REPEAT} {REPEAT}", 2.0))
    # Discovery splits this partial row into two deliveries; neither can
    # establish which occurrence was intended.
    assert [(t["order"], t["readings"]) for t in takes] == [(1, []), (2, [])]
    assert notes["sentencesNotRead"] == [0, 1, 2]
    assert notes["takesThatFitOtherSentences"] == [
        {
            "order": 1,
            "rowId": _id(9001),
            "sentenceIndices": [0, 1, 2],
            "heardRanges": [[0, 4]],
        },
        {
            "order": 2,
            "rowId": _id(9001),
            "sentenceIndices": [0, 1, 2],
            "heardRanges": [[4, 8]],
        },
    ]
    # Also cover two accepted readings in a single incomplete delivery.
    (full,), _ = _find(_script([REPEAT, REPEAT]), _said(f"{REPEAT} {REPEAT}", 2.0))
    readings, ambiguity = pr._withhold_repeated_sentences(
        pr.parse_vera_script(script).sentences, full["readings"]
    )
    assert readings == []
    assert ambiguity == [
        {"sentenceIndices": [0, 1, 2], "heardRanges": [[0, 4], [4, 8]]}
    ]


def test_a_full_read_has_every_word_time_and_no_differences() -> None:
    ((take, *_), notes) = _find(SCRIPT, _said(f"{FIRST} {SECOND}", 2.0))
    assert [r["sentenceIndex"] for r in take["readings"]] == [0, 1]
    first = take["readings"][0]
    assert first["differences"] == [] and first["reachesStart"] and first["reachesEnd"]
    assert [w["timing"] for w in first["words"]] == ["measured"] * 6
    assert (first["words"][1]["startMs"], first["words"][1]["endMs"]) == (2300, 2550)
    assert notes["sentencesNotRead"] == [2]


def test_each_attempt_is_a_take_of_its_own_with_its_own_readings() -> None:
    takes, notes = _find(
        SCRIPT,
        [
            *_said(f"{FIRST} {SECOND}", 2.0),
            *_said("Sorry", 9.0),
            *_said(SECOND, 15.0),
            *_said("The ferry left empty.", 25.0),
            *_said(f"{FIRST} {SECOND}", 35.0),
        ],
    )
    assert [
        (t["order"], [r["sentenceIndex"] for r in t["readings"]]) for t in takes
    ] == [(1, [0, 1]), (2, [1]), (3, [2]), (4, [0, 1])]
    assert [o["said"] for o in notes["offScript"]] == ["Sorry"]
    assert notes["sentencesNotRead"] == []


def test_a_partial_read_lists_the_words_nobody_said_without_times() -> None:
    ((take,), _) = _find(SCRIPT, _said("The harbor gate opened", 2.0))
    (reading,) = take["readings"]
    assert reading["differences"] == [
        {"kind": "omitted", "scriptFrom": 4, "scriptTo": 6, "saidFrom": 4, "saidTo": 4}
    ]
    assert reading["reachesStart"] is True and reading["reachesEnd"] is False
    assert reading["words"][5] == {
        "scriptWordId": _id(6),
        "camera": "on",
        "heard": None,
        "timing": "missing",
        "startMs": None,
        "endMs": None,
    }


def test_nothing_said_means_no_takes_and_every_sentence_not_read() -> None:
    takes, notes = _find(SCRIPT, _said("Is this thing on", 2.0))
    assert takes == [] and notes["sentencesNotRead"] == [0, 1, 2]


def test_a_word_that_was_heard_but_not_placed_is_missing_not_guessed() -> None:
    ((take,), _) = _find(SCRIPT, _said(FIRST, 2.0), untimed=(2,), rough=(4,))
    (reading,) = take["readings"]
    word = reading["words"][2]
    assert word["heard"] == {"first": 2, "last": 2} and word["timing"] == "missing"
    assert word["startMs"] is None and word["endMs"] is None
    assert reading["words"][4]["timing"] == "estimated"
    assert reading["differences"] == []
    # Quiet beside the unplaced word might be the word: words 1-2 and 2-3 give none.
    starts = [gap["startMs"] for gap in reading["quietGaps"]]
    assert not any(2550 <= start < 2900 for start in starts)


def test_an_unplaced_edge_word_means_no_cut_and_a_span_that_only_bounds_it() -> None:
    spoken = [*_said("Okay so", 1.0), *_said(FIRST, 4.0)]
    ((take,), _) = _find(SCRIPT, spoken, untimed=(2,))
    (reading,) = take["readings"]
    assert reading["cut"] is None and reading["noCutReason"] == "word_not_placed"
    # The take starts somewhere after "so" (1.55 s), and that is all we know.
    assert take["span"]["startFrame"] == 46


def test_a_take_with_no_times_at_all_is_still_reported() -> None:
    ((take,), _) = _find(SCRIPT, _said(FIRST, 4.0), untimed=tuple(range(6)))
    assert take["span"] == {"startFrame": 0, "endFrame": 1800}
    assert {w["timing"] for w in take["readings"][0]["words"]} == {"missing"}


@pytest.mark.parametrize(
    ("spoken", "quiet", "reason"),
    [
        (_said(FIRST, 2.0), [], "no_quiet_gap"),
        (_said(FIRST, 0.1), None, "recording_edge"),
        ([*_said("okay so", 1.4), *_said(FIRST, 2.0)], [[4.0, 9.0]], "runs_on_before"),
        ([*_said(FIRST, 2.0), *_said("okay so", 3.8)], [[0.0, 1.9]], "runs_on_after"),
        (
            [*_said("okay so", 1.4), *_said(FIRST, 2.0), *_said("okay so", 3.8)],
            [],
            "runs_on_both",
        ),
    ],
)
def test_no_clean_cut_is_reported_with_the_reason(
    spoken: Any, quiet: Any, reason: str
) -> None:
    ((take,), _) = _find(SCRIPT, spoken, quiet=quiet)
    reading = take["readings"][0]
    assert reading["cut"] is None and reading["noCutReason"] == reason
    assert [w["timing"] for w in reading["words"]] == ["measured"] * 6


def test_every_reason_the_finder_gives_has_a_code() -> None:
    words = [{"start": 1.0, "end": 0.5, "precision": "acoustic"}]
    problem = pt.quiet_cut(words, [0, 1], [], DURATION, FPS)["cutProblem"]
    assert pr.NO_CUT[problem] == "not_worked_out"


def test_words_in_place_of_others_are_tied_only_when_the_counts_agree() -> None:
    script = _script(["In fact the band was kind of ready to play."])
    ((take,), _) = _find(script, _said("In fact the band was kinda ready to play", 2.0))
    (reading,) = take["readings"]
    assert reading["differences"] == [
        {"kind": "changed", "scriptFrom": 5, "scriptTo": 7, "saidFrom": 5, "saidTo": 6}
    ]
    assert [w["heard"] for w in reading["words"][5:7]] == [None, None]
    ((take,), _) = _find(
        script, _said("In fact the group was kind of ready to play", 2.0)
    )
    changed = take["readings"][0]["words"][3]
    assert changed["heard"] == {"first": 3, "last": 3} and changed["startMs"] == 2900


def test_whole_take_speech_includes_words_outside_the_sentence_reading() -> None:
    text = "Okay so The harbor gate opened at dawn over there today"
    ((take,), _) = _find(SCRIPT, _said(text, 2.0))
    (reading,) = take["readings"]
    assert reading["said"]["words"] == FIRST.lower().rstrip(".").split()
    assert take["said"] == {"firstHeard": 0, "words": text.lower().split()}


def test_one_changed_edge_word_is_claimed_but_a_different_ending_is_not() -> None:
    ((take,), _) = _find(SCRIPT, _said("The harbor gate opened at noon", 2.0))
    (reading,) = take["readings"]
    assert reading["said"]["words"][-1] == "noon" and not reading["reachesEnd"]
    ((take,), _) = _find(SCRIPT, _said("The harbor gate opened with noise", 2.0))
    (reading,) = take["readings"]
    assert reading["said"]["words"] == ["the", "harbor", "gate", "opened"]


def test_a_dash_on_its_own_has_no_time_and_is_never_tied_to_a_word() -> None:
    script = _script(["The gate opened — at dawn & closed at 1998."])
    spoken = _said(
        "The gate opened um at dawn and closed at nineteen ninety eight", 2.0
    )
    takes, notes = _find(script, spoken)
    (reading,) = takes[0]["readings"]
    assert reading["differences"] == [
        {"kind": "omitted", "scriptFrom": 3, "scriptTo": 4, "saidFrom": 3, "saidTo": 3},
        {"kind": "added", "scriptFrom": 4, "scriptTo": 4, "saidFrom": 3, "saidTo": 4},
    ]
    assert reading["words"][3]["heard"] is None
    assert reading["words"][6]["heard"] == {"first": 6, "last": 6}  # "&" is "and"
    assert reading["words"][9]["heard"] == {"first": 9, "last": 11}
    assert notes["wordsWithNothingToSay"] == [_id(4)]


def test_quiet_inside_one_script_word_is_not_a_place_to_cut() -> None:
    script = _script(["It cost 3.5 million."])
    ((take,), _) = _find(script, _said("It cost three point five million", 2.0))
    (reading,) = take["readings"]
    assert reading["words"][2]["heard"] == {"first": 2, "last": 4}
    assert reading["differences"] == []
    for gap in reading["quietGaps"]:
        assert gap["endMs"] <= 2600 or gap["startMs"] >= 3450


def test_an_unplaced_part_of_a_number_still_gives_no_cut_inside_it() -> None:
    script = _script(["It cost 3.5 million."])
    spoken = _said("It cost three point five million", 2.0)
    ((take,), _) = _find(script, spoken, untimed=(2,))
    reading = take["readings"][0]
    assert reading["words"][2]["timing"] == "missing"
    assert not any(2900 <= gap["startMs"] < 3400 for gap in reading["quietGaps"])


def test_a_skipped_word_never_takes_the_time_of_a_word_heard_as_another() -> None:
    script = _script(["There were roughly twenty-five people at the harbor."])
    ((take,), _) = _find(
        script, _said("There were twenty six people at the harbor", 2.0)
    )
    roughly, number = take["readings"][0]["words"][2:4]
    assert (roughly["heard"], roughly["timing"]) == (None, "missing")
    assert (number["heard"], number["timing"]) == (None, "missing")


def test_one_chance_word_is_not_a_reading_but_an_abandoned_start_is() -> None:
    script = _script([FIRST, "Nobody could explain the old harbor bell."])
    ((take,), notes) = _find(script, _said(f"{FIRST} we went to the beach", 2.0))
    assert [r["sentenceIndex"] for r in take["readings"]] == [0]
    assert notes["sentencesNotRead"] == [1]
    ((take,), _) = _find(script, _said(f"{FIRST} Nobody could sorry let me", 2.0))
    assert take["readings"][1]["said"]["words"] == ["nobody", "could"]


def test_a_cut_that_might_hold_an_unplaced_neighbour_is_not_clean() -> None:
    spoken = [*_said("okay", 1.65), *_said("so", 3.6), *_said(SECOND, 3.8)]
    quiet = [[2.0, 3.55], [5.3, 9.0]]
    ((take,), _) = _find(SCRIPT, spoken, quiet=quiet, untimed=(1,))
    reading = take["readings"][0]
    assert (reading["cut"], reading["noCutReason"]) == (None, "word_not_placed")
    # Quiet right up to the speech leaves no room for it.
    quiet[0][1] = 3.79
    ((take,), _) = _find(SCRIPT, spoken, quiet=quiet, untimed=(1,))
    assert take["readings"][0]["cut"] is not None


def test_a_span_never_runs_one_frame_past_a_rounded_duration() -> None:
    spoken = _said(FIRST, 1249.0)
    timed = _timed(spoken)
    timed[-1].update(start=None, end=None, precision="missing")
    takes, _ = pr.build_readings(
        pr.parse_vera_script(SCRIPT),
        timed,
        *_artifacts(spoken),
        [],
        1251.458542,  # 30005 frames, as ffprobe rounds it
        [24000, 1001],
        "sha256:" + "b" * 64,
    )
    assert takes[0]["span"]["endFrame"] == 30005


def test_a_take_that_fits_two_rows_equally_says_so() -> None:
    script = _script(["The ferry left empty."], ["The ferry left empty."])
    takes, notes = _find(script, _said("The ferry left empty", 2.0))
    assert len(takes) == 1
    other = {_id(9001), _id(9002)} - {takes[0]["rowId"]}
    assert notes["takesThatFitOtherRows"] == [{"order": 1, "otherRowIds": [*other]}]


def test_a_time_past_the_end_of_the_recording_is_not_used() -> None:
    ((take,), _) = _find(SCRIPT, _said(FIRST, 58.4))
    words = take["readings"][0]["words"]
    assert words[4]["timing"] == "measured" and words[5]["timing"] == "missing"


@pytest.mark.parametrize(
    "change",
    [
        lambda s: s.update(schemaVersion="script-document/v2"),
        lambda s: s.pop("rows"),
        lambda s: s["rows"][0]["sentences"].pop(),
        lambda s: s["rows"][0]["sentences"][1].update({"from": 5}),
        lambda s: s["rows"][0]["words"][0].update(camera="maybe"),
        lambda s: s["rows"][0]["words"][0].update(id=_id(2)),
        lambda s: s.update(rows=[]),
    ],
)
def test_a_script_that_is_not_right_is_refused(change: Any) -> None:
    script = json.loads(json.dumps(SCRIPT))
    change(script)
    with pytest.raises(pt.TakesError):
        pr.parse_vera_script(script)


# --- The shared example ----------------------------------------------------


def _example_script() -> Json:
    submission = EXAMPLE["submissions"][0]
    cameras = {
        w["scriptWordId"]: w["camera"]
        for take in submission["takes"]
        for reading in take["readings"]
        for w in reading["words"]
    }
    rows: dict[str, Json] = {}
    for sentence in submission["sentences"]:
        row = rows.setdefault(
            sentence["rowId"],
            {"rowId": sentence["rowId"], "words": [], "sentences": []},
        )
        start = len(row["words"])
        row["words"] += [{**w, "camera": cameras[w["id"]]} for w in sentence["words"]]
        row["sentences"].append({"from": start, "to": len(row["words"])})
    return {
        "schemaVersion": "presenter-script/v1",
        "projectId": submission["projectId"],
        "script": submission["script"],
        "rows": list(rows.values()),
    }


def _example_sound(sha256: str) -> tuple[list[Json], list[list[float]]]:
    """The heard words and quiet that the example's readings describe."""
    heard: dict[int, Json] = {}
    quiet: list[list[float]] = []
    frame = 1001 / 24000
    for take in EXAMPLE["submissions"][0]["takes"]:
        if take["recordingSha256"] != sha256:
            continue
        for reading in take["readings"]:
            said = reading["said"]
            for n, text in enumerate(said["words"], said["firstHeard"]):
                heard[n] = {"text": text, "start": None, "end": None}
                heard[n]["precision"] = "missing"
            for word in reading["words"]:
                if word["timing"] == "missing":
                    continue
                first, last = word["heard"]["first"], word["heard"]["last"]
                step = (word["endMs"] - word["startMs"]) / (last - first + 1)
                for k, n in enumerate(range(first, last + 1)):
                    heard[n].update(
                        start=(word["startMs"] + k * step) / 1000,
                        end=(word["startMs"] + (k + 1) * step) / 1000,
                        precision={"measured": "acoustic", "estimated": "derived"}[
                            word["timing"]
                        ],
                    )
            quiet += [
                [g["startMs"] / 1000, g["endMs"] / 1000] for g in reading["quietGaps"]
            ]
            if reading["cut"]:  # quiet just wide enough to hold each cut
                quiet += [
                    [
                        reading["cut"][edge] * frame - 0.0201,
                        reading["cut"][edge] * frame + 0.0201,
                    ]
                    for edge in ("startFrame", "endFrame")
                ]
    # The example's gaps in numbering are other speech. The first word after
    # take 2 follows at once, which is why that take has no clean cut.
    others = {0: 0.1, 1: 0.3, 15: 7.5, 16: 7.8, 17: 8.1}
    others |= {25: 11.9, 26: 13.5, 27: 13.7, 28: 13.9, 29: 14.1}
    for n in range(max(heard)):
        if n not in heard:
            heard[n] = {
                "text": "hmm",
                "start": others[n],
                "end": others[n] + 0.1,
                "precision": "acoustic",
            }
    if 32 in heard:  # "um", which the example gives no time of its own
        heard[32].update(start=15.85, end=16.2, precision="acoustic")
    return [heard[n] for n in sorted(heard)], quiet


def test_the_finder_reproduces_the_shared_example() -> None:
    submission = json.loads(json.dumps(EXAMPLE["submissions"][0]))
    takes = []
    for recording in submission["recordings"]:
        sha256 = recording["file"]["sha256"]
        timed, quiet = _example_sound(sha256)
        found, _ = pr.build_readings(
            pr.parse_vera_script(_example_script()),
            timed,
            *_artifacts([(w["text"], 0, 0) for w in timed]),
            quiet,
            recording["durationMs"] / 1000,
            [24000, 1001],
            sha256,
        )
        takes += found
    pr.checked({**submission, "takes": takes})
    assert len(takes) == len(submission["takes"])
    for ours, theirs in zip(takes, submission["takes"], strict=True):
        # The example's spans are hand-made and slightly wider than the speech.
        mine, wide = ours.pop("span"), theirs.pop("span")
        assert wide["startFrame"] <= mine["startFrame"]
        assert mine["endFrame"] <= wide["endFrame"]
        theirs["said"]["words"] = [w.lower() for w in theirs["said"]["words"]]
        for reading in theirs["readings"]:
            reading["said"]["words"] = [w.lower() for w in reading["said"]["words"]]
        if theirs["order"] == 1 and len(theirs["readings"]) == 2:
            # Hand-made too: frames 88 and 92 share one quiet gap, and the cut
            # rule puts each edge ten frames clear of its own speech.
            first, second = (reading["cut"] for reading in theirs["readings"])
            assert (first["endFrame"], second["startFrame"]) == (88, 92)
            first["endFrame"], second["startFrame"] = 92, 88
        assert ours == theirs


# --- The command -----------------------------------------------------------


def _media(path: Path, *picture: str) -> Path:
    tone = (
        "sine=frequency=300:sample_rate=16000:duration=12,"
        "volume=0:enable='lt(t,2)+gt(t,4)'"
    )
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            *picture,
            "-f",
            "lavfi",
            "-i",
            tone,
            "-t",
            "12",
            path,
        ],
        check=True,
    )
    return path


@pytest.fixture
def engines(monkeypatch: pytest.MonkeyPatch) -> None:
    _stub_engines(monkeypatch, FIRST)


def _stub_engines(monkeypatch: pytest.MonkeyPatch, text: str) -> None:
    """Stands in for the speech engines, which are not installed here."""
    spoken = _said(text, 2.1)
    recognition, alignment = _artifacts(spoken)
    for token, unit, (word, start, end) in zip(
        recognition["tokens"], alignment["words"], spoken, strict=True
    ):
        a, b = round(start * 1000), round(end * 1000)
        token.update(anchorStartMs=a, anchorEndMs=b)
        unit.update(text=word.strip(".").lower(), startMs=a, endMs=b, status="acoustic")

    def stages(audio: Any, recognizer: Any, config: Any, **kw: Any) -> Any:
        return SimpleNamespace(
            recognition=recognizer.recognise(audio, language="en", policy=kw["policy"]),
            reconciliation={},
            alignment=alignment,
        )

    monkeypatch.setattr(pr, "load_dictionary", lambda config: "")
    monkeypatch.setattr(pt, "script_to_timeline", stages)
    monkeypatch.setattr(
        ParakeetRecognizer, "recognise", lambda self, audio, **kw: recognition
    )


def _run(
    media: Path,
    out: Path,
    capsys: pytest.CaptureFixture[str],
    *extra: str,
    script_data: Json = SCRIPT,
) -> tuple[int, list[Json], str]:
    script = out.parent / "script.json"
    script.write_text(json.dumps(script_data))
    code = pr.main([str(media), "--script", str(script), "--out", str(out), *extra])
    printed = capsys.readouterr()
    return code, [json.loads(line) for line in printed.out.splitlines()], printed.err


def test_a_sound_only_recording_is_read_on_the_given_frame_grid(
    engines: None, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    media, out = _media(tmp_path / "pickups.wav"), tmp_path / "out"
    code, _, error = _run(media, out, capsys)
    assert code == 1 and "--frame-rate" in error
    code, _, error = _run(media, out, capsys, "--frame-rate", "23.976")
    assert code == 1 and "24000/1001" in error
    code, events, _ = _run(media, out, capsys, "--frame-rate", "24000/1001")
    assert code == 0
    assert [e.get("stage", e["event"]) for e in events] == [
        "reading_files",
        "recognising_words",
        "timing_words",
        "finding_readings",
        "finished",
    ]
    assert events[-1]["readings"] == 1 and events[-1]["sentencesNotRead"] == 2
    text = (out / "presenter-analysis.json").read_text()
    assert str(tmp_path) not in text
    (recording,) = json.loads(text)["recordings"]
    assert recording["hasPicture"] is False and recording["pictureSize"] is None
    assert recording["frameRate"] == "24000/1001" and recording["durationMs"] == 12000
    assert recording["shotOn"] is None and recording["sync"]["state"] == "not_needed"
    (take,) = json.loads(text)["takes"]
    assert take["readings"][0]["cut"] is not None


@pytest.mark.slow
def test_cli_reports_ambiguous_pickup_without_a_definite_reading(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _stub_engines(monkeypatch, REPEAT)
    media, out = _media(tmp_path / "repeat.wav"), tmp_path / "out"
    code, events, error = _run(
        media,
        out,
        capsys,
        "--frame-rate",
        "30/1",
        script_data=_script([REPEAT, REPEAT]),
    )
    assert code == 0, error
    assert events[-1] == {
        "event": "finished",
        "takes": 1,
        "readings": 0,
        "sentences": 2,
        "sentencesNotRead": 2,
    }
    submission = json.loads((out / "presenter-analysis.json").read_text())
    pr.checked(submission)
    (take,) = submission["takes"]
    assert take["readings"] == []
    assert take["recordingSha256"] == submission["recordings"][0]["file"]["sha256"]
    notes = json.loads((out / "analysis-notes.json").read_text())
    assert notes["sentencesNotRead"] == [0, 1]
    assert notes["takesThatFitOtherSentences"] == [
        {
            "order": 1,
            "rowId": _id(9001),
            "sentenceIndices": [0, 1],
            "heardRanges": [[0, 4]],
        }
    ]


def test_a_recording_with_a_picture_uses_its_own_size_and_rate(
    engines: None, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    media = _media(
        tmp_path / "camera.mov", "-f", "lavfi", "-i", "color=s=64x36:r=25:d=12"
    )
    out = tmp_path / "out"
    code, _, error = _run(media, out, capsys, "--frame-rate", "30/1")
    assert code == 1 and "without a picture" in error
    code, _, _ = _run(media, out, capsys, "--shot-on", "2026-12-14")
    assert code == 0
    (recording,) = json.loads((out / "presenter-analysis.json").read_text())[
        "recordings"
    ]
    assert recording["pictureSize"] == {"width": 64, "height": 36}
    assert recording["frameRate"] == "25/1" and recording["shotOn"] == "2026-12-14"
    code, _, error = _run(media, out, capsys, "--shot-on", "December")
    assert code == 1 and "recordings/0/shotOn" in error


def test_separate_sound_is_reported_with_its_measured_offset(
    engines: None, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    media, sound = tmp_path / "camera.mov", tmp_path / "ZOOM0001.wav"
    # Noise with silences, and a recorder that started half a second earlier.
    noise = (
        "anoisesrc=d=20:r=16000:a=0.3:seed=5,"
        "volume=0:enable='lt(t,2.5)+gt(mod(t,3),2.4)'"
    )
    subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", noise, sound], check=True
    )
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=s=64x36:r=25:d=19",
            "-ss",
            "0.5",
            "-i",
            sound,
            "-t",
            "19",
            "-c:a",
            "pcm_s16le",
            media,
        ],
        check=True,
    )
    out = tmp_path / "out"
    code, _, error = _run(media, out, capsys, "--audio", str(tmp_path / "typo.wav"))
    assert code == 1 and error == "Stopped: The file could not be read: typo.wav\n"
    code, events, _ = _run(media, out, capsys, "--audio", str(sound))
    assert code == 0 and "lining_up_sound" in [e.get("stage") for e in events]
    (recording,) = json.loads((out / "presenter-analysis.json").read_text())[
        "recordings"
    ]
    assert recording["separateSound"]["name"] == "ZOOM0001.wav"
    assert recording["sync"] == {
        "state": "paired",
        "offsetMs": pytest.approx(500, abs=1),
    }
