"""Light unit checks for bounded staging and independent inventory inspection."""

import json
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
from PIL import Image
from vera_timeline_agent import article_frame_stage as stage
from vera_timeline_agent import build_compile_stage
from vera_timeline_agent.build_compiler_bridge import BridgeOutput
from vera_timeline_agent.build_composition import FrozenBuildSnapshot
from vera_timeline_agent.build_jobs import BuildJobError, NeedsAction, StageContext
from vera_timeline_agent.build_stage_receipt import canonical_json, hash_file

Staging = tuple[FrozenBuildSnapshot, Path, Path, list[tuple[int, int]]]


@pytest.fixture
def staging(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Staging:
    source = tmp_path / "capture.png"
    Image.new("RGB", (128, 192), (200, 200, 200)).save(source)
    source_digest = hash_file(source)
    root = tmp_path / "build"
    base_dir = root / "job" / "resolving_media"
    base_dir.mkdir(parents=True)
    document, dependencies = (
        tmp_path / "document.json",
        base_dir / "compiler-dependencies.json",
    )
    # Deliberately escaped key: intent detection must parse JSON.
    document.write_text(
        '{"activeDraft":{"blocks":[{"type":"visual_only","payload":'
        '{"articlePresentati\\u006fn":{"captureId":"capture"}}}]}}'
    )
    dependencies.write_bytes(canonical_json({"timeline": {"width": 32, "height": 18}}))
    snapshot = FrozenBuildSnapshot(
        "snap",
        b"",
        "project",
        "studio",
        "build",
        "preview",
        "rev",
        0,
        "head",
        "settings",
        {"document": document, "dependencies": dependencies, "source:asset": source},
        {
            "document": hash_file(document),
            "dependencies": hash_file(dependencies),
            "source:asset": source_digest,
        },
        {},
        root,
    )
    entry: dict[str, Any] = {
        "payloadId": "payload",
        "eventId": "event",
        "mediaReferenceId": "asset",
        "plan": {
            "pin": {
                "captureId": "capture",
                "captureVersion": "rev",
                "rasterDigest": "sha256:" + source_digest,
            },
            "raster": {"width": 128, "height": 192},
            "recordRange": {"startFrame": 17, "endFrame": 138},
            "frameRate": {"numerator": 30000, "denominator": 1001},
            "input": {"groups": []},
        },
    }
    batches: list[tuple[int, int]] = []

    def bridge(
        kind: str,
        doc: Path,
        deps: Path,
        *,
        article_sample: tuple[str, int, int] | None = None,
    ) -> BridgeOutput:
        assert kind == "article-plan" and doc == document and deps == dependencies
        if article_sample:
            payload, first, last = article_sample
            assert payload == entry["payloadId"]
            batches.append((first, last))
            result = {
                "ok": True,
                "entry": entry,
                "samples": [
                    {
                        "recordFrame": frame,
                        "crop": {"x": 0, "y": 0, "width": 1280},
                        "dimOpacity": 0,
                        "featherPageUnits": 0,
                        "boxes": [],
                    }
                    for frame in range(first, last)
                ],
            }
        else:
            result = {"ok": True, "entries": [entry]}
        return BridgeOutput(kind, hash_file(doc), hash_file(deps), {"result": result})

    monkeypatch.setattr(stage, "invoke_bridge", bridge)
    return snapshot, dependencies, base_dir / "article-frames", batches


def test_retained_article_on_accepted_cut_does_not_require_render(
    staging: Staging,
) -> None:
    snapshot, _, _, _ = staging
    document = json.loads(snapshot.build_document.read_bytes())
    block = document["activeDraft"]["blocks"][0]
    block["resolveCut"] = {"clips": []}
    snapshot.build_document.write_bytes(canonical_json(document))
    assert not stage.has_article_intent(snapshot.build_document)
    del block["resolveCut"]
    snapshot.build_document.write_bytes(canonical_json(document))
    assert stage.has_article_intent(snapshot.build_document)


def test_stage_and_inspect_contiguous_frames(staging: Staging) -> None:
    snapshot, dependencies, directory, batches = staging
    assert stage.has_article_intent(snapshot.build_document)
    index = stage.stage_article_frames(
        snapshot, dependencies, directory, renew=lambda: None, verify_only=False
    )
    assert index is not None
    assert batches == [(17, 137), (137, 138)]
    inventory = json.loads(index.read_bytes())
    shot = inventory["shots"][0]
    assert [f["recordFrame"] for f in shot["frames"]] == list(range(17, 138))
    assert shot["frameRate"] == {"numerator": 30000, "denominator": 1001}
    assert (
        stage.stage_article_frames(
            snapshot, dependencies, directory, renew=lambda: None, verify_only=True
        )
        == index
    )
    delivery = stage.verify_article_delivery(
        snapshot, dependencies, directory, renew=lambda: None
    )
    assert delivery == {
        "inventoryHash": "sha256:" + hash_file(index),
        "baseDependenciesHash": "sha256:" + hash_file(dependencies),
        "documentBytesHash": "sha256:" + hash_file(snapshot.build_document),
        "width": 32,
        "height": 18,
        "shots": [
            {
                **{
                    key: shot[key]
                    for key in (
                        "payloadId",
                        "eventId",
                        "mediaReferenceId",
                        "frameRate",
                        "recordRange",
                    )
                },
                **shot["pin"],
                "frameCount": 121,
            }
        ],
    }
    assert batches == [(17, 137), (137, 138)]  # inspection never samples/renders again
    frame = directory / shot["directory"] / "frame-000000.png"
    original = frame.read_bytes()
    frame.write_bytes(original + b"changed")
    with pytest.raises(BuildJobError, match="bytes or clock"):
        stage.stage_article_frames(
            snapshot, dependencies, directory, renew=lambda: None, verify_only=True
        )
    frame.write_bytes(original)
    extra = frame.with_name("frame-000121.png")
    extra.write_bytes(original)
    with pytest.raises(BuildJobError, match="unexpected or missing"):
        stage.stage_article_frames(
            snapshot, dependencies, directory, renew=lambda: None, verify_only=True
        )
    extra.unlink()
    frame.unlink()
    with pytest.raises(BuildJobError, match="missing article frame"):
        stage.stage_article_frames(
            snapshot, dependencies, directory, renew=lambda: None, verify_only=True
        )


def test_stage_refuses_stale_original_and_shared_budget(
    staging: Staging, monkeypatch: pytest.MonkeyPatch
) -> None:
    snapshot, dependencies, directory, batches = staging
    wrong = replace(
        snapshot, input_hashes={**snapshot.input_hashes, "source:asset": "0" * 64}
    )
    with pytest.raises(BuildJobError, match="frozen snapshot"):
        stage.stage_article_frames(
            wrong, dependencies, directory, renew=lambda: None, verify_only=False
        )
    assert not directory.exists() and not batches
    monkeypatch.setattr(stage, "MAX_BUILD_FRAMES", 120)
    with pytest.raises(NeedsAction, match="per-Build"):
        stage.stage_article_frames(
            snapshot, dependencies, directory, renew=lambda: None, verify_only=False
        )
    assert not directory.exists()
    monkeypatch.setattr(stage, "MAX_BUILD_FRAMES", 121)
    monkeypatch.setattr(stage, "MAX_BUILD_BYTES", 1)
    with pytest.raises(NeedsAction, match="storage budget"):
        stage.stage_article_frames(
            snapshot, dependencies, directory, renew=lambda: None, verify_only=False
        )
    assert not directory.exists()


def test_compile_port_rechecks_frames_before_binding(
    staging: Staging, monkeypatch: pytest.MonkeyPatch
) -> None:
    snapshot, dependencies, directory, _ = staging
    context = StageContext(
        "project",
        "job",
        "snap",
        "compiling",
        "key",
        snapshot.write_root,
        1,
        1,
        lambda _: None,
        lambda: None,
    )
    calls: list[Path] = []

    def compiler(
        kind: str, document: Path, derived: Path, *, article_base_dependencies: Path
    ) -> BridgeOutput:
        assert kind == "compile"
        assert document == snapshot.build_document
        assert article_base_dependencies == dependencies
        value = json.loads(derived.read_bytes())
        binding = value.pop("articleFrameDelivery")
        assert value == json.loads(dependencies.read_bytes())
        assert binding["inventoryHash"] == "sha256:" + hash_file(
            directory / "inventory.json"
        )
        assert binding["baseDependenciesHash"] == "sha256:" + hash_file(dependencies)
        assert binding["documentBytesHash"] == "sha256:" + hash_file(document)
        calls.append(derived)
        raise BuildJobError("synthetic compiler failure")

    monkeypatch.setattr(build_compile_stage, "invoke_bridge", compiler)
    port = build_compile_stage.CompileStagePort()
    with pytest.raises(BuildJobError, match="missing regular artifact"):
        port.execute(context, snapshot)
    assert not calls
    index = stage.stage_article_frames(
        snapshot, dependencies, directory, renew=lambda: None, verify_only=False
    )
    with pytest.raises(BuildJobError, match="synthetic compiler failure"):
        port.execute(context, snapshot)
    assert len(calls) == 1
    assert not any(path.exists() for path in port.paths(context, snapshot).values())
    assert index is not None
    shot = json.loads(index.read_bytes())["shots"][0]
    frame = directory / shot["directory"] / "frame-000000.png"
    frame.write_bytes(frame.read_bytes() + b"tampered")
    with pytest.raises(BuildJobError, match="bytes or clock"):
        port.execute(context, snapshot)
    assert len(calls) == 1


def test_package_rejects_malformed_article_binding() -> None:
    from vera_timeline_agent.v2_package import V2PackageError, _validate_inputs

    with pytest.raises(V2PackageError):
        _validate_inputs({}, {"articleFrameDelivery": {}}, {"events": []}, {})
    with pytest.raises(V2PackageError):
        _validate_inputs({}, {}, {"events": [{"articleFrameComposite": {}}]}, {})


def test_article_base_preparation_preserves_legacy_intent(tmp_path: Path) -> None:
    from vera_timeline_agent.media_preparation import MediaTools
    from vera_timeline_agent.prep_media_pages import bind_page_captures

    page = {"width": 100, "height": 300}
    payload = {
        "payloadId": "article",
        "pictureKind": "capture",
        "source": {"kind": "capture_revision", "identity": page},
        "pageFraming": {
            "startPercent": 20,
            "endPercent": 80,
            "target": {"kind": "auto"},
        },
        "articlePresentation": {"captureId": "capture"},
        "framingPolicy": "cover",
    }
    document = {
        "activeDraft": {
            "blocks": [{"type": "visual_only", "id": "block", "payload": payload}]
        }
    }
    deps = {
        "occurrenceResolutions": [{"payloadId": "article", "selectedPage": page}],
        "timeline": {"width": 1920, "height": 1080},
        "authoringDefaults": {},
    }
    old = json.loads(json.dumps(payload))
    report = bind_page_captures(
        document, deps, {}, tmp_path, None, raster_root=tmp_path, tools=MediaTools()
    )
    assert report[0]["status"] == "reused"
    assert payload == {
        **old,
        "framingPolicy": "contain",
        "imageMotion": {"mode": "none"},
    }
    # Legacy-only occurrences continue to refuse the same unmeasured motion.
    del payload["articlePresentation"]
    payload["framingPolicy"] = "cover"
    del payload["imageMotion"]
    with pytest.raises(NeedsAction, match="framing isn't measured"):
        bind_page_captures(
            document, deps, {}, tmp_path, None, raster_root=tmp_path, tools=MediaTools()
        )


def test_article_still_key_equivalence_requires_exact_verified_source(
    staging: Staging, monkeypatch: pytest.MonkeyPatch
) -> None:
    snapshot, dependencies, directory, _ = staging
    original = dependencies.with_name("original.json")
    descriptor = {
        "payloadId": "payload",
        "mediaReferenceId": "asset",
        "sourceSnapshot": {"system": "captured_frame", "contentHash": "source"},
        "selectedPage": {"captureId": "capture"},
        "preparedMediaRequirementKey": "old-key",
    }
    original.write_bytes(canonical_json({"occurrenceResolutions": [descriptor]}))
    snapshot = replace(snapshot, inputs={**snapshot.inputs, "dependencies": original})
    prepared = json.loads(dependencies.read_bytes())
    prepared["occurrenceResolutions"] = [
        {**descriptor, "preparedMediaRequirementKey": "new-key"}
    ]
    dependencies.write_bytes(canonical_json(prepared))
    needs: dict[str, Any] = {
        "ok": True,
        "requirements": [
            {
                "payloadId": "payload",
                "mediaReferenceId": "asset",
                "requirementKey": "old-key",
            }
        ],
    }
    (dependencies.parent / "media-needs.json").write_bytes(canonical_json(needs))
    stage.stage_article_frames(
        snapshot, dependencies, directory, renew=lambda: None, verify_only=False
    )
    context = StageContext(
        "project",
        "job",
        "snap",
        "compiling",
        "key",
        snapshot.write_root,
        1,
        1,
        lambda _: None,
        lambda: None,
    )

    def compiler(
        kind: str, document: Path, derived: Path, *, article_base_dependencies: Path
    ) -> BridgeOutput:
        return BridgeOutput(
            kind,
            hash_file(document),
            hash_file(derived),
            {
                "needs": {
                    "ok": True,
                    "requirements": [
                        {**needs["requirements"][0], "requirementKey": "new-key"}
                    ],
                },
                "result": {"ok": True, "report": {"status": "blocked"}},
            },
        )

    monkeypatch.setattr(build_compile_stage, "invoke_bridge", compiler)
    port = build_compile_stage.CompileStagePort()
    # A legitimate key change reaches the explicit report refusal, not an
    # unrelated temporal-plan mismatch. A changed selectedPage does not.
    with pytest.raises(BuildJobError, match="blocked report"):
        port._checked_compile(context, snapshot)
    original.write_bytes(
        canonical_json(
            {
                "occurrenceResolutions": [
                    {**descriptor, "selectedPage": {"captureId": "other"}}
                ]
            }
        )
    )
    with pytest.raises(BuildJobError, match="temporal plan differs"):
        port._checked_compile(context, snapshot)


def test_package_uses_exact_derived_article_inputs_and_rechecks_inventory(
    staging: Staging,
) -> None:
    from vera_timeline_agent.build_package_stage import PackageStagePort, package_inputs

    snapshot, base, directory, _ = staging
    context = StageContext(
        "project",
        "job",
        "snap",
        "writing_interchange",
        "key",
        snapshot.write_root,
        1,
        1,
        lambda _: None,
        lambda: None,
    )
    port = build_compile_stage.CompileStagePort()
    inputs = package_inputs(context, snapshot)
    assert inputs["baseDependencies"] == base
    assert inputs["dependencies"] == port.paths(context, snapshot)[
        "manifest"
    ].with_name("article-compiler-dependencies.json")
    assert inputs["articleFrameInventory"] == directory / "inventory.json"
    with pytest.raises(BuildJobError, match="missing regular artifact"):
        PackageStagePort._verify_article_inputs(context, snapshot)
    index = stage.stage_article_frames(
        snapshot, base, directory, renew=lambda: None, verify_only=False
    )
    _, delivery, paths = port.verified_inputs(context, snapshot, verify_only=False)
    assert paths["articleDependencies"] == inputs["dependencies"]
    assert paths["articleFrameInventory"] == inputs["articleFrameInventory"]
    assert delivery is not None and index is not None
    assert delivery["inventoryHash"] == "sha256:" + hash_file(index)
    PackageStagePort._verify_article_inputs(context, snapshot)
    derived = inputs["dependencies"]
    original = derived.read_bytes()
    derived.write_bytes(original + b" ")
    with pytest.raises(BuildJobError, match="compiler dependency binding changed"):
        PackageStagePort._verify_article_inputs(context, snapshot)
    derived.write_bytes(original)
    assert index is not None
    shot = json.loads(index.read_bytes())["shots"][0]
    frame = directory / shot["directory"] / "frame-000000.png"
    frame.write_bytes(frame.read_bytes() + b"changed")
    with pytest.raises(BuildJobError, match="bytes or clock"):
        PackageStagePort._verify_article_inputs(context, snapshot)


def test_package_rejects_orphan_article_delivery_on_legacy_document(
    staging: Staging,
) -> None:
    from vera_timeline_agent.build_package_stage import package_inputs

    snapshot, base, directory, _ = staging
    snapshot.build_document.write_text('{"activeDraft":{"blocks":[]}}')
    context = StageContext(
        "project",
        "job",
        "snap",
        "writing_interchange",
        "key",
        snapshot.write_root,
        1,
        1,
        lambda _: None,
        lambda: None,
    )
    inputs = package_inputs(context, snapshot)
    assert inputs["dependencies"] == base
    assert "articleFrameInventory" not in inputs
    directory.mkdir()
    with pytest.raises(BuildJobError, match="unexpected article delivery"):
        package_inputs(context, snapshot)


def test_verified_article_inputs_reject_base_change_during_replan(
    staging: Staging, monkeypatch: pytest.MonkeyPatch
) -> None:
    snapshot, base, directory, _ = staging
    context = StageContext(
        "project",
        "job",
        "snap",
        "compiling",
        "key",
        snapshot.write_root,
        1,
        1,
        lambda _: None,
        lambda: None,
    )
    stage.stage_article_frames(
        snapshot, base, directory, renew=lambda: None, verify_only=False
    )
    original = stage.verify_article_delivery

    def changed(*args: Any, **kwargs: Any) -> dict[str, Any] | None:
        verified = original(*args, **kwargs)
        base.write_bytes(base.read_bytes() + b" ")
        return verified

    monkeypatch.setattr(build_compile_stage, "verify_article_delivery", changed)
    with pytest.raises(BuildJobError, match="base dependencies changed"):
        build_compile_stage.CompileStagePort.verified_inputs(
            context, snapshot, verify_only=False
        )
    assert not build_compile_stage.CompileStagePort.article_input_paths(
        context, snapshot
    )["articleDependencies"].exists()


def test_article_package_copies_and_rechecks_exact_frame_inventory(
    staging: Staging, tmp_path: Path
) -> None:
    from vera_timeline_agent.article_frame_package import article_package_files
    from vera_timeline_agent.v2_package import _copy_artifact, _InputArtifact

    snapshot, base, directory, _ = staging
    index = stage.stage_article_frames(
        snapshot, base, directory, renew=lambda: None, verify_only=False
    )
    delivery = stage.verify_article_delivery(
        snapshot, base, directory, renew=lambda: None
    )
    assert delivery is not None and index is not None
    shot = delivery["shots"][0]
    deps = {**json.loads(base.read_bytes()), "articleFrameDelivery": delivery}
    event = {
        "eventId": shot["eventId"],
        "kind": "primary_visual",
        "provenance": {"payloadId": shot["payloadId"], "sourceId": "source"},
        "recordRange": shot["recordRange"],
        "articleFrameComposite": {
            "inventoryHash": delivery["inventoryHash"],
            "shot": shot,
        },
    }
    manifest: dict[str, Any] = {
        "buildId": "build",
        "timeline": {"width": 32, "height": 18, "frameRate": shot["frameRate"]},
        "sources": [{"id": "source", "mediaReferenceId": "asset"}],
        "events": [event],
    }
    files = article_package_files(manifest, deps, index, base)
    assert len(files) == 123
    root = tmp_path / "package"
    for key, (path, relative, digest) in files.items():
        _copy_artifact(_InputArtifact(key, path, relative, digest, "article"), root)
    packaged_index = root / "Builds/build/Article/inventory.json"
    packaged_base = root / "Builds/build/Article/base-dependencies.json"
    readback = article_package_files(
        manifest, deps, packaged_index, packaged_base, package_root=root
    )
    assert {key: value[1:] for key, value in readback.items()} == {
        key: value[1:] for key, value in files.items()
    }
    # Independent copy, not an alias to a source file.
    frame = next(path for path, _, _ in readback.values() if path.suffix == ".png")
    frame.write_bytes(frame.read_bytes() + b"changed")
    with pytest.raises(BuildJobError, match="sequence file bytes differ"):
        article_package_files(
            manifest, deps, packaged_index, packaged_base, package_root=root
        )
    assert article_package_files(manifest, deps, index, base) == files

    event["recordRange"] = {"startFrame": 18, "endFrame": 139}
    with pytest.raises(BuildJobError, match="exact event"):
        article_package_files(manifest, deps, index, base)
    event["recordRange"] = shot["recordRange"]
    event["provenance"]["sourceId"] = "unrelated"
    with pytest.raises(BuildJobError, match="exact event"):
        article_package_files(manifest, deps, index, base)
    event["provenance"]["sourceId"] = "source"
    manifest["events"].append(event)
    with pytest.raises(BuildJobError, match="coverage"):
        article_package_files(manifest, deps, index, base)


def test_article_view_and_otio_use_the_complete_sequence_not_the_original(
    staging: Staging, tmp_path: Path
) -> None:
    import copy

    import opentimelineio as otio  # type: ignore[import-untyped]
    from vera_timeline_agent import v2_package as package
    from vera_timeline_agent.article_frame_package import article_package_files
    from vera_timeline_agent.ordinary_pdf_package import replaced_source_ids
    from vera_timeline_agent.workflow_v2 import WorkflowV2Error, _validate_view

    snapshot, base, directory, _ = staging
    index = stage.stage_article_frames(
        snapshot, base, directory, renew=lambda: None, verify_only=False
    )
    delivery = stage.verify_article_delivery(
        snapshot, base, directory, renew=lambda: None
    )
    assert delivery is not None and index is not None
    shot = delivery["shots"][0]
    deps = {**json.loads(base.read_bytes()), "articleFrameDelivery": delivery}
    event = {
        "eventId": shot["eventId"],
        "trackId": "visual",
        "kind": "primary_visual",
        "provenance": {"payloadId": shot["payloadId"], "sourceId": "source"},
        "recordRange": shot["recordRange"],
        "sourceRange": {"startFrame": 0, "endFrame": 1},
        "pictureTreatment": {"kind": "still_frame", "framingPolicy": "contain"},
        "articleFrameComposite": {
            "inventoryHash": delivery["inventoryHash"],
            "shot": shot,
        },
    }
    manifest: dict[str, Any] = {
        "id": "manifest",
        "buildId": "build",
        "timeline": {
            "width": 32,
            "height": 18,
            "frameRate": shot["frameRate"],
            "startFrame": 0,
            "durationFrames": 150,
        },
        "tracks": [{"id": "visual", "name": "Visual", "index": 1, "kind": "video"}],
        "composition": {},
        "sources": [{"id": "source", "mediaReferenceId": "asset"}],
        "events": [event],
    }
    files = article_package_files(manifest, deps, index, base)
    artifacts = {
        key: package._InputArtifact(key, path, relative, digest, "article")
        for key, (path, relative, digest) in files.items()
    }
    assert replaced_source_ids(manifest) == {"source"}
    view = package._delivery_view(manifest, deps, {}, artifacts, document={}, report={})
    (source,) = view["sources"]
    assert source["kind"] == "article_sequence"
    assert source["id"] == event["eventId"]
    assert source["path"].endswith("-000000.png")
    assert view["events"][0]["sourceRange"] == {"startFrame": 0, "durationFrames": 121}
    assert view["events"][0]["recordRange"] == {"startFrame": 17, "durationFrames": 121}
    timeline = package._build_otio(view, "manifest", "build", manifest, {}, artifacts)
    first_gap, clip, last_gap = timeline.tracks[0]
    assert first_gap.duration().to_frames() == 17
    assert last_gap.duration().to_frames() == 12
    assert isinstance(clip.media_reference, otio.schema.ImageSequenceReference)
    assert clip.media_reference.start_frame == 0
    assert clip.media_reference.frame_step == 1
    assert clip.media_reference.frame_zero_padding == 6
    assert clip.media_reference.rate == 30000 / 1001
    assert clip.source_range.duration.to_frames() == 121
    otio_path = tmp_path / package.OTIO_FILENAME
    otio.adapters.write_to_file(timeline, str(otio_path))
    package._verify_otio(tmp_path, manifest, view, {}, artifacts)
    clip.media_reference.start_frame = 1
    otio.adapters.write_to_file(timeline, str(otio_path))
    with pytest.raises(package.V2PackageError, match="article sequence"):
        package._verify_otio(tmp_path, manifest, view, {}, artifacts)
    changed = copy.deepcopy(view)
    changed["sources"][0]["contentHash"] = "sha256:" + "0" * 64
    with pytest.raises(package.V2PackageError, match="different sequence source"):
        package._validate_delivery_view(
            manifest, deps, changed, {}, artifacts, document={}, report={}
        )
    changed = copy.deepcopy(view)
    changed["events"][0]["sourceRange"]["durationFrames"] = 120
    with pytest.raises(package.V2PackageError, match="exact v2 manifest projection"):
        package._validate_delivery_view(
            manifest, deps, changed, {}, artifacts, document={}, report={}
        )
    # Explicit refusal even if a crafted view tries to reuse a bare source.
    with pytest.raises(WorkflowV2Error, match="exact-clock native qualification"):
        _validate_view(changed, manifest, tmp_path, {})
