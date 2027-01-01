"""Turn the abbreviated harbour scripts into frozen v2 compiler inputs.

Only the baseline map supplies the synthetic source bindings. The editor
observation is used separately as the expected result, never for preparation.
"""

import hashlib
import json
import re
import subprocess
from copy import deepcopy
from fractions import Fraction
from pathlib import Path
from typing import Any
from uuid import NAMESPACE_URL, uuid5

import pytest
from test_inbound_decisions import example
from vera_timeline_agent import inbound_write
from vera_timeline_agent.inbound_write import reconcile_script
from vera_timeline_agent.observe_timeline_cli import _item_change
from vera_timeline_agent.review_target_rules import inbound_review
from vera_timeline_agent.row_timeline_map import make_row_timeline_map
from vera_timeline_agent.v2_package import _compiler_hash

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
    # The harbour manifests name their recordings by label. Give each its hash,
    # and the same one to the compiler input and to a cut made for it.
    for side, inputs in (("currentManifest", frozen), ("baselineManifest", base)):
        recordings = {}
        for event in case[side]["events"]:
            if event["kind"] == "narration":
                prov = event["provenance"]
                prov["deliveredSourceHash"] = digest(prov["deliveredSourceHash"])
                recordings[prov["blockId"]] = prov["deliveredSourceHash"]
        for timing in inputs["dependencies"]["narrationTimingMaps"]:
            if timing["blockId"] in recordings:
                timing["audioHash"] = recordings[timing["blockId"]]
                timing["audio"]["audioHash"] = recordings[timing["blockId"]]
        for block in inputs["document"]["activeDraft"]["blocks"]:
            cut = block.get("resolveCut", {})
            if "narrationAudioHash" in cut:
                cut["narrationAudioHash"] = digest(cut["narrationAudioHash"])
    case["baselineWordTiming"] = {
        timing["blockId"]: timing
        for timing in base["dependencies"]["narrationTimingMaps"]
    }
    return frozen["dependencies"], base["dependencies"]


def quiet_edges(case: Json) -> None:
    """Every word is spoken in frames 30 to 60, so these trims only take silence."""
    case["baselineWordTiming"] = {
        row["rowId"]: {
            "tokens": [
                {
                    "tokenId": f"{row['rowId']}-word",
                    "quotedText": "word",
                    "startTime": {"numerator": 30, "denominator": 24},
                    "audibleEnd": {"numerator": 60, "denominator": 24},
                }
            ]
        }
        for row in case["baselineMap"]["rows"]
    }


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
    timing_by_token = {
        token["tokenId"]: (timing_map, token)
        for src in sources
        for timing_map in src["narrationTimingMaps"]
        for token in timing_map["tokens"]
    }

    def joined_timing_map(block: Json) -> Json:
        chosen: list[Json] = []
        token_sources: list[tuple[Json, Json]] = []
        for token in block["tokens"]:
            timing_map, timing_token = timing_by_token[token["id"]]
            token_sources.append((timing_map, timing_token))
            if all(item["blockId"] != timing_map["blockId"] for item in chosen):
                chosen.append(timing_map)
        if len(chosen) < 2:
            raise KeyError((block["id"], digest(block["text"])))
        shifts: dict[str, Fraction] = {}
        elapsed = Fraction(0)
        for timing_map in chosen:
            shifts[timing_map["blockId"]] = elapsed
            audio = timing_map["audio"]
            elapsed += Fraction(audio["durationSamples"], audio["sampleRate"])
        merged = deepcopy(chosen[0])
        asset_id = uid(block["id"] + block["text"])
        merged.update(
            blockId=block["id"],
            blockRevision=block["version"],
            textHash=digest(block["text"]),
            narrationAssetId=asset_id,
        )
        merged["audio"]["narrationAssetId"] = asset_id
        merged["audio"]["durationSamples"] = sum(
            timing_map["audio"]["durationSamples"] for timing_map in chosen
        )
        merged_tokens = []
        for token, (timing_map, timing_token) in zip(
            block["tokens"], token_sources, strict=True
        ):
            result = deepcopy(timing_token)
            result.update(
                quotedText=token["value"],
                startOffset=token["startOffset"],
                endOffset=token["endOffset"],
            )
            for field in ("startTime", "audibleEnd"):
                point = (
                    Fraction(result[field]["numerator"], result[field]["denominator"])
                    + shifts[timing_map["blockId"]]
                )
                result[field] = {
                    "numerator": point.numerator,
                    "denominator": point.denominator,
                }
            merged_tokens.append(result)
        merged["tokens"] = merged_tokens
        return merged

    deps["narrationTimingMaps"] = [
        maps.get((b["id"], digest(b["text"]))) or joined_timing_map(b) for b in rows
    ]
    deps["document"].update(
        contentHash=doc["liveContentHash"],
        textHash=digest("\n".join(b["text"] for b in rows)),
    )
    return {"document": doc, "dependencies": deps}


def compare(
    case: Json,
    history: Json,
    manifest: Json,
    document: Json,
    scenario: str | None = None,
) -> None:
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
            if (
                scenario == "C12"
                and item["trackKind"] == "audio"
                and item["trackIndex"] == 1
            ):
                # The merged row receives one newly generated narration asset.
                # Compare the accepted source cut independently of that speech.
                continue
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
    all_actual = [item for row in saved["rows"] for item in row["items"]]
    actual = all_actual
    narration_ids: set[str] = set()
    if scenario == "C12":
        narration_ids = {
            event["eventId"]
            for event in manifest["events"]
            if event["kind"] == "narration"
        }
        actual = [item for item in actual if item["eventId"] not in narration_ids]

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
    for item in all_actual:
        if item["eventId"] in narration_ids:
            changes[item["eventId"]] = _item_change(item, dict(item, framing={}))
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
        "I09",
        "I09-touching",
    ]:
        case, history = example(name.removesuffix("-trim").removesuffix("-touching"))
        if name == "I09-touching":
            # The second clip starts on V1 exactly where the first one ends.
            gap = next(r for r in case["observation"]["rows"] if r["rowId"] is None)
            first, second = gap["items"]
            second["startFrame"] = first["startFrame"] + first["durationFrames"]
            second["trackIndex"] = first["trackIndex"]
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
                # One decision covers both rows; half of it can't be answered.
                assert list(answers) == [uid("r6")]
                with pytest.raises(ValueError, match="No decidable card"):
                    reconcile_script(
                        original, case, {**answers, uid("r7"): "Defer"}, history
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
        if name == "C12":
            assert len(document["activeDraft"]["blocks"]) == 24
            assert not any(
                block.get("id") == uid("r9")
                for block in document["activeDraft"]["blocks"]
            )
            assert (
                sum(
                    event["kind"] == "narration"
                    and event["provenance"]["blockId"] == uid("r8")
                    for event in manifest["events"]
                )
                == 1
            )
            compiled_media = {
                event.get("resolveClip", {}).get("mediaId")
                for event in manifest["events"]
            }
            assert {
                "media-narrow-opening_0822",
                "media-gfx-sensor-response",
            } <= compiled_media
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
        compare(case, history, manifest, document, name)


def _raw(name: str) -> tuple[Json, Json, bytes]:
    case, history = example(name)
    return case, history, json.dumps(case["currentDocument"]).encode()


def _row(case: Json, row: str | None) -> Json:
    return next(r for r in case["observation"]["rows"] if r["rowId"] == row)


def _block(script: bytes, key: str) -> Json:
    return next(
        b for b in json.loads(script)["activeDraft"]["blocks"] if b["id"] == key
    )


@pytest.mark.parametrize(
    "change",
    [
        "unchanged",
        "trimmed",
        "slipped",
        "replaced",
        "removed",
        "script-combine",
        "script-accept",
    ],
)
def test_c12_merge_keeps_one_music_representation(change: str) -> None:
    case, history, _ = _raw("C12")
    span = {
        "id": "M1",
        "startRowId": "r8",
        "endRowId": "r9",
        "source": {
            "mediaReferenceId": "media-harbor-tide-bed",
            "artifactId": uid("c12-music-artifact"),
            "artifactVersion": 1,
            "contentHash": digest("c12-music"),
        },
        "settings": {"gainDb": -14},
        "role": "music",
    }
    # The same source can be used in a different authored occurrence.
    other = dict(deepcopy(span), id="M2", startRowId="r19", endRowId="r20")
    other["settings"] = {"gainDb": -10}
    for side in ("baselineDocument", "currentDocument"):
        case[side]["rowAudioSpans"] = [deepcopy(span), deepcopy(other)]
    for side in ("baselineManifest", "currentManifest"):
        bed = next(e for e in case[side]["events"] if e["eventId"] == "music-M1")
        bed["music"].update(endRowId="r9", requestedEndFrame=2700)
        bed["recordRange"]["endFrame"] = 2700
        bed["sourceRange"]["endFrame"] = 600
        second = next(e for e in case[side]["events"] if e["eventId"] == "music-M2")
        second["provenance"]["deliveredSourceHash"] = bed["provenance"][
            "deliveredSourceHash"
        ]
    saved = next(
        i
        for r in case["baselineMap"]["rows"]
        for i in r["items"]
        if i["eventId"] == "music-M1"
    )
    saved.update(durationFrames=600, sourceEndFrame=600)
    second_saved = next(
        i
        for r in case["baselineMap"]["rows"]
        for i in r["items"]
        if i["eventId"] == "music-M2"
    )
    second_saved.update(mediaId=saved["mediaId"], name=saved["name"])
    delta = next(i for i in _row(case, "r8")["items"] if i.get("eventId") == "music-M1")
    if change == "trimmed":
        delta.update(
            status=["trimmed"],
            changes={
                "durationFrames": {"before": 600, "after": 540},
                "sourceEndFrame": {"before": 600, "after": 540},
            },
        )
    elif change == "slipped":
        delta.update(
            status=["trimmed"],
            changes={
                "sourceStartFrame": {"before": 0, "after": 30},
                "sourceEndFrame": {"before": 600, "after": 630},
            },
        )
    elif change == "replaced":
        delta.update(
            status=["cannot tell"],
            changes={
                "mediaId": {
                    "before": saved["mediaId"],
                    "after": "media-replacement-bed",
                },
                "name": {"before": saved["name"], "after": "replacement-bed"},
            },
        )
    elif change == "removed":
        delta.update(status=["removed"], before=deepcopy(saved))
    elif change.startswith("script-"):
        case["currentDocument"]["rowAudioSpans"][0]["settings"]["gainDb"] = -8
        bed = next(
            e for e in case["currentManifest"]["events"] if e["eventId"] == "music-M1"
        )
        bed["music"]["gainDb"] = -8
    original = json.dumps(case["currentDocument"]).encode()
    (card,) = inbound_review(case, history)["cards"]
    assert card["rows"] == ["r8"]
    assert card["coveredRows"] == ["r8", "r9"]
    assert "merge" in card["kinds"]
    assert ("music" in card["kinds"]) == (
        change in {"trimmed", "slipped", "replaced", "removed"}
    )
    for choice in ("Keep current script", "Defer"):
        assert reconcile_script(original, case, {"r8": choice}, history) == original
    choice = "Combine both changes" if change == "script-combine" else "Accept Resolve"
    assert choice in card["choices"]
    accepted = reconcile_script(original, case, {"r8": choice}, history)
    document = json.loads(accepted)
    assert len(document["activeDraft"]["blocks"]) == 24
    native = [
        c
        for c in _block(accepted, "r8")["resolveCut"]["clips"]
        if c["mediaId"] in {saved["mediaId"], "media-replacement-bed"}
    ]
    authored = [s for s in document["rowAudioSpans"] if s["id"] == "M1"]
    assert [s for s in document["rowAudioSpans"] if s["id"] != "M1"] == [other]
    if change in {"unchanged", "script-combine"}:
        expected = deepcopy(case["currentDocument"]["rowAudioSpans"][0])
        expected["endRowId"] = "r8"
        assert authored == [expected]
        assert not native
    elif change == "removed":
        assert not authored and not native
    else:
        assert not authored
        (clip,) = native
        assert clip["mediaId"] == (
            "media-replacement-bed" if change == "replaced" else saved["mediaId"]
        )
        expected_range = {
            "trimmed": (0, 540, 0, 540),
            "slipped": (0, 600, 30, 630),
            "replaced": (0, 600, 0, 600),
            "script-accept": (0, 600, 0, 600),
        }
        assert (
            clip["offset"],
            clip["durationFrames"],
            clip["sourceStartFrame"],
            clip["sourceEndFrame"],
        ) == expected_range[change]


def test_c12_accept_merges_rows_and_preserves_live_references() -> None:
    case, history = example("C12")
    expand(case, history)
    owner_id, absorbed_id = uid("r8"), uid("r9")
    original_rows = {
        row["id"]: deepcopy(row)
        for row in case["currentDocument"]["activeDraft"]["blocks"]
        if row.get("id") in (owner_id, absorbed_id)
    }
    r8, r9 = original_rows[owner_id], original_rows[absorbed_id]
    case["currentDocument"]["rowReferences"] = [
        {
            "id": uid("c12-row-reference"),
            "rowId": absorbed_id,
            "kind": "comment",
            "anchor": {
                "kind": "word",
                "blockId": absorbed_id,
                "tokenId": r9["tokens"][0]["id"],
                "sequenceId": r9["primaryVisualSequence"]["id"],
            },
        }
    ]
    case["currentDocument"]["activeDraft"]["supportingItems"] = [
        {
            "id": uid("c12-supporting-item"),
            "placement": {
                "kind": "gap",
                "afterBlockId": uid("r10"),
                "beforeBlockId": absorbed_id,
            },
        }
    ]
    case["currentDocument"]["rowAudioSpans"] = [
        {
            "id": uid("c12-audio-span"),
            "startRowId": owner_id,
            "endRowId": absorbed_id,
            "source": {
                "mediaReferenceId": uid("c12-audio-media"),
                "artifactId": uid("c12-audio-artifact"),
                "artifactVersion": 1,
                "contentHash": "sha256:" + "1" * 64,
            },
            "settings": {},
            "role": "music",
            "timing": {
                "timelineIn": {
                    "kind": "row_edge",
                    "blockId": owner_id,
                    "edge": "start",
                },
                "timelineOut": {
                    "kind": "row_edge",
                    "blockId": absorbed_id,
                    "edge": "end",
                },
            },
        }
    ]
    original = json.dumps(case["currentDocument"]).encode()
    review = inbound_review(case, history)
    assert len(review["cards"]) == 1
    card = review["cards"][0]
    assert card["rows"] == [owner_id]
    assert card["coveredRows"] == [owner_id, absorbed_id]
    assert card["choices"] == ["Accept Resolve", "Keep current script", "Defer"]
    for choice in ("Keep current script", "Defer"):
        assert reconcile_script(original, case, {owner_id: choice}, history) == original

    accepted = reconcile_script(original, case, {owner_id: "Accept Resolve"}, history)
    document = json.loads(accepted)
    rows = document["activeDraft"]["blocks"]
    assert len(rows) == 24
    assert sum(row.get("id") == owner_id for row in rows) == 1
    assert all(row.get("id") != absorbed_id for row in rows)
    merged = next(row for row in rows if row.get("id") == owner_id)
    assert merged["text"] == r8["text"] + " " + r9["text"]
    shift = len((r8["text"] + " ").encode("utf-16-le")) // 2
    assert merged["tokens"] == r8["tokens"] + [
        dict(
            token,
            startOffset=token["startOffset"] + shift,
            endOffset=token["endOffset"] + shift,
        )
        for token in r9["tokens"]
    ]

    source_slot_ids = [
        slot["id"] for row in (r8, r9) for slot in row["primaryVisualSequence"]["slots"]
    ]
    merged_slots = merged["primaryVisualSequence"]["slots"]
    assert [slot["id"] for slot in merged_slots] == source_slot_ids
    assert merged_slots[1]["relation"] == {"kind": "sequential"}
    assert merged_slots[1]["boundaryBefore"]["anchor"]["blockId"] == owner_id
    assert (
        merged_slots[1]["boundaryBefore"]["anchor"]["tokenId"] == r9["tokens"][0]["id"]
    )

    clips = {clip["mediaId"]: clip for clip in merged["resolveCut"]["clips"]}
    assert clips["media-narrow-opening_0822"]["offset"] == 300
    assert clips["media-narrow-opening_0822"]["durationFrames"] == 300
    assert clips["media-gfx-sensor-response"]["offset"] == 150
    assert clips["media-gfx-sensor-response"]["durationFrames"] == 300
    assert clips["media-harbor-tide-bed"]["offset"] == 0
    assert clips["media-harbor-tide-bed"]["durationFrames"] == 900

    reference = document["rowReferences"][0]
    assert reference["rowId"] == owner_id
    assert reference["anchor"]["blockId"] == owner_id
    assert reference["anchor"]["tokenId"] == r9["tokens"][0]["id"]
    assert reference["anchor"]["sequenceId"] == merged["primaryVisualSequence"]["id"]
    span = document["rowAudioSpans"][0]
    assert span["startRowId"] == span["endRowId"] == owner_id
    assert span["timing"]["timelineOut"]["blockId"] == owner_id
    assert (
        document["activeDraft"]["supportingItems"][0]["placement"]["beforeBlockId"]
        == owner_id
    )


def test_c12_merge_keeps_an_addition_owned_by_the_absorbed_row() -> None:
    case, history, original = _raw("C12")
    r9 = next(row for row in case["observation"]["rows"] if row["rowId"] == "r9")
    r9["items"].append(
        {
            "resolveItemId": "res-editor-full-row-overlay",
            "status": ["added"],
            "trackKind": "video",
            "trackIndex": 4,
            "startFrame": 2400,
            "durationFrames": 300,
            "sourceStartFrame": 0,
            "sourceEndFrame": 300,
            "name": "full-row-overlay",
            "mediaId": "media-full-row-overlay",
        }
    )
    (card,) = inbound_review(case, history)["cards"]
    assert card["rows"] == ["r8"]
    assert card["coveredRows"] == ["r8", "r9"]
    assert card["kinds"] == ["inside", "merge"]

    document = json.loads(
        reconcile_script(original, case, {"r8": "Accept Resolve"}, history)
    )
    block = next(b for b in document["activeDraft"]["blocks"] if b["id"] == "r8")
    clips = {clip["mediaId"]: clip for clip in block["resolveCut"]["clips"]}
    assert clips["media-full-row-overlay"]["offset"] == 300
    assert clips["media-narrow-opening_0822"]["dormant"]
    assert "dormant" not in clips["media-buoy-current_0820"]


@pytest.mark.parametrize(
    ("from_row", "to_row"), [("r7", "r9"), ("r8", "r7"), ("r9", "r8")]
)
def test_c12_merge_is_blocked_when_a_transition_targets_the_removed_boundary(
    from_row: str, to_row: str
) -> None:
    case, history, original = _raw("C12")
    case["currentDocument"]["rowTransitions"] = [
        {
            "id": "synthetic-transition",
            "fromRowId": from_row,
            "toRowId": to_row,
            "effect": "cut",
            "settings": {},
            "state": "needs_review",
        }
    ]
    original = json.dumps(case["currentDocument"]).encode()
    (card,) = inbound_review(case, history)["cards"]
    assert card["blocked"]
    assert not card["choices"]
    assert reconcile_script(original, case, {}, history) == original


@pytest.mark.parametrize(("field", "value"), [("startRowId", "r9"), ("endRowId", "r8")])
def test_c12_merge_is_blocked_when_an_audio_span_pins_an_interior_row_edge(
    field: str, value: str
) -> None:
    case, history, _ = _raw("C12")
    case["currentDocument"]["rowAudioSpans"] = [
        {
            "id": "synthetic-audio-span",
            "startRowId": "r8",
            "endRowId": "r9",
            "source": {
                "mediaReferenceId": "synthetic-media",
                "artifactId": "synthetic-artifact",
                "artifactVersion": 1,
                "contentHash": "sha256:" + "2" * 64,
            },
            "settings": {},
            "role": "music",
        }
    ]
    case["currentDocument"]["rowAudioSpans"][0][field] = value
    original = json.dumps(case["currentDocument"]).encode()
    (card,) = inbound_review(case, history)["cards"]
    assert card["blocked"]
    assert not card["choices"]
    assert reconcile_script(original, case, {}, history) == original


def test_c12_merge_is_blocked_when_audio_review_points_to_an_interior_edge() -> None:
    case, history, _ = _raw("C12")
    case["currentDocument"]["rowAudioSpans"] = [
        {
            "id": "synthetic-audio-span",
            "startRowId": "r8",
            "endRowId": "r9",
            "source": {
                "mediaReferenceId": "synthetic-media",
                "artifactId": "synthetic-artifact",
                "artifactVersion": 1,
                "contentHash": "sha256:" + "3" * 64,
            },
            "settings": {},
            "role": "music",
            "review": {
                "previousEndRowId": "r8",
                "previousSettings": {},
                "alert": "Music shortened by this move",
            },
        }
    ]
    original = json.dumps(case["currentDocument"]).encode()
    (card,) = inbound_review(case, history)["cards"]
    assert card["blocked"]
    assert not card["choices"]
    assert reconcile_script(original, case, {}, history) == original


@pytest.mark.parametrize(
    "anchor",
    [
        {"kind": "between_blocks", "beforeBlockId": "r8", "afterBlockId": "r9"},
        {"kind": "row_edge", "blockId": "r8", "edge": "end"},
    ],
)
def test_c12_merge_is_blocked_when_a_reference_pins_an_interior_edge(
    anchor: Json,
) -> None:
    case, history, _ = _raw("C12")
    case["currentDocument"]["rowReferences"] = [
        {
            "id": "synthetic-reference",
            "rowId": "r8",
            "kind": "comment",
            "anchor": anchor,
        }
    ]
    original = json.dumps(case["currentDocument"]).encode()
    (card,) = inbound_review(case, history)["cards"]
    assert card["blocked"]
    assert not card["choices"]
    assert reconcile_script(original, case, {}, history) == original


def test_blocked_only_review_reconciles_unchanged() -> None:
    case, history, original = _raw("I01")
    assert inbound_review(case, history)["canReconcile"]
    assert reconcile_script(original, case, {}, history) == original


def test_narration_head_trim_keeps_source_in_point() -> None:
    case, history, original = _raw("C02")
    quiet_edges(case)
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


def test_repeat_accept_gap_with_deferred_card(tmp_path: Path) -> None:
    from vera_timeline_agent.review_memory import last_review, remember_review

    case, history, original = _raw("C04")
    gap = case["observation"]["rows"][-1]["items"]
    gap[0]["durationFrames"] = 137
    gap.insert(0, dict(gap[0], resolveItemId="copy", startFrame=1338))
    assert [c["rows"] for c in inbound_review(case, history)["cards"]] == [
        ["r4b"],
        ["r4c"],
    ]
    first_answers = {"r4b": "Accept Resolve", "r4c": "Defer"}
    first_review = inbound_review(case, history, first_answers)
    first = reconcile_script(original, case, first_answers, history)
    memory = tmp_path / "review.json"
    remember_review(memory, first_review, case, history)
    history = last_review(memory)
    reopened = deepcopy(case)
    reopened["currentDocument"] = json.loads(first)
    original_ids = {b["id"] for b in case["currentDocument"]["activeDraft"]["blocks"]}
    (accepted,) = [
        b
        for b in reopened["currentDocument"]["activeDraft"]["blocks"]
        if b["id"] not in original_ids
    ]
    preview = inbound_review(reopened, history)
    assert next(c for c in preview["cards"] if c["rows"] == ["r4c"])["carriedOver"]
    answers = {"r4b": "Accept Resolve", "r4c": "Accept Resolve"}
    second_review = inbound_review(reopened, history, answers)
    second = reconcile_script(first, reopened, answers, history)
    remember_review(memory, second_review, reopened, history)
    blocks = json.loads(second)["activeDraft"]["blocks"]
    assert sum(b["id"] == accepted["id"] for b in blocks) == 1
    assert len({b["id"] for b in blocks}) == len(blocks)
    # Accepting both at once is the reference for content and chronological order.
    expected = json.loads(reconcile_script(original, case, answers))["activeDraft"][
        "blocks"
    ]
    assert blocks == expected
    added = [b for b in blocks if b["id"] not in original_ids]
    assert [b["id"] for b in added] == [
        uid(f"{case['currentDocument']['id']}:{item['resolveItemId']}")
        for item in sorted(gap, key=lambda i: (i["startFrame"], i["resolveItemId"]))
    ]
    assert not last_review(memory)["deferred"]


@pytest.mark.parametrize("linked_audio", [False, True])
def test_repeat_accept_gap_is_byte_identical(linked_audio: bool) -> None:
    case, history, original = _raw("C04")
    gap = case["observation"]["rows"][-1]["items"]
    if linked_audio:
        picture = gap[0]
        gap.append(
            dict(
                picture,
                resolveItemId=picture["resolveItemId"] + "-audio",
                trackKind="audio",
                trackIndex=2,
            )
        )
    (card,) = inbound_review(case, history)["cards"]
    answers = {card["rows"][0]: "Accept Resolve"}
    first = reconcile_script(original, case, answers, history)
    reopened = deepcopy(case)
    reopened["currentDocument"] = json.loads(first)
    assert reconcile_script(first, reopened, answers, history) == first


def _accepted_gap() -> tuple[Json, Json, Json, str]:
    case, history, original = _raw("C04")
    gap = case["observation"]["rows"][-1]["items"]
    picture = gap[0]
    gap.append(
        dict(picture, resolveItemId="linked-audio", trackKind="audio", trackIndex=2)
    )
    (card,) = inbound_review(case, history)["cards"]
    key = card["rows"][0]
    old_ids = {b["id"] for b in case["currentDocument"]["activeDraft"]["blocks"]}
    first = reconcile_script(original, case, {key: "Accept Resolve"}, history)
    case["currentDocument"] = json.loads(first)
    (row,) = [
        b
        for b in case["currentDocument"]["activeDraft"]["blocks"]
        if b["id"] not in old_ids
    ]
    return case, history, row, key


@pytest.mark.parametrize(
    "edit", ["payload", "timing", "clip", "missing", "type", "extra", "duplicate"]
)
def test_gap_conflict_refuses_accept_even_if_preview_is_bypassed(
    edit: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    case, history, row, key = _accepted_gap()
    blocks = case["currentDocument"]["activeDraft"]["blocks"]
    if edit == "payload":
        row["payload"]["source"]["text"] = "Edited placeholder"
    elif edit == "timing":
        row["visualOnlyTiming"]["durationOverrideMs"] += 100
    elif edit == "clip":
        row["resolveCut"]["clips"][0]["sourceStartFrame"] += 1
    elif edit == "missing":
        row["resolveCut"]["clips"].pop()
    elif edit == "type":
        row["type"] = "narration"
    elif edit == "extra":
        row["notes"] = ["My notes"]
    else:
        blocks.append(deepcopy(row))
    original = json.dumps(case["currentDocument"], indent=3).encode()
    (card,) = inbound_review(case, history)["cards"]
    assert card["rows"] == [key]
    assert card["state"] == "both_conflict" and not card["blocked"]
    assert "already has a row" in card["cannotAccept"]
    assert card["choices"] == ["Keep current script", "Defer"]
    for answer in ("Accept Resolve", "Combine both changes"):
        with pytest.raises(ValueError, match="Invalid choice"):
            reconcile_script(original, case, {key: answer}, history)
    for answer in card["choices"]:
        assert reconcile_script(original, case, {key: answer}, history) == original
    # A stale or future caller that bypasses the preview must still hit the
    # independent guard on the actual mutable list, even for identical duplicates.
    monkeypatch.setattr(
        "vera_timeline_agent.inbound_write.inbound_review",
        lambda *_: {
            "cannotTell": [],
            "canReconcile": True,
            "cards": [dict(card, decision="Accept Resolve")],
        },
    )
    with pytest.raises(ValueError, match="already has a row"):
        reconcile_script(original, case, {key: "Accept Resolve"}, history)


def test_gap_metadata_only_replay_preserves_bytes_and_review_pin() -> None:
    case, history, row, key = _accepted_gap()
    row.update(orderKey="a-custom-order", version=7)
    original = json.dumps(case["currentDocument"], indent=3).encode()
    answers = {key: "Accept Resolve"}
    assert inbound_review(case, history, answers)["canReconcile"]
    assert reconcile_script(original, case, answers, history) == original
    with pytest.raises(ValueError, match="differs from the reviewed version"):
        reconcile_script(
            original.replace(b"a-custom-order", b"a-changed-order"),
            case,
            answers,
            history,
        )


@pytest.mark.parametrize("edited_since", [True, False])
@pytest.mark.parametrize("choice", ["Keep current script", "Defer"])
def test_gap_conflict_does_not_prevent_accepting_deferred_gap(
    tmp_path: Path, choice: str, edited_since: bool
) -> None:
    from vera_timeline_agent.review_memory import last_review, remember_review

    case, history, original = _raw("C04")
    gap = case["observation"]["rows"][-1]["items"]
    gap[0].update(durationFrames=137, sourceEndFrame=137)
    gap.append(dict(gap[0], resolveItemId="second-gap", startFrame=1338))
    answers = {"r4b": "Accept Resolve", "r4c": "Defer"}
    first = reconcile_script(original, case, answers, history)
    memory = tmp_path / "review.json"
    remember_review(memory, inbound_review(case, history, answers), case, history)
    history = last_review(memory)
    case["currentDocument"] = json.loads(first)
    key = uid(f"{case['currentDocument']['id']}:{gap[0]['resolveItemId']}")
    row = next(
        b for b in case["currentDocument"]["activeDraft"]["blocks"] if b["id"] == key
    )
    if edited_since:
        row["payload"]["source"]["text"] = "Edited since acceptance"
    before = deepcopy(row)
    edited = json.dumps(case["currentDocument"]).encode()
    answers = {"r4b": choice, "r4c": "Accept Resolve"}
    review = inbound_review(case, history, answers)
    assert review["canReconcile"]
    assert (review["cards"][0]["state"] == "both_conflict") == edited_since
    assert review["cards"][1]["carriedOver"]
    second = reconcile_script(edited, case, answers, history)
    blocks = json.loads(second)["activeDraft"]["blocks"]
    assert len({b["id"] for b in blocks}) == len(blocks)
    assert len(blocks) == len(case["currentDocument"]["activeDraft"]["blocks"]) + 1
    second_key = uid(f"{case['currentDocument']['id']}:second-gap")
    ids = [b["id"] for b in blocks]
    # The later clip follows the row accepted earlier, whatever its card says now.
    assert ids.index(second_key) == ids.index(key) + 1
    assert _block(second, key) == dict(before, orderKey=_block(second, key)["orderKey"])
    assert (
        _block(second, second_key)["resolveCut"]["clips"][0]["mediaId"]
        == gap[1]["mediaId"]
    )
    remember_review(memory, review, case, history)
    assert last_review(memory)["deferred"] == (["r4b"] if choice == "Defer" else [])


@pytest.mark.slow
def test_gap_saved_script_reopens_against_same_resolve_read(tmp_path: Path) -> None:
    from test_inbound_cut_preservation import compile_inputs
    from vera_timeline_agent.review_memory import last_review, remember_review

    case, history = example("C04")
    gap = case["observation"]["rows"][-1]["items"]
    gap[0].update(durationFrames=137, sourceEndFrame=137)
    gap.append(dict(gap[0], resolveItemId="second-gap", startFrame=1338))
    sources = expand(case, history)
    original = json.dumps(case["currentDocument"]).encode()
    first_key, second_key = [
        c["rows"][0] for c in inbound_review(case, history)["cards"]
    ]
    answers = {first_key: "Accept Resolve", second_key: "Defer"}
    first_path = tmp_path / "first.json"
    first_path.write_bytes(reconcile_script(original, case, answers, history))
    memory = tmp_path / "review.json"
    remember_review(memory, inbound_review(case, history, answers), case, history)
    first = first_path.read_bytes()
    reopened = deepcopy(case)
    reopened["currentDocument"] = json.loads(first)
    reopened["currentManifest"] = compile_inputs(bind(first, sources))
    history = last_review(memory)
    review = inbound_review(reopened, history)
    assert [c["rows"][0] for c in review["cards"]] == [first_key, second_key]
    assert review["cards"][1]["carriedOver"]
    assert reconcile_script(first, reopened, answers, history) == first
    answers[second_key] = "Accept Resolve"
    second_path = tmp_path / "second.json"
    second_path.write_bytes(reconcile_script(first, reopened, answers, history))
    second = second_path.read_bytes()
    compiled = compile_inputs(bind(second, sources))
    ids = [
        uid(f"{reopened['currentDocument']['id']}:{i['resolveItemId']}") for i in gap
    ]
    blocks = json.loads(second)["activeDraft"]["blocks"]
    assert all(sum(b["id"] == key for b in blocks) == 1 for key in ids)
    assert len(blocks) == len(case["currentDocument"]["activeDraft"]["blocks"]) + 2
    for key in ids:
        (event,) = [
            e
            for e in compiled["events"]
            if e["kind"] == "resolve_clip" and e["provenance"].get("blockId") == key
        ]
        assert event["resolveClip"]["mediaId"] == gap[0]["mediaId"]
        assert event["sourceRange"] == {"startFrame": 0, "endFrame": 137}
    remember_review(
        memory, inbound_review(reopened, history, answers), reopened, history
    )
    assert last_review(memory)["deferred"] == []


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


@pytest.mark.parametrize("join", ["exact", "edited", "partial"])
def test_joined_away_row_cannot_be_restored(join: str) -> None:
    case, history = example("C02")
    expand(case, history)
    quiet_edges(case)
    blocks = case["currentDocument"]["activeDraft"]["blocks"]
    survivor = next(b for b in blocks if b["id"] == uid("r7"))
    removed = next(b for b in blocks if b["id"] == uid("r8"))
    tokens = deepcopy(removed["tokens"])
    if join == "edited":
        tokens[0]["value"] = tokens[0]["value"].upper()
    elif join == "partial":
        tokens = tokens[:2]
    offset = len(survivor["text"]) + 1
    for token in tokens:
        token["startOffset"] = offset
        offset += len(token["value"])
        token["endOffset"] = offset
        offset += 1
    survivor["text"] += " " + " ".join(t["value"] for t in tokens)
    survivor["tokens"].extend(tokens)
    blocks.remove(removed)
    case["currentManifest"]["events"] = [
        e
        for e in case["currentManifest"]["events"]
        if e["provenance"].get("blockId") != uid("r8")
    ]
    original = json.dumps(case["currentDocument"], indent=3).encode() + b"\n"
    (card,) = inbound_review(case, history)["cards"]
    assert card["rows"] == [uid("r8")]
    assert card["state"] == "both_conflict"
    assert not card["blocked"]
    assert card["choices"] == ["Keep current script", "Defer"]
    assert card["cannotAccept"]
    for choice in card["choices"]:
        assert (
            reconcile_script(original, case, {uid("r8"): choice}, history) == original
        )
    for choice in ("Accept Resolve", "Combine both changes"):
        with pytest.raises(ValueError, match="Invalid choice"):
            reconcile_script(original, case, {uid("r8"): choice}, history)


def _join_or_delete(
    case: Json, *, join: bool, first: str = "r7", second: str = "r8"
) -> None:
    blocks = case["currentDocument"]["activeDraft"]["blocks"]
    survivor = next(b for b in blocks if b["id"] == uid(first))
    removed = next(b for b in blocks if b["id"] == uid(second))
    if join:
        offset = len(survivor["text"]) + 1
        survivor["text"] += " " + removed["text"]
        survivor["tokens"].extend(
            {
                **t,
                "startOffset": t["startOffset"] + offset,
                "endOffset": t["endOffset"] + offset,
            }
            for t in removed["tokens"]
        )
    blocks.remove(removed)
    case["currentManifest"]["events"] = [
        e
        for e in case["currentManifest"]["events"]
        if e["provenance"].get("blockId") != uid(second)
    ]


def _forge_accept(
    monkeypatch: pytest.MonkeyPatch, case: Json, history: Json, key: str
) -> None:
    review = inbound_review(case, history)
    card = next(c for c in review["cards"] if c["rows"][0] == uid(key))
    assert "Accept Resolve" not in card["choices"]
    card["decision"] = "Accept Resolve"
    review["canReconcile"] = True
    monkeypatch.setattr(inbound_write, "inbound_review", lambda *_: review)


@pytest.mark.parametrize(
    "scenario,first,second", [("C02", "r7", "r8"), ("C12", "r8", "r9")]
)
def test_writer_refuses_forged_join_accept(
    monkeypatch: pytest.MonkeyPatch, scenario: str, first: str, second: str
) -> None:
    case, history = example(scenario)
    expand(case, history)
    quiet_edges(case)
    _join_or_delete(case, join=True, first=first, second=second)
    _forge_accept(monkeypatch, case, history, second if scenario == "C02" else first)
    original = json.dumps(case["currentDocument"]).encode()
    with pytest.raises(ValueError, match="already in another script row"):
        reconcile_script(original, case, {}, history)
    assert json.loads(original) == case["currentDocument"]


@pytest.mark.parametrize("stash_same_row", [True, False])
def test_writer_refuses_forged_stash_accept(
    monkeypatch: pytest.MonkeyPatch, stash_same_row: bool
) -> None:
    case, history = example("C02")
    expand(case, history)
    quiet_edges(case)
    parked = deepcopy(
        next(
            b
            for b in case["currentDocument"]["activeDraft"]["blocks"]
            if b["id"] == uid("r8")
        )
    )
    if not stash_same_row:
        parked["id"] = uid("parked-other")
    _join_or_delete(case, join=False)
    case["currentDocument"]["stash"] = [{"rows": [parked]}]
    _forge_accept(monkeypatch, case, history, "r8")
    original = json.dumps(case["currentDocument"]).encode()
    with pytest.raises(ValueError, match="in Stash"):
        reconcile_script(original, case, {}, history)
    assert json.loads(original) == case["currentDocument"]


@pytest.mark.parametrize("kind", ["row", "token"])
def test_writer_final_identity_guard_after_word_cut(
    monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    case, history = example("C02")
    expand(case, history)
    quiet_edges(case)
    _join_or_delete(case, join=False)
    original = json.dumps(case["currentDocument"]).encode()

    # Inject at the final editor boundary: the restore guard has already passed.
    def duplicate_after_cut(document: Json, _cards: list[Json]) -> Json:
        rows = document["activeDraft"]["blocks"]
        row = next(b for b in rows if b["id"] == uid("r8"))
        if kind == "row":
            rows.append(deepcopy(row))
        else:
            row["tokens"].append(deepcopy(row["tokens"][0]))
        return document

    monkeypatch.setattr(inbound_write, "_cut_words", duplicate_after_cut)
    with pytest.raises(ValueError, match="duplicate row/token identity"):
        reconcile_script(original, case, {uid("r8"): "Accept Resolve"}, history)


def compile_reconciliation_inputs(document: Path, dependencies: Path) -> Json:
    """Use the actual compiler core, without the bridge's separate media-needs pass.

    These synthetic Resolve-cut inputs bind native clips rather than authored
    media. The media-needs CLI does not pass native track slots to its planner.
    """
    result = subprocess.run(
        [
            "node",
            "--input-type=module",
            "--eval",
            """
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
const directory = new URL('./packages/contracts/src/', import.meta.url).href;
registerHooks({resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL?.startsWith(directory) &&
    specifier.startsWith('./') && specifier.endsWith('.js')
    ? specifier.slice(0,-3) + '.ts' : specifier, context);
}});
const {compileTimelineV2} = await import(
  './packages/contracts/src/compiler-core-v2.ts');
const [document, dependencies] = process.argv.slice(1)
  .map(p => JSON.parse(readFileSync(p, 'utf8')));
console.log(JSON.stringify(compileTimelineV2(document, dependencies)));
""",
            str(document),
            str(dependencies),
        ],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    compiled: Json = json.loads(result.stdout)
    assert compiled["ok"], compiled.get("diagnostics")
    assert compiled["report"]["status"] == "ready", compiled["report"]["diagnostics"]
    return compiled


def _repeat_row_text(case: Json) -> None:
    # Independently authored repeated words, not a join: expand assigns
    # distinct identities to tokens in each row.
    for side in ("baselineDocument", "currentDocument"):
        blocks = case[side]["activeDraft"]["blocks"]
        first = next(b for b in blocks if b["id"] == "r7")
        second = next(b for b in blocks if b["id"] == "r8")
        first["text"] += " " + second["text"]


def test_accept_resolve_restores_deleted_row_with_repeated_text() -> None:
    case, history = example("C02")
    _repeat_row_text(case)
    expand(case, history)
    quiet_edges(case)
    _join_or_delete(case, join=False)
    original = json.dumps(case["currentDocument"]).encode()
    (card,) = inbound_review(case, history)["cards"]
    assert card["rows"] == [uid("r8")]
    assert "Accept Resolve" in card["choices"]
    saved = reconcile_script(original, case, {uid("r8"): "Accept Resolve"}, history)
    rows = json.loads(saved)["activeDraft"]["blocks"]
    first = next(b for b in rows if b["id"] == uid("r7"))
    second = next(b for b in rows if b["id"] == uid("r8"))
    assert second["text"] in first["text"]
    assert rows.index(second) == rows.index(first) + 1
    old = next(
        b
        for b in case["baselineDocument"]["activeDraft"]["blocks"]
        if b["id"] == uid("r8")
    )
    assert second["tokens"] == old["tokens"]
    ids = [t["id"] for b in rows for t in b.get("tokens", [])]
    assert len(ids) == len(set(ids))


@pytest.mark.parametrize(
    ("join", "repeat"), [(True, False), (False, False), (False, True)]
)
@pytest.mark.slow
def test_saved_v2_join_or_deletion_is_valid_and_compiles(
    tmp_path: Path, join: bool, repeat: bool
) -> None:
    case, history = example("C02")
    if repeat:
        _repeat_row_text(case)
    sources = expand(case, history)
    quiet_edges(case)
    _join_or_delete(case, join=join)
    document = case["currentDocument"]
    document["liveContentHash"] = _compiler_hash(
        {k: v for k, v in document.items() if k != "liveContentHash"}
    )
    original = json.dumps(document).encode()
    # Recompile the joined/deleted draft, not an abbreviated manifest.
    current = bind(original, sources)
    current_path = tmp_path / "current.json"
    current_path.write_bytes(original)
    dependencies = tmp_path / "dependencies.json"
    dependencies.write_text(json.dumps(current["dependencies"]))
    case["currentManifest"] = compile_reconciliation_inputs(current_path, dependencies)[
        "manifest"
    ]
    card = next(
        c for c in inbound_review(case, history)["cards"] if c["rows"][0] == uid("r8")
    )
    if join:
        assert card["choices"] == ["Keep current script", "Defer"]
        with pytest.raises(ValueError, match="Invalid choice"):
            reconcile_script(original, case, {uid("r8"): "Accept Resolve"}, history)
    answers = {
        c["rows"][0]: (
            "Accept Resolve"
            if not join and c["rows"][0] == uid("r8")
            else "Keep current script"
        )
        for c in inbound_review(case, history)["cards"]
        if not c["blocked"]
    }
    saved = reconcile_script(original, case, answers, history)
    if join:
        assert saved == original
    restored = json.loads(saved)
    rows = restored["activeDraft"]["blocks"]
    baseline = next(
        b
        for b in case["baselineDocument"]["activeDraft"]["blocks"]
        if b["id"] == uid("r8")
    )
    for token in baseline["tokens"]:
        assert (
            sum(t["id"] == token["id"] for b in rows for t in b.get("tokens", [])) == 1
        )
    assert sum(b["id"] == uid("r8") for b in rows) == (0 if join else 1)
    if not join:
        assert [b["id"] for b in rows].index(uid("r8")) == [
            b["id"] for b in rows
        ].index(uid("r7")) + 1
    target = tmp_path / "saved.json"
    target.write_bytes(saved)
    validated = subprocess.run(
        [
            "node",
            str(ROOT / "packages/contracts/src/script-validator-cli.ts"),
            str(target),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert validated.returncode == 0, validated.stdout + validated.stderr
    dependencies.write_text(json.dumps(bind(saved, sources)["dependencies"]))
    result = compile_reconciliation_inputs(target, dependencies)
    assert result["report"]["status"] == "ready"
    assert not result["report"]["diagnostics"]


def test_accept_resolve_restores_row_the_script_deleted() -> None:
    case, history, _ = _raw("C02")
    quiet_edges(case)
    blocks = case["currentDocument"]["activeDraft"]["blocks"]
    blocks[:] = [b for b in blocks if b["id"] != "r8"]
    original = json.dumps(case["currentDocument"]).encode()
    card = inbound_review(case, history)["cards"][0]
    assert card["state"] == "both_conflict"
    assert "Accept Resolve" in card["choices"]
    script = reconcile_script(original, case, {"r8": "Accept Resolve"}, history)
    ids = [b["id"] for b in json.loads(script)["activeDraft"]["blocks"]]
    assert ids.index("r8") == ids.index("r7") + 1
    assert "resolveCut" in _block(script, "r8")


def _choices(row: Json, name: str) -> Json:
    """Take choices as the script page saves them (#1965), without word checks."""
    # The abbreviated harbour fixtures have no tokens.
    count = len(row["text"].split())
    ids = [token["id"] for token in row.get("tokens", [])] or [uid(f"{name}-word")]
    first, last = ids[0], ids[-1]
    return {
        "presenterReadings": [
            {
                "id": uid(f"{name}-choice"),
                "readingId": uid(f"{name}-reading"),
                "words": {
                    "startTokenId": first,
                    "endTokenId": last,
                    "from": 0,
                    "to": count - 1,
                    "wordMarks": "abcd" * count,
                },
                "chosenBy": "editor",
            }
        ],
        "presenterShortlist": [{"id": uid(f"{name}-take")}],
    }


def test_merging_rows_in_resolve_keeps_both_rows_take_choices() -> None:
    case, history = example("C12")
    expand(case, history)
    blocks = case["currentDocument"]["activeDraft"]["blocks"]
    chosen = {}
    for key in ("r8", "r9"):
        row = next(b for b in blocks if b["id"] == uid(key))
        chosen[key] = _choices(row, key)
        row.update(deepcopy(chosen[key]))
    original = json.dumps(case["currentDocument"]).encode()
    script = reconcile_script(original, case, {uid("r8"): "Accept Resolve"}, history)
    merged = _block(script, uid("r8"))
    for field in ("presenterReadings", "presenterShortlist"):
        assert merged[field] == chosen["r8"][field] + chosen["r9"][field]


def test_accepting_resolve_over_a_script_edit_keeps_take_choices() -> None:
    case, history, _ = _raw("C02")
    case = deepcopy(case)
    quiet_edges(case)
    row = next(
        b for b in case["currentDocument"]["activeDraft"]["blocks"] if b["id"] == "r8"
    )
    row["text"] += " Slowly."
    chosen = _choices(row, "r8")
    row.update(deepcopy(chosen))
    original = json.dumps(case["currentDocument"]).encode()
    card = inbound_review(case, history)["cards"][0]
    assert card["state"].startswith("both_")
    script = reconcile_script(original, case, {"r8": "Accept Resolve"}, history)
    accepted = _block(script, "r8")
    assert {field: accepted[field] for field in chosen} == chosen
    # The rest of the row is the one Resolve was built from.
    baseline = next(
        b for b in case["baselineDocument"]["activeDraft"]["blocks"] if b["id"] == "r8"
    )
    assert accepted["text"] == baseline["text"]


def test_a_row_removed_in_resolve_hands_its_take_choices_to_the_row_above() -> None:
    case, history, _ = _raw("C01")
    case = deepcopy(case)
    blocks = case["currentDocument"]["activeDraft"]["blocks"]
    index = next(i for i, b in enumerate(blocks) if b["id"] == "r19")
    blocks[index].update(_choices(blocks[index], "r19"))
    above = next(b for b in reversed(blocks[:index]) if b.get("type") == "narration")
    original = json.dumps(case["currentDocument"]).encode()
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
    answers = {c["rows"][0]: "Accept Resolve" for c in cards}
    script = reconcile_script(original, case, answers, history)
    (removed,) = _block(script, above["id"])["presenterRemoved"]
    assert removed["text"] == blocks[index]["text"]
    assert removed["readings"] == blocks[index]["presenterReadings"]


def test_scripts_without_take_choices_gain_no_lists() -> None:
    case, history, original = _raw("C02")
    quiet_edges(case)
    script = reconcile_script(original, case, {"r8": "Accept Resolve"}, history)
    assert b"presenterRe" not in script


def test_a_row_restored_by_resolve_takes_its_choices_back() -> None:
    case, history, _ = _raw("C02")
    case = deepcopy(case)
    quiet_edges(case)
    baseline = next(
        b for b in case["baselineDocument"]["activeDraft"]["blocks"] if b["id"] == "r8"
    )
    chosen = _choices(baseline, "r8")
    baseline.update(deepcopy(chosen))
    blocks = case["currentDocument"]["activeDraft"]["blocks"]
    blocks[:] = [b for b in blocks if b["id"] != "r8"]
    entry = {"id": uid("removed"), "readings": chosen["presenterReadings"]}
    blocks[0]["presenterRemoved"] = [entry]
    original = json.dumps(case["currentDocument"]).encode()
    script = reconcile_script(original, case, {"r8": "Accept Resolve"}, history)
    assert _block(script, "r8")["presenterReadings"] == chosen["presenterReadings"]
    assert "presenterRemoved" not in _block(script, blocks[0]["id"])


def _kept(name: str, chosen: Json, **more: list[Json]) -> Json:
    """How the script page keeps the choices of a row it deleted."""
    return {
        "id": uid(f"{name}-removed"),
        "text": "Deleted.",
        "wordMarks": "----",
        "place": {"afterTokenId": None, "beforeTokenId": None},
        "readings": deepcopy(chosen["presenterReadings"]),
        **deepcopy(more),
    }


def _pickup_and_flag(chosen: Json, name: str) -> tuple[Json, Json]:
    """A pickup and a flagged cut on the words of the row's own choice."""
    reading = chosen["presenterReadings"][0]
    words = {k: v for k, v in reading["words"].items() if k not in ("from", "to")}
    token = words["startTokenId"]
    return (
        {"id": uid(f"{name}-pickup"), "words": words, "note": "slower"},
        {
            "id": uid(f"{name}-cut"),
            "at": {
                "tokenId": token,
                "fromReadingId": None,
                "toReadingId": reading["readingId"],
            },
            "flag": {"note": "breath", "clearedTiming": False},
        },
    )


def _restore_r8(
    built: Json, kept: list[Json], instead: Json | None = None
) -> tuple[Json, Json]:
    """Delete r8 after the build, accept Resolve; return r8 and the keeper row."""
    case, history, _ = _raw("C02")
    case = deepcopy(case)
    quiet_edges(case)
    baseline = next(
        b for b in case["baselineDocument"]["activeDraft"]["blocks"] if b["id"] == "r8"
    )
    baseline.update(deepcopy(built))
    blocks = case["currentDocument"]["activeDraft"]["blocks"]
    index = next(i for i, b in enumerate(blocks) if b["id"] == "r8")
    blocks[index : index + 1] = [instead] if instead else []
    if kept:
        blocks[0]["presenterRemoved"] = deepcopy(kept)
    original = json.dumps(case["currentDocument"]).encode()
    script = reconcile_script(original, case, {"r8": "Accept Resolve"}, history)
    return _block(script, "r8"), _block(script, blocks[0]["id"])


def test_a_restored_row_keeps_the_pickup_and_flag_made_after_the_build() -> None:
    chosen = _choices({"text": "one two"}, "r8")
    pickup, cut = _pickup_and_flag(chosen, "r8")
    entry = _kept("r8", chosen, pickups=[pickup], cuts=[cut])
    row, keeper = _restore_r8(chosen, [entry])
    assert row["presenterReadings"] == chosen["presenterReadings"]
    assert row["presenterPickups"] == [pickup]
    assert row["presenterCuts"] == [cut]
    assert row["presenterShortlist"] == chosen["presenterShortlist"]
    assert "presenterRemoved" not in keeper


def test_a_row_turned_into_pictures_brings_its_newer_choices_when_restored() -> None:
    chosen = _choices({"text": "one two"}, "r8")
    pickup, _ = _pickup_and_flag(chosen, "r8")
    pictures = {"type": "visual_only", "id": "r8", "version": 9}
    entry = _kept("r8", chosen, pickups=[pickup])
    row, keeper = _restore_r8(chosen, [entry], pictures)
    assert row["type"] == "narration"
    assert row["presenterReadings"] == chosen["presenterReadings"]
    assert row["presenterPickups"] == [pickup]
    assert "presenterRemoved" not in keeper


def test_a_restored_row_uses_the_take_chosen_after_the_build() -> None:
    built = _choices({"text": "one two"}, "r8")
    newer = deepcopy(built)
    newer["presenterReadings"][0].update(id=uid("newer"), readingId=uid("take-2"))
    row, keeper = _restore_r8(built, [_kept("r8", newer)])
    assert row["presenterReadings"] == newer["presenterReadings"]
    assert "presenterRemoved" not in keeper


def test_a_choice_cleared_after_the_build_stays_cleared_when_restored() -> None:
    built = _choices({"text": "one two"}, "r8")
    pickup, _ = _pickup_and_flag(built, "r8")
    entry = _kept("r8", {"presenterReadings": []}, pickups=[pickup])
    row, keeper = _restore_r8(built, [entry])
    assert "presenterReadings" not in row
    assert row["presenterPickups"] == [pickup]
    assert "presenterRemoved" not in keeper
    # Cleared or given up altogether: nothing is kept, so nothing comes back.
    row, _ = _restore_r8(built, [])
    assert "presenterReadings" not in row


def test_restoring_a_row_leaves_the_kept_choices_of_other_words_alone() -> None:
    chosen = _choices({"text": "one two"}, "r8")
    other = _choices({"text": "three four"}, "typed-later")
    mixed = _kept(
        "mixed",
        {"presenterReadings": chosen["presenterReadings"] + other["presenterReadings"]},
    )
    untouched = _kept("other", _choices({"text": "five"}, "r7"))
    row, keeper = _restore_r8(chosen, [mixed, untouched])
    assert row["presenterReadings"] == chosen["presenterReadings"]
    assert keeper["presenterRemoved"] == [
        {**mixed, "readings": other["presenterReadings"]},
        untouched,
    ]


def test_choices_that_share_an_id_are_all_restored() -> None:
    chosen = _choices({"text": "one two"}, "r8")
    pickup, _ = _pickup_and_flag(chosen, "r8")
    second = {**pickup, "note": "louder"}
    row, _ = _restore_r8(
        chosen,
        [
            _kept("a", chosen, pickups=[pickup]),
            _kept("b", {"presenterReadings": []}, pickups=[second]),
        ],
    )
    assert [item["note"] for item in row["presenterPickups"]] == ["slower", "louder"]
    assert len({item["id"] for item in row["presenterPickups"]}) == 2


def test_the_only_narration_row_is_restored_with_the_choices_of_the_build() -> None:
    case, history, _ = _raw("C02")
    case = deepcopy(case)
    quiet_edges(case)
    baseline = next(
        b for b in case["baselineDocument"]["activeDraft"]["blocks"] if b["id"] == "r8"
    )
    chosen = _choices(baseline, "r8")
    baseline.update(deepcopy(chosen))
    # With no narration row left, the script had nowhere to keep the choices.
    blocks = case["currentDocument"]["activeDraft"]["blocks"]
    blocks[:] = [b for b in blocks if b["type"] != "narration"]
    original = json.dumps(case["currentDocument"]).encode()
    answers = {
        card["rows"][0]: "Accept Resolve"
        for card in inbound_review(case, history)["cards"]
    }
    row = _block(reconcile_script(original, case, answers, history), "r8")
    assert row["presenterReadings"] == chosen["presenterReadings"]


def test_a_deleted_row_joined_in_resolve_brings_its_newer_choices() -> None:
    case, history = example("C12")
    expand(case, history)
    baseline = next(
        b
        for b in case["baselineDocument"]["activeDraft"]["blocks"]
        if b["id"] == uid("r9")
    )
    chosen = _choices(baseline, "r9")
    baseline.update(deepcopy(chosen))
    pickup, _ = _pickup_and_flag(chosen, "r9")
    blocks = case["currentDocument"]["activeDraft"]["blocks"]
    blocks[:] = [b for b in blocks if b["id"] != uid("r9")]
    survivor = next(b for b in blocks if b["id"] == uid("r8"))
    survivor["presenterRemoved"] = [_kept("r9", chosen, pickups=[pickup])]
    original = json.dumps(case["currentDocument"]).encode()
    script = reconcile_script(original, case, {uid("r8"): "Accept Resolve"}, history)
    merged = _block(script, uid("r8"))
    assert merged["presenterReadings"] == chosen["presenterReadings"]
    assert merged["presenterPickups"] == [pickup]
    assert "presenterRemoved" not in merged
