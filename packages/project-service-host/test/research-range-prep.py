"""Run ordinary Prep Media and compile for a saved script, on synthetic media only.

Reads one JSON request on stdin and prints one JSON result. Only two things differ
from the command line: silent local narration stands in for the paid voice, and
the installed ffmpeg need not be the build that was qualified on the Mac.
"""

from __future__ import annotations

import hashlib
import json
import sys
import wave
from fractions import Fraction
from functools import partial
from pathlib import Path
from typing import Any

from vera_timeline_agent import prep_media_inputs
from vera_timeline_agent.build_compiler_bridge import invoke_bridge
from vera_timeline_agent.build_jobs import BuildJobError
from vera_timeline_agent.media_preparation import MediaPreparationError, _prepare_media
from vera_timeline_agent.prep_media import prepare_project
from vera_timeline_agent.prep_media_research import acquire_research_cut

FIXTURE = Path("tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json")
Json = dict[str, Any]


def _digest(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def _dependencies(document: Json, inputs: Path, word_ms: int) -> None:
    dependencies = json.loads(FIXTURE.read_bytes())["dependencies"]
    template = dependencies["narrationTimingMaps"][0]
    timings, media_paths = [], {}
    rows = [
        row
        for row in document["activeDraft"]["blocks"]
        if row["type"] == "narration" and row["state"] == "active"
    ]
    for index, row in enumerate(rows):
        samples = len(row["tokens"]) * word_ms * 48
        sound = inputs / f"narration-{index}.wav"
        with wave.open(str(sound), "wb") as wav:
            wav.setparams((1, 3, 48000, samples, "NONE", "not compressed"))
            wav.writeframes(bytes(samples * 3))
        asset = f"00000000-0000-4000-8000-{0x688000 + index:012x}"
        audio_hash = _digest(sound.read_bytes())
        shared = {"narrationAssetId": asset, "audioHash": audio_hash}
        timings.append(
            {
                **template,
                **shared,
                "blockId": row["id"],
                "blockRevision": row["version"],
                "textHash": _digest(row["text"].encode()),
                "tokens": [
                    {
                        "tokenId": token["id"],
                        "startOffset": token["startOffset"],
                        "endOffset": token["endOffset"],
                        "quotedText": token["value"],
                        "startTime": _time(position * word_ms),
                        "audibleEnd": _time((position + 1) * word_ms),
                        "endBasis": "evidenced_audible_end",
                    }
                    for position, token in enumerate(row["tokens"])
                ],
                "audio": {**template["audio"], **shared, "durationSamples": samples},
            }
        )
        media_paths[f"source:{asset}"] = str(sound)
    dependencies["document"].update(
        documentId=document["id"],
        projectId=document["projectId"],
        contentHash=document["liveContentHash"],
        liveHeadSequence=document["liveHeadSequence"],
        textHash=_digest("\n".join(row["text"] for row in rows).encode()),
    )
    dependencies["timeline"]["frameRate"] = {"numerator": 24000, "denominator": 1001}
    dependencies["tracks"].append(
        {"id": "source-audio", "kind": "audio", "index": 5, "name": "Source audio"}
    )
    dependencies["roles"]["sourceAudioTrackIds"] = ["source-audio"]
    dependencies["narrationTimingMaps"] = timings
    dependencies["occurrenceResolutions"] = []
    dependencies["preparedMedia"] = []
    (inputs / "compiler-dependencies.json").write_text(json.dumps(dependencies))
    (inputs / "media-paths.json").write_text(json.dumps(media_paths))


def _time(milliseconds: int) -> Json:
    value = Fraction(milliseconds, 1000)
    return {"numerator": value.numerator, "denominator": value.denominator}


def main() -> None:
    request = json.load(sys.stdin)
    root = Path(request["root"])
    script, inputs, project = root / "script.json", root / "inputs", root / "project"
    inputs.mkdir(parents=True, exist_ok=True)
    project.mkdir(exist_ok=True)
    document = request["document"]
    script.write_text(json.dumps(document))
    _dependencies(document, inputs, request["wordMs"])
    # As in tests/test_workflow_v2.py: generated media may use an ffmpeg that has not
    # been qualified. Shipping Prep Media keeps this gate, so only the Mac proves it.
    prep_media_inputs.prepare_media = partial(_prepare_media, qualification_run=True)
    prep_media_inputs._qualified_tools = lambda _: None
    acquired: list[int] = []

    def acquire(snapshot: Json) -> Path | None:
        acquired.append(snapshot["clipVersion"])
        source = request["acquire"]
        if source.get("researchOrigin"):
            result = acquire_research_cut(
                snapshot,
                Path(source["exportRoot"]),
                research_origin=source["researchOrigin"],
                catalog_origin=source["catalogOrigin"],
            )
            return result if isinstance(result, Path) else None
        return Path(source["folder"]) if source.get("folder") else None

    try:
        prepared = prepare_project(
            script,
            inputs,
            project,
            acquire=acquire,
            narration=lambda *_: None,
            report=lambda _: None,
        )
    except (BuildJobError, MediaPreparationError, OSError, ValueError) as error:
        handoffs = list((project / "Media" / "Build Inputs").glob("*-*"))
        print(
            json.dumps(
                {"error": str(error), "acquired": acquired, "handoffs": len(handoffs)}
            )
        )
        return
    frozen = prepared / "script.json"
    settings = prepared / "compiler-dependencies.json"
    manifest = invoke_bridge("compile", frozen, settings).result["manifest"]
    print(
        json.dumps(
            {
                "acquired": acquired,
                "prepared": str(prepared),
                "scriptUntouched": json.loads(script.read_bytes()) == document,
                "document": json.loads(frozen.read_bytes()),
                "resolutions": json.loads(settings.read_bytes())[
                    "occurrenceResolutions"
                ],
                "events": manifest["events"],
                "sources": manifest["sources"],
                "timeline": manifest["timeline"],
            }
        )
    )


if __name__ == "__main__":
    main()
