"""#1871: the real Build agent prepares, freezes and replays PDF pictures.

The page, project and parser are synthetic. The Python service, the Node Prep
Media adapter, the media stage and the compiler are the real ones. No Resolve.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from PIL import Image
from test_issue382_build_agent import (
    JOB,
    PROJECT,
    SNAPSHOT,
    FakeInputAuthority,
    FakeTransport,
    digest,
    manifest,
)
from test_issue603_still_preparation import _descriptor
from vera_timeline_agent import prep_media_inputs
from vera_timeline_agent.build_agent_service import (
    AgentTransportRefusal,
    LocalBuildAgentService,
)
from vera_timeline_agent.build_compile_stage import CompileStagePort
from vera_timeline_agent.build_compiler_bridge import invoke_bridge
from vera_timeline_agent.build_composition import StagePort
from vera_timeline_agent.build_media_stage import (
    MediaStageAuthorization,
    MediaStagePort,
)
from vera_timeline_agent.build_narration_stage import NarrationStagePort
from vera_timeline_agent.build_package_stage import PackageStagePort
from vera_timeline_agent.build_submission_inputs import (
    AcceptedSourceFile,
    FrozenInputRefusal,
    checked_compiler_dependencies,
)
from vera_timeline_agent.local_media_import import FFmpegDecoder
from vera_timeline_agent.media_preparation import MediaTools, PreparationAuthorization
from vera_timeline_agent.narration.models import identity_hash
from vera_timeline_agent.narration.service import NarrationService
from vera_timeline_agent.ordinary_pdf_build import (
    NodeOrdinaryPdfAdapter,
    OrdinaryPdfBuild,
    OrdinaryPdfRefusal,
    freeze_ordinary_pdf,
)
from vera_timeline_agent.v2_package import _compiler_hash

ROOT = Path(__file__).resolve().parents[1]
HOST = ROOT / "packages/public-page-capture/test/support/ordinary-pdf-build-host.ts"
GOLDEN = (
    ROOT / "tests/data/authoring_v2/issue_173/compiler"
    "/visual-only-capture-still-25fps-default.input.golden.json"
)
PAYLOAD = "00000000-0000-4000-8000-00000000001f"
# US Letter as Research #744 registers it: 612x792 points, 1955x2530 pixels.
PAGE_WIDTH, PAGE_HEIGHT = 1955, 2530
PER_POINT = PAGE_WIDTH / 612
WORDS = [
    {"id": "first", "x": 300.13, "y": 200.37, "width": 21.21, "height": 9.7},
    {"id": "second", "x": 324.9, "y": 200.37, "width": 13.33, "height": 9.7},
]
RATE = {"numerator": 24000, "denominator": 1001}
FRAMES = 3
NODE = ["node", "--import", "tsx", str(HOST)]


def _original_pdf() -> bytes:
    """Three pages, so taking the wrong page cannot pass unnoticed."""
    bodies = [
        "<</Type /Catalog /Pages 2 0 R>>",
        "<</Type /Pages /Count 3 /Kids [3 0 R 4 0 R 5 0 R]>>",
        *("<</Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]>>",) * 3,
    ]
    out, offsets = b"%PDF-1.4\n", []
    for number, body in enumerate(bodies, 1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n{body}\nendobj\n".encode()
    start = len(out)
    out += b"xref\n0 6\n0000000000 65535 f \n"
    out += b"".join(f"{at:010d} 00000 n \n".encode() for at in offsets)
    return (
        out + f"trailer\n<</Size 6 /Root 1 0 R>>\nstartxref\n{start}\n%%EOF\n".encode()
    )


@dataclass(frozen=True)
class Page:
    source: dict[str, Any]
    revision: dict[str, Any]
    manifest: dict[str, Any]
    place: dict[str, Any]
    pin: dict[str, Any]
    raster: bytes
    pdf: bytes
    words: Path


@pytest.fixture(scope="module")
def page(tmp_path_factory: pytest.TempPathFactory) -> Page:
    root = tmp_path_factory.mktemp("page")
    raster, pdf, words = root / "page.png", root / "page.pdf", root / "words.json"
    Image.new("RGB", (PAGE_WIDTH, PAGE_HEIGHT), "white").save(raster)
    pdf.write_bytes(_original_pdf())
    words.write_text(
        json.dumps({"width": 612, "height": 792, "pages": 3, "words": WORDS})
    )
    result = subprocess.run(
        [*NODE, "page", str(raster), str(pdf), "2"],
        check=True,
        capture_output=True,
        cwd=ROOT,
        timeout=60,
    )
    value = json.loads(result.stdout)
    return Page(
        value["source"],
        value["revision"],
        value["manifest"],
        value["pagePin"],
        value["pin"],
        raster.read_bytes(),
        pdf.read_bytes(),
        words,
    )


@dataclass
class FakePdfAuthority:
    """The trusted host: exact choices, live access and the private Research read."""

    page: Page
    chosen: list[dict[str, Any]]
    allowed: bool = True
    reads: list[str] = field(default_factory=list)
    checks: int = 0
    calls: int = 0
    refuse_call: int = -1

    def requests(self, project_id: str, job_id: str) -> list[dict[str, Any]]:
        assert (project_id, job_id) == (PROJECT, JOB)
        return self.chosen

    def principal(self, project_id: str, job_id: str) -> dict[str, Any]:
        return {"principalKind": "user", "principalId": PROJECT}

    def authorize(
        self, project_id: str, job_id: str, request: Mapping[str, Any]
    ) -> None:
        self.checks += 1
        if not self.allowed:
            raise PermissionError("private reason /secret/path")

    def call(self, method: str, params: list[Any]) -> Any:
        self.calls += 1
        if not self.allowed or self.calls == self.refuse_call:
            raise PermissionError("private reason /secret/path")
        if method == "research.authorize":
            _principal, reference, pin, _mode = params
            assert reference["occurrenceId"] == PAYLOAD
            assert pin == self.page.pin
            return None
        assert method == "research.get"
        self.reads.append(params[0])
        path = params[0].split("?")[0]
        kind, body = "application/json", json.dumps(self.page.revision).encode()
        if path.endswith("/raster"):
            kind, body = "image/png", self.page.raster
        elif path.endswith("/pdf-representation"):
            body = json.dumps(self.page.manifest).encode()
        elif "/artifacts/" in path:
            kind, body = "application/pdf", self.page.pdf
        return {"status": 200, "contentType": kind, "body": body}


def _rect(x: float, y: float, width: float, height: float) -> dict[str, float]:
    return {"x": x, "y": y, "width": width, "height": height}


def _request(
    page: Page, sources: list[dict[str, float]], size: tuple[int, int], *, still: bool
) -> dict[str, Any]:
    """One evaluated camera rectangle on the registered page for each frame."""
    canvas = _rect(0, 0, *size)
    cameras = [
        {
            "frame": i,
            "geometry": {"source": s, "compositor": canvas, "footprint": canvas},
        }
        for i, s in enumerate(sources)
    ]
    start = {"numerator": 0, "denominator": 1}
    end = {
        "numerator": len(sources) * RATE["denominator"],
        "denominator": RATE["numerator"],
    }
    interval: dict[str, Any] = {"start": start, "end": end}
    if still:
        interval |= {
            "kind": "native",
            "proof": "monotone-axis-aligned",
            "knots": [
                {"at": start, "geometry": cameras[0]["geometry"]},
                {"at": end, "geometry": cameras[-1]["geometry"]},
            ],
        }
    else:
        interval |= {"kind": "frames", "frames": cameras}
    return {
        "payloadId": PAYLOAD,
        "source": {"kind": "research", "pin": page.pin, "mode": "online"},
        "plan": {
            "plannerInput": {
                "clock": {"in": start, "out": end, "fps": RATE},
                "output": {"width": size[0], "height": size[1]},
                "authorizedSource": _rect(0, 0, PAGE_WIDTH, PAGE_HEIGHT),
                "sampling": "nearest",
                "boundaryFill": "black",
                "intervals": [interval],
            },
            "cameraFrames": cameras,
            "mattes": [
                {
                    "firstFrame": 0,
                    "endFrame": len(sources),
                    "pdfDigest": page.pin["pdfDigest"],
                    "pageIndex": 2,
                    "words": WORDS,
                }
            ],
        },
    }


@dataclass
class Case:
    """One saved script with the Research page, and the ordinary Build inputs."""

    root: Path
    transport: FakeTransport
    inputs: FakeInputAuthority
    accepted: Path
    source_id: str
    size: tuple[int, int] = (1920, 1080)

    @property
    def project(self) -> Path:
        return self.root / "project"

    def pdf(
        self, authority: FakePdfAuthority, *, enabled: bool = True, **options: Any
    ) -> OrdinaryPdfBuild:
        adapter = options.pop("adapter", None) or NodeOrdinaryPdfAdapter(
            None, command=[*NODE, "serve", str(authority.page.words)], **options
        )
        return OrdinaryPdfBuild(authority, self.project, adapter, enabled)

    def agent(
        self, ports: Mapping[str, StagePort], pdf: OrdinaryPdfBuild | None
    ) -> LocalBuildAgentService:
        return LocalBuildAgentService(
            self.root / "private",
            PROJECT,
            self.transport,
            ports,
            {"synthetic": "v1"},
            input_authority=self.inputs,
            accepted_source_roots=(self.accepted,),
            ordinary_pdf=pdf,
        )


def _case(tmp_path: Path, page: Page, size: tuple[int, int] = (1920, 1080)) -> Case:
    fixture = json.loads(GOLDEN.read_bytes())
    document, deps = fixture["document"], fixture["dependencies"]
    accepted = tmp_path / "accepted"
    accepted.mkdir(mode=0o700)
    (tmp_path / "project").mkdir(mode=0o700)
    source = accepted / "page.png"
    source.write_bytes(page.raster)
    tools = MediaTools()
    descriptor_fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        facts = FFmpegDecoder(ffprobe=tools.ffprobe, ffmpeg=tools.ffmpeg).decode(
            descriptor_fd, "image"
        )
    finally:
        os.close(descriptor_fd)
    descriptor = _descriptor(source, facts, Fraction(24000, 1001))
    original = deps["occurrenceResolutions"][0]
    descriptor.update(
        payloadId=original["payloadId"],
        owner=original["owner"],
        mediaReferenceId=original["mediaReferenceId"],
        selectedPage=page.source,
    )
    assert original["payloadId"] == PAYLOAD
    document["projectId"] = PROJECT
    document["activeDraft"]["blocks"][0]["payload"].update(
        source=page.source,
        pagePin=page.place,
        pageFraming={
            "startPercent": 0,
            "endPercent": 100,
            "target": {"kind": "auto"},
        },
    )
    del document["liveContentHash"]
    document["liveContentHash"] = _compiler_hash(document)
    data = manifest()
    data["documentJson"] = json.dumps(document)
    data["documentDigest"] = digest(data["documentJson"])
    data["selectedSources"] = [
        {
            "sourceId": descriptor["mediaReferenceId"],
            "revision": "v1",
            "sha256": page.source["rasterDigest"],
        }
    ]
    deps["build"].update(buildId=JOB, buildClass=data["buildClass"])
    deps["document"].update(
        projectId=PROJECT,
        revision=data["documentRevision"],
        contentHash=document["liveContentHash"],
        settingsHash=data["settingsDigest"],
    )
    deps["authoringDefaults"].update(
        settingsHash=data["settingsDigest"], visualOnlyStillDurationMs=125
    )
    deps["timeline"].update(frameRate=RATE, width=size[0], height=size[1])
    deps["occurrenceResolutions"], deps["preparedMedia"] = [descriptor], []
    transport = FakeTransport(data=data)
    authority = FakeInputAuthority(transport, deps)
    authority.accepted[descriptor["mediaReferenceId"]] = AcceptedSourceFile(
        PROJECT,
        descriptor["mediaReferenceId"],
        "v1",
        page.source["rasterDigest"],
        source,
    )
    return Case(
        tmp_path, transport, authority, accepted, descriptor["mediaReferenceId"], size
    )


def _freeze(
    case: Case,
    build: OrdinaryPdfBuild | None,
    heartbeat: Callable[[], None] | None = None,
) -> tuple[bytes, dict[str, Path], list[dict[str, Any]]]:
    """The step alone, for sizes and refusals that need no whole Build."""
    inputs = case.root / "inputs"
    inputs.mkdir(mode=0o700, exist_ok=True)
    dependencies = json.dumps(
        case.inputs.dependencies, sort_keys=True, separators=(",", ":")
    ).encode()
    return freeze_ordinary_pdf(
        build,
        PROJECT,
        JOB,
        inputs,
        json.loads(case.transport.data["documentJson"]),
        dependencies,
        heartbeat or (lambda: None),
    )


def _leftovers(case: Case) -> list[str]:
    return sorted(path.name for path in (case.root / "inputs").iterdir())


WIDE = _rect(0, 0, 1920, 1080)
MIDDLE = _rect(700.375, 420.0625, 800, 450)


def _tight(size: tuple[int, int], *, cut: bool = False) -> dict[str, float]:
    """The tightest shot each size allows, with edges between page pixels.

    ``cut`` moves the left edge inside the first word.
    """
    width = 160.0 if size[0] == 1920 else 240.0
    left = 965.2875 if cut else 940.125
    return _rect(left, 600.0625, width, width * 9 / 16)


def _bounds(mask: Image.Image) -> tuple[int, int, int, int]:
    box = mask.getbbox()
    assert box is not None
    return box


def _check_registration(picture: Path, matte: Path, *, cut: bool) -> None:
    """Compare ink the renderer painted with the opening VERA cut for it."""
    with Image.open(picture) as image, Image.open(matte) as mask:
        assert image.size == mask.size
        ink = image.convert("L").point(lambda value: 255 if value < 128 else 0)
        opening = mask.getchannel("A").point(lambda value: 255 if value == 0 else 0)
        assert mask.getchannel("A").getextrema() == (0, 191)
    painted, opened = _bounds(ink), _bounds(opening)
    # No selected ink lies outside, and the opening is never loose either.
    assert opened[0] <= painted[0] and opened[1] <= painted[1]
    assert opened[2] >= painted[2] and opened[3] >= painted[3]
    assert all(abs(a - b) <= 1 for a, b in zip(opened, painted, strict=True))
    covered = Image.composite(Image.new("L", ink.size), ink, opening)
    assert covered.getbbox() is None
    if cut:
        assert opened[0] == 0


@pytest.mark.slow
@pytest.mark.parametrize("size", [(1920, 1080), (3840, 2160)], ids=["1080p", "4K"])
@pytest.mark.parametrize("shot", ["wide", "tight", "cut", "moving"])
def test_masks_cover_the_words_in_the_prepared_pictures(
    tmp_path: Path, page: Page, size: tuple[int, int], shot: str
) -> None:
    case = _case(tmp_path, page, size)
    cut = shot == "cut"
    sources = {
        "wide": [WIDE] * FRAMES,
        "tight": [_tight(size)] * FRAMES,
        "cut": [_tight(size, cut=True)] * FRAMES,
        "moving": [WIDE, MIDDLE, _tight(size)],
    }[shot]
    request = _request(page, sources, size, still=shot != "moving")
    build = case.pdf(FakePdfAuthority(page, [request]))
    raw, files, _ = _freeze(case, build)
    (segment,) = json.loads(raw)["ordinaryPdfDeliveries"][0]["segments"]
    prefix = f"ordinary-pdf:{PAYLOAD}:0"
    if shot == "moving":
        assert segment["kind"] == "sequence"
        for frame in range(FRAMES):
            picture = files[f"{prefix}:frame:{frame}"]
            with Image.open(picture) as image:
                assert image.size == size
            _check_registration(picture, files[f"{prefix}:matte:{frame}"], cut=False)
    else:
        assert segment["kind"] == "still"
        _check_registration(
            files[f"{prefix}:picture"], files[f"{prefix}:matte:0"], cut=cut
        )
    # The real compiler accepts exactly this delivery at this output size.
    document, dependencies = tmp_path / "document.json", tmp_path / "deps.json"
    document.write_text(case.transport.data["documentJson"])
    dependencies.write_bytes(raw)
    needs = invoke_bridge("needs", document, dependencies).needs
    assert needs["durationFrames"] == FRAMES


@pytest.mark.slow
def test_real_build_prepares_freezes_compiles_and_replays_offline(
    tmp_path: Path, page: Page, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(prep_media_inputs, "_qualified_tools", lambda _: None)
    case = _case(tmp_path, page)
    authority = FakePdfAuthority(
        page,
        [_request(page, [WIDE, MIDDLE, _tight(case.size)], case.size, still=False)],
    )
    ports: dict[str, StagePort] = {
        "generating_speech": NarrationStagePort(
            cast(
                NarrationService,
                SimpleNamespace(
                    provider=SimpleNamespace(adapter_version="synthetic/v1")
                ),
            )
        ),
        "compiling": CompileStagePort(),
        "writing_interchange": PackageStagePort(),
        "resolving_media": PackageStagePort(),
    }
    versions = {
        "narration-v2": "synthetic/v1",
        "prepare-media-v2": "authoring-media-preparation/v1",
        "compiler-v2": "compiler/v2",
        "v2-package": "v2-package/v1",
    }

    def agent(pdf: OrdinaryPdfBuild | None) -> LocalBuildAgentService:
        result = case.agent(ports, pdf)
        result.adapter_versions = versions
        return result

    first = agent(case.pdf(authority))
    assert first.run_one(JOB) == "queued"
    assert (
        "transport",
        "running",
        None,
        "preparing_pdf_pictures",
    ) in case.transport.reports
    (snapshot_path,) = (first.root / "snapshots").glob("*.json")
    snapshot = json.loads(snapshot_path.read_bytes())
    pdf_inputs = [key for key in snapshot["inputs"] if key.startswith("ordinary-pdf:")]
    assert len(pdf_inputs) == 1 + 2 * FRAMES
    inputs = first.root / "inputs" / JOB
    frozen = {p: p.read_bytes() for p in inputs.rglob("*") if p.is_file()}
    assert len(authority.reads) >= 4

    # From here the network, the renderer and the project's own copies are gone,
    # and the feature is off. The earlier Build must still finish from its files.
    shutil.rmtree(case.project / "Media")
    authority.reads.clear()

    def unavailable(*_: Any) -> Mapping[str, Any]:
        raise AssertionError("a frozen Build must not prepare pictures again")

    replay = case.pdf(authority, enabled=False, adapter=unavailable)
    tools = MediaTools()
    preparation = PreparationAuthorization(
        "frozen",
        (inputs,),
        first.root / "outputs",
        identity_hash(tools.fingerprint()),
        minimum_free_bytes=0,
    )
    ports["resolving_media"] = MediaStagePort(
        MediaStageAuthorization(PROJECT, snapshot_path.stem, preparation, {}),
        tools=tools,
    )

    def step(pdf: OrdinaryPdfBuild | None = replay) -> str:
        return agent(pdf).run_one(JOB, resumed_epoch=1, resumed_digest=SNAPSHOT)

    checks = authority.checks
    assert step() == "queued"  # The real media stage
    assert authority.checks > checks
    assert step() == "queued"  # The real compiler
    (compiled_path,) = (first.root / "outputs").glob(
        "*/compiling/timeline-manifest.json"
    )
    compiled = json.loads(compiled_path.read_bytes())
    (event,) = [e for e in compiled["events"] if e["kind"] == "primary_visual"]
    delivery = json.loads((inputs / "dependencies.json").read_bytes())[
        "ordinaryPdfDeliveries"
    ][0]
    assert event["ordinaryPdfComposite"]["delivery"] == delivery
    assert delivery["pin"]["selectedPage"] == page.source
    assert delivery["pin"]["pageIndex"] == 2
    # The registered PNG stays the event's source; it is never passed off as sharp.
    assert compiled["sources"][0]["originalHash"] == page.source["rasterDigest"]
    assert authority.reads == []
    assert {p: p.read_bytes() for p in inputs.rglob("*") if p.is_file()} == frozen

    with pytest.raises(AgentTransportRefusal, match="authority_unavailable"):
        step(None)
    authority.allowed = False
    with pytest.raises(AgentTransportRefusal, match="access_refused") as refused:
        step()
    assert "secret" not in str(refused.value)
    authority.allowed = True
    # The package half of #1871 is not here yet: it stops, with nothing shipped.
    step()
    assert case.transport.reports[-1][:2] in (
        ("writing_interchange", "failed"),
        ("writing_interchange", "waiting_reconcile"),
    )
    assert not list((first.root / "outputs").glob("*/package/Builds"))


def _unused(*_: Any) -> Mapping[str, Any]:
    raise AssertionError("the PDF path must stay unused")


def test_off_by_default_and_never_added_to_an_older_build(
    tmp_path: Path, page: Page
) -> None:
    case = _case(tmp_path, page)
    base = json.dumps(
        case.inputs.dependencies, sort_keys=True, separators=(",", ":")
    ).encode()
    authority = FakePdfAuthority(page, [{"payloadId": PAYLOAD}])
    assert OrdinaryPdfBuild(authority, case.project, _unused).enabled is False
    for build in (None, case.pdf(authority, enabled=False, adapter=_unused)):
        assert _freeze(case, build) == (base, {}, [])
    assert authority.checks == 0
    # Frozen without PDF pictures, then the flag turns on before it resumes.
    (tmp_path / "inputs" / "dependencies.json").write_bytes(base)
    enabled = case.pdf(authority, adapter=_unused)
    assert _freeze(case, enabled) == (base, {}, [])
    # On, but nothing was chosen for this job.
    (tmp_path / "inputs" / "dependencies.json").unlink()
    nothing = case.pdf(FakePdfAuthority(page, []), adapter=_unused)
    assert _freeze(case, nothing) == (base, {}, [])
    assert _leftovers(case) == []


def test_supplied_metadata_cannot_bind_its_own_pictures(
    tmp_path: Path, page: Page
) -> None:
    case = _case(tmp_path, page)
    pins = {case.source_id: ("v1", page.source["rasterDigest"])}
    assert case.inputs.dependencies is not None
    checked_compiler_dependencies(case.inputs.dependencies, case.transport.data, pins)
    supplied = {**case.inputs.dependencies, "ordinaryPdfDeliveries": []}
    with pytest.raises(FrozenInputRefusal, match="unverified PDF pictures"):
        checked_compiler_dependencies(supplied, case.transport.data, pins)


@pytest.mark.slow
def test_refusals_leave_nothing_and_never_fall_back(tmp_path: Path, page: Page) -> None:
    case = _case(tmp_path, page)
    request = _request(page, [WIDE] * FRAMES, case.size, still=True)

    def refused(code: str, authority: FakePdfAuthority, **options: Any) -> None:
        with pytest.raises(OrdinaryPdfRefusal) as error:
            _freeze(case, case.pdf(authority, **options))
        assert error.value.code == code
        assert _leftovers(case) == []

    denied = FakePdfAuthority(page, [request], allowed=False)
    refused("access_refused", denied)
    assert denied.calls == 0
    # Access withdrawn while the page is being read.
    refused("preparation_refused", FakePdfAuthority(page, [request], refuse_call=3))
    wrong = json.loads(json.dumps(request))
    wrong["plan"]["mattes"][0]["pageIndex"] = 1
    refused("preparation_refused", FakePdfAuthority(page, [wrong]))
    refused("adapter_timeout", FakePdfAuthority(page, [request]), timeout=0.05)

    def lost_lease() -> None:
        raise AgentTransportRefusal("revoked lease")

    slow = case.pdf(FakePdfAuthority(page, [request]), heartbeat_seconds=0.01)
    with pytest.raises(AgentTransportRefusal, match="revoked lease"):
        _freeze(case, slow, lost_lease)
    assert _leftovers(case) == []


@pytest.mark.slow
def test_staged_pictures_are_exact_and_replay_refuses_changes(
    tmp_path: Path, page: Page
) -> None:
    case = _case(tmp_path, page)
    request = _request(page, [WIDE] * FRAMES, case.size, still=True)
    authority = FakePdfAuthority(page, [request])
    answers: list[dict[str, Any]] = []
    real = case.pdf(authority).adapter

    def keep(job: Any, answer: Any, heartbeat: Any) -> Mapping[str, Any]:
        answers.append(json.loads(json.dumps(real(job, answer, heartbeat))))
        return answers[-1]

    first = _freeze(case, case.pdf(authority, adapter=keep))
    replay = case.pdf(authority, enabled=False, adapter=_unused)
    assert _freeze(case, replay) == first
    key = f"ordinary-pdf:{PAYLOAD}:0:picture"

    authority.chosen = [_request(page, [MIDDLE] * FRAMES, case.size, still=True)]
    with pytest.raises(OrdinaryPdfRefusal, match="frozen_selection_changed"):
        _freeze(case, replay)
    authority.chosen = [request]
    original = first[1][key].read_bytes()
    first[1][key].write_bytes(original[:-1] + b"x")
    with pytest.raises(OrdinaryPdfRefusal, match="artifact_changed"):
        _freeze(case, replay)
    first[1][key].write_bytes(original)
    assert _freeze(case, replay) == first

    # A lying or damaged adapter answer never reaches the job's inputs.
    shutil.rmtree(case.root / "inputs" / "ordinary-pdf")
    outside = tmp_path / "outside.png"
    outside.write_bytes(original)
    link = case.project / "Media" / "link.png"
    link.symlink_to(outside)
    changed = case.project / "Media" / "changed.png"
    changed.write_bytes(original + b"x")
    for path, code in (
        (outside, "untrusted_artifact"),
        (link, "untrusted_artifact"),
        (changed, "artifact_changed"),
    ):
        answer = json.loads(json.dumps(answers[0]))
        answer["mediaPaths"][key] = str(path)
        lying = case.pdf(authority, adapter=lambda *_, a=answer: a)
        with pytest.raises(OrdinaryPdfRefusal) as error:
            _freeze(case, lying)
        assert error.value.code == code
        assert _leftovers(case) == []
