"""Webpage captures from saved selection to a package and a fake Resolve import.

The fakes model the public Resolve calls only. Pixels, save/close/reopen and the
native zoom itself still need the real application (#319).
"""

from __future__ import annotations

import copy
import hashlib
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import opentimelineio as otio  # type: ignore[import-untyped]
import pytest
from PIL import Image
from vera_timeline_agent import (
    prep_media,
    prep_media_inputs,
    v2_package,
    workflow_v2,
)
from vera_timeline_agent.build_jobs import BuildJobError, NeedsAction
from vera_timeline_agent.build_timeline_once import (
    BuildOptions,
    StageTimings,
    compile_prepared,
    package_compiled,
)
from vera_timeline_agent.media_preparation import MediaTools
from vera_timeline_agent.narration.models import canonical_json_bytes, identity_hash
from vera_timeline_agent.native_image_motion import DEFAULT_IMAGE_MOTION
from vera_timeline_agent.prep_media_pages import (
    page_occurrences,
    prepare_page_captures,
    resolve_page_motion,
)

_FIXTURE = (
    Path(__file__).parent / "data/authoring_v2/issue_173/compiler/"
    "visual-only-capture-still-25fps-default.input.golden.json"
)
_NONE = {"mode": "none"}
_AUTO = {"startPercent": 0, "endPercent": 100, "target": {"kind": "auto"}}


def _id(number: int) -> str:
    return f"00000000-0000-4000-8000-{number:012d}"


class _Case:
    """One saved script, its host handoff and the frozen compiler inputs."""

    def __init__(self, root: Path) -> None:
        fixture = json.loads(_FIXTURE.read_bytes())
        self.document = fixture["document"]
        self.dependencies = fixture["dependencies"]
        self.dependencies.update(occurrenceResolutions=[], preparedMedia=[])
        self.project = root / "project"
        self.inputs = root / "inputs"
        self.inputs.mkdir()
        self.root = root
        self.payload = self.document["activeDraft"]["blocks"][0]["payload"]
        self.payload_id = self.payload["payloadId"]
        self.entry: dict[str, Any] = {}

    def capture(self, revision: int, color: str = "#224466") -> dict[str, Any]:
        """Select a full-size capture the way the authoring service saves it."""
        folder = self.project / "Media" / "Pinned Page Captures" / str(revision)
        folder.mkdir(parents=True)
        path = folder / "capture.png"
        Image.new("RGB", (3840, 2160), color).save(path)
        digest = "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()
        identity = {
            "schema": "vera.local-page-capture.v1",
            "projectId": self.document["projectId"],
            "captureId": _id(100),
            "revisionId": _id(200 + revision),
            "artifactId": _id(300 + revision),
            "rasterDigest": digest,
            "byteLength": path.stat().st_size,
            "provenanceId": _id(400 + revision),
            "provenanceDigest": "sha256:" + "b" * 64,
            "profileId": _id(500),
            "profileVersion": 2,
            "profileDigest": "sha256:" + "c" * 64,
            "settingsDigest": "sha256:" + "d" * 64,
            "width": 3840,
            "height": 2160,
            "viewportWidth": 1920,
            "viewportHeight": 1080,
            "deviceScaleFactor": 2,
            "region": {"x": 0, "y": 0, "width": 3840, "height": 2160},
            "committedAt": "2026-12-01T00:00:00.000Z",
            "warningCodes": [],
            "status": "ready",
        }
        self.payload.update(
            framingPolicy="contain",
            pageFraming=copy.deepcopy(_AUTO),
            source={
                "kind": "capture_revision",
                "captureId": identity["captureId"],
                "revisionId": identity["revisionId"],
                "identity": identity,
            },
        )
        self.entry = {
            "payloadId": self.payload_id,
            "label": "Pinned Page",
            "status": "ready",
            "reason": None,
            "captureId": identity["captureId"],
            "revisionId": identity["revisionId"],
            "rasterPath": str(path),
            "rasterDigest": digest,
            "authoredSourceDigest": identity_hash(self.payload["source"]),
        }
        return identity

    def handoff(self) -> dict[str, Any]:
        return {
            "schemaVersion": "page-capture-handoff/v1",
            "projectId": self.document["projectId"],
            "documentId": self.document["id"],
            "contentHash": self.document["liveContentHash"],
            "captures": [self.entry],
        }

    def prepare(self, handoff: dict[str, Any] | None = None) -> Path:
        script = self.root / "script.json"
        script.write_bytes(canonical_json_bytes(self.document))
        for name, value in (
            ("compiler-dependencies.json", self.dependencies),
            ("page-captures.json", handoff or self.handoff()),
        ):
            (self.inputs / name).write_bytes(canonical_json_bytes(value))
        return prep_media.prepare_project(
            script,
            self.inputs,
            self.project,
            acquire=lambda _: None,
            narration=lambda *_: None,
            tools=MediaTools(),
            report=lambda _: None,
        )


@pytest.fixture
def case(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> _Case:
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    (tmp_path / "project").mkdir()
    return _Case(tmp_path)


def _package(prepared: Path, output: Path) -> workflow_v2.VerifiedPackageV2:
    timings = StageTimings()
    compiled = compile_prepared(
        BuildOptions(script=prepared / "script.json", output=output, inputs=prepared),
        timings=timings,
    )
    return package_compiled(compiled, timings=timings)[0]


def _clips(package: workflow_v2.VerifiedPackageV2) -> list[Any]:
    timeline = otio.adapters.read_from_file(
        str(package.root / "Builds" / package.manifest["buildId"] / "timeline.otio")
    )
    return [
        item
        for track in timeline.tracks
        for item in track
        if isinstance(item, otio.schema.Clip)
    ]


def _import(
    package: workflow_v2.VerifiedPackageV2, media_path: Path, *, zoom: bool
) -> Any:
    """Drive the real adapter against fake public Resolve objects."""
    event = package.view["events"][0]
    record = event["recordRange"]
    media = SimpleNamespace(
        GetMediaId=lambda: "page-media", GetClipProperty=lambda _name: str(media_path)
    )
    markers: dict[int, Any] = {}
    clip = SimpleNamespace(
        GetStart=lambda _relative: record["startFrame"],
        GetDuration=lambda _relative: record["durationFrames"],
        GetMediaPoolItem=lambda: media,
        GetProperties=lambda: {
            "DynamicZoomEnabled": zoom,
            "Scaling": 3 if zoom else 2,
        },
        AddMarker=lambda *_: True,
    )
    timeline = SimpleNamespace(
        GetName=lambda: "Page",
        GetUniqueId=lambda: "timeline-uid",
        GetMediaPoolItem=lambda: None,
        GetStartFrame=lambda: 0,
        GetEndFrame=lambda: record["startFrame"] + record["durationFrames"],
        GetTrackCount=lambda kind: sum(
            track["kind"] == kind for track in package.view["tracks"]
        ),
        GetItemListInTrack=lambda kind, index: (
            [clip]
            if any(
                (track["id"], track["kind"], track["index"])
                == (event["trackId"], kind, index)
                for track in package.view["tracks"]
            )
            else []
        ),
        GetMarkers=lambda: dict(markers),
        DeleteMarkerAtFrame=lambda frame: markers.pop(frame, None) is not None,
        SetTrackName=lambda *_: True,
        GetTrackName=lambda kind, index: next(
            track["name"]
            for track in package.view["tracks"]
            if (track["kind"], track["index"]) == (kind, index)
        ),
    )
    imported: list[str] = []

    def import_timeline(path: str, _options: Any) -> Any:
        imported.append(path)
        return timeline

    folder = SimpleNamespace(
        GetUniqueId=lambda: "root",
        GetClipList=lambda: [media],
        GetSubFolderList=lambda: [],
    )
    adapter: Any = workflow_v2.PublicResolveAdapter.__new__(
        workflow_v2.PublicResolveAdapter
    )
    adapter.pool = SimpleNamespace(
        ImportTimelineFromFile=import_timeline, GetRootFolder=lambda: folder
    )
    adapter.resolve = SimpleNamespace(SCALE_FIT="fit", SCALE_CROP="crop")
    adapter.project = SimpleNamespace(
        GetTimelineCount=lambda: len(imported), SetCurrentTimeline=lambda _: True
    )
    adapter.timeline = adapter.expected_timeline_id = None
    for name in ("events", "stamps", "properties", "source_ranges"):
        setattr(adapter, f"expected_{name}", {})
    adapter.media_by_source, adapter.media_id_by_source = {}, {}
    adapter._v2_root = package.root
    adapter.assert_current_target = lambda: None
    plan = workflow_v2._verify_native_otio_plan(package)
    adapter.import_verified_otio(plan, package.view, "Page")
    assert imported == [str(plan)]
    return adapter


@pytest.mark.slow
@pytest.mark.parametrize("none", [False, True])
def test_saved_capture_is_packaged_and_imported_for_its_exact_range(
    case: _Case, none: bool
) -> None:
    identity = case.capture(1)
    if none:
        case.payload["imageMotion"] = _NONE
    script_before = canonical_json_bytes(case.document)
    prepared = case.prepare()
    assert (case.root / "script.json").read_bytes() == script_before

    package = _package(prepared, case.root / "build")
    source = package.manifest["sources"][0]
    assert source["selectedPage"] == identity
    event = package.view["events"][0]
    delivered = package.root / package.view["sources"][0]["path"]
    assert delivered.read_bytes() == Path(case.entry["rasterPath"]).read_bytes()
    treatment = event["pictureTreatment"]
    assert (treatment["framingPolicy"], treatment["imageMotion"]) == (
        ("contain", _NONE) if none else ("cover", DEFAULT_IMAGE_MOTION)
    )

    frames = package.manifest["timeline"]["durationFrames"]
    assert event["recordRange"] == {"startFrame": 0, "durationFrames": frames}
    (clip,) = _clips(package)
    assert clip.source_range.duration.value == frames
    zoom = clip.effects[0].metadata["Resolve_OTIO"]
    assert (zoom["Type"], zoom["Enabled"]) == (59, not none)

    adapter = _import(package, delivered, zoom=not none)
    assert adapter.expected_properties[event["id"]] == {
        "DynamicZoomEnabled": not none,
        "Scaling": 2 if none else 3,
    }
    with pytest.raises(workflow_v2.WorkflowV2Error):
        _import(package, case.root / "another-capture.png", zoom=not none)


@pytest.mark.slow
def test_recapture_makes_new_inputs_and_leaves_the_earlier_build_alone(
    case: _Case,
) -> None:
    case.capture(1)
    first = case.prepare()
    assert case.prepare() == first
    before = {path.name: path.read_bytes() for path in first.iterdir()}

    def source_ids(prepared: Path) -> set[str]:
        rows = json.loads((prepared / "compiler-dependencies.json").read_bytes())
        return {row["mediaReferenceId"] for row in rows["occurrenceResolutions"]}

    case.capture(2)  # Same bytes, but a different saved observation.
    same_bytes = case.prepare()
    case.capture(3, "#ffffff")
    changed = case.prepare()
    assert len(source_ids(first) | source_ids(same_bytes) | source_ids(changed)) == 3
    assert {path.name: path.read_bytes() for path in first.iterdir()} == before
    pages = [
        _package(path, case.root / f"build-{index}").manifest["sources"][0]
        for index, path in enumerate((first, same_bytes, changed))
    ]
    assert [page["selectedPage"]["revisionId"] for page in pages] == [
        _id(201),
        _id(202),
        _id(203),
    ]
    assert pages[0]["originalHash"] == pages[1]["originalHash"]
    assert pages[0]["originalHash"] != pages[2]["originalHash"]


def test_a_stale_or_different_capture_is_refused(case: _Case) -> None:
    case.capture(1)
    old_entry = case.entry
    handoff = case.handoff()
    with pytest.raises(NeedsAction, match="script changed"):
        case.prepare({**handoff, "contentHash": "sha256:" + "0" * 64})
    with pytest.raises(ValueError, match="doesn't match"):
        case.prepare({**handoff, "captures": []})
    with pytest.raises(ValueError, match="invalid capture entry"):
        case.prepare({**handoff, "captures": [old_entry, old_entry]})
    # Same bytes and same script stamp; only the saved revision moved on.
    case.capture(2)
    with pytest.raises(ValueError, match="isn't its saved selection"):
        case.prepare({**handoff, "captures": [old_entry]})
    assert not (case.project / "Media" / "Build Inputs").exists()


def test_saved_source_digest_matches_the_capture_service() -> None:
    # The same literal is written by packages/public-page-capture (prep-media.test.ts).
    source = {
        "kind": "url",
        "url": "https://www.example.org/articles/vera?edition=1",
    }
    assert identity_hash(source) == (
        "sha256:4c27542a2b2582289ad58d45823603d5ea10198c5a85b8cf90be58ee6c315b91"
    )


def test_missing_or_altered_capture_bytes_are_refused(case: _Case) -> None:
    case.capture(1)
    outside = case.root / "outside.png"
    raster = Path(case.entry["rasterPath"])
    outside.write_bytes(raster.read_bytes())
    entry = dict(case.entry)
    case.entry = {**entry, "rasterPath": str(outside)}
    with pytest.raises(ValueError, match="outside the project"):
        case.prepare()
    case.entry = entry
    raster.write_bytes(b"\0" * raster.stat().st_size)
    with pytest.raises(ValueError, match="changed on disk"):
        case.prepare()
    raster.unlink()
    with pytest.raises(NeedsAction, match="missing"):
        case.prepare()


def test_a_verified_pdf_delivery_takes_precedence_over_a_capture_handoff(
    case: _Case,
) -> None:
    selection = case.capture(1)
    case.dependencies["ordinaryPdfDeliveries"] = [{"payloadId": case.payload_id}]
    case.dependencies["occurrenceResolutions"] = [
        {"payloadId": case.payload_id, "selectedPage": selection}
    ]
    # This stage runs after the PDF artifacts have been verified. The competing
    # single-raster path must neither read its file nor change the PDF inputs.
    Path(case.entry["rasterPath"]).unlink()
    handoff = case.inputs / "page-captures.json"
    handoff.write_bytes(canonical_json_bytes(case.handoff()))
    before = copy.deepcopy((case.document, case.dependencies))
    media_paths: dict[str, Any] = {}

    rows = prepare_page_captures(
        case.document,
        case.dependencies,
        media_paths,
        case.project / "Media",
        handoff,
        tools=MediaTools(),
    )
    assert rows == []
    assert (case.document, case.dependencies) == before
    assert media_paths == {}


def test_frozen_local_article_is_requested_without_legacy_cues(case: _Case) -> None:
    from vera_timeline_agent.build_agent_service import _freeze_page_inputs

    source = case.capture(1)
    case.payload["articlePresentation"] = {
        "captureId": source["captureId"],
        "captureVersion": source["revisionId"],
        "rasterDigest": source["rasterDigest"],
        "frames": [],
        "groups": [],
    }
    digest = identity_hash("local article submission")
    manifest = {
        "documentJson": canonical_json_bytes(case.document).decode(),
        "snapshotDigest": digest,
    }

    def read_page(payload_id: str) -> dict[str, Any]:
        assert payload_id == case.payload_id
        return {
            "snapshotDigest": digest,
            "pageInputs": {"projectRoot": str(case.project), "handoff": case.handoff()},
        }

    bound, files = _freeze_page_inputs(
        manifest, canonical_json_bytes(case.dependencies), case.inputs, read_page
    )
    (descriptor,) = json.loads(bound)["occurrenceResolutions"]
    assert descriptor["selectedPage"] == source
    assert (
        files[f"source:{descriptor['mediaReferenceId']}"].read_bytes()
        == Path(case.entry["rasterPath"]).read_bytes()
    )


def test_a_page_without_its_verified_capture_is_refused(case: _Case) -> None:
    case.capture(1)
    script = case.root / "script.json"
    script.write_bytes(canonical_json_bytes(case.document))
    (case.inputs / "compiler-dependencies.json").write_bytes(
        canonical_json_bytes(case.dependencies)
    )
    with pytest.raises(NeedsAction, match="prepare the page captures first"):
        prep_media.prepare_project(
            script,
            case.inputs,
            case.project,
            acquire=lambda _: None,
            narration=lambda *_: None,
            report=lambda _: None,
        )


@pytest.mark.slow
@pytest.mark.parametrize("status", ["ready", "pending", "failed", "review_required"])
def test_a_page_address_builds_its_capture_or_a_labelled_slate(
    case: _Case, status: str
) -> None:
    case.capture(1)
    case.payload.pop("pageFraming")
    case.payload["source"] = {"kind": "url", "url": "https://example.org/story"}
    case.entry.update(
        label="https://example.org/story",
        status=status,
        authoredSourceDigest=identity_hash(case.payload["source"]),
    )
    if status != "ready":
        case.entry.update(
            reason="Webpage capture has not completed",
            rasterPath=None,
            rasterDigest=None,
        )
    prepared = case.prepare()
    report = json.loads((prepared / "prep-media.json").read_bytes())["pageCaptures"]
    assert report == [
        {key: case.entry[key] for key in ("payloadId", "status", "reason")}
    ]
    package = _package(prepared, case.root / "build")
    event = package.manifest["events"][0]
    if status == "ready":
        assert event["kind"] == "primary_visual"
        assert "selectedPage" not in package.manifest["sources"][0]
        assert event["pictureTreatment"]["imageMotion"] == DEFAULT_IMAGE_MOTION
    else:
        assert event["kind"] == "placeholder"
        assert "https://example.org/story" in event["pictureTreatment"]["text"]


def test_narrated_and_overlay_pages_use_the_compiler_owners() -> None:
    fixture = json.loads(
        _FIXTURE.with_name("narrated-image-still-holds.input.golden.json").read_bytes()
    )
    (row,) = fixture["document"]["activeDraft"]["blocks"]
    visuals = [
        *(slot["payload"] for slot in row["primaryVisualSequence"]["slots"]),
        *(overlay["payload"] for overlay in row["overlayEvents"]),
    ]
    for payload in visuals:
        payload.update(
            pictureKind="capture", source={"kind": "url", "url": "https://example.org"}
        )
    owners = {
        item["payloadId"]: item["owner"]
        for item in fixture["dependencies"]["occurrenceResolutions"]
    }
    found = {
        payload["payloadId"]: owner
        for payload, owner in page_occurrences(fixture["document"])
    }
    assert found == owners
    assert {owner["kind"] for owner in found.values()} == {
        "primary_slot",
        "overlay_event",
    }
    # A row recut in Resolve no longer compiles its own visuals.
    row["resolveCut"] = {"accepted": True}
    assert page_occurrences(fixture["document"]) == []


def test_a_project_none_never_uncrops_a_filled_tall_page() -> None:
    payload = {"payloadId": _id(1), "framingPolicy": "cover", "pageFraming": _AUTO}
    with pytest.raises(NeedsAction, match="cropped"):
        resolve_page_motion(payload, TALL, HD, _NONE)


HD = (1920, 1080)
PAGE = (3840, 2160)
TALL = (3840, 4320)


@pytest.mark.parametrize(
    ("change", "raster", "default", "expected"),
    [
        ({}, PAGE, None, ("cover", DEFAULT_IMAGE_MOTION)),
        ({}, TALL, None, ("cover", DEFAULT_IMAGE_MOTION)),
        ({}, PAGE, _NONE, ("contain", _NONE)),
        ({"imageMotion": _NONE}, TALL, None, ("contain", _NONE)),
        (
            {"imageMotion": DEFAULT_IMAGE_MOTION},
            PAGE,
            _NONE,
            ("cover", DEFAULT_IMAGE_MOTION),
        ),
        (
            {"pageFraming": {**_AUTO, "endPercent": 0}},
            PAGE,
            None,
            ("contain", _NONE),
        ),
    ],
)
def test_saved_framing_resolves_to_measured_motion(
    change: dict[str, Any],
    raster: tuple[int, int],
    default: dict[str, Any] | None,
    expected: tuple[str, dict[str, Any]],
) -> None:
    payload = {"payloadId": _id(1), "framingPolicy": "contain", "pageFraming": _AUTO}
    assert resolve_page_motion({**payload, **change}, raster, HD, default) == expected


@pytest.mark.parametrize(
    ("change", "raster", "message"),
    [
        ({"pageFraming": {**_AUTO, "startPercent": 20}}, PAGE, "framing"),
        (
            {"pageFraming": {**_AUTO, "target": {"kind": "group", "groupId": _id(2)}}},
            PAGE,
            "framing",
        ),
        ({"pageFraming": {**_AUTO, "endPercent": 0}}, TALL, "cropped"),
        ({"imageMotion": _NONE, "framingPolicy": "cover"}, TALL, "cropped"),
        ({"imageMotion": {**DEFAULT_IMAGE_MOTION, "easing": "ease_in"}}, PAGE, "zoom"),
        (
            {
                "pageFraming": {**_AUTO, "startPercent": 20},
                "imageMotion": DEFAULT_IMAGE_MOTION,
            },
            PAGE,
            "framing",
        ),
        (
            {
                "pageFraming": {**_AUTO, "endPercent": 0},
                "imageMotion": DEFAULT_IMAGE_MOTION,
            },
            PAGE,
            "disagree",
        ),
        ({}, (4000, 1000), "wider than the video"),
    ],
)
def test_unmeasured_framing_is_refused_by_name(
    change: dict[str, Any], raster: tuple[int, int], message: str
) -> None:
    payload = {"payloadId": _id(1), "framingPolicy": "contain", "pageFraming": _AUTO}
    with pytest.raises(NeedsAction, match=message) as refusal:
        resolve_page_motion({**payload, **change}, raster, HD, None)
    assert _id(1) in str(refusal.value)


@pytest.mark.slow
def test_a_package_never_drops_unresolved_page_framing(
    case: _Case, monkeypatch: pytest.MonkeyPatch
) -> None:
    case.capture(1)
    # A caller that skips the resolver leaves the saved zoom unread.
    monkeypatch.setattr(
        "vera_timeline_agent.prep_media_pages.resolve_page_motion",
        lambda *_: ("contain", _NONE),
    )
    prepared = case.prepare()
    script = json.loads((prepared / "script.json").read_bytes())
    script["activeDraft"]["blocks"][0]["payload"].pop("imageMotion")
    script.pop("liveContentHash")
    script["liveContentHash"] = v2_package._compiler_hash(script)
    dependencies = json.loads((prepared / "compiler-dependencies.json").read_bytes())
    dependencies["document"]["contentHash"] = script["liveContentHash"]
    (prepared / "script.json").write_bytes(canonical_json_bytes(script))
    (prepared / "compiler-dependencies.json").write_bytes(
        canonical_json_bytes(dependencies)
    )
    with pytest.raises(BuildJobError) as refusal:
        _package(prepared, case.root / "build")
    assert "Page framing or cues" in str(refusal.value.__cause__)
