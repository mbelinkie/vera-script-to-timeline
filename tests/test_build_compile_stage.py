"""Compiler v2 bridge consumes prepared media and preserves golden behavior."""

import json
from pathlib import Path

import pytest
from vera_timeline_agent.build_compiler_bridge import BlockedBuildReport, invoke_bridge
from vera_timeline_agent.build_jobs import BuildJobError
from vera_timeline_agent.build_stage_receipt import hash_file

ROOT = Path(__file__).parent / "data/authoring_v2/issue_173/compiler"


@pytest.mark.parametrize(
    "name",
    ["selected-clip-ntsc", "narrated-image-still-holds", "reuse-nonzero-inpoint"],
)
def test_actual_v2_compile_bridge_produces_ready_manifest_and_report(
    tmp_path: Path, name: str
) -> None:
    fixture = json.loads((ROOT / f"{name}.input.golden.json").read_bytes())
    document, dependencies = tmp_path / "document.json", tmp_path / "dependencies.json"
    document.write_text(json.dumps(fixture["document"]))
    dependencies.write_text(json.dumps(fixture["dependencies"]))
    compile = invoke_bridge("compile", document, dependencies)
    requirements = invoke_bridge("needs", document, dependencies)
    assert compile.needs == requirements.needs
    assert compile.result["report"]["status"] == "ready"
    assert json.loads(compile.result["manifestJson"]) == compile.result["manifest"]
    assert json.loads(compile.result["reportJson"]) == compile.result["report"]
    assert len(compile.needs["requirements"]) >= 1


def test_blocked_compiler_never_becomes_a_usable_package(tmp_path: Path) -> None:
    fixture = json.loads((ROOT / "selected-clip-ntsc.input.golden.json").read_bytes())
    fixture["dependencies"]["preparedMedia"] = []
    doc, deps = tmp_path / "doc.json", tmp_path / "deps.json"
    doc.write_text(json.dumps(fixture["document"]))
    deps.write_text(json.dumps(fixture["dependencies"]))
    with pytest.raises(
        BuildJobError, match=r"compiler report is not ready|v2 compile refused"
    ):
        invoke_bridge("compile", doc, deps)
    assert invoke_bridge("needs", doc, deps).needs["ok"] is True


def test_article_plan_bridge_pins_inputs_without_claiming_delivery(
    tmp_path: Path,
) -> None:
    fixture = json.loads(
        (ROOT / "narrated-image-still-holds.input.golden.json").read_bytes()
    )
    doc, deps = tmp_path / "doc.json", tmp_path / "deps.json"
    doc.write_text(json.dumps(fixture["document"]))
    deps.write_text(json.dumps(fixture["dependencies"]))
    plan = invoke_bridge("article-plan", doc, deps)
    assert plan.result == {"ok": True, "entries": []}
    fixture["dependencies"]["document"]["contentHash"] = "sha256:" + "0" * 64
    deps.write_text(json.dumps(fixture["dependencies"]))
    with pytest.raises(BuildJobError, match="v2 article-plan refused"):
        invoke_bridge("article-plan", doc, deps)


def test_article_sample_bridge_renders_exact_frozen_capture(tmp_path: Path) -> None:
    import hashlib
    from io import BytesIO

    from PIL import Image
    from vera_timeline_agent.article_frame_render import ArticleFrameRenderer

    fixture = json.loads(
        (ROOT / "narrated-image-still-holds.input.golden.json").read_bytes()
    )
    document, dependencies = fixture["document"], fixture["dependencies"]
    block = document["activeDraft"]["blocks"][0]
    block["overlayEvents"] = []
    payload = block["primaryVisualSequence"]["slots"][0]["payload"]

    def uid(n: int) -> str:
        return f"00000000-0000-4000-8000-{n:012d}"

    page = Image.new("RGB", (128, 192), (200, 200, 200))
    buffer = BytesIO()
    page.save(buffer, format="PNG")
    raw = buffer.getvalue()
    digest = "sha256:" + hashlib.sha256(raw).hexdigest()
    source = {
        "kind": "research_page_revision",
        "researchProjectId": uid(800),
        "sourceId": uid(801),
        "pageId": uid(802),
        "revision": 1,
        "revisionHash": "sha256:" + "a" * 64,
        "captureId": uid(803),
        "rasterDigest": digest,
        "width": 128,
        "height": 192,
    }
    token = block["tokens"][0]
    anchor = {
        "blockId": block["id"],
        "tokenId": token["id"],
        "affinity": "before",
        "quotedWord": token["value"],
        "anchorVersion": block["version"],
    }
    payload.update(
        pictureKind="capture",
        source=source,
        pageFraming={"startPercent": 0, "endPercent": 100, "target": {"kind": "auto"}},
        pagePin={
            "schema": "vera.page-placement-pin.v1",
            "placementId": payload["payloadId"],
            "pageId": source["pageId"],
            "revision": 1,
            "revisionHash": source["revisionHash"],
            "captureId": source["captureId"],
            "cuedGroupIds": [],
            "placementVersion": 1,
        },
        articlePresentation={
            "captureId": source["captureId"],
            "captureVersion": source["revisionHash"],
            "rasterDigest": digest,
            "frames": [
                {
                    "id": uid(804),
                    "first": anchor,
                    "last": anchor,
                    "crop": {"x": 0, "y": 0, "width": 1280},
                    "outgoing": "ease",
                }
            ],
            "groups": [],
        },
    )
    descriptor = dependencies["occurrenceResolutions"][0]
    descriptor["selectedPage"] = source
    descriptor["sourceSnapshot"]["contentHash"] = digest
    descriptor["logicalSourceBounds"]["endFrame"] = 1
    descriptor["sourceFrameMap"]["decodedPackageFrameCount"] = 1
    binding = dependencies["preparedMedia"][0]
    binding["selectedPage"] = source
    binding["originalSource"]["contentHash"] = digest
    binding["derivation"]["sourceHash"] = digest
    binding["timeMapping"]["sourceFrameMap"] = descriptor["sourceFrameMap"]
    dependencies["occurrenceResolutions"] = [descriptor]
    dependencies["preparedMedia"] = [binding]
    doc, deps = tmp_path / "doc.json", tmp_path / "deps.json"
    doc.write_text(json.dumps(document))
    deps.write_text(json.dumps(dependencies))
    plan = invoke_bridge("article-plan", doc, deps).result["entries"][0]
    start = plan["plan"]["recordRange"]["startFrame"]
    batch = invoke_bridge(
        "article-plan",
        doc,
        deps,
        article_sample=(payload["payloadId"], start, start + 2),
    ).result
    assert batch["entry"] == plan
    renderer = ArticleFrameRenderer(raw, plan["plan"], (128, 72))
    for sample in batch["samples"]:
        rendered = Image.open(BytesIO(renderer.render(sample)))
        assert rendered.size == (128, 72)
        assert rendered.getpixel((64, 36)) == (200, 200, 200)
    # The pure compiler boundary must pin the raw document and base dependency
    # bytes even though the delivery/package route remains deliberately blocked.
    shot = {
        **{key: plan[key] for key in ("payloadId", "eventId", "mediaReferenceId")},
        **plan["plan"]["pin"],
        **{key: plan["plan"][key] for key in ("recordRange", "frameRate")},
        "frameCount": plan["plan"]["recordRange"]["endFrame"] - start,
    }
    delivery = {
        "inventoryHash": "sha256:" + "b" * 64,
        "baseDependenciesHash": "sha256:" + hash_file(deps),
        "documentBytesHash": "sha256:" + hash_file(doc),
        "width": dependencies["timeline"]["width"],
        "height": dependencies["timeline"]["height"],
        "shots": [shot],
    }
    derived = tmp_path / "derived.json"
    derived.write_text(json.dumps({**dependencies, "articleFrameDelivery": delivery}))
    with pytest.raises(BuildJobError, match="does not bind the exact base"):
        invoke_bridge("compile", doc, derived)
    with pytest.raises(
        BlockedBuildReport, match="package delivery is not available"
    ) as error:
        invoke_bridge("compile", doc, derived, article_base_dependencies=deps)
    event = next(
        event
        for event in error.value.response.result["manifest"]["events"]
        if event["eventId"] == shot["eventId"]
    )
    assert event["articleFrameComposite"] == {
        "inventoryHash": delivery["inventoryHash"],
        "shot": shot,
    }
    deps.write_text(deps.read_text() + " ")
    with pytest.raises(BuildJobError, match="does not bind the exact base"):
        invoke_bridge("compile", doc, derived, article_base_dependencies=deps)
