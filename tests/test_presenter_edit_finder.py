"""What the take finder suggests, for VERA's own suggestion to match (#2084).

`packages/contracts/test/presenter-edit-finder.test.ts` reads the same file and
checks that VERA's suggestion for one recording is the finder's, or says why not.
Rewrite the file with `PYTHONPATH=. uv run python tests/test_presenter_edit_finder.py`.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import vera_timeline_agent.presenter_readings as pr
import vera_timeline_agent.presenter_takes as pt

from experiments.issue45.take_rules import refine
from experiments.issue53.takes import discover, tokens

Json = dict[str, Any]
Spoken = list[tuple[str, float, float]]
SHARED = Path(__file__).parent / "data/presenter_edit/finder.v1.json"
FPS = [30, 1]
DURATION = 120.0
WORD_S = 0.3
A = "The harbor gate opened at dawn."
B = "Nobody could explain the old bronze bell."
C = "Every ferry left the island empty that morning."
D = "It rang."


def _id(n: int) -> str:
    return f"00000000-0000-4000-8000-{n:012}"


def _said(text: str, start: float) -> Spoken:
    return [
        (word, round(start + WORD_S * n, 3), round(start + WORD_S * n + 0.25, 3))
        for n, word in enumerate(text.split())
    ]


def _paused(sentences: list[str], start: float, pause: float = 1.0) -> Spoken:
    """Sentences with a breath between them, so each can be cut on its own."""
    spoken: Spoken = []
    for text in sentences:
        spoken += _said(text, start)
        start = spoken[-1][2] + pause
    return spoken


def run_finder(
    sentences: list[str],
    spoken: Spoken,
    *,
    camera: str = "on",
    noisy: list[list[float]] | None = None,
) -> Json:
    """Both of the finder's answers about one row: its readings and its suggestion."""
    words: list[Json] = []
    spans = []
    for text in sentences:
        start = len(words)
        words += [
            {"id": _id(start + n + 1), "text": word, "camera": camera}
            for n, word in enumerate(text.split())
        ]
        spans.append({"from": start, "to": len(words)})
    script = pr.parse_vera_script(
        {
            "schemaVersion": "presenter-script/v1",
            "projectId": _id(1),
            "script": {"documentId": _id(2), "revision": 0, "digest": "sha256:x"},
            "rows": [{"rowId": _id(9001), "words": words, "sentences": spans}],
        }
    )
    timed: list[Json] = [
        {
            "text": word.strip(".,").casefold(),
            "start": start,
            "end": end,
            "precision": "acoustic",
        }
        for word, start, end in spoken
    ]
    recognition = {
        "tokens": [{"index": i, "display": w} for i, (w, _, _) in enumerate(spoken)]
    }
    alignment = {
        "artifactId": "test",
        "words": [{"tokenIndex": i} for i in range(len(spoken))],
    }
    quiet: list[list[float]] = []
    open_from = 0.0
    for noise_from, noise_to in noisy or []:
        quiet.append([open_from, noise_from])
        open_from = noise_to
    quiet.append([open_from, DURATION])
    takes, _ = pr.build_readings(
        script, timed, recognition, alignment, quiet, DURATION, FPS, "sha256:x"
    )
    passages = [passage for passage, _ in pr.vera_passages(script).values()]
    report = refine(discover(pt.take_packet(timed, alignment, passages, DURATION, FPS)))
    body = pt.build_takes(
        report, timed, recognition, alignment, passages, quiet, DURATION, FPS
    )
    (row,) = body["rows"]
    starts = [0]
    for text in sentences:
        starts.append(starts[-1] + len(tokens(text)))

    def order(read: Json) -> int:
        frame = (read["speechStartS"] + read["speechEndS"]) / 2 * FPS[0] / FPS[1]
        (found,) = [
            t["order"]
            for t in takes
            if t["span"]["startFrame"] <= frame <= t["span"]["endFrame"]
        ]
        return int(found)

    def numbers(read: Json) -> list[int]:
        a, b = read["scriptWords"]
        return [n + 1 for n, at in enumerate(starts[:-1]) if a <= at < b]

    return {
        "sentences": sentences,
        "camera": camera,
        "takes": [{k: t[k] for k in ("order", "span", "readings")} for t in takes],
        "finder": {
            "wholeRow": order(row["suggested"]) if row["suggested"] else None,
            "pieces": [
                {"sentences": numbers(piece), "order": order(piece)}
                for piece in row["suggestedCoverage"]
            ],
        },
    }


def _cases() -> Json:
    row = [A, B, C]
    whole = " ".join(row)
    return {
        "the latest of two whole reads": run_finder(
            row, [*_said(whole, 2), *_said(whole, 20)]
        ),
        "a later whole read with no clean cut gives way": run_finder(
            row, [*_paused(row, 2), *_paused(row, 30)], noisy=[[28, 31]]
        ),
        "a later whole read without a breath in it, and no clean cut": run_finder(
            row, [*_said(whole, 2), *_said(whole, 20)], noisy=[[18, 30]]
        ),
        "a later whole read with a changed last word gives way": run_finder(
            row,
            [*_said(whole, 2), *_said(whole.replace("morning", "evening"), 20)],
        ),
        "the only whole read is used though a word is changed": run_finder(
            row, _said(whole.replace("bronze", "copper"), 2)
        ),
        "an abandoned start is not a read": run_finder(
            row, [*_said(whole, 2), *_said("The harbor gate opened", 20)]
        ),
        "a pickup of one sentence does not break up a whole read": run_finder(
            row, [*_said(whole, 2), *_said(B, 20)]
        ),
        "on camera, stay with the take in hand": run_finder(
            row, [*_said(f"{A} {B}", 2), *_said(B, 20), *_said(C, 40)]
        ),
        "off camera, the latest read of each sentence": run_finder(
            row, [*_said(f"{A} {B}", 2), *_said(B, 20), *_said(C, 40)], camera="off"
        ),
        "a sentence nobody read": run_finder(row, [*_said(A, 2), *_said(C, 20)]),
        "a pickup with no clean cut gives way": run_finder(
            row, [*_said(f"{A} {B}", 2), *_said(C, 20), *_said(C, 40)], noisy=[[38, 45]]
        ),
        "a later whole read that broke off inside a sentence": run_finder(
            row, [*_paused(row, 2), *_paused([A, "Nobody could explain the", C], 30)]
        ),
        "a whole read that skipped a short sentence": run_finder(
            [A, B, D, C], _said(" ".join([A, B, C]), 2)
        ),
    }


def _text() -> str:
    about = (
        "One recording of one row: the take finder's readings, and the take it "
        "suggests (#2084). Written by tests/test_presenter_edit_finder.py from "
        "invented speech."
    )
    lines = [
        f"{json.dumps(name)}: {json.dumps(case)}" for name, case in _cases().items()
    ]
    cases = ",\n".join(lines)
    return f'{{"about": {json.dumps(about)}, "cases": {{\n{cases}\n}}}}\n'


def test_the_shared_file_is_what_the_finder_says_now() -> None:
    assert json.loads(SHARED.read_text()) == json.loads(_text())


if __name__ == "__main__":
    SHARED.parent.mkdir(exist_ok=True)
    SHARED.write_text(_text())
