"""#169: saved words light parts of a page, from its handoff to a verified package."""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import wave
from collections.abc import Callable
from dataclasses import replace
from functools import partial
from io import BytesIO
from pathlib import Path
from typing import Any

import pytest
from PIL import Image
from test_youtube_page_package import _files, _reseal
from vera_timeline_agent import prep_media, prep_media_inputs
from vera_timeline_agent.build_agent_service import (
    AgentTransportRefusal,
    _freeze_page_inputs,
)
from vera_timeline_agent.build_compile_stage import CompileStagePort
from vera_timeline_agent.build_composition import (
    BuildComposition,
    SnapshotRepository,
    StagePort,
)
from vera_timeline_agent.build_jobs import NeedsAction, StageContext
from vera_timeline_agent.build_media_stage import (
    MediaStageAuthorization,
    MediaStagePort,
)
from vera_timeline_agent.build_package_stage import PackageStagePort, package_root
from vera_timeline_agent.build_stage_receipt import hash_file, read_receipt
from vera_timeline_agent.build_timeline_once import (
    BuildOptions,
    StageTimings,
    compile_prepared,
)
from vera_timeline_agent.media_preparation import MediaTools, PreparationAuthorization
from vera_timeline_agent.narration.cache import NarrationCache
from vera_timeline_agent.narration.models import canonical_json_bytes, identity_hash
from vera_timeline_agent.page_spotlight_package import (
    MEDIA_TOKEN,
    _draw,
    spotlight_composition,
)
from vera_timeline_agent.v2_package import (
    V2PackageError,
    _compiler_hash,
    build_v2_package,
    verify_v2_package,
)
from vera_timeline_agent.workflow_v2 import SPOTLIGHT_REFUSAL, WorkflowV2Error
from vera_timeline_agent.workflow_v2_cli import attest_package_v2
from vera_timeline_agent.youtube_page_package import SOURCE_TOKEN

Json = dict[str, Any]
_FIXTURE = (
    Path(__file__).parent / "data/authoring_v2/issue_173/compiler/"
    "narrated-image-still-holds.input.golden.json"
)
WORDS = ["our", "sales", "grew"]
APPEARANCE = {"dimPercent": 55, "featherPageUnits": 0}


def _id(number: int) -> str:
    return f"00000000-0000-4000-8000-{number:012d}"


SALES, NOTE = _id(801), _id(802)
BOXES = {
    SALES: {"x": 200, "y": 300, "width": 800, "height": 60},
    NOTE: {"x": 2000, "y": 1500, "width": 600, "height": 200},
}


class _Case:
    """One narrated row over a Research page whose words light two highlights."""

    def __init__(self, root: Path, color: str = "#ffffff") -> None:
        fixture = json.loads(_FIXTURE.read_bytes())
        self.root, self.document = root, fixture["document"]
        self.dependencies = fixture["dependencies"]
        self.project, self.inputs = root / "project", root / "inputs"
        self.inputs.mkdir(parents=True)
        (self.project / "Media").mkdir(parents=True)
        self.dependencies.update(occurrenceResolutions=[], preparedMedia=[])
        (self.row,) = self.document["activeDraft"]["blocks"]
        self._narrate()
        page = self.project / "Media" / "page.png"
        Image.new("RGB", (3840, 2160), color).save(page)
        digest = "sha256:" + hashlib.sha256(page.read_bytes()).hexdigest()
        capture = {
            "captureId": _id(700),
            "rasterDigest": digest,
            "width": 3840,
            "height": 2160,
        }
        revision: Json = {
            "schema": "vera.page-revision.v1",
            "pageId": _id(701),
            "sourceId": _id(702),
            "revision": 1,
            "parentRevision": None,
            "parentHash": None,
            "capture": capture,
            "groups": [
                {
                    "id": group,
                    "name": "Café sales",
                    "regions": [
                        {"id": _id(810 + i), "kind": "box", "shape": "box", "box": box}
                    ],
                }
                for i, (group, box) in enumerate(BOXES.items())
            ],
            "removals": [],
            "restores": [],
            "savedAt": "2026-12-01T10:00:00.000Z",
        }
        revision["revisionHash"] = identity_hash(revision)
        self.payload = self.row["primaryVisualSequence"]["slots"][0]["payload"]
        self.payload.update(
            pictureKind="capture",
            source={
                "kind": "research_page_revision",
                "researchProjectId": _id(703),
                **{key: revision[key] for key in ("pageId", "sourceId", "revision")},
                "revisionHash": revision["revisionHash"],
                **capture,
            },
            pagePin={
                "schema": "vera.page-placement-pin.v1",
                "placementId": self.payload["payloadId"],
                "pageId": revision["pageId"],
                "revision": 1,
                "revisionHash": revision["revisionHash"],
                "captureId": capture["captureId"],
                "cuedGroupIds": [SALES, NOTE],
                "placementVersion": 2,
            },
            pageFraming={
                "startPercent": 0,
                "endPercent": 100,
                "target": {"kind": "auto"},
            },
            pageCues=[
                self._cue(1, {SALES: "on"}),
                self._cue(2, {SALES: "off", NOTE: "on"}),
            ],
        )
        self.entry: Json = {
            "payloadId": self.payload["payloadId"],
            "label": "Pinned Page",
            "status": "ready",
            "reason": None,
            "captureId": capture["captureId"],
            "revisionId": None,
            "rasterPath": str(page),
            "rasterDigest": digest,
            "authoredSourceDigest": identity_hash(self.payload["source"]),
            "spotlight": {"revision": revision, "appearance": APPEARANCE},
        }
        del self.document["liveContentHash"]
        self.document["liveContentHash"] = _compiler_hash(self.document)
        self.dependencies["document"]["contentHash"] = self.document["liveContentHash"]

    def _cue(self, word: int, changes: dict[str, str]) -> Json:
        return {
            "id": _id(850 + word),
            "anchor": {
                "blockId": self.row["id"],
                "tokenId": self.row["tokens"][word]["id"],
                "affinity": "before",
                "quotedWord": WORDS[word],
                "anchorVersion": 1,
            },
            "changes": [
                {"groupId": group, "direction": direction}
                for group, direction in changes.items()
            ],
        }

    def _narrate(self) -> None:
        """Three words, one second apart, in four seconds of real sound."""
        text = " ".join(WORDS)
        self.row["overlayEvents"] = []
        starts = [text.index(word) for word in WORDS]
        self.row.update(
            text=text,
            tokens=[
                {
                    "id": _id(820 + i),
                    "value": word,
                    "startOffset": starts[i],
                    "endOffset": starts[i] + len(word),
                }
                for i, word in enumerate(WORDS)
            ],
        )
        sound = self.project / "Media" / "narration.wav"
        with wave.open(str(sound), "wb") as wav:
            wav.setparams((1, 2, 48000, 0, "NONE", ""))
            wav.writeframes(b"\0\0" * 192000)
        audio_hash = "sha256:" + hashlib.sha256(sound.read_bytes()).hexdigest()
        (timing,) = self.dependencies["narrationTimingMaps"]
        text_hash = "sha256:" + hashlib.sha256(text.encode()).hexdigest()
        timing.update(
            textHash=text_hash,
            audioHash=audio_hash,
            tokens=[
                {
                    "tokenId": token["id"],
                    "startOffset": token["startOffset"],
                    "endOffset": token["endOffset"],
                    "quotedText": token["value"],
                    "startTime": {"numerator": i, "denominator": 1},
                    "audibleEnd": {"numerator": 2 * i + 1, "denominator": 2},
                    "endBasis": "evidenced_audible_end",
                }
                for i, token in enumerate(self.row["tokens"])
            ],
        )
        timing["audio"]["audioHash"] = audio_hash
        self.dependencies["document"]["textHash"] = text_hash
        self.sound = {f"source:{timing['narrationAssetId']}": sound}

    def prepare(self) -> Path:
        script = self.root / "script.json"
        script.write_bytes(canonical_json_bytes(self.document))
        handoff = {
            "schemaVersion": "page-capture-handoff/v1",
            "projectId": self.document["projectId"],
            "documentId": self.document["id"],
            "contentHash": self.document["liveContentHash"],
            "captures": [self.entry],
        }
        for name, value in (
            ("compiler-dependencies.json", self.dependencies),
            *([("page-captures.json", handoff)] if self.entry else []),
            ("media-paths.json", {k: str(v) for k, v in self.sound.items()}),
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

    def package(self) -> tuple[Path, Callable[[Path], object]]:
        prepared = self.prepare()
        compiled = compile_prepared(
            BuildOptions(
                script=prepared / "script.json",
                output=self.root / "build",
                inputs=prepared,
            ),
            timings=StageTimings(),
        )

        def paths(name: str) -> dict[str, Path]:
            rows = json.loads((prepared / name).read_bytes())
            return {key: Path(value) for key, value in rows.items()}

        def build(target: Path) -> object:
            return build_v2_package(
                compiled.manifest,
                compiled.report,
                compiled.inputs.script,
                compiled.inputs.dependencies,
                target,
                media_paths=paths("media-paths.json"),
                preparation_paths=paths("preparation-paths.json"),
            )

        self.manifest = json.loads(compiled.manifest.read_bytes())
        target = self.root / "package"
        build(target)
        return target, build


def test_frozen_article_without_legacy_cues_reads_exact_raster(tmp_path: Path) -> None:
    case = _Case(tmp_path)
    source = case.payload["source"]
    case.payload.pop("pageCues")
    case.payload["pagePin"]["cuedGroupIds"] = []
    case.entry.pop("spotlight")
    case.payload["articlePresentation"] = {
        "captureId": source["captureId"],
        "captureVersion": source["revisionHash"],
        "rasterDigest": source["rasterDigest"],
        "frames": [],
        "groups": [],
    }
    authored = canonical_json_bytes(case.document)
    deps = canonical_json_bytes(case.dependencies)
    digest = identity_hash("article submission")
    manifest = {"documentJson": authored.decode(), "snapshotDigest": digest}
    with pytest.raises(AgentTransportRefusal, match="prepared page inputs unavailable"):
        _freeze_page_inputs(manifest, deps, case.inputs, None)

    def read_page(payload_id: str) -> Json:
        assert payload_id == case.payload["payloadId"]
        return {
            "snapshotDigest": digest,
            "pageInputs": {
                "projectRoot": str(case.project),
                "handoff": {
                    "schemaVersion": "page-capture-handoff/v1",
                    "projectId": case.document["projectId"],
                    "documentId": case.document["id"],
                    "contentHash": case.document["liveContentHash"],
                    "captures": [case.entry],
                },
            },
        }

    bound, files = _freeze_page_inputs(manifest, deps, case.inputs, read_page)
    (descriptor,) = json.loads(bound)["occurrenceResolutions"]
    assert descriptor["selectedPage"] == source
    assert (
        files[f"source:{descriptor['mediaReferenceId']}"].read_bytes()
        == Path(case.entry["rasterPath"]).read_bytes()
    )
    assert not json.loads(bound).get("pageSpotlights")
    projected = json.loads(files["build-document"].read_bytes())
    payload = projected["activeDraft"]["blocks"][0]["primaryVisualSequence"]["slots"][
        0
    ]["payload"]
    assert payload["articlePresentation"] == case.payload["articlePresentation"]
    assert payload["imageMotion"] == {"mode": "none"}
    assert canonical_json_bytes(case.document) == authored
    case.dependencies["ordinaryPdfDeliveries"] = [
        {"payloadId": case.payload["payloadId"]}
    ]
    with pytest.raises(AgentTransportRefusal, match="cannot use ordinary PDF delivery"):
        _freeze_page_inputs(
            manifest, canonical_json_bytes(case.dependencies), case.inputs, read_page
        )


@pytest.mark.slow
@pytest.mark.parametrize("article", [False, True], ids=["legacy", "article"])
def test_frozen_page_inputs_reach_verified_stage_receipts(
    tmp_path: Path, article: bool
) -> None:
    case = _Case(tmp_path)
    if article:
        # Two word holds separated by a recorded word: an eased zoom with a
        # highlight that fades in during the move. Keep the old cue provenance.
        first, middle, last = [case._cue(i, {})["anchor"] for i in range(3)]
        source = case.payload["source"]
        case.payload["articlePresentation"] = {
            "captureId": source["captureId"],
            "captureVersion": source["revisionHash"],
            "rasterDigest": source["rasterDigest"],
            "frames": [
                {
                    "id": _id(880),
                    "first": first,
                    "last": first,
                    "crop": {"x": 0, "y": 0, "width": 1280},
                    "outgoing": "ease",
                },
                {
                    "id": _id(881),
                    "first": last,
                    "last": last,
                    "crop": {"x": 120, "y": 40, "width": 800},
                    "outgoing": "ease",
                },
            ],
            "groups": [
                {
                    "id": _id(882),
                    "on": middle,
                    "fadeInSeconds": 0.3,
                    "fadeOutSeconds": 0.3,
                    "boxes": [
                        {"id": _id(883), "x": 160, "y": 100, "width": 200, "height": 60}
                    ],
                }
            ],
        }
        del case.document["liveContentHash"]
        case.document["liveContentHash"] = _compiler_hash(case.document)
        case.dependencies["document"]["contentHash"] = case.document["liveContentHash"]
    authored = canonical_json_bytes(case.document)
    dependencies = canonical_json_bytes(case.dependencies)
    digest = identity_hash("submission")
    manifest: Json = {"documentJson": authored.decode(), "snapshotDigest": digest}
    with pytest.raises(AgentTransportRefusal, match="prepared page inputs unavailable"):
        _freeze_page_inputs(manifest, dependencies, case.inputs, None)
    page_inputs = {
        "projectRoot": str(case.project),
        "handoff": {
            "schemaVersion": "page-capture-handoff/v1",
            "projectId": case.document["projectId"],
            "documentId": case.document["id"],
            "contentHash": case.document["liveContentHash"],
            "captures": [case.entry],
        },
    }

    def read_page(payload_id: str) -> Json:
        assert payload_id == case.payload["payloadId"]
        return {"snapshotDigest": digest, "pageInputs": page_inputs}

    bound, files = _freeze_page_inputs(manifest, dependencies, case.inputs, read_page)
    assert _freeze_page_inputs(manifest, dependencies, case.inputs, read_page) == (
        bound,
        files,
    )
    prepared = json.loads(bound)
    (descriptor,) = prepared["occurrenceResolutions"]
    assert (
        files[f"source:{descriptor['mediaReferenceId']}"].read_bytes()
        == Path(case.entry["rasterPath"]).read_bytes()
    )
    assert prepared["pageSpotlights"] == [
        {"payloadId": case.payload["payloadId"], **case.entry["spotlight"]}
    ]
    assert canonical_json_bytes(case.document) == authored
    input_path = case.inputs / "bound-dependencies.json"
    input_path.write_bytes(bound)
    script_path = case.inputs / "document.json"
    script_path.write_bytes(authored)
    output = tmp_path / "output"
    timing = output / "job" / "generating_speech" / "timing-maps.json"
    timing.parent.mkdir(parents=True)
    timing.write_bytes(canonical_json_bytes(case.dependencies["narrationTimingMaps"]))
    project_id = case.document["projectId"]
    repository = SnapshotRepository(
        tmp_path / "snapshots",
        read_roots=(case.inputs,),
        write_root=output,
        live_head=lambda _: (0, hash_file(script_path), "rev"),
        live_settings=lambda _: "a" * 64,
    )
    snapshot = repository.freeze(
        project_id=project_id,
        mode="free",
        build_id=case.dependencies["build"]["buildId"],
        build_class="preview",
        settings_hash="a" * 64,
        inputs={"document": script_path, "dependencies": input_path, **files},
        adapter_versions={
            "prepare-media-v2": "authoring-media-preparation/v1",
            "compiler-v2": "compiler/v2",
            "v2-package": "v2-package/v1",
        },
    )
    context = StageContext(
        project_id,
        "job",
        snapshot.snapshot_id,
        "resolving_media",
        "stage",
        output,
        1,
        1,
        lambda _: None,
        lambda: None,
    )
    tools = MediaTools()
    authorization = PreparationAuthorization(
        "frozen",
        (case.inputs,),
        output,
        identity_hash(tools.fingerprint()),
        minimum_free_bytes=0,
    )
    port = MediaStagePort(
        MediaStageAuthorization(project_id, snapshot.snapshot_id, authorization, {}),
        tools=tools,
    )
    cache = NarrationCache(tmp_path / "narration-cache")
    (narration,) = case.dependencies["narrationTimingMaps"]
    block_id, asset_id = narration["blockId"], narration["audio"]["cacheAssetId"]
    cache.publish(
        "assets",
        f"{block_id}/{asset_id}",
        {"narration.wav": next(iter(case.sound.values())).read_bytes()},
        "asset.json",
        {"asset": {"status": "ready"}},
    )
    timing.with_name("assets.json").write_bytes(
        canonical_json_bytes({"assets": [{"blockId": block_id, "assetId": asset_id}]})
    )
    compiler = CompileStagePort()
    ports: dict[str, StagePort] = {
        "resolving_media": port,
        "compiling": compiler,
        "writing_interchange": PackageStagePort(narration_cache=cache),
    }
    composition = BuildComposition(repository, ports)
    for stage, adapter in ports.items():
        key = hashlib.sha256(f"{project_id}\0job\0{stage}".encode()).hexdigest()
        current = replace(context, stage=stage, stage_key=key)
        adapter.execute(current, snapshot)
        evidence = adapter.inspect(current, snapshot).evidence
        assert evidence is not None
        receipt = read_receipt(composition._evidence_bytes(current, snapshot, evidence))
        assert (
            receipt["inputs"]["build-document"]
            == snapshot.input_hashes["build-document"]
        )
        assert "document" not in receipt["inputs"]
    compiled = json.loads(compiler.paths(context, snapshot)["manifest"].read_bytes())
    (page,) = (
        event
        for event in compiled["events"]
        if event["provenance"]["payloadId"] == case.payload["payloadId"]
    )
    root = package_root(context, snapshot)
    if article:
        from vera_timeline_agent.article_frame_package import (
            NATIVE_REFUSAL,
            sequence_frame_location,
        )

        assert "pageSpotlight" not in page
        shot = page["articleFrameComposite"]["shot"]
        assert shot["captureId"] == case.payload["articlePresentation"]["captureId"]
        assert verify_v2_package(root).build_id == snapshot.build_id
        first_frame = root / sequence_frame_location(page["eventId"], 0)[1]
        last_frame = (
            root / sequence_frame_location(page["eventId"], shot["frameCount"] - 1)[1]
        )
        with (
            Image.open(first_frame) as first_picture,
            Image.open(last_frame) as last_picture,
        ):
            assert first_picture.size == last_picture.size
            assert first_picture.tobytes() != last_picture.tobytes()
            # Outside the highlight the page is dimmed on the final frame.
            assert first_picture.getpixel((0, 0)) != last_picture.getpixel((0, 0))
        with pytest.raises(WorkflowV2Error, match=re.escape(NATIVE_REFUSAL)):
            attest_package_v2(root, tmp_path / "attestation.json")
    else:
        assert page["pageSpotlight"]["appearance"] == APPEARANCE
        with pytest.raises(WorkflowV2Error, match=re.escape(SPOTLIGHT_REFUSAL)):
            attest_package_v2(root, tmp_path / "attestation.json")


@pytest.fixture(autouse=True)
def _tools(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)


def _highlights(package: Path) -> list[Path]:
    return sorted((package / "Media/Spotlight").glob("*.png"))


@pytest.mark.slow
def test_saved_words_light_their_highlights_in_a_verified_package(
    tmp_path: Path,
) -> None:
    case = _Case(tmp_path)
    package, build = case.package()
    (event,) = (e for e in case.manifest["events"] if e["kind"] == "primary_visual")
    # The page keeps its standard zoom; only the light on it changes.
    assert event["pictureTreatment"]["imageMotion"]["mode"] == "native_dynamic_zoom"
    assert event["pageSpotlight"]["fadeFrames"] == 8
    assert [
        (cue["frame"], cue["groupIds"]) for cue in event["pageSpotlight"]["cues"]
    ] == [(24, [SALES]), (48, [NOTE])]

    sales, note = _highlights(package)
    assert not re.search(r"\d", sales.name + note.name)
    for path, bright in ((sales, SALES), (note, NOTE)):
        with Image.open(path) as picture:
            assert picture.size == (3840, 2160)
            for group, box in BOXES.items():
                level = 255 if group == bright else 115  # 45% of white.
                left, top = box["x"], box["y"]
                right, bottom = left + box["width"] - 1, top + box["height"] - 1
                assert picture.getpixel((left, top)) == (level,) * 3
                assert picture.getpixel((right, bottom)) == (level,) * 3
                assert picture.getpixel((left - 1, top)) == (115,) * 3
                assert picture.getpixel((right + 1, bottom)) == (115,) * 3
    (recipe,) = (package / "Media/Spotlight").glob("*.comp")
    assert {sales.name, note.name} == set(
        re.findall(re.escape(MEDIA_TOKEN) + r'/([^"]+)', recipe.read_text())
    )

    # No reader shows the page with its highlights left out.
    (receipt,) = package.glob("Builds/*/package-verification.json")
    assert json.loads(receipt.read_bytes())["status"] == "awaiting_resolve_check"
    with pytest.raises(WorkflowV2Error, match=re.escape(SPOTLIGHT_REFUSAL)):
        attest_package_v2(package, tmp_path / "attestation.json")

    kept = _files(package)
    build(tmp_path / "again")
    assert _files(tmp_path / "again") == kept

    # Signed again, a swapped, lost or altered part is still refused.
    def swap(copy: Path) -> None:
        one, two = _highlights(copy)
        first = one.read_bytes()
        one.write_bytes(two.read_bytes())
        two.write_bytes(first)

    def slower(copy: Path) -> None:
        (path,) = (copy / "Media/Spotlight").glob("*.comp")
        path.write_text(path.read_text().replace("/ 8", "/ 9"))

    def lose(copy: Path) -> None:
        _highlights(copy)[0].unlink()

    for index, change in enumerate((swap, slower, lose)):
        copy = tmp_path / f"copy-{index}"
        shutil.copytree(package, copy)
        change(copy)
        _reseal(copy)
        with pytest.raises(V2PackageError, match="highlights differ"):
            verify_v2_package(copy)


@pytest.mark.slow
def test_changed_highlights_in_the_compiled_build_are_refused(tmp_path: Path) -> None:
    case = _Case(tmp_path)
    _, build = case.package()
    (manifest_path,) = tmp_path.glob("build/**/timeline-manifest.json")
    (report_path,) = tmp_path.glob("build/**/build-report.json")
    original = manifest_path.read_text()

    def dropped(event: Json) -> None:
        del event["pageSpotlight"]

    def swapped(event: Json) -> None:
        event["pageSpotlight"]["cues"][0]["groupIds"] = [NOTE]

    def shortened(event: Json) -> None:
        event["pageSpotlight"]["cues"].pop()

    def brighter(event: Json) -> None:
        event["pageSpotlight"]["appearance"]["dimPercent"] = 5

    def earlier(event: Json) -> None:
        event["pageSpotlight"]["cues"][0]["frame"] = 0

    def slower(event: Json) -> None:
        event["pageSpotlight"]["fadeFrames"] = 90

    for change in (dropped, swapped, shortened, brighter, earlier, slower):
        manifest = json.loads(original)
        change(next(e for e in manifest["events"] if e["kind"] == "primary_visual"))
        report = json.loads(report_path.read_bytes())
        report["manifest"]["contentHash"] = _compiler_hash(manifest)
        for path, value in ((manifest_path, manifest), (report_path, report)):
            path.chmod(0o600)
            path.write_text(json.dumps(value))
        with pytest.raises(V2PackageError, match="highlights refused"):
            build(tmp_path / "refused")
    assert not (tmp_path / "refused").exists()


def test_stale_or_missing_highlights_stop_before_the_build(tmp_path: Path) -> None:
    case = _Case(tmp_path)
    good = case.entry["spotlight"]
    case.entry.pop("spotlight")
    with pytest.raises(NeedsAction, match="highlights aren't prepared"):
        case.prepare()
    moved = json.loads(json.dumps(good))
    moved["revision"]["groups"][0]["regions"][0]["box"]["x"] += 1
    case.entry["spotlight"] = moved
    with pytest.raises(ValueError, match="different page version"):
        case.prepare()
    # Even with its own hash made right, it is not the version the script pinned.
    del moved["revision"]["revisionHash"]
    moved["revision"]["revisionHash"] = identity_hash(moved["revision"])
    with pytest.raises(ValueError, match="different page version"):
        case.prepare()


def test_highlights_a_page_does_not_have_are_refused(
    tmp_path: Path,
) -> None:
    case = _Case(tmp_path)
    case.payload.pop("pageCues")
    case.payload["pagePin"]["cuedGroupIds"] = []
    with pytest.raises(ValueError, match="highlights it does not have"):
        case.document.pop("liveContentHash")
        case.document["liveContentHash"] = _compiler_hash(case.document)
        case.dependencies["document"]["contentHash"] = case.document["liveContentHash"]
        case.prepare()


def test_feather_softens_only_the_edge() -> None:
    page = Image.new("RGB", (1280, 720), "white")
    box = {"x": 400, "y": 200, "width": 400, "height": 200}
    raw = _draw(page, [box], {"dimPercent": 100, "featherPageUnits": 5})
    with Image.open(BytesIO(raw)) as picture:
        line = picture.convert("L").crop((0, 300, 1280, 301)).tobytes()
    row = [line[x] for x in (370, 395, 400, 405, 430)]
    assert row[0] == 0 and row[-1] == 255
    assert row == sorted(row) and 100 < row[2] < 156
    untouched = _draw(page, [box], {"dimPercent": 0, "featherPageUnits": 5})
    with Image.open(BytesIO(untouched)) as picture:
        assert picture.getextrema() == ((255, 255),) * 3


def test_each_fade_continues_from_whatever_already_shows() -> None:
    event = {
        "recordRange": {"startFrame": 500, "endFrame": 596},
        "pageSpotlight": {
            "fadeFrames": 8,
            "cues": [
                {"cueId": "a", "frame": 0, "groupIds": [SALES]},
                {"cueId": "b", "frame": 4, "groupIds": [NOTE]},
                {"cueId": "c", "frame": 92, "groupIds": []},
            ],
        },
    }
    text = spotlight_composition(event, [[SALES], [NOTE]], "page")
    assert text.count(SOURCE_TOKEN) == 1
    fades = re.findall(
        r'(Fade\d) = Dissolve.*?Expression = "([^"]+)".*?'
        r'SourceOp = "(\w+)".*?SourceOp = "(\w+)"',
        text,
        re.S,
    )
    assert fades == [
        ("Fade1", "min(1, max(0, (time - 0) / 8))", "MediaIn1", "Highlight1"),
        ("Fade2", "min(1, max(0, (time - 4) / 8))", "Fade1", "Highlight2"),
        ("Fade3", "min(1, max(0, (time - 92) / 8))", "Fade2", "MediaIn1"),
    ]
    assert 'Input = Input { SourceOp = "Fade3"' in text
    assert "RenderRange = { 0, 95 }" in text


@pytest.mark.slow
@pytest.mark.parametrize(
    ("image_format", "color_mode", "orientation", "scenario"),
    [
        ("PNG", "RGB", 1, "original"),
        ("PNG", "RGBA", 1, "original"),
        ("JPEG", "RGB", 1, "original"),
        ("JPEG", "RGB", 3, "original"),
        ("PNG", "RGB", 1, "first paragraph"),
        ("PNG", "RGB", 1, "last paragraph"),
        ("PNG", "RGB", 1, "oversized passage"),
        ("PNG", "RGB", 1, "deleted background"),
    ],
)
def test_saved_quote_passage_uses_retained_raster_and_spotlight_matte(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    image_format: str,
    color_mode: str,
    orientation: int,
    scenario: str,
) -> None:
    from vera_timeline_agent import quote_box_inputs
    from vera_timeline_agent.prep_media_research_still import (
        materialize_research_quote_picture,
    )
    from vera_timeline_agent.quote_box_native import QUOTE_BOX_TEMPLATE_REVISION

    monkeypatch.setattr(
        prep_media,
        "materialize_research_quote_picture",
        partial(materialize_research_quote_picture, home=tmp_path),
    )
    monkeypatch.setattr(
        quote_box_inputs,
        "verify_installed_quote_box_setting",
        lambda: tmp_path / "fake-setting",
    )
    case = _Case(tmp_path)
    passage = BytesIO()
    paragraphs = {
        "first paragraph": [{"x": 26, "y": 22, "width": 238, "height": 55}],
        "last paragraph": [
            {"x": 30, "y": 530, "width": 250, "height": 34},
            {"x": 25, "y": 590, "width": 230, "height": 35},
        ],
        "oversized passage": [{"x": 30, "y": 75, "width": 250, "height": 470}],
    }
    size = (510, 660) if scenario in paragraphs else (80, 50)
    rectangles = paragraphs.get(scenario, [{"x": 8, "y": 6, "width": 19, "height": 9}])
    picture_bytes = Image.new(color_mode, size, "white")
    if orientation == 1:
        picture_bytes.save(passage, image_format)
    else:
        exif = picture_bytes.getexif()
        exif[274] = orientation
        picture_bytes.save(passage, image_format, exif=exif)
    data = passage.getvalue()
    digest = hashlib.sha256(data).hexdigest()
    project, quote_id, revision, use = (_id(i) for i in range(901, 905))
    picture: Json = {
        "researchProjectId": project,
        "ownerKind": "quote",
        "ownerId": quote_id,
        "revisionId": revision,
        "original": {
            "versionId": "kept-passage",
            "sha256": digest,
            "byteCount": len(data),
            "mimeType": "image/png" if image_format == "PNG" else "image/jpeg",
            "width": size[0],
            "height": size[1],
        },
    }
    quote: Json = {
        "researchQuoteId": quote_id,
        "researchProjectId": project,
        "researchSourceId": _id(905),
        "researchQuoteUseId": use,
        "researchQuoteVersion": 1,
        "displayText": "sales grew",
        "speakerName": "",
        "speakerTitle": "",
        "citationText": "",
        "italicSpan": None,
        "templateRevision": QUOTE_BOX_TEMPLATE_REVISION,
        "backgroundPayloadId": case.payload["payloadId"],
        "passage": {
            "picture": picture,
            "rectangles": rectangles,
        },
        "highlightPassage": True,
    }
    case.row["overlayEvents"] = [
        {
            "id": _id(906),
            "version": 1,
            "quoteBox": quote,
            "payload": {
                "kind": "visual",
                "payloadId": _id(907),
                "pictureKind": "graphic",
                "source": {
                    "kind": "graphic_revision",
                    "graphicId": _id(908),
                    "revisionId": _id(909),
                },
                "sourceUsage": None,
                "audioPolicy": "mute",
                "framingPolicy": "contain",
            },
            "timing": {
                "kind": "timed",
                "start": {"kind": "word", "anchor": case._cue(1, {})["anchor"]},
                "durationMs": 1000,
            },
        }
    ]
    for key in ("pagePin", "pageFraming", "pageCues"):
        del case.payload[key]
    case.payload.update(
        pictureKind="unresolved_visual",
        source={
            "kind": "unresolved_visual",
            "description": "Find a picture for this Research quote.",
        },
    )
    if scenario == "deleted background":
        # The card is gone, but the authored quote still carries its setting for Undo.
        case.payload.update(
            payloadId=_id(912),
            pictureKind="intentional_placeholder",
            source={"kind": "intentional_placeholder", "text": "Underlying visual"},
        )
    if scenario in paragraphs:
        del case.payload["framingPolicy"]  # Exercise default cover with its slow zoom.
    case.entry = {}
    del case.document["liveContentHash"]
    case.document["liveContentHash"] = _compiler_hash(case.document)
    case.dependencies["document"]["contentHash"] = case.document["liveContentHash"]
    if scenario == "deleted background":
        package, _ = case.package()
        assert any("quoteBox" in event for event in case.manifest["events"])
        assert any(event["kind"] == "placeholder" for event in case.manifest["events"])
        assert not _highlights(package)
        return
    retained = (
        tmp_path
        / ".local/state/vera/research-quote-pictures"
        / project
        / revision
        / digest
    )
    with pytest.raises(NeedsAction, match="saved quote passage picture is unavailable"):
        case.prepare()
    retained.parent.mkdir(parents=True)
    retained.write_bytes(data)
    if orientation != 1:
        with pytest.raises(NeedsAction, match="rotated pixel coordinates"):
            case.prepare()
        return
    package, build = case.package()
    (event,) = [
        item for item in case.manifest["events"] if item["kind"] == "primary_visual"
    ]
    assert event["provenance"]["originalSourceHash"] == f"sha256:{digest}"
    assert (event["provenance"]["deliveredSourceHash"] == f"sha256:{digest}") == (
        image_format == "PNG" and color_mode == "RGB"
    )
    assert event["pageSpotlight"]["cues"] == [
        {"cueId": use, "frame": 0, "groupIds": [use]}
    ]
    (matte,) = _highlights(package)
    with Image.open(matte) as image:
        assert image.size == size
        first = rectangles[0]
        middle = (
            (first["x"] + first["width"] // 2, first["y"] + first["height"] // 2)
            if scenario in paragraphs
            else (12, 10)
        )
        assert image.getpixel(middle) == (255, 255, 255)
        assert image.getpixel((0, 0)) == (115, 115, 115)
    (recipe,) = matte.parent.glob("*.comp")
    if scenario in paragraphs:
        (interchange,) = package.glob("Builds/*/timeline.otio")
        timeline = json.loads(interchange.read_bytes())
        event_id = event["eventId"]
        (clip,) = [
            item
            for track in timeline["tracks"]["children"]
            for item in track["children"]
            if item.get("metadata", {}).get("vera", {}).get("event_id") == event_id
        ]
        # Resolve must apply the camera only once.
        assert not clip["effects"]
        _check_passage_frames(
            recipe.read_text(),
            size,
            (case.manifest["timeline"]["width"], case.manifest["timeline"]["height"]),
            rectangles,
            scenario == "oversized passage",
            event["recordRange"]["endFrame"] - event["recordRange"]["startFrame"] - 1,
        )
        return

    authored = {"documentJson": json.dumps(case.document)}
    frozen, paths = _freeze_page_inputs(
        authored, canonical_json_bytes(case.dependencies), case.inputs, None
    )
    assert (
        json.loads(frozen)["pageSpotlights"][0]["revision"]["capture"]["rasterDigest"]
        == f"sha256:{digest}"
    )
    assert paths[f"source:{use}"].read_bytes() == data

    if image_format == "JPEG":
        (receipt_path,) = json.loads(
            (case.prepare() / "preparation-paths.json").read_bytes()
        ).values()
        receipt = Path(receipt_path)
        original_receipt = receipt.read_bytes()
        changed = json.loads(original_receipt)
        changed["stillEvidence"]["orientation"] = 3
        receipt.write_bytes(canonical_json_bytes(changed))
        try:
            with pytest.raises(
                V2PackageError, match="moved saved spotlight coordinates"
            ):
                build(tmp_path / "rotated")
        finally:
            receipt.write_bytes(original_receipt)

    # The second quote reuses the same background. The old toggle must block.
    second = {**quote, "researchQuoteId": _id(910), "researchQuoteUseId": _id(911)}
    second.pop("passage")
    second.pop("highlightPassage")
    case.row["overlayEvents"].append({"quoteBox": second})
    with pytest.raises(AgentTransportRefusal, match="background is shared"):
        _freeze_page_inputs(
            authored | {"documentJson": json.dumps(case.document)},
            canonical_json_bytes(case.dependencies),
            case.inputs,
            None,
        )


def _check_passage_frames(
    recipe: str,
    source: tuple[int, int],
    output: tuple[int, int],
    boxes: list[Json],
    oversized: bool,
    last: int,
) -> None:
    # Read the actual camera expressions delivered by the package. Fusion's
    # Merge places the scaled source center relative to the output canvas.
    camera = re.findall(r"\(([-.\de]+) \+ ([-.\de]+) \* \(time / (\d+)\)\)", recipe)
    assert len(camera) == 3
    assert last > 0 and all(int(duration) == last for _, _, duration in camera)
    assert float(camera[2][1]) > 0  # The zoom actually moves.
    width, height = output
    for frame in (0, last):
        x, y, scale = (
            float(start) + float(delta) * frame / int(duration)
            for start, delta, duration in camera
        )
        left = x * width - source[0] * scale / 2
        top = (1 - y) * height - source[1] * scale / 2
        for box in boxes:
            assert left + box["x"] * scale >= -1e-6
            assert left + (box["x"] + box["width"]) * scale <= width + 1e-6
            first_line = top + box["y"] * scale
            assert first_line >= -1e-6
            if oversized:
                assert first_line == pytest.approx(0, abs=1e-6)
                assert top + (box["y"] + box["height"]) * scale > height
            else:
                assert top + (box["y"] + box["height"]) * scale <= height + 1e-6
