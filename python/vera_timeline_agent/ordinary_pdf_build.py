"""Prepare, stage and replay ordinary PDF Spotlight pictures for a frozen Build.

Off by default (#1871). The host supplies exact requests and current access; the
guarded TypeScript Prep Media adapter verifies and draws the pinned page in its
own process. This module copies the immutable results under the job's private
inputs and binds them to the compiler dependencies before the snapshot freezes.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import queue
import re
import shutil
import subprocess
import tempfile
import threading
import time
from collections.abc import Callable, Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from typing import IO, Any, Protocol

from .build_jobs import BuildJobError
from .build_submission_inputs import (
    FrozenInputRefusal,
    bound_ordinary_pdf_dependencies,
)
from .ordinary_pdf_delivery import verify_ordinary_pdf_artifacts

BUILD_SCHEMA = "vera.ordinary-pdf-build.v1"
_RECORD_SCHEMA = "vera.ordinary-pdf-staged.v1"
_ROOT = Path(__file__).resolve().parents[2]
_CLI = _ROOT / "packages/public-page-capture/src/ordinary-pdf-build-cli.ts"
_NODE = "v24.19.0"
_CODE = re.compile(r"[a-z][a-z0-9_]{0,63}\Z")
_KEY = re.compile(
    r"ordinary-pdf:[0-9a-f-]{36}:\d+:(picture|manifest|frame:\d+|matte:\d+)\Z"
)
_METHODS = frozenset(
    {
        "research.authorize",
        "research.get",
        "capture.getRevision",
        "capture.readRasterArtifact",
        "capture.readRestrictedProvenance",
        "capture.verifyAuthoringUseDecision",
        "capture.validateAuthoringReference",
        "capture.readPinnedPdfArtifact",
    }
)
# One reply can carry a 32 MiB picture as base64; a delivery names 6000 frames.
_MAX_LINE = 64 * 1024 * 1024
_MAX_RECORD = 32 * 1024 * 1024
_CHUNK = 1024 * 1024


class OrdinaryPdfRefusal(FrozenInputRefusal):
    """A fixed code only: never a path, address, token or page text."""

    def __init__(self, code: str) -> None:
        self.code = code if _CODE.fullmatch(code) else "preparation_refused"
        super().__init__(f"ordinary PDF pictures refused: {self.code}")


class OrdinaryPdfAuthority(Protocol):
    """Trusted host port. Every method must refuse by raising."""

    def requests(self, project_id: str, job_id: str) -> Sequence[Mapping[str, Any]]:
        """Exact pins, evaluated cameras and confirmed words chosen for this job."""

    def principal(self, project_id: str, job_id: str) -> Mapping[str, Any]: ...

    def authorize(
        self, project_id: str, job_id: str, request: Mapping[str, Any]
    ) -> None:
        """Recheck current project, occurrence and source access for one request."""

    def call(self, method: str, params: list[Any]) -> Any:
        """Answer one authorized read for the adapter; bytes stay ``bytes``."""


OrdinaryPdfAdapter = Callable[
    [Mapping[str, Any], Callable[[str, list[Any]], Any], Callable[[], None]],
    Mapping[str, Any],
]


@dataclass(frozen=True)
class OrdinaryPdfBuild:
    """The ordinary PDF path of one local agent. ``enabled`` gates new work only."""

    authority: OrdinaryPdfAuthority
    project_root: Path
    adapter: OrdinaryPdfAdapter
    enabled: bool = False


@dataclass(frozen=True)
class QualifiedPdfRenderer:
    """The provisioned Linux worker that ``LinuxPdfCropSandbox`` requires."""

    runtime_root: Path
    runtime_digest: str
    bubblewrap: Path
    delegated_cgroup: Path


def _encoded(value: Any) -> Any:
    if isinstance(value, (bytes, bytearray)):
        return {"$bytes": base64.b64encode(value).decode()}
    if isinstance(value, Mapping):
        return {key: _encoded(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_encoded(item) for item in value]
    return value


def _paced(heartbeat: Callable[[], None], seconds: float) -> Callable[[], None]:
    """Renew on elapsed time, however busy or quiet the work is."""
    last: float | None = None

    def beat() -> None:
        nonlocal last
        now = time.monotonic()
        if last is None or now - last >= seconds:
            heartbeat()
            last = time.monotonic()

    return beat


class NodeOrdinaryPdfAdapter:
    """Run the guarded Prep Media adapter for one job and answer its questions."""

    def __init__(
        self,
        renderer: QualifiedPdfRenderer | None,
        *,
        command: Sequence[str] | None = None,
        timeout: float = 3600.0,
        heartbeat_seconds: float = 15.0,
    ) -> None:
        if command is None:
            # Without a renderer the process still draws saved pages, which are
            # pictures already. It refuses any PDF with ``renderer_unavailable``.
            settings = renderer and (
                str(renderer.runtime_root),
                renderer.runtime_digest,
                str(renderer.bubblewrap),
                str(renderer.delegated_cgroup),
            )
            command = ("node", "--import", "tsx", str(_CLI), *(settings or ()))
        self.command = tuple(command)
        self.timeout = timeout
        self.heartbeat_seconds = heartbeat_seconds

    def __call__(
        self,
        job: Mapping[str, Any],
        answer: Callable[[str, list[Any]], Any],
        heartbeat: Callable[[], None],
    ) -> Mapping[str, Any]:
        environment = {"PATH": os.environ.get("PATH", os.defpath)}
        try:
            version = subprocess.run(
                ["node", "--version"],
                check=True,
                capture_output=True,
                text=True,
                timeout=10,
                env=environment,
            )
            if version.stdout.strip() != _NODE:
                raise OrdinaryPdfRefusal("node_version_mismatch")
            process = subprocess.Popen(
                self.command,
                cwd=_ROOT,
                env=environment,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
        except (OSError, subprocess.SubprocessError):
            raise OrdinaryPdfRefusal("adapter_unavailable") from None
        assert process.stdin is not None and process.stdout is not None
        lines: queue.Queue[bytes] = queue.Queue()
        reader = threading.Thread(
            target=self._read, args=(process.stdout, lines), daemon=True
        )
        reader.start()
        deadline = time.monotonic() + self.timeout
        beat = _paced(heartbeat, self.heartbeat_seconds)
        try:
            self._send(process.stdin, job)
            while True:
                message = self._next(lines, deadline, beat)
                if "done" in message:
                    result = message["done"]
                    if not isinstance(result, dict):
                        raise OrdinaryPdfRefusal("adapter_protocol")
                    return result
                if "refused" in message:
                    raise OrdinaryPdfRefusal(str(message["refused"]))
                method, params = message.get("method"), message.get("params")
                if method not in _METHODS or not isinstance(params, list):
                    raise OrdinaryPdfRefusal("adapter_protocol")
                try:
                    reply = {"id": message.get("id"), "result": answer(method, params)}
                except Exception:
                    # Refuse the read; the adapter then stops without publishing.
                    reply = {"id": message.get("id"), "refused": True}
                self._send(process.stdin, reply)
        except OSError:
            raise OrdinaryPdfRefusal("adapter_stopped") from None
        finally:
            self._stop(process)
            reader.join(timeout=5)
            process.stdout.close()

    @staticmethod
    def _stop(process: subprocess.Popen[bytes]) -> None:
        """Let a cancelled render empty its sandbox lane before any hard kill."""
        assert process.stdin is not None
        with suppress(OSError):
            process.stdin.close()
        with suppress(OSError):
            process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()

    @staticmethod
    def _read(stream: IO[bytes], lines: queue.Queue[bytes]) -> None:
        try:
            while line := stream.readline(_MAX_LINE + 1):
                lines.put(line)
        except (OSError, ValueError):
            pass
        lines.put(b"")

    @staticmethod
    def _send(stream: IO[bytes], value: Mapping[str, Any]) -> None:
        stream.write(json.dumps(_encoded(value), allow_nan=False).encode() + b"\n")
        stream.flush()

    def _next(
        self,
        lines: queue.Queue[bytes],
        deadline: float,
        beat: Callable[[], None],
    ) -> dict[str, Any]:
        while True:
            beat()
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise OrdinaryPdfRefusal("adapter_timeout")
            try:
                line = lines.get(timeout=min(remaining, self.heartbeat_seconds))
                break
            except queue.Empty:
                continue
        if not line.endswith(b"\n") or len(line) > _MAX_LINE:
            raise OrdinaryPdfRefusal("adapter_stopped")
        try:
            message = json.loads(line)
        except ValueError:
            raise OrdinaryPdfRefusal("adapter_protocol") from None
        if not isinstance(message, dict):
            raise OrdinaryPdfRefusal("adapter_protocol")
        return message


def _digest(value: Any) -> str:
    raw = json.dumps(
        value, sort_keys=True, separators=(",", ":"), allow_nan=False
    ).encode()
    return "sha256:" + hashlib.sha256(raw).hexdigest()


def _requests(
    build: OrdinaryPdfBuild, project_id: str, job_id: str
) -> list[dict[str, Any]]:
    try:
        return [dict(item) for item in build.authority.requests(project_id, job_id)]
    except Exception:
        raise OrdinaryPdfRefusal("requests_unavailable") from None


def authorize_ordinary_pdf(
    build: OrdinaryPdfBuild,
    project_id: str,
    job_id: str,
    requests: Sequence[Mapping[str, Any]],
) -> None:
    """Ask again for every page. A retained file is never an access grant."""
    for request in requests:
        try:
            build.authority.authorize(project_id, job_id, request)
        except Exception:
            raise OrdinaryPdfRefusal("access_refused") from None


def _artifacts(deliveries: Sequence[Mapping[str, Any]]) -> dict[str, tuple[str, str]]:
    """Every expected locator, its digest, and its fixed staged file name."""
    found: dict[str, tuple[str, str]] = {}
    for delivery in deliveries:
        for segment in delivery["segments"]:
            first = segment["firstFrame"]
            prefix = f"ordinary-pdf:{delivery['payloadId']}:{first}"
            folder = f"{delivery['payloadId']}/{first}"
            if segment["kind"] == "still":
                found[f"{prefix}:picture"] = (
                    segment["picture"]["digest"],
                    f"{folder}/picture.png",
                )
            elif segment["kind"] == "sequence":
                found[f"{prefix}:manifest"] = (
                    segment["manifestDigest"],
                    f"{folder}/manifest.json",
                )
                for index, frame in enumerate(segment["frames"]):
                    found[f"{prefix}:frame:{frame['frame']}"] = (
                        frame["picture"]["digest"],
                        f"{folder}/frame-{index + 1:06d}.png",
                    )
            for matte in segment.get("mattes", []):
                found[f"{prefix}:matte:{matte['firstFrame']}"] = (
                    matte["artifact"]["digest"],
                    f"{folder}/matte-{matte['firstFrame']}.png",
                )
    if any(_KEY.fullmatch(key) is None for key in found):
        raise OrdinaryPdfRefusal("invalid_delivery")
    return found


def _copy(source: Path, media: Path, destination: Path, digest: str) -> None:
    """Copy one exact verified file from the project's own Media folder."""
    if (
        not source.is_absolute()
        or ".." in source.parts
        or not source.is_relative_to(media)
        or any(part.is_symlink() for part in (source, *source.parents))
    ):
        raise OrdinaryPdfRefusal("untrusted_artifact")
    destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    state = hashlib.sha256()
    descriptor = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(descriptor, "rb") as reader:
        target = os.open(
            destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600
        )
        with os.fdopen(target, "wb") as writer:
            while part := reader.read(_CHUNK):
                state.update(part)
                writer.write(part)
            writer.flush()
            os.fsync(writer.fileno())
    if "sha256:" + state.hexdigest() != digest:
        raise OrdinaryPdfRefusal("artifact_changed")


def _sync_directory(path: Path) -> None:
    descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def _prepare(
    build: OrdinaryPdfBuild,
    project_id: str,
    job_id: str,
    inputs: Path,
    document: Mapping[str, Any],
    dependencies: bytes,
    requests: list[dict[str, Any]],
    heartbeat: Callable[[], None],
) -> None:
    try:
        principal = dict(build.authority.principal(project_id, job_id))
    except Exception:
        raise OrdinaryPdfRefusal("requests_unavailable") from None
    root = build.project_root
    if not root.is_absolute() or any(p.is_symlink() for p in (root, *root.parents)):
        raise OrdinaryPdfRefusal("untrusted_project_root")
    result = build.adapter(
        {
            "schema": BUILD_SCHEMA,
            "projectRoot": str(root),
            "principal": principal,
            "document": document,
            "occurrenceResolutions": json.loads(dependencies)["occurrenceResolutions"],
            "requests": requests,
        },
        build.authority.call,
        heartbeat,
    )
    deliveries, paths = result.get("deliveries"), result.get("mediaPaths")
    if not isinstance(deliveries, list) or not isinstance(paths, dict):
        raise OrdinaryPdfRefusal("adapter_protocol")
    if [item.get("payloadId") for item in deliveries] != [
        item["payloadId"] for item in requests
    ]:
        raise OrdinaryPdfRefusal("invalid_delivery")
    # Schema first: the staged names below come from these fields.
    bound_ordinary_pdf_dependencies(dependencies, deliveries)
    expected = _artifacts(deliveries)
    if set(paths) != set(expected):
        raise OrdinaryPdfRefusal("invalid_delivery")
    staging = Path(tempfile.mkdtemp(prefix=".ordinary-pdf-", dir=inputs))
    try:
        beat = _paced(heartbeat, 15.0)
        for key, (digest, name) in expected.items():
            beat()
            _copy(Path(paths[key]), root / "Media", staging / "files" / name, digest)
        record = {
            "schema": _RECORD_SCHEMA,
            "requestsDigest": _digest(requests),
            "dependenciesDigest": "sha256:" + hashlib.sha256(dependencies).hexdigest(),
            "deliveries": deliveries,
        }
        raw = json.dumps(record, sort_keys=True, separators=(",", ":")).encode()
        if len(raw) > _MAX_RECORD:
            raise OrdinaryPdfRefusal("delivery_too_large")
        with (staging / "record.json").open("xb") as stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        verify_ordinary_pdf_artifacts(
            {"ordinaryPdfDeliveries": deliveries},
            {key: staging / "files" / name for key, (_, name) in expected.items()},
            (inputs,),
        )
        _sync_directory(staging)
        # One rename publishes the whole set; a crash before it leaves nothing.
        staging.rename(inputs / "ordinary-pdf")
        _sync_directory(inputs)
    finally:
        shutil.rmtree(staging, ignore_errors=True)


def freeze_ordinary_pdf(
    build: OrdinaryPdfBuild | None,
    project_id: str,
    job_id: str,
    inputs: Path,
    document: Mapping[str, Any],
    dependencies: bytes,
    heartbeat: Callable[[], None],
) -> tuple[bytes, dict[str, Path], list[dict[str, Any]]]:
    """Return the dependencies to freeze, their PDF files, and what to recheck.

    A Build frozen without PDF pictures never gains them, and one frozen with
    them replays those exact files offline, whatever the flag says now.
    """
    staged = inputs / "ordinary-pdf"
    retained = staged.is_symlink() or staged.exists()
    if not retained and (
        build is None or not build.enabled or (inputs / "dependencies.json").exists()
    ):
        return dependencies, {}, []
    if build is None:
        raise OrdinaryPdfRefusal("authority_unavailable")
    try:
        requests = _requests(build, project_id, job_id)
        if not retained:
            if not requests:
                return dependencies, {}, []
            authorize_ordinary_pdf(build, project_id, job_id, requests)
            _prepare(
                build,
                project_id,
                job_id,
                inputs,
                document,
                dependencies,
                requests,
                heartbeat,
            )
        # Prepared now or on an earlier run: always read back what was retained.
        authorize_ordinary_pdf(build, project_id, job_id, requests)
        if staged.is_symlink() or (staged / "record.json").is_symlink():
            raise OrdinaryPdfRefusal("untrusted_artifact")
        with (staged / "record.json").open("rb") as stream:
            raw = stream.read(_MAX_RECORD + 1)
        record = json.loads(raw) if len(raw) <= _MAX_RECORD else None
        if (
            not isinstance(record, dict)
            or record.get("schema") != _RECORD_SCHEMA
            or record.get("requestsDigest") != _digest(requests)
            or record.get("dependenciesDigest")
            != "sha256:" + hashlib.sha256(dependencies).hexdigest()
        ):
            raise OrdinaryPdfRefusal("frozen_selection_changed")
        bound = bound_ordinary_pdf_dependencies(dependencies, record["deliveries"])
        locators = {
            key: staged / "files" / name
            for key, (_, name) in _artifacts(record["deliveries"]).items()
        }
        verify_ordinary_pdf_artifacts(json.loads(bound), locators, (inputs,))
        return bound, locators, requests
    except FrozenInputRefusal:
        raise
    except BuildJobError:
        raise OrdinaryPdfRefusal("artifact_changed") from None
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        raise OrdinaryPdfRefusal("invalid_delivery") from None
