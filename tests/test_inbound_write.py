"""Turn the abbreviated harbour scripts into frozen v2 compiler inputs.

Only the baseline map supplies the synthetic source bindings. The editor
observation is used separately as the expected result, never for preparation.
"""

import hashlib
import json
import re
import subprocess
from copy import deepcopy
from pathlib import Path
from typing import Any
from uuid import NAMESPACE_URL, uuid5

import pytest
from test_inbound_decisions import example
from vera_timeline_agent.inbound_write import reconcile_script
from vera_timeline_agent.observe_timeline_cli import _item_change
from vera_timeline_agent.review_target_rules import inbound_review
from vera_timeline_agent.row_timeline_map import make_row_timeline_map

Json = dict[str, Any]
ROOT = Path(__file__).parent.parent
GOLDEN = ROOT / "tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json"


def uid(key: str) -> str:
    return str(uuid5(NAMESPACE_URL, key))


def digest(text: str) -> str:
    return "sha256:" + hashlib.sha256(text.encode()).hexdigest()


def prepare(case: Json, side: str) -> Json:
    frozen: Json = json.loads(GOLDEN.read_text())
    doc, deps = frozen["document"], frozen["dependencies"]
    deps["occurrenceResolutions"] = []
    deps["preparedMedia"] = []
    deps["tracks"].append(dict(id="music", name="Music", kind="audio", index=5))
    template = deps["narrationTimingMaps"].pop()
    blocks = deepcopy(case[side]["activeDraft"]["blocks"])
    sources = {r["rowId"]: r for r in case["baselineMap"]["rows"]}
    texts = []
    for i, b in enumerate(blocks):
        key = b["id"]
        b.update(id=uid(key), orderKey=f"a{i:03}", version=1)
        if b["type"] != "narration":
            continue
        if "resolveCut" not in b:
            row = sources[key]
            b["resolveCut"] = {
                "clips": [
                    dict(
                        offset=item["startFrame"] - row["startFrame"],
                        **{
                            k: item[k]
                            for k in (
                                "name",
                                "mediaId",
                                "trackIndex",
                                "trackKind",
                                "durationFrames",
                                "sourceStartFrame",
                                "sourceEndFrame",
                            )
                        },
                    )
                    for item in row["items"]
                    if item["trackKind"] != "audio" or item["trackIndex"] != 1
                ]
            }
        seq = deepcopy(doc["activeDraft"]["blocks"][0]["primaryVisualSequence"])
        seq["id"] = uid(key + "seq")
        seq["slots"][0]["id"] = uid(key + "slot")
        seq["slots"][0]["payload"]["payloadId"] = uid(key + "payload")
        b["primaryVisualSequence"] = seq
        texts.append(b["text"])
        b.update(notes=[], timingPolicy="narration_spine", overlayEvents=[], tokens=[])
        timing = deepcopy(template)
        audio_id = uid(key + b["text"])
        timing.update(
            tokens=[],
            blockId=b["id"],
            textHash=digest(b["text"]),
            narrationAssetId=audio_id,
        )
        timing["audio"].update(durationSamples=600000, narrationAssetId=audio_id)
        for j, m in enumerate(re.finditer(r"\S+", b["text"])):
            tid = uid(f"{key}-{j}")
            b["tokens"].append(
                dict(id=tid, value=m.group(), startOffset=m.start(), endOffset=m.end())
            )
            timing["tokens"].append(
                dict(
                    tokenId=tid,
                    quotedText=m.group(),
                    startOffset=m.start(),
                    endOffset=m.end(),
                    startTime=dict(numerator=2 * j + 1, denominator=32),
                    audibleEnd=dict(numerator=2 * j + 3, denominator=32),
                    endBasis="evidenced_audible_end",
                )
            )
        deps["narrationTimingMaps"].append(timing)
    doc["activeDraft"]["blocks"] = blocks
    deps["document"]["textHash"] = digest("\n".join(texts))
    return frozen


def expand(case: Json, history: Json) -> tuple[Json, Json]:
    """Expand the two scripts BEFORE answering. Keep the original observations."""
    frozen = prepare(case, "currentDocument")
    base = prepare(case, "baselineDocument")
    case["currentDocument"] = frozen["document"]
    case["baselineDocument"] = base["document"]
    for side in ("currentManifest", "baselineManifest"):
        for event in case[side]["events"]:
            prov = event["provenance"]
            if prov.get("blockId"):
                prov["blockId"] = uid(prov["blockId"])
    for side in ("baselineMap", "observation"):
        for row in case[side]["rows"]:
            if row.get("rowId"):
                row["rowId"] = uid(row["rowId"])
    if "deferred" in history:
        history["deferred"] = list(map(uid, history["deferred"]))
    return frozen["dependencies"], base["dependencies"]


def bind(script: bytes, sources: tuple[Json, Json]) -> Json:
    # Rebind the audio for the chosen text, without modifying the output script.
    doc = json.loads(script)
    deps = deepcopy(sources[0])
    rows = [b for b in doc["activeDraft"]["blocks"] if b["type"] == "narration"]
    maps = {
        (m["blockId"], m["textHash"]): m
        for src in sources
        for m in src["narrationTimingMaps"]
    }
    deps["narrationTimingMaps"] = [maps[b["id"], digest(b["text"])] for b in rows]
    deps["document"].update(
        contentHash=doc["liveContentHash"],
        textHash=digest("\n".join(b["text"] for b in rows)),
    )
    return {"document": doc, "dependencies": deps}


def compare(case: Json, history: Json, manifest: Json, document: Json) -> None:
    base = {
        i["resolveItemId"]: i for r in case["baselineMap"]["rows"] for i in r["items"]
    }
    expected = []
    for row in case["observation"]["rows"]:
        for delta in row["items"]:
            key = delta["resolveItemId"]
            if "removed" in delta["status"]:
                continue
            item = dict(base.get(key, delta))
            for k, v in delta.get("changes", {}).items():
                item[k] = v["after"]
            if key in history.get("framing", {}):
                item["framing"] = history["framing"][key]["after"]
            expected.append(item)
    events = []
    placed = []
    # The framing fixture supplies symbolic policies. The native v2 map
    # expects numeric Inspector values, so compare those policies separately.
    policies = {}
    tracks = {t["id"]: t for t in manifest["tracks"]}

    for e in manifest["events"]:
        if e["kind"] == "script_marker":
            continue
        start, end = (e["recordRange"][k] for k in ("startFrame", "endFrame"))
        if e["kind"] == "narration":
            clip = next(
                i
                for r in case["baselineMap"]["rows"]
                if r["rowId"] == e["provenance"]["blockId"]
                for i in r["items"]
                if i["trackKind"] == "audio" and i["trackIndex"] == 1
            )
            item = dict(clip, sourceEndFrame=end - start)
        else:
            item = dict(
                e["resolveClip"],
                sourceStartFrame=e["sourceRange"]["startFrame"],
                sourceEndFrame=e["sourceRange"]["endFrame"],
            )
        event_id = e["eventId"]
        track = tracks[e["trackId"]]
        events.append(
            dict(
                id=event_id,
                trackId=track["id"],
                v2Event=e,
                recordRange=dict(startFrame=start, durationFrames=end - start),
            )
        )
        policies[event_id] = item.pop("framing", None)
        placed.append(
            dict(
                item,
                eventId=event_id,
                resolveItemId="new-" + event_id,
                trackId=track["id"],
                trackKind=track["kind"],
                trackIndex=track["index"],
                startFrame=start,
                durationFrames=end - start,
            )
        )
    saved = make_row_timeline_map(
        manifest,
        {"tracks": list(tracks.values()), "events": events},
        placed,
        project_name="Harbor",
        resolve_project_id="project",
        timeline_name="New build",
        timeline_id="timeline",
        version=2,
    )
    actual = [item for row in saved["rows"] for item in row["items"]]

    def order(item: Json) -> tuple[Any, ...]:
        return item["trackKind"], item["trackIndex"], item["startFrame"], item["name"]

    changes = {}
    for want, got in zip(
        sorted(expected, key=order), sorted(actual, key=order), strict=True
    ):
        assert want.get("framing") == policies[got["eventId"]]
        delta = _item_change(got, dict(want, framing={}))
        assert delta["status"] == ["unchanged"], (want, got)
        changes[got["eventId"]] = delta
    rows = [
        dict(rowId=r["rowId"], items=[changes[i["eventId"]] for i in r["items"]])
        for r in saved["rows"]
    ]
    second_review = inbound_review(
        dict(
            baselineManifest=manifest,
            currentManifest=manifest,
            baselineDocument=document,
            currentDocument=document,
            baselineMap=saved,
            observation={"rows": rows},
        )
    )
    assert second_review["cards"] == []


@pytest.mark.slow
def test_round_trip() -> None:
    checks = []
    inputs = []
    for name in [
        "C01",
        "C02",
        "C03a",
        "C03b",
        "C04",
        "C05",
        "C06",
        "C06-trim",
        "C07",
        "C08",
        "C09",
        "C10",
        "C12",
        "C14",
        "C15a",
        "C15b",
        "C15c",
        "C16",
        "I02",
        "I03",
        "CR-I",
        "C11",
        "C13",
        "C17a",
        "C17b",
        "C18",
        "I08",
    ]:
        case, history = example(name.split("-trim")[0])
        if name == "C06-trim":
            clip = next(r for r in case["observation"]["rows"] if r["rowId"] == "r12")[
                "items"
            ][1]
            clip["status"].append("trimmed")
            for field in ("durationFrames", "sourceEndFrame"):
                clip["changes"][field] = {"before": 300, "after": 290}
        sources = expand(case, history)
        original = json.dumps(case["currentDocument"], indent=3).encode() + b"\n"
        cards = inbound_review(case, history)["cards"]
        reviewed = case
        for choice in max((c["choices"] for c in cards), key=len):
            case = reviewed
            answers = {
                c["rows"][0]: choice if choice in c["choices"] else "Accept Resolve"
                for c in cards
                if not c["blocked"]
            }
            script = reconcile_script(original, case, answers, history)
            if choice in ("Keep current script", "Defer"):
                assert script == original
                continue
            if name == "C13":
                assert script == reconcile_script(
                    original, case, dict(reversed(answers.items())), history
                )
                for first, second in (("r6", "r7"), ("r7", "r6")):
                    partial = reconcile_script(
                        original,
                        case,
                        {uid(first): choice, uid(second): "Defer"},
                        history,
                    )
                    remaining = dict(case, currentDocument=json.loads(partial))
                    assert (
                        reconcile_script(
                            partial,
                            remaining,
                            {uid(first): "Keep current script", uid(second): choice},
                            history,
                        )
                        == script
                    )
            if name.startswith("C17"):
                side = (
                    "currentDocument"
                    if choice == "Combine both changes"
                    else "baselineDocument"
                )

                def words(doc: Json) -> str:
                    return str(
                        next(
                            b["text"]
                            for b in doc["activeDraft"]["blocks"]
                            if b["id"] == uid("r15")
                        )
                    )

                assert words(json.loads(script)) == words(case[side])
            if name in ("I02", "I03"):
                cut = next(
                    b["resolveCut"]
                    for b in json.loads(script)["activeDraft"]["blocks"]
                    if b["id"] == uid("r8" if name == "I02" else "r17")
                )
                if name == "I02":
                    assert len([i for i in cut["clips"] if i.get("dormant")]) == 4
                else:
                    assert cut["fulfilsRequest"] and not any(
                        i.get("dormant") for i in cut["clips"]
                    )
            if name == "CR-I":
                case = deepcopy(case)
                for row in case["observation"]["rows"]:
                    row["items"] = [
                        i for i in row["items"] if "added" not in i["status"]
                    ]
                    if row["rowId"] in (uid("r9"), uid("r10")):
                        for i in row["items"]:
                            i.pop("changes", None)
            inputs.append(bind(script, sources))
            checks.append((name, case, history, choice, inputs[-1]["document"]))
    result = subprocess.run(
        [
            "node_modules/.bin/tsx",
            "--eval",
            """
import { compileTimelineV2 } from './packages/contracts/src/compiler-core-v2.ts';
import {readFileSync} from 'node:fs';
for(const {document,dependencies} of JSON.parse(readFileSync(0,'utf8'))){
 const r=compileTimelineV2(document,dependencies);
 console.log(JSON.stringify(r.ok?{...r.manifest,diagnostics:r.report.diagnostics}:r.diagnostics));
}
""",
        ],
        input=json.dumps(inputs),
        capture_output=True,
        text=True,
        check=True,
        cwd=ROOT,
    )
    for (name, case, history, choice, document), line in zip(
        checks, result.stdout.splitlines(), strict=True
    ):
        manifest = json.loads(line)
        assert isinstance(manifest, dict), (name, str(manifest)[:600])
        assert not manifest["diagnostics"]
        side = (
            "currentDocument"
            if choice == "Combine both changes"
            else "baselineDocument"
        )
        if name.startswith("C17") or name == "CR-I":
            text = next(
                b["text"]
                for b in case[side]["activeDraft"]["blocks"]
                if b["id"] == uid("r15")
            )
            audio = next(
                e
                for e in manifest["events"]
                if e["provenance"]["blockId"] == uid("r15") and e["kind"] == "narration"
            )
            assert audio["provenance"]["sourceId"] == uid("r15" + text)
        compare(case, history, manifest, document)


def _raw(name: str) -> tuple[Json, Json, bytes]:
    case, history = example(name)
    return case, history, json.dumps(case["currentDocument"]).encode()


def _row(case: Json, row: str | None) -> Json:
    return next(r for r in case["observation"]["rows"] if r["rowId"] == row)


def _block(script: bytes, key: str) -> Json:
    return next(
        b for b in json.loads(script)["activeDraft"]["blocks"] if b["id"] == key
    )


def test_blocked_only_review_reconciles_unchanged() -> None:
    case, history, original = _raw("I01")
    assert inbound_review(case, history)["canReconcile"]
    assert reconcile_script(original, case, {}, history) == original


def test_narration_head_trim_keeps_source_in_point() -> None:
    case, history, original = _raw("C02")
    item = next(i for i in _row(case, "r8")["items"] if i["eventId"] == "r8-a1-vo-r8")
    item["changes"] = {
        "sourceStartFrame": {"before": 0, "after": 12},
        "durationFrames": {"before": 300, "after": 288},
    }
    cut = _block(
        reconcile_script(original, case, {"r8": "Accept Resolve"}, history), "r8"
    )["resolveCut"]
    assert cut["narrationSourceStartFrame"] == 12
    assert cut["narrationFrames"] == 288


def test_new_row_keeps_linked_audio() -> None:
    case, history, original = _raw("C04")
    gap = next(
        r
        for r in case["observation"]["rows"]
        if any("added" in i["status"] for i in r["items"])
    )
    picture = next(i for i in gap["items"] if "added" in i["status"])
    sound = dict(
        picture,
        resolveItemId=picture["resolveItemId"] + "-audio",
        trackKind="audio",
        trackIndex=2,
    )
    gap["items"].append(sound)
    cards = inbound_review(case, history)["cards"]
    assert len(cards) == 1
    script = reconcile_script(
        original, case, {cards[0]["rows"][0]: "Accept Resolve"}, history
    )
    added = [
        b
        for b in json.loads(script)["activeDraft"]["blocks"]
        if b["id"]
        not in {x["id"] for x in case["currentDocument"]["activeDraft"]["blocks"]}
    ]
    assert len(added) == 1
    clips = added[0]["resolveCut"]["clips"]
    assert sorted(c["trackKind"] for c in clips) == ["audio", "video"]


def test_move_with_new_picture() -> None:
    case, history, original = _raw("C07")
    extra = next(
        i
        for r in example("C04")[0]["observation"]["rows"]
        for i in r["items"]
        if "added" in i["status"]
    )
    # Put a new picture above r5 at its new place (r5 moved to frame 1800).
    _row(case, "r5")["items"].append(
        dict(extra, startFrame=1810, durationFrames=60, trackIndex=2)
    )
    cards = inbound_review(case, history)["cards"]
    card = next(c for c in cards if "r5" in c["rows"])
    assert "rows-moved" in card["kinds"] and len(card["kinds"]) > 1
    script = reconcile_script(
        original, case, {c["rows"][0]: "Accept Resolve" for c in cards}, history
    )
    ids = [b["id"] for b in json.loads(script)["activeDraft"]["blocks"]]
    assert ids.index("r5") == ids.index("r7") + 1
    clips = _block(script, "r5")["resolveCut"]["clips"]
    assert any(c["mediaId"] == extra["mediaId"] for c in clips)


def test_remove_row_with_its_music_bed() -> None:
    case, history, original = _raw("C01")
    case = deepcopy(case)
    saved = next(r for r in case["baselineMap"]["rows"] if r["rowId"] == "r19")
    _row(case, "r19")["items"] = [
        {
            "before": item,
            "eventId": item["eventId"],
            "resolveItemId": item["resolveItemId"],
            "status": ["removed"],
        }
        for item in saved["items"]
    ]
    cards = inbound_review(case, history)["cards"]
    card = next(c for c in cards if "r19" in c["rows"])
    assert "rows-removed" in card["kinds"]
    answers = {c["rows"][0]: "Accept Resolve" for c in cards}
    script = reconcile_script(original, case, answers, history)
    ids = [b["id"] for b in json.loads(script)["activeDraft"]["blocks"]]
    assert "r19" not in ids


def test_accept_resolve_restores_row_the_script_deleted() -> None:
    case, history, _ = _raw("C02")
    case = deepcopy(case)
    blocks = case["currentDocument"]["activeDraft"]["blocks"]
    blocks[:] = [b for b in blocks if b["id"] != "r8"]
    original = json.dumps(case["currentDocument"]).encode()
    card = inbound_review(case, history)["cards"][0]
    assert card["state"] == "both_conflict"
    script = reconcile_script(original, case, {"r8": "Accept Resolve"}, history)
    ids = [b["id"] for b in json.loads(script)["activeDraft"]["blocks"]]
    assert ids.index("r8") == ids.index("r7") + 1
    assert "resolveCut" in _block(script, "r8")
