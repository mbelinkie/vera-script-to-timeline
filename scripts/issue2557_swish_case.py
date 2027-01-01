"""Replay the #2557 Swish check in Resolve using only generated media.

Four 72-frame rows at 24 fps: red, blue, green, then On Camera (a flat gray
stand-in). The cuts ask for a 6-frame Swish, a 16-frame Swish with too few spare
frames, and a 16-frame Swish into On Camera.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

from issue600_native_prepare import ROOT, _id
from issue1034_edge_wipe_case import prepare
from vera_timeline_agent.build_timeline_once import (
    _external_resolve,
    exclusive_resolve_build,
)
from vera_timeline_agent.placeholder_slate import render_placeholder_slate
from vera_timeline_agent.transition_delivery_v2 import SWISH_BLUR, SWISH_TOOL
from vera_timeline_agent.workflow_package import sha256
from vera_timeline_agent.workflow_v2 import (
    _assert_readback_target,
    _current_readback_target,
    load_verified_package_v2,
    native_source_readings,
    observe_current_timeline_v2,
)

Json = dict[str, Any]
SCRATCH = Path.home() / ".local/share/vera/issue-2557"
EXPECTED = [
    (72, 6, "apply"),
    (144, 16, "cut_insufficient_handles"),
    (216, 16, "apply"),
]


def swishes(root: Path, document: Json, deps: Json) -> None:
    rows = [r for r in document["activeDraft"]["blocks"] if r["type"] == "narration"]
    short, camera = rows[2], rows[3]
    # Green starts four frames into its file, so eight can't come before the cut.
    payload = short["primaryVisualSequence"]["slots"][0]["payload"]
    payload["sourceUsage"]["sourceInFrame"] = 4
    slot = camera["primaryVisualSequence"]["slots"][0]
    dropped = slot["payload"]["payloadId"]
    slot["payload"] = {"kind": "on_camera", "presenterChoiceId": None}
    deps["occurrenceResolutions"] = [
        item for item in deps["occurrenceResolutions"] if item["payloadId"] != dropped
    ]
    for item in deps["occurrenceResolutions"]:
        if item["payloadId"] == payload["payloadId"]:
            item["occurrenceSourceInFrame"] = 4
    size = deps["timeline"]
    picture = root / "assets/on-camera.png"
    picture.parent.mkdir()
    picture.write_bytes(
        render_placeholder_slate("ON CAMERA", size["width"], size["height"])
    )
    deps["authoringDefaults"]["presenterStill"] = {
        "mediaReferenceId": _id(f"{root.name}:presenter"),
        "artifactId": _id(f"{root.name}:presenter-artifact"),
        "artifactVersion": 1,
        "contentHash": f"sha256:{sha256(picture)}",
        "projectRelativeLocator": "assets/on-camera.png",
        "width": size["width"],
        "height": size["height"],
        "provenance": {"origin": "local_import", "originalFilename": picture.name},
    }
    for pair, frames in zip(document["rowTransitions"], (6, 16, 16), strict=True):
        pair.update(
            effect="Swish", settings={"durationFrames": frames, "alignment": "center"}
        )


def verify_reopened(root: Path, app: Path) -> None:
    build = root / "built"
    saved = json.loads((build / "row-timeline-map.json").read_bytes())
    attestation = build / "v2-attestation.json"
    package = load_verified_package_v2(attestation, sha256(attestation))
    plans = package.manifest["transitions"]
    assert [
        (p["boundaryFrame"], p["requestedDurationFrames"], p["disposition"])
        for p in plans
    ] == EXPECTED
    with exclusive_resolve_build():
        resolve = _external_resolve(app)
        manager, timeline, project_uid, timeline_uid = _current_readback_target(
            resolve,
            project_name=saved["projectName"],
            timeline_name=saved["timelineName"],
            project_uid=saved["resolveProjectId"],
            timeline_uid=saved["timelineId"],
        )
        project = manager.GetCurrentProject()
        try:
            # Raises unless every name, frame range and blur value still matches.
            observe_current_timeline_v2(
                resolve,
                package.view,
                project_name=saved["projectName"],
                timeline_name=saved["timelineName"],
                project_uid=project_uid,
                timeline_uid=timeline_uid,
                transition_plans=plans,
            )
            for item in timeline.GetItemListInTrack("video", 1):
                if item.GetType() == "transition":
                    tool = item.GetFusionCompByIndex(1).FindTool(SWISH_TOOL)
                    blur = [tool.GetInput(name) for name in SWISH_BLUR]
                    print(item.GetName(), item.GetStart(), item.GetEnd(), blur)
        finally:
            _assert_readback_target(manager, project_uid, timeline_uid)
            assert manager.CloseProject(project)


def inspect(root: Path, app: Path) -> None:
    """Print what the open, kept project reports for each clip. Changes nothing."""
    attestation = root / "built/v2-attestation.json"
    names = json.loads(attestation.read_bytes())
    with exclusive_resolve_build():
        _manager, timeline, _project, _timeline = _current_readback_target(
            _external_resolve(app),
            project_name=names["projectName"],
            timeline_name=names["timelineName"],
            project_uid=None,
            timeline_uid=None,
        )
        for kind in ("video", "audio"):
            for index in range(1, timeline.GetTrackCount(kind) + 1):
                for item in timeline.GetItemListInTrack(kind, index):
                    start, length = item.GetStart(False), item.GetDuration(False)
                    print(f"{kind} {index} at {start} for {length}: ", end="")
                    if kind == "video" and item.GetType() == "transition":
                        print("transition", item.GetName())
                    else:
                        print(native_source_readings(item))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help=f"unused directory in {SCRATCH}")
    parser.add_argument(
        "--inspect",
        action="store_true",
        help="with --resolve-app: only read a kept case whose project is open",
    )
    route = parser.add_mutually_exclusive_group(required=True)
    route.add_argument("--prepare-only", action="store_true")
    route.add_argument("--resolve-app", type=Path)
    args = parser.parse_args()
    root = args.directory.resolve()
    if args.inspect:
        if args.resolve_app is None or root.parent != SCRATCH.resolve():
            parser.error("--inspect needs --resolve-app and a kept case directory")
        inspect(root, args.resolve_app.resolve(strict=True))
        return
    if root.parent != SCRATCH.resolve() or root.exists():
        parser.error(f"choose an unused child directory of {SCRATCH}")
    root.mkdir(parents=True)
    tempfile.tempdir = str(root)
    prepare(root, customize=swishes)
    if args.prepare_only:
        return
    app = args.resolve_app.resolve(strict=True)
    options = {
        "--script": root / "inputs/script-document.json",
        "--inputs": root / "inputs",
        "--output": root / "built",
        "--package-cache": root / "package-cache",
        "--resolve-app": app,
    }
    subprocess.run(
        [sys.executable, "-m", "vera_timeline_agent.build_timeline_cli"]
        + [str(part) for option in options.items() for part in option],
        check=True,
        cwd=ROOT,
        env={**os.environ, "TMPDIR": str(root)},
    )
    verify_reopened(root, app)
    print("Swish matches after reopen. Disposable project closed.")


if __name__ == "__main__":
    main()
