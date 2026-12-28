"""Light unit checks for bounded staging and independent inventory inspection."""

import json
from dataclasses import replace

import pytest
from PIL import Image
from vera_timeline_agent import article_frame_stage as stage
from vera_timeline_agent.build_compiler_bridge import BridgeOutput
from vera_timeline_agent.build_composition import FrozenBuildSnapshot
from vera_timeline_agent.build_jobs import BuildJobError, NeedsAction
from vera_timeline_agent.build_stage_receipt import canonical_json, hash_file


@pytest.fixture
def staging(tmp_path, monkeypatch):
    source = tmp_path / "capture.png"
    Image.new("RGB", (128, 192), (200, 200, 200)).save(source)
    source_digest = hash_file(source)
    document, dependencies = tmp_path / "document.json", tmp_path / "deps.json"
    # Deliberately escaped key: intent detection must parse JSON.
    document.write_text(
        '{"activeDraft":{"blocks":[{"type":"visual_only","payload":'
        '{"articlePresentati\\u006fn":{"captureId":"capture"}}}]}}'
    )
    dependencies.write_bytes(canonical_json({"timeline": {"width": 32, "height": 18}}))
    root = tmp_path / "build"
    root.mkdir()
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
    entry = {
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
    batches = []

    def bridge(kind, doc, deps, *, article_sample=None):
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
    return snapshot, dependencies, root / "article-frames", batches


def test_stage_and_inspect_contiguous_frames(staging):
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


def test_stage_refuses_stale_original_and_shared_budget(staging, monkeypatch):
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
