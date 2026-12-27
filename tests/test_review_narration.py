"""#2067: C02's cut words leave the script, and unverified narration is Blocked."""

import json
import subprocess
from copy import deepcopy
from fractions import Fraction
from typing import Any

import pytest
from test_inbound_cut_preservation import compile_inputs
from test_inbound_decisions import example
from test_inbound_write import ROOT, bind, digest, expand, uid
from vera_timeline_agent.inbound_write import reconcile_script
from vera_timeline_agent.review_narration import UNVERIFIED_AUDIO, older_read
from vera_timeline_agent.review_target_rules import (
    RESOLVE_FIRST,
    inbound_review,
    outbound_cards,
)

Json = dict[str, Any]
ACCEPT, KEEP, DEFER = "Accept Resolve", "Keep current script", "Defer"
BEFORE = "From the western pier, the wake disappears beneath the surface."
AFTER = "From the western pier, the wake disappears."


def c02() -> tuple[Json, tuple[Json, Json], bytes]:
    """C02 on the full-size script, with r8's words timed as they were recorded."""
    case, history = example("C02")
    starts = [t["startTime"] for t in case["baselineWordTiming"]["r8"]["tokens"]]
    sources = expand(case, history)
    tokens = case["baselineWordTiming"][uid("r8")]["tokens"]
    for token, start in zip(tokens, starts, strict=True):
        at = Fraction(start["numerator"], start["denominator"])
        token["startTime"] = {"numerator": at.numerator, "denominator": at.denominator}
        del token["audibleEnd"]
        token["endBasis"] = "unknown"
    return case, sources, json.dumps(case["currentDocument"]).encode()


def narration(case: Json, row: str = "r8") -> Json:
    items = next(
        r["items"] for r in case["observation"]["rows"] if r["rowId"] in (row, uid(row))
    )
    found: Json = next(i for i in items if i.get("eventId", "").endswith(f"vo-{row}"))
    return found


def block(script: bytes, row: str = "r8") -> Json:
    found: Json = next(
        b for b in json.loads(script)["activeDraft"]["blocks"] if b["id"] == uid(row)
    )
    return found


def test_accepting_c02_takes_the_cut_words_out_of_the_script() -> None:
    case, sources, original = c02()
    (card,) = inbound_review(case)["cards"]
    assert [w["text"] for w in card["cutWords"]] == ["beneath the surface."]
    script = reconcile_script(original, case, {uid("r8"): ACCEPT})
    row = block(script)
    assert block(original)["text"] == BEFORE and row["text"] == AFTER
    assert [t["value"] for t in row["tokens"]] == AFTER.split()
    # The words that stay keep their identity, so whatever hangs on them does too.
    kept = [t["id"] for t in block(original)["tokens"]]
    assert [t["id"] for t in row["tokens"]] == kept[:7]
    # The new endpoint is recorded, and no trim of the old recording is left.
    footage = next(
        c for c in row["resolveCut"]["clips"] if c["name"] == "buoy-current_0820"
    )
    assert footage["durationFrames"] == 67
    assert not {k for k in row["resolveCut"] if k.startswith("narration")}
    # Nothing outside the row changed.
    before, after = json.loads(original), json.loads(script)
    for doc in (before, after):
        doc.pop("liveContentHash")
        doc.pop("rowEditRevision", None)
        doc["activeDraft"]["blocks"] = [
            b for b in doc["activeDraft"]["blocks"] if b["id"] != uid("r8")
        ]
    assert before == after

    # A new recording of the shorter sentence plays in full in the next build.
    (timing,) = (
        deepcopy(t)
        for t in sources[1]["narrationTimingMaps"]
        if t["blockId"] == uid("r8")
    )
    timing.update(
        textHash=digest(row["text"]),
        blockRevision=row["version"],
        tokens=[
            {
                **t,
                "quotedText": word["value"],
                "startOffset": word["startOffset"],
                "endOffset": word["endOffset"],
            }
            for t, word in zip(timing["tokens"], row["tokens"], strict=False)
        ],
    )
    timing["audio"]["durationSamples"] = 267 * 2000
    sources[0]["narrationTimingMaps"].append(timing)
    manifest = compile_inputs(bind(script, sources))
    (spoken,) = (
        e
        for e in manifest["events"]
        if e["kind"] == "narration" and e["provenance"]["blockId"] == uid("r8")
    )
    span = spoken["recordRange"]
    assert span["endFrame"] - span["startFrame"] == 267


@pytest.mark.parametrize("choice", [KEEP, DEFER])
def test_c02_keeps_every_word_unless_accepted(choice: str) -> None:
    case, _, original = c02()
    assert reconcile_script(original, case, {uid("r8"): choice}) == original


def test_a_head_cut_and_a_pause_trim() -> None:
    case, _, original = c02()
    clip = narration(case)
    # "From the western pier," ends where "the" starts, at frame 152.
    clip["changes"] = {
        "sourceStartFrame": {"before": 0, "after": 152},
        "durationFrames": {"before": 300, "after": 148},
    }
    script = reconcile_script(original, case, {uid("r8"): ACCEPT})
    assert block(script)["text"] == "the wake disappears beneath the surface."
    # Only silence after the last word went, so every word stays.
    tokens = case["baselineWordTiming"][uid("r8")]["tokens"]
    tokens[-1]["audibleEnd"] = {"numerator": 295, "denominator": 24}
    clip["changes"] = {
        "sourceEndFrame": {"before": 300, "after": 296},
        "durationFrames": {"before": 300, "after": 296},
    }
    (card,) = inbound_review(case)["cards"]
    assert not card["blocked"] and "cutWords" not in card
    row = block(reconcile_script(original, case, {uid("r8"): ACCEPT}))
    assert row["text"] == BEFORE and row["resolveCut"]["narrationFrames"] == 296


def unreadable(case: Json) -> None:
    narration(case)["cannotRead"] = ["sourceStartFrame"]


def half_a_word(case: Json) -> None:
    for change in narration(case)["changes"].values():
        change["after"] += 5


def replaced(case: Json) -> None:
    narration(case).update(
        changes={"mediaId": {"before": "a", "after": "b"}}, status=["cannot tell"]
    )


def sped_up(case: Json) -> None:
    narration(case)["changes"].pop("sourceEndFrame")


def deleted(case: Json) -> None:
    clip = narration(case)
    clip["status"] = ["removed"]
    clip.pop("changes")


def untimed(case: Json) -> None:
    case["baselineWordTiming"] = {}


def one_word_untimed(case: Json) -> None:
    case["baselineWordTiming"]["r8"]["tokens"][2].pop("startTime")


def new_speech(case: Json) -> None:
    case["observation"]["rows"].append(
        {
            "rowId": None,
            "items": [
                {
                    "resolveItemId": "said-later",
                    "status": ["added"],
                    "trackKind": "audio",
                    "trackIndex": 1,
                    "startFrame": 2110,
                    "durationFrames": 40,
                    "mediaId": "somebody-speaking",
                    "name": "take-9",
                    "sourceStartFrame": 0,
                    "sourceEndFrame": 40,
                }
            ],
        }
    )


@pytest.mark.parametrize(
    "problem",
    [
        unreadable,
        half_a_word,
        replaced,
        sped_up,
        deleted,
        untimed,
        one_word_untimed,
        new_speech,
    ],
)
def test_unverified_program_audio_is_blocked_not_guessed(problem: Any) -> None:
    case, history = example("C02")
    problem(case)
    review = inbound_review(case, history)
    (card,) = review["cards"]
    assert card["rows"] == ["r8"] and card["blocked"]
    assert card["blockedReason"] == UNVERIFIED_AUDIO
    assert card["choices"] == [] and "cutWords" not in card
    with pytest.raises(ValueError, match="No decidable card"):
        inbound_review(case, history, {"r8": ACCEPT})
    script = json.dumps(case["currentDocument"]).encode()
    assert reconcile_script(script, case, {}, history) == script


def test_an_unreadable_recording_is_blocked_even_with_no_visible_change() -> None:
    case, history = example("C01")
    history = {}
    clip = narration(case, "r2")
    clip.update(status=["cannot tell"], cannotRead=["mediaId"])
    (card,) = inbound_review(case, history)["cards"]
    assert card["rows"] == ["r2"] and card["blockedReason"] == UNVERIFIED_AUDIO


def test_a_shorter_picture_alone_never_cuts_words() -> None:
    case, history = example("C02")
    clip = narration(case)
    clip.update(status=["unchanged"], changes={})
    (card,) = inbound_review(case, history)["cards"]
    assert card["rows"] == ["r8"] and not card["blocked"]
    assert "cutWords" not in card


def test_a_new_clips_own_sound_is_not_mistaken_for_speech() -> None:
    case, history = example("C04")
    gap = case["observation"]["rows"][-1]["items"]
    gap.append(dict(gap[0], resolveItemId="its-sound", trackKind="audio"))
    (card,) = inbound_review(case, history)["cards"]
    assert card["rows"] == ["r4b"] and not card["blocked"]


def test_both_sides_changing_the_words_can_not_be_combined() -> None:
    case, _, _ = c02()
    row = next(
        b
        for b in case["currentDocument"]["activeDraft"]["blocks"]
        if b["id"] == uid("r8")
    )
    row["text"] = row["text"].replace("western", "eastern")
    row["tokens"][2]["value"] = "eastern"
    (card,) = inbound_review(case)["cards"]
    assert card["state"] == "both_conflict" and card["choices"] == [ACCEPT, KEEP, DEFER]
    original = json.dumps(case["currentDocument"]).encode()
    script = reconcile_script(original, case, {uid("r8"): ACCEPT})
    assert block(script)["text"] == AFTER
    (out,) = outbound_cards(case, {})[0]
    assert out["blockedReason"] == RESOLVE_FIRST


def test_words_retyped_since_the_build_refuse_instead_of_guessing() -> None:
    case, _, _ = c02()
    row = next(
        b
        for b in case["currentDocument"]["activeDraft"]["blocks"]
        if b["id"] == uid("r8")
    )
    row["tokens"][-1]["id"] = uid("retyped")
    original = json.dumps(case["currentDocument"]).encode()
    with pytest.raises(ValueError, match="words have changed since the build"):
        reconcile_script(original, case, {uid("r8"): ACCEPT})


def test_words_cut_in_a_row_that_is_merged_away_leave_the_joined_row() -> None:
    case, history = example("C12")
    expand(case, history)
    timing = case["baselineWordTiming"][uid("r9")]["tokens"]
    for number, token in enumerate(timing):
        token["startTime"] = {"numerator": number, "denominator": 1}
        token.pop("audibleEnd")
    end = (len(timing) - 1) * 24
    clip = narration(case, "r9")
    clip.update(
        status=["trimmed"],
        changes={
            "durationFrames": {"before": 300, "after": end},
            "sourceEndFrame": {"before": 300, "after": end},
        },
    )
    (card,) = inbound_review(case, history)["cards"]
    assert "merge" in card["kinds"] and not card["blocked"]
    original = json.dumps(case["currentDocument"]).encode()
    script = reconcile_script(original, case, {uid("r8"): ACCEPT}, history)
    first, second = block(original)["text"], block(original, "r9")["text"]
    left = second.rsplit(" ", 1)[0]
    assert block(script)["text"] == f"{first} {left}."


def edits(text: str, cut: str, direction: str = "") -> str:
    """The text the page edit is asked for, without a whole script around it."""
    words, tokens, at = text.split(), [], 0
    for number, word in enumerate(words):
        start = text.index(word, at)
        at = start + len(word)
        token: Json = {
            "id": str(number),
            "value": word,
            "startOffset": start,
            "endOffset": at,
        }
        if word == direction:
            token["spoken"] = False
        tokens.append(token)
    first = text.split().index(cut.split()[0])
    ids = [
        t["id"]
        for t in tokens[first : first + len(cut.split())]
        if t["value"] != direction
    ]
    done = subprocess.run(
        [
            "node",
            "--input-type=module",
            "--eval",
            """
import { readFileSync } from 'node:fs';
import { wordCutEdits } from './packages/contracts/src/review-word-cuts-cli.ts';
let [row, ids] = JSON.parse(readFileSync(0, 'utf8'));
let text = row.text;
for (const e of wordCutEdits(row, ids))
  text = text.slice(0, e.startOffset) + e.insertedText + text.slice(e.endOffset);
process.stdout.write(text);
""",
        ],
        input=json.dumps([{"text": text, "tokens": tokens}, ids]),
        capture_output=True,
        text=True,
        check=True,
        cwd=ROOT,
    )
    return done.stdout


@pytest.mark.parametrize(
    ("text", "cut", "expected"),
    [
        ("It rose, then fell.", "then fell.", "It rose."),
        ("It rose. Then it fell.", "Then it fell.", "It rose."),
        ("It rose very fast today.", "very fast", "It rose today."),
        ("Is it here now?", "now?", "Is it here?"),
        ("Well, it rose.", "Well,", "it rose."),
    ],
)
def test_the_sentence_left_behind_reads_as_a_sentence(
    text: str, cut: str, expected: str
) -> None:
    assert edits(text, cut) == expected


@pytest.mark.parametrize("track", [1, 3])
def test_words_still_playing_in_a_moved_piece_are_not_cut(track: int) -> None:
    """The editor cut the tail off and put it somewhere else on the timeline."""
    case, history = example("C02")
    saved = next(r for r in case["baselineMap"]["rows"] if r["rowId"] == "r8")
    voice = next(i for i in saved["items"] if i["eventId"] == "r8-a1-vo-r8")
    new_speech(case)
    case["observation"]["rows"][-1]["items"][0].update(
        mediaId=voice["mediaId"],
        trackIndex=track,
        startFrame=2400,
        durationFrames=33,
        sourceStartFrame=267,
        sourceEndFrame=300,
    )
    cards = inbound_review(case, history)["cards"]
    card = next(c for c in cards if "r8" in c["rows"])
    assert card["blockedReason"] == UNVERIFIED_AUDIO and "cutWords" not in card


def test_speech_in_a_gap_is_blocked_without_losing_the_review() -> None:
    case, history = example("C04")
    case["observation"]["rows"][-1]["items"][0]["trackKind"] = "audio"
    (card,) = inbound_review(case, history)["cards"]
    assert card["rows"] == ["r4b"] and card["blockedReason"] == UNVERIFIED_AUDIO


@pytest.mark.parametrize("enabled", [False, None])
@pytest.mark.parametrize("trimmed", [True, False])
def test_narration_turned_off_is_never_taken_as_heard(
    enabled: bool | None, trimmed: bool
) -> None:
    case, history = example("C02")
    clip = narration(case)
    clip["enabled"] = enabled
    if not trimmed:
        clip.update(status=["unchanged"], changes={})
    (card,) = inbound_review(case, history)["cards"]
    assert card["rows"] == ["r8"] and card["blockedReason"] == UNVERIFIED_AUDIO
    assert "cutWords" not in card
    with pytest.raises(ValueError, match="No decidable card"):
        inbound_review(case, history, {"r8": ACCEPT})


def test_narration_read_as_turned_on_still_gives_the_cut_words() -> None:
    case, history = example("C02")
    narration(case)["enabled"] = True
    (card,) = inbound_review(case, history)["cards"]
    assert card["cutWords"] and not card["blocked"]


def test_an_older_read_loads_but_never_proves_trimmed_narration_plays() -> None:
    case, history = example("C02")
    before = deepcopy(case["observation"])
    case["observation"] = older_read(case["observation"])
    (card,) = inbound_review(case, history)["cards"]
    assert card["rows"] == ["r8"] and card["blockedReason"] == UNVERIFIED_AUDIO
    # Rows that only slid stay as they were, and so does the saved read.
    case["observation"], again = before, older_read(before)
    assert again["rows"][-1] == before["rows"][-1]
    assert "enabled" not in narration(case)
