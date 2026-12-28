"""#165: a clip and its frozen YouTube page travel in one verified package."""

from __future__ import annotations

import hashlib
import json
import re
import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from issue177_package_fixture import PackageCase, make_package_case
from PIL import Image
from test_prep_media_research import VIDEO_ID, _snapshot
from vera_timeline_agent.build_agent_service import _freeze_page_inputs
from vera_timeline_agent.build_compiler_bridge import invoke_bridge
from vera_timeline_agent.build_composition import SnapshotRepository
from vera_timeline_agent.build_jobs import StageContext
from vera_timeline_agent.build_package_stage import PackageStagePort, package_inputs
from vera_timeline_agent.v2_package import (
    V2PackageError,
    _canonical_json,
    _compiler_hash,
    verify_v2_package,
)
from vera_timeline_agent.workflow_v2 import PAGE_REFUSAL, WorkflowV2Error
from vera_timeline_agent.workflow_v2_cli import attest_package_v2
from vera_timeline_agent.youtube_page_package import (
    PAGE_TOKEN,
    SOURCE_TOKEN,
    PagePackageError,
    check_page_events,
    page_composition,
)

Json = dict[str, Any]
CAPTURE = "00000000-0000-4000-8000-000000000900"
FIRST = "00000000-0000-4000-8000-000000000901"
SECOND = "00000000-0000-4000-8000-000000000902"
# Real measurements rarely land on a whole page unit.
PLAYER = {"x": 0, "y": 110.5, "width": 1280, "height": 720}


def _digest(path: Path) -> str:
    return "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()


def _case(
    root: Path,
    revision: str = FIRST,
    *,
    enabled: bool = True,
    player: Json | None = None,
    raster: tuple[int, int] = (1920, 4320),
    hide_bars: bool = False,
) -> PackageCase:
    """The ordinary clip fixture, compiled by the real compiler inside a page."""
    case = make_package_case(root, scenario="source-audio-quiet", recompile_ready=True)
    picture = root / "page.png"
    Image.new("RGB", (1920, 4320), "red" if revision == FIRST else "blue").save(picture)
    document = json.loads(case.document_path.read_text())
    dependencies = json.loads(case.dependencies_path.read_text())
    row = document["activeDraft"]["blocks"][0]
    occurrence = dependencies["occurrenceResolutions"][0]
    snapshot = _snapshot()
    snapshot["video"].update(
        canonicalUrl=f"https://www.youtube.com/watch?v={VIDEO_ID}",
        title="Generated logged clip",
    )
    snapshot["englishText"] = "Generated caption"
    snapshot["loggedSelection"].update(
        firstSegmentId="20000000-0000-4000-8000-000000000010",
        lastSegmentId="20000000-0000-4000-8000-000000000011",
        transcriptStartMs=12000,
        transcriptEndMs=15000,
        text="Generated caption",
        timingPrecision="cue",
    )
    row["researchClip"] = snapshot
    row["frameBinding"] = {
        "clipId": snapshot["clipId"],
        "clipVersion": snapshot["clipVersion"],
        "mediaReferenceId": occurrence["mediaReferenceId"],
        "loggedStartFrame": 0,
        "loggedEndFrame": 400,
    }
    capture = {
        "captureId": CAPTURE,
        "revisionId": revision,
        "rasterDigest": _digest(picture),
    }
    row["payload"]["youtubePresentation"] = {
        "enabled": enabled,
        "capture": capture,
        "template": {
            "projectRevisionId": "revision_" + "a" * 24,
            "packageDigest": "sha256:" + "b" * 64,
        },
        "player": {"measured": {"revisionId": revision, **PLAYER}}
        if player is None
        else player,
        "frames": [],
        "groups": [],
    }
    if player == {}:
        del row["payload"]["youtubePresentation"]["player"]
    del document["liveContentHash"]
    document["liveContentHash"] = _compiler_hash(document)
    dependencies["document"]["contentHash"] = document["liveContentHash"]
    if hide_bars:
        dependencies["authoringDefaults"]["hideEncodedBars"] = True
    if enabled:
        dependencies["youtubePages"] = [
            {
                "payloadId": row["payload"]["payloadId"],
                "capture": capture,
                "raster": {"width": raster[0], "height": raster[1]},
                "clip": {"width": 1920, "height": 1080},
                "framing": {"x": 0, "y": 0, "width": 1280},
            }
        ]
        case.media_paths[f"youtube-page:{row['payload']['payloadId']}"] = picture
    case.document_path.write_text(json.dumps(document))
    case.dependencies_path.write_text(json.dumps(dependencies))
    result = invoke_bridge("compile", case.document_path, case.dependencies_path).result
    case.manifest_path.write_text(result["manifestJson"])
    case.report_path.write_text(result["reportJson"])
    return case


def _files(root: Path) -> dict[str, bytes]:
    return {
        path.relative_to(root).as_posix(): path.read_bytes()
        for path in root.rglob("*")
        if path.is_file()
    }


def _view(package: Path) -> Json:
    (path,) = package.glob("Builds/*/delivery-view.json")
    view: Json = json.loads(path.read_bytes())
    return view


def _reseal(package: Path) -> None:
    (path,) = package.glob("Builds/*/package-verification.json")
    receipt = json.loads(path.read_bytes())
    receipt["fileHashes"] = {
        item.relative_to(package).as_posix(): _digest(item)
        for item in sorted(package.rglob("*"))
        if item.is_file() and item != path
    }
    path.write_bytes(_canonical_json(receipt))


@pytest.mark.parametrize("hide_bars", [False, True])
def test_the_package_keeps_the_clip_its_page_and_their_composition(
    tmp_path: Path, hide_bars: bool
) -> None:
    case = _case(tmp_path / "case", hide_bars=hide_bars)
    case.build()
    package = case.project_root
    (page,) = (package / "Media/Page").glob("*.png")
    composition = page.with_suffix(".comp")
    assert _digest(page) == _digest(tmp_path / "case/page.png")
    assert composition.read_text().count(PAGE_TOKEN) == 1
    assert composition.read_text().count(SOURCE_TOKEN) == 1
    # Resolve reads a digit in a picture's name as a numbered sequence.
    assert not re.search(r"\d", page.name)

    plain = _case(tmp_path / "plain", enabled=False, hide_bars=False)
    plain.build()
    if not hide_bars:
        # The clip, its trim and its sound are exactly plain Footage.
        def ordinary(view: Json) -> Any:
            return view["sources"], [
                {key: value for key, value in event.items() if key != "v2Event"}
                for event in view["events"]
            ]

        assert ordinary(_view(package)) == ordinary(_view(plain.project_root))
        assert any(e["kind"] == "source_audio" for e in _view(package)["events"])


def test_no_reader_gets_the_clip_without_its_page(tmp_path: Path) -> None:
    case = _case(tmp_path / "case")
    case.build()
    (receipt,) = case.project_root.glob("Builds/*/package-verification.json")
    assert json.loads(receipt.read_bytes())["status"] == "awaiting_resolve_check"
    attestation = tmp_path / "attestation.json"
    with pytest.raises(WorkflowV2Error, match=re.escape(PAGE_REFUSAL)):
        attest_package_v2(case.project_root, attestation)
    assert not attestation.exists()


@pytest.mark.parametrize("available", [True, False])
def test_frozen_build_transfers_the_watch_page_or_packages_a_named_slate(
    tmp_path: Path, available: bool
) -> None:
    case = _case(tmp_path / "case")
    authored = case.document_path.read_text()
    dependencies = json.loads(case.dependencies_path.read_text())
    (page,) = dependencies.pop("youtubePages")
    if not available:
        dependencies["preparedMedia"] = []
    payload_id = page["payloadId"]
    key = f"youtube-page:{payload_id}"
    picture = case.media_paths.pop(key)
    reason = "Generated logged clip: the YouTube page picture is unavailable"
    handoff = (
        {"youtubePage": page, "rasterPath": str(picture)}
        if available
        else {
            "youtubeSlate": {
                "payload": {
                    "kind": "visual",
                    "payloadId": payload_id,
                    "pictureKind": "intentional_placeholder",
                    "source": {"kind": "intentional_placeholder", "text": reason},
                    "audioPolicy": "mute",
                    "framingPolicy": "contain",
                },
                "timing": {"kind": "visual_only", "durationOverrideMs": 100},
                "sourceRateUnknown": True,
            }
        }
    )
    inputs = tmp_path / "inputs"
    inputs.mkdir()
    transfer = {
        "snapshotDigest": "frozen",
        "pageInputs": {"projectRoot": str(picture.parent), "handoff": handoff},
    }
    bound, files = _freeze_page_inputs(
        {"documentJson": authored, "snapshotDigest": "frozen"},
        json.dumps(dependencies).encode(),
        inputs,
        lambda _payload_id: transfer,
    )
    bound_path = inputs / "dependencies.json"
    bound_path.write_bytes(bound)
    project_id = dependencies["document"]["projectId"]
    build_id = dependencies["build"]["buildId"]
    extras = (
        {f"test:{name}": path for name, path in case.media_paths.items()}
        if available
        else {}
    )
    repository = SnapshotRepository(
        tmp_path / "snapshots",
        read_roots=(tmp_path,),
        write_root=tmp_path / "output",
        live_head=lambda _: (0, _digest(case.document_path)[7:], "rev"),
        live_settings=lambda _: "f" * 64,
    )
    snapshot = repository.freeze(
        project_id=project_id,
        mode="free",
        build_id=build_id,
        build_class="preview",
        settings_hash="f" * 64,
        inputs={
            "document": case.document_path,
            "dependencies": bound_path,
            **files,
            **extras,
        },
        adapter_versions={"v2-package": "v2-package/v1"},
    )
    context = StageContext(
        project_id,
        "job",
        snapshot.snapshot_id,
        "writing_interchange",
        "stage",
        snapshot.write_root,
        1,
        1,
        lambda _: None,
        lambda: None,
    )
    result = invoke_bridge("compile", snapshot.build_document, bound_path).result
    assert result["report"]["status"] == "ready"
    paths = package_inputs(context, snapshot)
    for target, raw in (
        (paths["manifest"], result["manifestJson"]),
        (paths["report"], result["reportJson"]),
        (paths["dependencies"], bound.decode()),
    ):
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(raw)
    local_preps = {}
    for requirement, original in case.preparation_paths.items() if available else ():
        folder = paths["preparationPaths"].parent / requirement
        shutil.copytree(original.parent, folder)
        shutil.copyfile(
            case.document_path.parents[1] / "media/source-audio.wav",
            folder / "audio.wav",
        )
        local_preps[requirement] = str(folder / original.name)
    paths["preparationPaths"].write_text(json.dumps(local_preps))
    port = PackageStagePort(
        extra_media={name: f"test:{name}" for name in case.media_paths}
        if available
        else {}
    )
    port.execute(context, snapshot)
    package = snapshot.write_root / "job" / "package"
    receipt = next(package.glob("Builds/*/package-verification.json"))
    assert json.loads(receipt.read_bytes())["status"] == (
        "awaiting_resolve_check" if available else "ready_to_import"
    )
    if available:
        assert (
            next((package / "Media/Page").glob("*.png")).read_bytes()
            == picture.read_bytes()
        )
    else:
        assert [
            event["pictureTreatment"]["text"]
            for event in result["manifest"]["events"]
            if event["kind"] == "placeholder"
        ] == [reason]
        assert list((package / "Media/Resolved").glob("*.png"))
    assert case.document_path.read_text() == authored


def test_a_refresh_leaves_the_earlier_package_as_it_was(tmp_path: Path) -> None:
    before = _case(tmp_path / "before")
    before.build()
    kept = _files(before.project_root)
    after = _case(tmp_path / "after", SECOND)
    after.build()
    changed = _files(after.project_root)
    media = {name for name in kept if name.startswith("Media/")}
    assert media == {name for name in changed if name.startswith("Media/")}
    # Only the page picture is new: same clip, same place.
    (page,) = (name for name in media if kept[name] != changed[name])
    assert page.endswith("-page.png")
    verify_v2_package(before.project_root)
    before.project_root = tmp_path / "again"
    before.build()
    assert _files(before.project_root) == kept


def test_wrong_or_missing_parts_write_no_package(tmp_path: Path) -> None:
    case = _case(tmp_path)
    (key,) = (key for key in case.media_paths if key.startswith("youtube-page:"))
    page = case.media_paths.pop(key)
    with pytest.raises(V2PackageError, match="media_paths key mismatch"):
        case.build()
    case.media_paths[key] = tmp_path / "other.png"
    Image.new("RGB", (1920, 4320), "green").save(case.media_paths[key])
    with pytest.raises(V2PackageError, match="media hash mismatch"):
        case.build()
    case.media_paths[key] = page

    frozen = case.manifest_path.read_text()

    def refused(change: Callable[[Json], None], reason: str) -> None:
        manifest = json.loads(frozen)
        event = next(e for e in manifest["events"] if e["kind"] == "primary_visual")
        change(event)
        case.manifest_path.write_text(json.dumps(manifest))
        report = json.loads(case.report_path.read_text())
        report["manifest"]["contentHash"] = _compiler_hash(manifest)
        case.report_path.write_text(json.dumps(report))
        with pytest.raises(V2PackageError, match=reason):
            case.build()

    refused(lambda e: e.pop("youtubePageComposite") and None, "differ")
    refused(
        lambda e: e["youtubePageComposite"]["player"].update(y=200), "somewhere the"
    )
    refused(lambda e: e["youtubePageComposite"]["clip"].update(x=9), "somewhere the")
    refused(
        lambda e: e["youtubePageComposite"]["page"]["capture"].update(
            revisionId=SECOND
        ),
        "different page",
    )
    refused(
        lambda e: e["youtubePageComposite"]["framing"].update(width=640),
        "different page",
    )
    # The writer's own rectangle can't be swapped for another saved one.
    refused(
        lambda e: e["youtubePageComposite"]["player"].update(
            y=112, origin="template", reviewRequired=True
        ),
        "warning|unconfirmed|somewhere the",
    )
    refused(lambda e: e["youtubePageComposite"].update(beyondPage="#FFFFFF"), "framed")
    assert not case.project_root.exists()


OLD = {"revisionId": SECOND, "x": 100, "y": 200.1, "width": 800, "height": 450}


@pytest.mark.parametrize(
    ("player", "origin"),
    [
        ({}, "template"),
        ({"correction": OLD}, "correction"),
        ({"correction": OLD, "measured": {"revisionId": FIRST, **PLAYER}}, "measured"),
    ],
)
def test_a_player_that_needs_a_look_still_packages_with_its_warning(
    tmp_path: Path, player: Json, origin: str
) -> None:
    case = _case(tmp_path, player=player)
    case.build()
    report = json.loads(case.report_path.read_text())
    (warning,) = report["diagnostics"]
    assert warning["code"] == "YOUTUBE_PLAYER_REVIEW_REQUIRED"
    (event,) = (
        e for e in _view(case.project_root)["events"] if e["kind"] == "primary_visual"
    )
    assert event["v2Event"]["youtubePageComposite"]["player"]["origin"] == origin


def test_a_position_otio_reads_back_differently_still_packages(tmp_path: Path) -> None:
    rect = {"revisionId": FIRST, **PLAYER, "y": 112.33333333333333}
    _case(tmp_path, player={"measured": rect}).build()


def test_a_page_picture_of_another_size_is_refused(tmp_path: Path) -> None:
    case = _case(tmp_path, raster=(1280, 2880))
    with pytest.raises(V2PackageError, match="not the size"):
        case.build()
    assert not case.project_root.exists()


@pytest.mark.parametrize("side", ["outgoingEventId", "incomingEventId"])
def test_a_page_clip_cannot_take_part_in_an_applied_transition(
    tmp_path: Path, side: str
) -> None:
    case = _case(tmp_path)
    document, dependencies, manifest = (
        json.loads(path.read_text())
        for path in (case.document_path, case.dependencies_path, case.manifest_path)
    )
    payload = document["activeDraft"]["blocks"][0]["payload"]
    payloads = {payload["payloadId"]: payload}
    (event,) = (e for e in manifest["events"] if "youtubePageComposite" in e)
    transition = {side: event["eventId"], "disposition": "cut_insufficient_handles"}
    manifest["transitions"] = [transition]
    check_page_events(payloads, dependencies, manifest)  # A plain cut is fine.
    transition["disposition"] = "apply"
    with pytest.raises(PagePackageError, match="cannot take part in a transition yet"):
        check_page_events(payloads, dependencies, manifest)


def test_a_changed_package_is_refused_even_when_signed_again(tmp_path: Path) -> None:
    case = _case(tmp_path / "case")
    case.build()

    def part(package: Path, suffix: str) -> Path:
        (path,) = (package / "Media/Page").glob(f"*{suffix}")
        return path

    def move_clip(package: Path) -> None:
        path = part(package, ".comp")
        path.write_text(path.read_text().replace("Size", "Angle", 1))

    def ready(package: Path) -> None:
        (path,) = package.glob("Builds/*/package-verification.json")
        receipt = json.loads(path.read_bytes())
        path.write_bytes(_canonical_json({**receipt, "status": "ready_to_import"}))

    changes: list[tuple[Callable[[Path], object], str]] = [
        (lambda p: part(p, ".png").write_bytes(b"x"), "page or its composition"),
        (lambda p: part(p, ".png").unlink(), "page or its composition"),
        (move_clip, "page or its composition"),
        (
            lambda p: shutil.copy(part(p, ".png"), p / "Media/Page/extra.png"),
            "unrelated artifacts",
        ),
        (ready, "status differs"),
    ]
    for index, (change, reason) in enumerate(changes):
        copy = tmp_path / f"copy-{index}"
        shutil.copytree(case.project_root, copy)
        change(copy)
        _reseal(copy)
        with pytest.raises(V2PackageError, match=reason):
            verify_v2_package(copy)


def _event(**composite: Any) -> Json:
    value: Json = {
        "page": {"raster": {"width": 1920, "height": 4320}},
        "player": {"x": 0, "y": 112, "width": 1280, "height": 720},
        "clip": {"x": 160, "y": 112, "width": 960, "height": 720},
        "framing": {"x": 0, "y": 0, "width": 1280},
        **composite,
    }
    return {
        "sourceRange": {"startFrame": 47, "endFrame": 167},
        "recordRange": {"startFrame": 1000, "endFrame": 1120},
        "youtubePageComposite": value,
    }


def _placed(text: str, name: str, width: int, height: int) -> list[float]:
    """The output rectangle of one merge, from Fusion's center and size."""
    tool = text.split(f" {name} = Merge", 1)[1]
    x, y = re.findall(r"Center = Input \{ Value = \{ (\S+), (\S+) \}", tool)[0]
    (size,) = re.findall(r"Size = Input \{ Value = (\S+), \}", tool)[:1]
    w, h = width * float(size), height * float(size)
    return [float(x) * 1920 - w / 2, (1 - float(y)) * 1080 - h / 2, w, h]


def test_the_composition_places_every_part_where_it_was_compiled() -> None:
    text = page_composition(_event(), (640, 480), (1920, 1080))
    assert _placed(text, "PageMerge", 1920, 4320) == pytest.approx([0, 0, 1920, 4320])
    assert _placed(text, "FillMerge", 1280, 720) == pytest.approx([0, 168, 1920, 1080])
    assert _placed(text, "ClipMerge", 640, 480) == pytest.approx([240, 168, 1440, 1080])
    assert "time + MediaIn1.GlobalIn + 47" in text
    assert "RenderRange = { 0, 119 }" in text
    assert "GlobalRange = { -47, 120 }" in text

    # A denser capture, a cropped framing and a corrected player that is not 16:9.
    text = page_composition(
        _event(
            page={"raster": {"width": 2560, "height": 5760}},
            player={"x": 100, "y": 200, "width": 800, "height": 600},
            clip={"x": 100, "y": 200, "width": 800, "height": 600},
            framing={"x": 100, "y": 50, "width": 960},
        ),
        (640, 480),
        (1920, 1080),
    )
    assert _placed(text, "PageMerge", 2560, 5760) == pytest.approx(
        [-200, -100, 2560, 5760]
    )
    assert "Height = Input { Value = 960, }" in text
    whole = pytest.approx([0, 300, 1600, 1200])
    assert _placed(text, "FillMerge", 1280, 960) == whole
    assert _placed(text, "ClipMerge", 640, 480) == whole


def test_only_a_framing_past_the_page_shows_white() -> None:
    def canvas(**composite: Any) -> str:
        text = page_composition(_event(**composite), (640, 480), (1920, 1080))
        return text.split(" Canvas = Background")[1].split("TopLeftAlpha")[0]

    past = canvas(framing={"x": -579.25, "y": 0, "width": 2438.5}, beyondPage="#FFFFFF")
    assert past.count("Value = 1, }") == 3
    assert canvas().count("Value = 1, }") == 0


def test_shapes_the_recipe_cannot_show_are_refused() -> None:
    with pytest.raises(PagePackageError, match="16:9"):
        page_composition(_event(), (640, 480), (1080, 1920))
    with pytest.raises(PagePackageError, match="changed shape"):
        page_composition(_event(), (1280, 720), (1920, 1080))
