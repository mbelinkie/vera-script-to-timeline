"""Opt-in, loopback-only #382 transport for already authorized frozen jobs.

Transport leases never authorize native effects. This runner executes at most one
local stage, with explicitly injected #157 ports, and reports untrusted progress.
There is no background daemon, native auto-consent, or retry of build effects.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import stat
from collections.abc import Callable, Mapping
from contextlib import suppress
from dataclasses import dataclass, field
from http.client import HTTPException
from pathlib import Path
from typing import Any, Protocol
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import (
    HTTPRedirectHandler,
    ProxyHandler,
    Request,
    build_opener,
)

from .build_compile_stage import CompileStagePort
from .build_composition import (
    BuildComposition,
    EffectState,
    FrozenBuildSnapshot,
    SnapshotRepository,
    StagePort,
)
from .build_jobs import (
    CORE_STAGES,
    STUDIO_STAGES,
    BuildJobError,
    BuildJobStore,
    BuildRequest,
    NeedsAction,
    StageContext,
    publish_immutable_output,
)
from .build_media_stage import MediaStagePort
from .build_narration_stage import NarrationStagePort
from .build_package_stage import PackageStagePort, VerifyPackageStagePort
from .build_stage_receipt import hash_file, read_receipt
from .build_studio_stage import (
    BuildStudioStagePort,
    NativeAuthorization,
    VerifyStudioStagePort,
    check_native_authority_freshness,
)
from .build_submission_inputs import (
    FrozenInputRefusal,
    TrustedBuildInputAuthority,
    checked_compiler_dependencies,
    frozen_source_file,
)
from .build_timeline_once import exclusive_resolve_build
from .media_preparation import MediaTools, rational
from .narration.models import canonical_json_bytes
from .ordinary_pdf_build import (
    OrdinaryPdfBuild,
    authorize_ordinary_pdf,
    freeze_ordinary_pdf,
)
from .prep_media import _prepare_research_stills, _research_still_occurrences
from .prep_media_pages import (
    bind_page_captures,
    frozen_page_occurrences,
    read_frozen_page_raster,
    watch_page_placements,
)
from .quote_spotlight import bind_quote_passages, highlighted_quotes
from .timeline_update_baseline import publish
from .update_apply_job import (
    UpdateRefusal,
    apply_reviewed_update,
    recover_update,
    report,
)
from .update_plan_job import UpdatePlanJob
from .v2_package import _compiler_hash
from .wall_countdown import (
    MAX_FRAME_BYTES,
    MAX_MANIFEST_BYTES,
    countdown_digest,
    countdown_frames,
    has_wall_of_text,
)
from .workflow_v2 import load_verified_package_v2

_SHA = re.compile(r"sha256:[a-f0-9]{64}\Z")
_AGENT = re.compile(r"sttag_[A-Za-z0-9_-]{43}\Z")
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\Z")

_MAX_RESPONSE = 2 * 1024 * 1024
# One Research revision (up to 4 MiB) plus its handoff.
_MAX_PAGE_RESPONSE = 5 * 1024 * 1024
_PAGE_TIMEOUT = 50
_MAX_INPUT = 512 * 1024
# Verified PDF frames and Spotlight geometry can exceed the usual limit.
_MAX_MEDIA_DEPENDENCIES = 32 * 1024 * 1024


class AgentTransportRefusal(RuntimeError):
    """No remote error message, secret, local path, or SQL detail is exposed."""


class _AgentStaleSnapshot(AgentTransportRefusal):
    """The host refused a new write because its frozen inputs changed."""


class _UpdateApprovalPending(Exception):
    """The agent still needs exact, current authority from the local person."""


class _AgentTransportUnavailable(AgentTransportRefusal):
    """Transient failure that can be retried for a read-only transfer."""


class _PlanMediaAuthorizationPending(Exception):
    """The host must authorize media preparation for the new local snapshot."""


@dataclass(frozen=True)
class QualifiedStagePipeline:
    """Real #157 ports supplied by the trusted local host, never the manifest.

    Media and provider authorization remain the ports' responsibility. Native
    ports must share one explicit permission and connected driver; this class
    does not mint permission or start Resolve.
    """

    narration: NarrationStagePort
    media: MediaStagePort
    package: PackageStagePort
    studio_build: BuildStudioStagePort | None = None
    studio_verify: VerifyStudioStagePort | None = None

    def resolved(
        self,
    ) -> tuple[dict[str, StagePort], dict[str, str], NativeAuthorization | None]:
        if (
            type(self.narration) is not NarrationStagePort
            or type(self.media) is not MediaStagePort
            or type(self.package) is not PackageStagePort
        ):
            raise AgentTransportRefusal("qualified core build ports required")
        ports: dict[str, StagePort] = {
            "generating_speech": self.narration,
            "resolving_media": self.media,
            "compiling": CompileStagePort(),
            "writing_interchange": self.package,
            "verifying_import_package": VerifyPackageStagePort(),
        }
        versions = {
            "narration-v2": self.narration.service.provider.adapter_version,
            "prepare-media-v2": "authoring-media-preparation/v1",
            "compiler-v2": "compiler/v2",
            "v2-package": "v2-package/v1",
            "v2-attestation": "vera-injected-delivery-attestation/v2",
        }
        if (self.studio_build is None) != (self.studio_verify is None):
            raise AgentTransportRefusal("both native build and readback ports required")
        native: NativeAuthorization | None = None
        if self.studio_build is not None and self.studio_verify is not None:
            if (
                type(self.studio_build) is not BuildStudioStagePort
                or type(self.studio_verify) is not VerifyStudioStagePort
                or self.studio_build.driver is not self.studio_verify.driver
                or self.studio_build.authorization != self.studio_verify.authorization
            ):
                raise AgentTransportRefusal("native ports do not share one authority")
            native = self.studio_build.authorization
            ports.update(
                building_resolve_timeline=self.studio_build,
                verifying_timeline=self.studio_verify,
            )
            versions.update(
                **{
                    "resolve-v2": (
                        "parent-local/v1"
                        if native.route == "Local"
                        else "injected-none/v2"
                    ),
                    "resolve-v2-readback": (
                        "parent-local-readback/v1"
                        if native.route == "Local"
                        else "injected-none-readback/v2"
                    ),
                }
            )
        return ports, versions, native


def _uuid(value: str) -> str:
    if not isinstance(value, str) or _UUID.fullmatch(value) is None:
        raise AgentTransportRefusal("invalid scoped job identifier")
    return value


def _unique(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    obj: dict[str, Any] = {}
    for key, value in pairs:
        if key in obj:
            raise AgentTransportRefusal("duplicate transport field")
        obj[key] = value
    return obj


def _validated_selected_pins(raw: object) -> dict[str, tuple[str, str]]:
    """Strict canonical claims; the trusted accepted-source lookup is separate."""
    if not isinstance(raw, list) or len(raw) > 256:
        raise AgentTransportRefusal("invalid selected source pins")
    pins: dict[str, tuple[str, str]] = {}
    for entry in raw:
        if not isinstance(entry, dict) or set(entry) != {
            "sourceId",
            "revision",
            "sha256",
        }:
            raise AgentTransportRefusal("invalid selected source pin shape")
        source_id, revision, digest = (
            entry["sourceId"],
            entry["revision"],
            entry["sha256"],
        )
        if (
            not isinstance(source_id, str)
            or _UUID.fullmatch(source_id) is None
            or not isinstance(revision, str)
            or not 1 <= len(revision) <= 256
            or revision != revision.strip()
            or any(ord(ch) < 32 or ord(ch) == 127 or ch in "/\\" for ch in revision)
            or not isinstance(digest, str)
            or _SHA.fullmatch(digest) is None
            or source_id in pins
        ):
            raise AgentTransportRefusal("invalid selected source pin identity")
        pins[source_id] = (revision, digest)
    if list(pins) != sorted(pins):
        raise AgentTransportRefusal("noncanonical selected source ordering")
    return pins


def _same_frozen_authority(
    original: Mapping[str, Any], current: Mapping[str, Any]
) -> bool:
    return all(
        original.get(key) == current.get(key)
        for key in (
            "projectId",
            "jobId",
            "targetId",
            "snapshotDigest",
            "buildClass",
            "jobKind",
            "update",
            "mode",
            "documentRevision",
            "documentDigest",
            "settingsRevision",
            "settingsDigest",
            "selectedSources",
            "productionNotesDigest",
        )
    )


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args: Any, **_kwargs: Any) -> None:
        return None


@dataclass(frozen=True)
class AgentCredentials:
    project_id: str
    token: str = field(repr=False)
    version: int = 1

    def __post_init__(self) -> None:
        _uuid(self.project_id)
        if (
            _AGENT.fullmatch(self.token) is None
            or type(self.version) is not int
            or self.version < 1
        ):
            raise AgentTransportRefusal("invalid local agent credentials")


class BuildTransport(Protocol):
    def poll(self) -> list[str]: ...
    def claim(self, job_id: str) -> tuple[int, str]: ...
    def frozen(self, job_id: str, epoch: int) -> dict[str, Any]: ...
    def progress(
        self,
        job_id: str,
        epoch: int,
        stage: str,
        status: str,
        digest: str | None,
        reason: str | None,
        *,
        partial_project_name: str | None = None,
    ) -> None: ...
    def bar_results(self, job_id: str, epoch: int, report: dict[str, Any]) -> None: ...
    def inspect(self, job_id: str, epoch: int, stage: str, digest: str) -> None: ...


class LoopbackBuildTransport:
    """Private-only HTTP. No proxy, redirects, or credentials on disk."""

    def __init__(self, base_url: str, credentials: AgentCredentials) -> None:
        parsed = urlsplit(base_url)
        if (
            parsed.scheme != "http"
            or parsed.hostname != "127.0.0.1"
            or parsed.username is not None
            or parsed.password is not None
            or parsed.path != ""
            or parsed.query
            or parsed.fragment
            or parsed.port is None
            or parsed.port < 1024
            or parsed.port > 65535
            or parsed.netloc != f"127.0.0.1:{parsed.port}"
        ):
            raise AgentTransportRefusal("private loopback transport required")
        self._base = base_url
        self._credentials = credentials
        self._opener = build_opener(ProxyHandler({}), _NoRedirect())
        self.refresh_plan_targets: Callable[[], None] | None = None

    def _headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self._credentials.token}",
            "X-Agent-Credential-Version": str(self._credentials.version),
            "X-Agent-Update-Plan": "v1",
            "X-Agent-Update-Apply": "v1",
        }

    def _call(
        self,
        method: str,
        path: str,
        payload: dict[str, Any] | None = None,
        *,
        timeout: int = 8,
        max_response: int = _MAX_RESPONSE,
    ) -> dict[str, Any]:
        data = (
            json.dumps(payload, separators=(",", ":")).encode()
            if payload is not None
            else None
        )
        headers = self._headers()
        if data is not None:
            headers["Content-Type"] = "application/json"
        request = Request(self._base + path, data=data, headers=headers, method=method)
        try:
            with self._opener.open(request, timeout=timeout) as response:
                if response.status not in (200, 202):
                    raise AgentTransportRefusal("agent transport refused")
                raw = response.read(max_response + 1)
                if (
                    len(raw) > max_response
                    or response.headers.get("Cache-Control") != "no-store"
                ):
                    raise AgentTransportRefusal("unsafe agent response")
                length = response.headers.get("Content-Length")
                if length is not None and len(raw) < int(length):
                    raise _AgentTransportUnavailable("incomplete agent response")
            result: Any = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique)
            if not isinstance(result, dict):
                raise AgentTransportRefusal("invalid agent response")
            return result
        except HTTPError as error:
            if error.code == 409:
                with suppress(ValueError, OSError):
                    refusal = json.loads(error.read(1024))
                    if (
                        isinstance(refusal, dict)
                        and refusal.get("error") == "stale_snapshot"
                    ):
                        error.close()
                        raise _AgentStaleSnapshot("frozen inputs changed") from None
            error.close()
            if error.code in (502, 503, 504):
                raise _AgentTransportUnavailable(
                    "agent transport unavailable"
                ) from None
            raise AgentTransportRefusal(
                "agent transport unavailable or refused"
            ) from None
        except (URLError, OSError, HTTPException):
            raise _AgentTransportUnavailable("agent transport unavailable") from None
        except (UnicodeError, ValueError):
            raise AgentTransportRefusal(
                "agent transport unavailable or refused"
            ) from None

    def countdown_bytes(
        self, job_id: str, epoch: int, ordinal: int, limit: int
    ) -> bytes:
        path = (
            self._root() + f"/jobs/{_uuid(job_id)}/leases/{epoch}/countdown/{ordinal}"
        )
        request = Request(self._base + path, headers=self._headers())
        try:
            with self._opener.open(request, timeout=8) as response:
                expected = "application/json" if ordinal == 0 else "image/png"
                if (
                    response.status != 200
                    or response.headers.get("Cache-Control") != "no-store"
                    or response.headers.get_content_type() != expected
                ):
                    raise AgentTransportRefusal("Invalid frozen countdown response.")
                raw: bytes = response.read(limit + 1)
                if not 0 < len(raw) <= limit:
                    raise AgentTransportRefusal("Invalid frozen countdown size.")
                return raw
        except (HTTPError, URLError, OSError):
            raise AgentTransportRefusal(
                "The selected countdown is unavailable from the project host."
            ) from None

    def _root(self) -> str:
        return f"/v1/agent/projects/{self._credentials.project_id}"

    def resolve_inventory(self, report: Mapping[str, Any]) -> None:
        """Send what Resolve on this Mac offers; the server judges it."""
        result = self._call("POST", self._root() + "/resolve-inventory", dict(report))
        if (
            result.get("recorded") is not True
            or result.get("checkId") != report["checkId"]
        ):
            raise AgentTransportRefusal("Resolve check not recorded")

    def poll(self) -> list[str]:
        if self.refresh_plan_targets is not None:
            self.refresh_plan_targets()
        jobs = self._call("GET", self._root() + "/queue").get("jobIds")
        if not isinstance(jobs, list) or len(jobs) > 50:
            raise AgentTransportRefusal("invalid queue response")
        return [_uuid(item) for item in jobs]

    def observe_update_plan_target(self, observation: dict[str, Any]) -> None:
        reply = self._call("POST", self._root() + "/queue", observation)
        if reply.get("recorded") is not True:
            raise AgentTransportRefusal("update target not recorded")

    def report_update_plan(
        self, job_id: str, epoch: int, report: dict[str, Any]
    ) -> None:
        if type(epoch) is not int or epoch < 1:
            raise AgentTransportRefusal("invalid lease epoch")
        reply = self._call(
            "POST",
            self._root() + f"/jobs/{_uuid(job_id)}/leases/{epoch}/update-plan",
            report,
        )
        if reply.get("recorded") is not True:
            raise AgentTransportRefusal("update plan not recorded")

    def report_update_apply(
        self, job_id: str, epoch: int, report: dict[str, Any]
    ) -> None:
        if type(epoch) is not int or epoch < 1:
            raise AgentTransportRefusal("invalid lease epoch")
        reply = self._call(
            "POST",
            self._root() + f"/jobs/{_uuid(job_id)}/leases/{epoch}/update-report",
            report,
        )
        if reply.get("recorded") is not True:
            raise AgentTransportRefusal("update report not recorded")

    def claim(self, job_id: str) -> tuple[int, str]:
        value = self._call("POST", self._root() + f"/jobs/{_uuid(job_id)}/claim")
        epoch, digest = value.get("leaseEpoch"), value.get("snapshotDigest")
        if (
            type(epoch) is not int
            or epoch < 1
            or not isinstance(digest, str)
            or not _SHA.fullmatch(digest)
        ):
            raise AgentTransportRefusal("invalid claim response")
        return epoch, digest

    def frozen(self, job_id: str, epoch: int) -> dict[str, Any]:
        if type(epoch) is not int or epoch < 1:
            raise AgentTransportRefusal("invalid lease epoch")
        return self._call(
            "GET", self._root() + f"/jobs/{_uuid(job_id)}/leases/{epoch}/frozen"
        )

    def frozen_page_inputs(
        self, job_id: str, epoch: int, payload_id: str
    ) -> dict[str, Any]:
        path = (
            self._root()
            + f"/jobs/{_uuid(job_id)}/leases/{epoch}/page-inputs/{_uuid(payload_id)}"
        )

        def fetch() -> dict[str, Any]:
            # Each page can need two bounded Research reads. Renew before each
            # attempt so a read timeout still leaves the lease available to retry.
            self.progress(job_id, epoch, "transport", "running", None, None)
            return self._call(
                "GET", path, timeout=_PAGE_TIMEOUT, max_response=_MAX_PAGE_RESPONSE
            )

        try:
            return fetch()
        except _AgentTransportUnavailable:
            return fetch()

    def progress(
        self,
        job_id: str,
        epoch: int,
        stage: str,
        status: str,
        digest: str | None,
        reason: str | None,
        *,
        partial_project_name: str | None = None,
    ) -> None:
        if type(epoch) is not int or epoch < 1:
            raise AgentTransportRefusal("invalid lease epoch")
        job_id = _uuid(job_id)
        if partial_project_name is not None and (
            reason != "stopped_partway"
            or not re.fullmatch(
                rf"VERA Delivery {job_id} [0-9a-f]{{12}}", partial_project_name
            )
        ):
            raise AgentTransportRefusal("invalid partial project name")
        self._call(
            "POST",
            self._root() + f"/jobs/{job_id}/leases/{epoch}/progress",
            {
                "status": status,
                "stageKey": stage,
                "receiptDigest": digest,
                "reasonCode": reason,
                **(
                    {"partialProjectName": partial_project_name}
                    if partial_project_name is not None
                    else {}
                ),
            },
        )

    def bar_results(self, job_id: str, epoch: int, report: dict[str, Any]) -> None:
        if type(epoch) is not int or epoch < 1:
            raise AgentTransportRefusal("invalid lease epoch")
        result = self._call(
            "POST",
            self._root() + f"/jobs/{_uuid(job_id)}/leases/{epoch}/bar-results",
            report,
        )
        if result.get("recorded") is not True:
            raise AgentTransportRefusal("bar results not recorded")

    def inspect(self, job_id: str, epoch: int, stage: str, digest: str) -> None:
        """Request trusted server-side inspection; this is not an agent proof."""
        if type(epoch) is not int or epoch < 1 or _SHA.fullmatch(digest) is None:
            raise AgentTransportRefusal("invalid independent inspection request")
        result = self._call(
            "POST",
            self._root() + f"/jobs/{_uuid(job_id)}/leases/{epoch}/inspect",
            {"stageKey": stage, "receiptDigest": digest},
        )
        if not isinstance(result.get("eventId"), str):
            raise AgentTransportRefusal("independent inspection unavailable")


def _private_root(root: Path) -> Path:
    path = root.absolute()
    if any(part.is_symlink() for part in (path, *path.parents)):
        raise AgentTransportRefusal("unsafe local build root")
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    facts = path.stat()
    if (
        not stat.S_ISDIR(facts.st_mode)
        or (facts.st_mode & 0o777) != 0o700
        or facts.st_uid != os.getuid()
    ):
        raise AgentTransportRefusal("private build root required")
    return path


def _immutable(path: Path, raw: bytes, limit: int = _MAX_INPUT) -> None:
    if len(raw) < 1 or len(raw) > limit or path.is_symlink():
        raise AgentTransportRefusal("invalid frozen input")
    try:
        descriptor = os.open(
            path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600
        )
    except FileExistsError:
        facts = path.stat(follow_symlinks=False)
        if (
            not stat.S_ISREG(facts.st_mode)
            or facts.st_nlink != 1
            or (facts.st_mode & 0o777) != 0o600
            or path.read_bytes() != raw
        ):
            raise AgentTransportRefusal("frozen local input changed") from None
        return
    try:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
    except BaseException:
        path.unlink(missing_ok=True)
        raise


def _checked_frozen(
    value: dict[str, Any], project_id: str, job_id: str, expected: str | None = None
) -> dict[str, Any]:
    if (
        value.get("projectId") != project_id
        or value.get("jobId") != job_id
        or value.get("mode") not in ("free", "studio")
        or value.get("buildClass") not in ("preview", "release")
        or value.get("jobKind", "build") not in ("build", "update_plan", "update_apply")
        or (
            value.get("jobKind") in ("update_plan", "update_apply")
            and (value["buildClass"], value["mode"]) != ("preview", "studio")
        )
        or not isinstance(value.get("documentJson"), str)
        or not isinstance(value.get("settingsJson"), str)
        or type(value.get("documentRevision")) is not int
        or value["documentRevision"] < 0
        or type(value.get("settingsRevision")) is not int
        or value["settingsRevision"] < 1
    ):
        raise AgentTransportRefusal("untrusted or unsupported frozen manifest")
    if value.get("jobKind") == "update_apply":
        update = value.get("update")
        if not isinstance(update, dict) or set(update) != {
            "agentId",
            "planJobId",
            "planDigest",
            "rows",
        }:
            raise AgentTransportRefusal("invalid frozen update selection")
        for key in ("agentId", "planJobId"):
            _uuid(update[key] if isinstance(update[key], str) else "")
        plan = update["planDigest"]
        rows = update["rows"]
        if (not isinstance(plan, str) or not _SHA.fullmatch(plan)) or (
            rows != "all_safe"
            and (
                not isinstance(rows, list)
                or not 0 < len(rows) <= 2048
                or not all(isinstance(row, str) and 0 < len(row) <= 256 for row in rows)
                or len(set(rows)) != len(rows)
            )
        ):
            raise AgentTransportRefusal("invalid frozen update selection")
    _validated_selected_pins(value.get("selectedSources"))
    for name, key in (
        ("documentJson", "documentDigest"),
        ("settingsJson", "settingsDigest"),
    ):
        digest = value.get(key)
        if (
            not isinstance(digest, str)
            or _SHA.fullmatch(digest) is None
            or "sha256:" + hashlib.sha256(value[name].encode("utf-8")).hexdigest()
            != digest
        ):
            raise AgentTransportRefusal("frozen input digest mismatch")
    # Absent when the build has no production notes; half a pair is refused.
    notes = value.get("productionNotesJson")
    if (notes is None) != (value.get("productionNotesDigest") is None) or (
        notes is not None
        and (
            not isinstance(notes, str)
            or "sha256:" + hashlib.sha256(notes.encode("utf-8")).hexdigest()
            != value["productionNotesDigest"]
        )
    ):
        raise AgentTransportRefusal("frozen input digest mismatch")
    snapshot = value.get("snapshotDigest")
    if (
        not isinstance(snapshot, str)
        or _SHA.fullmatch(snapshot) is None
        or (expected and snapshot != expected)
    ):
        raise AgentTransportRefusal("snapshot claim mismatch")
    target = value.get("targetId")
    _uuid(target if isinstance(target, str) else "")
    return value


def _freeze_page_inputs(
    manifest: dict[str, Any],
    dependencies: bytes,
    inputs: Path,
    read_page: Callable[[str], dict[str, Any]] | None,
) -> tuple[bytes, dict[str, Path]]:
    document = json.loads(manifest["documentJson"])
    prepared = json.loads(dependencies)
    delivered = {
        item["payloadId"] for item in prepared.get("ordinaryPdfDeliveries", [])
    }
    occurrences = frozen_page_occurrences(document)
    if any(
        payload.get("articlePresentation") is not None
        and payload["payloadId"] in delivered
        for payload, _ in occurrences
    ):
        raise AgentTransportRefusal("Article capture cannot use ordinary PDF delivery")
    payload_ids = [
        payload["payloadId"]
        for payload, _ in occurrences
        if payload["payloadId"] not in delivered
    ]
    watch = watch_page_placements(document)
    quote_passages = list(highlighted_quotes(document))
    if not payload_ids and not watch and not quote_passages:
        return dependencies, {}
    media_paths: dict[str, str] = {}
    watch_paths: dict[str, Path] = {}
    tools = MediaTools()
    if quote_passages:
        try:
            bind_quote_passages(document, prepared)
            highlight_ids = {
                boxes[0]["backgroundPayloadId"] for _, boxes in quote_passages
            }
            _prepare_research_stills(
                [
                    (payload, owner)
                    for payload, owner in _research_still_occurrences(document)
                    if payload["payloadId"] in highlight_ids
                ],
                prepared,
                media_paths,
                inputs / "Media",
                tools=tools,
                research_origin="",
                reader=None,
            )
        except NeedsAction as error:
            raise AgentTransportRefusal(str(error)) from error
    for payload_id in [*payload_ids, *watch]:
        outcome = (
            inputs / f"youtube-outcome-{_uuid(payload_id)}.json"
            if payload_id in watch
            else None
        )
        retained = outcome is not None and (outcome.exists() or outcome.is_symlink())
        if retained and outcome is not None:
            transfer = _read_page_outcome(outcome)
        elif read_page is not None:
            transfer = read_page(payload_id)
        else:
            raise AgentTransportRefusal("prepared page inputs unavailable")
        page_inputs = transfer.get("pageInputs")
        if (
            transfer.get("snapshotDigest") != manifest["snapshotDigest"]
            or not isinstance(page_inputs, dict)
            or not isinstance(page_inputs.get("projectRoot"), str)
            or not isinstance(page_inputs.get("handoff"), dict)
        ):
            raise AgentTransportRefusal("prepared page inputs unavailable")
        raster_root = Path(page_inputs["projectRoot"])
        if not raster_root.is_absolute() or ".." in raster_root.parts:
            raise AgentTransportRefusal("invalid page capture root")
        try:
            if outcome is not None:
                handoff = page_inputs["handoff"]
                raster = _bind_watch_page(
                    payload_id,
                    watch[payload_id],
                    prepared,
                    handoff,
                    raster_root,
                    inputs,
                )
                if raster is not None:
                    watch_paths[f"youtube-page:{payload_id}"] = raster
                    handoff = {
                        "youtubePage": handoff["youtubePage"],
                        "rasterPath": str(raster),
                    }
                if not retained:
                    publish_immutable_output(
                        outcome,
                        canonical_json_bytes(
                            {
                                "snapshotDigest": manifest["snapshotDigest"],
                                "pageInputs": {
                                    "projectRoot": str(inputs),
                                    "handoff": handoff,
                                },
                            }
                        ),
                    )
                watch_paths[f"youtube-outcome:{payload_id}"] = outcome
                continue
            bind_page_captures(
                document,
                prepared,
                media_paths,
                inputs / "Media",
                page_inputs["handoff"],
                raster_root=raster_root,
                tools=tools,
                spotlight_payload_id=payload_id,
            )
        except (OSError, ValueError, NeedsAction) as error:
            raise AgentTransportRefusal("prepared page inputs refused") from error
    del document["liveContentHash"]
    document["liveContentHash"] = _compiler_hash(document)
    prepared["document"]["contentHash"] = document["liveContentHash"]
    projected = inputs / "build-document.json"
    _immutable(projected, canonical_json_bytes(document))
    return canonical_json_bytes(prepared), {
        "build-document": projected,
        **{name: Path(path) for name, path in media_paths.items()},
        **watch_paths,
    }


def _read_page_outcome(path: Path) -> dict[str, Any]:
    try:
        if path.is_symlink() or not path.is_file():
            raise ValueError("invalid page outcome file")
        with path.open("rb") as stream:
            raw = stream.read(_MAX_PAGE_RESPONSE + 1)
        if len(raw) > _MAX_PAGE_RESPONSE:
            raise ValueError("page outcome exceeds limit")
        value = json.loads(raw, object_pairs_hook=_unique)
        if not isinstance(value, dict):
            raise ValueError("invalid page outcome")
        return value
    except (ValueError, OSError) as error:
        raise AgentTransportRefusal("frozen page outcome unavailable") from error


def _bind_watch_page(
    payload_id: str,
    placement: dict[str, Any],
    dependencies: dict[str, Any],
    handoff: dict[str, Any],
    raster_root: Path,
    inputs: Path,
) -> Path | None:
    if set(handoff) == {"youtubePage", "rasterPath"}:
        page = handoff["youtubePage"]
        pin = placement["payload"]["youtubePresentation"]["capture"]
        if (
            not isinstance(page, dict)
            or page.get("payloadId") != payload_id
            or page.get("capture") != pin
            or not isinstance(handoff["rasterPath"], str)
        ):
            raise ValueError("YouTube picture differs from its saved pin")
        raw = read_frozen_page_raster(
            {
                "payloadId": payload_id,
                "rasterPath": handoff["rasterPath"],
                "rasterDigest": pin["rasterDigest"],
            },
            raster_root,
        )
        raster = inputs / f"youtube-page-{_uuid(payload_id)}.png"
        _immutable(raster, raw, 32 * 1024 * 1024)
        dependencies.setdefault("youtubePages", []).append(page)
        return raster

    slate = handoff.get("youtubeSlate")
    if set(handoff) != {"youtubeSlate"} or not isinstance(slate, dict):
        raise ValueError("Missing YouTube picture or slate")
    payload = slate.get("payload")
    if (
        not isinstance(payload, dict)
        or payload.get("payloadId") != payload_id
        or payload.get("pictureKind") != "intentional_placeholder"
    ):
        raise ValueError("Invalid YouTube slate")
    placement["payload"] = payload
    if "visualOnlyTiming" in placement:
        if not isinstance(slate.get("timing"), dict):
            raise ValueError("Invalid YouTube slate timing")
        previous = placement["visualOnlyTiming"]
        selected = previous.get("selectedSourceRange")
        resolutions = [
            item
            for item in dependencies["occurrenceResolutions"]
            if item["payloadId"] == payload_id
        ]
        if (
            slate.get("sourceRateUnknown")
            and selected
            and not previous.get("placementDuration")
            and len(resolutions) == 1
        ):
            # The clip read was refused. Its accepted occurrence metadata
            # still carries the actual source clock for the placeholder hold.
            source_rate = rational(
                resolutions[0]["logicalSourceBounds"]["frameRate"], positive=True
            )
            timeline_rate = rational(
                dependencies["timeline"]["frameRate"], positive=True
            )
            frames = math.ceil(selected["durationFrames"] * timeline_rate / source_rate)
            slate["timing"]["durationOverrideMs"] = math.floor(
                frames * 1000 / timeline_rate
            )
        placement["visualOnlyTiming"] = slate["timing"]
        placement.pop("researchClip", None)
        placement.pop("frameBinding", None)
    else:
        placement["playoutPolicy"] = "match_structural_interval"
    dependencies["occurrenceResolutions"] = [
        item
        for item in dependencies["occurrenceResolutions"]
        if item["payloadId"] != payload_id
    ]
    return None


def project_bar_results(evidence: dict[str, Any], build_id: str) -> dict[str, Any]:
    """Only the bounded, path-free projection of already verified evidence."""
    rows = evidence.get("events")
    if (
        evidence.get("schemaVersion") != "encoded-bars-evidence/v1"
        or evidence.get("buildId") != build_id
        or not isinstance(rows, list)
        or len(rows) > 2000
    ):
        raise AgentTransportRefusal("invalid verified bar evidence")
    changed: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in rows:
        if not isinstance(row, dict):
            raise AgentTransportRefusal("invalid verified bar row")
        event_id, source_id = row.get("eventId"), row.get("sourceId")
        if (
            not isinstance(event_id, str)
            or not _UUID.fullmatch(event_id)
            or not isinstance(source_id, str)
            or not _UUID.fullmatch(source_id)
            or event_id in seen
        ):
            raise AgentTransportRefusal("invalid verified bar identity")
        seen.add(event_id)
        identity = {"eventId": event_id, "sourceId": source_id}
        decision = row.get("decision")
        if not isinstance(decision, dict):
            raise AgentTransportRefusal("invalid verified bar decision")
        zoom, reason = decision.get("zoom"), decision.get("reason")
        if (
            decision.get("decision") == "apply"
            and set(decision) == {"decision", "zoom"}
            and (type(zoom) is int or type(zoom) is float)
            and 1 < zoom <= 1.4
        ):
            changed.append({**identity, "zoom": zoom})
        elif (
            decision.get("decision") == "skip"
            and set(decision) == {"decision", "reason"}
            and isinstance(reason, str)
            and re.fullmatch(r"[a-z][a-z0-9_]{0,63}", reason)
        ):
            skipped.append({**identity, "reason": reason})
        else:
            raise AgentTransportRefusal("invalid verified bar decision")
    if len(changed) > 1000 or len(skipped) > 1000:
        raise AgentTransportRefusal("verified bar results exceed report limit")
    return {"changed": changed, "skipped": skipped}


def _verified_bar_results(
    snapshot: FrozenBuildSnapshot, local_job: str, completed: Mapping[str, Any]
) -> dict[str, Any]:
    """Revalidate the retained stage receipt, attestation and exact evidence bytes."""
    try:
        stage_path = Path(completed["path"])
        if hash_file(stage_path) != completed["sha256"]:
            raise AgentTransportRefusal("package stage receipt changed")
        receipt_raw = stage_path.read_bytes()
        if hashlib.sha256(receipt_raw).hexdigest() != completed["sha256"]:
            raise AgentTransportRefusal("package stage receipt changed")
        receipt = read_receipt(receipt_raw)
        if (
            receipt["projectId"] != snapshot.project_id
            or receipt["jobId"] != local_job
            or receipt["snapshotId"] != snapshot.snapshot_id
            or receipt["snapshotSha256"] != snapshot.sha256
            or receipt["stage"] != "verifying_import_package"
            or receipt["adapter"]
            != {
                "id": "v2-attestation",
                "version": "vera-injected-delivery-attestation/v2",
            }
            or receipt["outputs"]
            != {"attestation": receipt["packageAttestationSha256"]}
        ):
            raise AgentTransportRefusal("package receipt identity mismatch")
        root = snapshot.write_root / local_job
        verified = load_verified_package_v2(
            root / "v2-attestation.json", receipt["packageAttestationSha256"]
        )
        if (
            verified.root != root / "package"
            or verified.attestation.get("buildId") != snapshot.build_id
        ):
            raise AgentTransportRefusal("verified package identity mismatch")
        build = verified.root / "Builds" / snapshot.build_id
        if receipt["inputs"] != {
            "packageVerification": hash_file(build / "package-verification.json")
        }:
            raise AgentTransportRefusal("package verification receipt mismatch")
        path = build / "encoded-bars.json"
        expected = verified.attestation["files"].get("encoded-bars.json")
        if not expected or hash_file(path) != expected:
            raise AgentTransportRefusal("verified bar evidence missing or changed")
        raw = path.read_bytes()
        if hashlib.sha256(raw).hexdigest() != expected:
            raise AgentTransportRefusal("verified bar evidence changed")
        evidence = json.loads(raw, object_pairs_hook=_unique)
        if not isinstance(evidence, dict) or evidence.get(
            "manifestId"
        ) != verified.manifest.get("id"):
            raise AgentTransportRefusal("verified bar manifest mismatch")
        return project_bar_results(evidence, snapshot.build_id)
    except (BuildJobError, OSError, ValueError, KeyError, TypeError):
        raise AgentTransportRefusal("verified bar results unavailable") from None


class LocalBuildAgentService:
    """One-stage, manual transport bridge with SQLite receipt recovery."""

    def __init__(
        self,
        root: Path,
        project_id: str,
        transport: BuildTransport,
        ports: Mapping[str, StagePort] | None = None,
        adapter_versions: Mapping[str, str] | None = None,
        input_authority: TrustedBuildInputAuthority | None = None,
        accepted_source_roots: tuple[Path, ...] = (),
        pipeline: QualifiedStagePipeline | None = None,
        native_authorization: NativeAuthorization | None = None,
        ordinary_pdf: OrdinaryPdfBuild | None = None,
        update_plans: UpdatePlanJob | None = None,
    ) -> None:
        self.root = _private_root(root)
        self.project_id = _uuid(project_id)
        self.transport = transport
        if pipeline is not None:
            if (
                ports is not None
                or adapter_versions is not None
                or native_authorization is not None
            ):
                raise AgentTransportRefusal("ambiguous local stage configuration")
            ports, adapter_versions, native_authorization = pipeline.resolved()
        self.ports = dict(ports or {})
        self.adapter_versions = dict(adapter_versions or {})
        self.native_authorization = native_authorization
        self.input_authority = input_authority
        self.accepted_source_roots = accepted_source_roots
        self.ordinary_pdf = ordinary_pdf
        self.update_plans = update_plans or UpdatePlanJob()
        self._plan_documents: dict[Path, str] = {}
        if isinstance(self.transport, LoopbackBuildTransport):
            self.transport.refresh_plan_targets = self._refresh_plan_targets
        if bool(self.ports) != bool(self.adapter_versions):
            raise AgentTransportRefusal("no independently pinned local adapters")
        if self.ports and any(
            name not in CORE_STAGES + STUDIO_STAGES[:2] for name in self.ports
        ):
            raise AgentTransportRefusal("unrequested render or delivery adapter")
        self.store = BuildJobStore(self.root / "jobs")

    def _refresh_plan_targets(self) -> None:
        """Refresh plan targets during the existing queue poll."""
        observe = getattr(self.transport, "observe_update_plan_target", None)
        if callable(observe):
            documents = set(self.update_plans.baselines.documents(self.project_id))
            # Completed plans also exist for scripts with no verified build. The
            # frozen documents beside the receipts survive a worker restart.
            for receipt in (self.root / "update-plans").glob("*/plan.json"):
                if receipt not in self._plan_documents:
                    with suppress(
                        OSError, ValueError, KeyError, TypeError, AgentTransportRefusal
                    ):
                        document = json.loads(
                            receipt.with_name("document.json").read_bytes()
                        )
                        if document["projectId"] == self.project_id:
                            self._plan_documents[receipt] = _uuid(document["id"])
                if receipt in self._plan_documents:
                    documents.add(self._plan_documents[receipt])
            for document_id in sorted(documents):
                with suppress(AgentTransportRefusal):
                    observe(self.update_plans.observe(self.project_id, document_id))

    def poll(self) -> list[str]:
        if not isinstance(self.transport, LoopbackBuildTransport):
            self._refresh_plan_targets()
        return self.transport.poll()

    def _run_plan(
        self,
        manifest: dict[str, Any],
        epoch: int,
        root: Path,
        prepare_inputs: Callable[[], Path] | None = None,
        *,
        build_document: Path | None = None,
    ) -> str:
        report = getattr(self.transport, "report_update_plan", None)
        observe = getattr(self.transport, "observe_update_plan_target", None)
        if not callable(report) or not callable(observe):
            raise AgentTransportRefusal("transport cannot report an update plan")
        script = root / "document.json"
        _immutable(script, manifest["documentJson"].encode())
        _immutable(root / "settings.json", manifest["settingsJson"].encode())
        receipt = root / "plan.json"
        if not receipt.exists():
            evidence: dict[str, Any] = {}
            if build_document is not None:
                raw = build_document.read_bytes()
                script = root / "build-document.json"
                publish_immutable_output(script, raw)
                evidence["buildDocumentDigest"] = hashlib.sha256(raw).hexdigest()
            try:
                result = self.update_plans.plan(
                    manifest,
                    script,
                    root,
                    prepare_inputs=prepare_inputs,
                    evidence=evidence,
                )
            except _PlanMediaAuthorizationPending:
                # The local host can now approve the frozen snapshot and resume
                # this lease. A plan receipt here would make the wait permanent.
                self.transport.progress(
                    manifest["jobId"],
                    epoch,
                    "transport",
                    "running",
                    None,
                    "media_authorization_pending",
                )
                return "needs_action"
            publish_immutable_output(
                receipt,
                canonical_json_bytes(
                    {
                        "snapshotDigest": manifest["snapshotDigest"],
                        "result": result,
                        "evidence": evidence,
                    }
                ),
            )
        return self._publish_plan(
            manifest["jobId"], epoch, manifest["snapshotDigest"], root
        )

    def _prepare_plan_inputs(
        self,
        snapshot: FrozenBuildSnapshot,
        epoch: int,
        narration: NarrationStagePort,
        media: MediaStagePort,
        package: PackageStagePort,
    ) -> Path:
        """Prepare local cached inputs using the qualified Preview adapters."""
        cache_only = NarrationStagePort(
            narration.service,
            additional_voices=narration.additional_voices,
        )

        def renew() -> None:
            self.transport.progress(
                snapshot.build_id,
                epoch,
                "update_plan",
                "running",
                None,
                None,
            )

        root = snapshot.write_root / snapshot.build_id
        for stage, port in (
            ("generating_speech", cache_only),
            ("resolving_media", media),
            ("compiling", CompileStagePort()),
        ):
            context = StageContext(
                self.project_id,
                snapshot.build_id,
                snapshot.snapshot_id,
                stage,
                f"update-plan:{snapshot.snapshot_id}:{stage}",
                root / stage,
                1,
                epoch,
                lambda _: None,
                renew,
            )
            renew()
            inspected = port.inspect(context, snapshot)
            if inspected.state == EffectState.ABSENT:
                port.execute(context, snapshot)
                inspected = port.inspect(context, snapshot)
            if inspected.state != EffectState.VERIFIED:
                raise NeedsAction("the plan needs verified local compiler inputs")
        preparations = package._preparations(context, snapshot)
        locators = package._media(context, snapshot, preparations)
        prepared = root / "planning-inputs"
        for name in ("compiler-dependencies.json", "preparation-paths.json"):
            publish_immutable_output(
                prepared / name, (root / "resolving_media" / name).read_bytes()
            )
        publish_immutable_output(
            prepared / "media-paths.json",
            canonical_json_bytes({key: str(value) for key, value in locators.items()}),
        )
        return prepared

    def _publish_plan(self, job_id: str, epoch: int, expected: str, root: Path) -> str:
        saved = json.loads((root / "plan.json").read_bytes())
        if saved["snapshotDigest"] != expected:
            raise AgentTransportRefusal("plan belongs to another frozen snapshot")
        document_id = json.loads((root / "document.json").read_bytes())["id"]
        observe = getattr(self.transport, "observe_update_plan_target", None)
        report = getattr(self.transport, "report_update_plan", None)
        if not callable(observe) or not callable(report):
            raise AgentTransportRefusal("transport cannot report an update plan")
        observe(self.update_plans.observe(self.project_id, document_id))
        result = saved["result"]
        report(job_id, epoch, result)
        return "refused" if result["refusal"] else "plan_ready"

    def _publish_apply(
        self, job_id: str, epoch: int, expected: str, receipt: Path
    ) -> str:
        saved = json.loads(receipt.read_bytes())
        if saved["snapshotDigest"] != expected:
            raise AgentTransportRefusal(
                "update report belongs to another frozen snapshot"
            )
        send = getattr(self.transport, "report_update_apply", None)
        if not callable(send):
            raise AgentTransportRefusal("transport cannot send the update report")
        result = saved["result"]
        send(job_id, epoch, result)
        return str(result["status"])

    def _run_apply(self, manifest: dict[str, Any], epoch: int, root: Path) -> str:
        job_id, expected = manifest["jobId"], manifest["snapshotDigest"]
        if not callable(getattr(self.transport, "report_update_apply", None)):
            raise AgentTransportRefusal("transport cannot send the update report")
        receipt = root / "report.json"

        def local_authority() -> None:
            native = self.native_authorization
            if (
                native is None
                or not native.approved_nonproduction
                or native.route not in ("None", "Local")
                or native.project_id != self.project_id
                or native.job_id != job_id
                or native.target_id != manifest["targetId"]
                or native.snapshot_id != expected
                or native.attestation_sha256 != manifest["update"]["planDigest"][7:]
                or not native.request_id
                or (
                    native.route == "Local"
                    and (native.expires_at is None or native.current_authority is None)
                )
                or self.update_plans.apply_resolve_factory is None
            ):
                raise _UpdateApprovalPending()
            try:
                check_native_authority_freshness(native)
            except NeedsAction as error:
                raise _UpdateApprovalPending() from error

        def authorize_write() -> None:
            local_authority()
            try:
                self.transport.progress(
                    job_id, epoch, "update_apply", "running", None, None
                )
            except _AgentStaleSnapshot as error:
                raise UpdateRefusal("script_changed") from error
            local_authority()

        # Serialize this job through intent and report publication. The updater
        # separately holds the host-wide Resolve lock for every native effect.
        with exclusive_resolve_build(root / "worker.lock"):
            if receipt.is_file():
                return self._publish_apply(job_id, epoch, expected, receipt)
            if (root / "started.json").exists():
                result = recover_update(self.update_plans, manifest, root)
            else:
                try:
                    authorize_write()
                    result = apply_reviewed_update(
                        self.update_plans,
                        manifest,
                        self.root / "update-plans" / manifest["update"]["planJobId"],
                        root,
                        authorize_write,
                    )
                except _UpdateApprovalPending:
                    self.transport.progress(
                        job_id,
                        epoch,
                        "transport",
                        "running",
                        None,
                        "native_authorization_pending",
                    )
                    return "needs_action"
                except UpdateRefusal as error:
                    result = report("refused", error.reason)
            publish(receipt, {"snapshotDigest": expected, "result": result})
            return self._publish_apply(job_id, epoch, expected, receipt)

    def _remember_verified_timeline(self, folder: Path) -> None:
        result = folder / "building_resolve_timeline" / "native-result.json"
        row_map = json.loads(result.read_bytes()).get("rowTimelineMap")
        if isinstance(row_map, dict):
            _immutable(
                folder / "row-timeline-map.json",
                canonical_json_bytes(row_map),
                _MAX_MEDIA_DEPENDENCIES,
            )
            verified = folder / "verifying_timeline" / "native-readback.json"
            self.update_plans.baselines.remember(
                folder, verified_at_ns=verified.stat().st_mtime_ns
            )

    def _report_problem(
        self,
        job_id: str,
        epoch: int,
        state: Mapping[str, Any],
        fallback_stage: str = "transport",
    ) -> None:
        problem = state["problem"]
        stage = next(
            (s["name"] for s in state["stages"] if s["status"] == state["status"]),
            fallback_stage,
        )
        label = "waiting_reconcile" if state["status"] == "waiting" else "failed"
        reason = problem["reasonCode"] if problem else "local_stage_unverified"
        name = problem["partialProjectName"] if problem else None
        if name is None:
            self.transport.progress(job_id, epoch, stage, label, None, reason)
        else:
            self.transport.progress(
                job_id, epoch, stage, label, None, reason, partial_project_name=name
            )

    def run_one(
        self,
        job_id: str,
        *,
        resumed_epoch: int | None = None,
        resumed_digest: str | None = None,
    ) -> str:
        """Never retries an ambiguous external effect or upgrades native status."""
        _uuid(job_id)
        plan_root = self.root / "update-plans" / job_id
        apply_root = self.root / "update-applies" / job_id
        inputs = self.root / "inputs" / job_id
        binding = inputs / "build-lease.json"
        if resumed_epoch is None:
            epoch, expected = self.transport.claim(job_id)
        else:
            if resumed_digest is None or _SHA.fullmatch(resumed_digest) is None:
                raise AgentTransportRefusal(
                    "restart needs original server lease digest"
                )
            epoch, expected = resumed_epoch, resumed_digest
        if (plan_root / "plan.json").is_file():
            return self._publish_plan(job_id, epoch, expected, plan_root)
        apply_receipt = apply_root / "report.json"
        if apply_receipt.is_file():
            return self._publish_apply(job_id, epoch, expected, apply_receipt)
        if resumed_epoch is not None and binding.exists():
            # Reporting a durable diagnosis does not need a frozen manifest
            # from the server, which may already have closed the lease.
            hash_file(binding)
            saved = json.loads(binding.read_bytes())
            if saved["leaseEpoch"] != epoch or saved["snapshotDigest"] != expected:
                raise AgentTransportRefusal("original build lease differs")
            state = self.store.status(self.project_id, saved["localJobId"])
            if state["status"] in ("waiting", "failed") and state["problem"]:
                self._report_problem(job_id, epoch, state)
                return str(state["status"])
        manifest = _checked_frozen(
            self.transport.frozen(job_id, epoch), self.project_id, job_id, expected
        )
        if manifest.get("jobKind") == "update_apply":
            return self._run_apply(manifest, epoch, _private_root(apply_root))
        plan = manifest.get("jobKind") == "update_plan"
        narration_port = self.ports.get("generating_speech")
        media_port = self.ports.get("resolving_media")
        package_port = self.ports.get("writing_interchange")
        plan_ports = (
            (narration_port, media_port, package_port)
            if isinstance(narration_port, NarrationStagePort)
            and isinstance(media_port, MediaStagePort)
            and isinstance(package_port, PackageStagePort)
            and self.input_authority is not None
            else None
        )
        if plan and (
            plan_ports is None or self.update_plans.prepared_inputs is not None
        ):
            return self._run_plan(manifest, epoch, _private_root(plan_root))
        # The backend lease is *never* permission to operate Resolve. #302's
        # installed native ports need explicit local authority, independently
        # pinned to this frozen snapshot below. No implicit render or upload.
        native = self.native_authorization
        build_port = self.ports.get("building_resolve_timeline")
        verify_port = self.ports.get("verifying_timeline")
        # Explicit port maps are supported for older None injection/tests, but
        # actual installed native ports must not smuggle a different approval
        # or driver than the permission vetted for this backend submission.
        native_ports_mismatch = (
            isinstance(build_port, BuildStudioStagePort)
            or isinstance(verify_port, VerifyStudioStagePort)
            or (isinstance(native, NativeAuthorization) and native.route == "Local")
        ) and (
            not isinstance(build_port, BuildStudioStagePort)
            or not isinstance(verify_port, VerifyStudioStagePort)
            or build_port.authorization != native
            or verify_port.authorization != native
            or build_port.driver is not verify_port.driver
        )
        if not plan and (not self.ports or native_ports_mismatch):
            self.transport.progress(
                job_id,
                epoch,
                "transport",
                "needs_action",
                None,
                "native_or_adapter_authorization_required",
            )
            return "needs_action"
        native_permission_missing = manifest["mode"] == "studio" and (
            not all(stage in self.ports for stage in STUDIO_STAGES[:2])
            or not isinstance(native, NativeAuthorization)
            or not native.approved_nonproduction
            or native.route not in ("None", "Local")
            or native.project_id != self.project_id
            or native.job_id != job_id
            or native.target_id != manifest["targetId"]
            or not native.request_id
        )
        authority = self.input_authority
        if authority is None:
            raise AgentTransportRefusal("trusted compiler metadata required")
        pins = _validated_selected_pins(manifest["selectedSources"])
        try:
            checked = checked_compiler_dependencies(
                authority.frozen_dependencies(self.project_id, job_id),
                manifest,
                pins,
            )
        except FrozenInputRefusal:
            raise AgentTransportRefusal(
                "trusted frozen build inputs unavailable"
            ) from None
        if any(part.is_symlink() for part in (inputs, inputs.parent, self.root)):
            raise AgentTransportRefusal("unsafe local input ancestry")
        inputs.mkdir(mode=0o700, parents=True, exist_ok=True)
        if inputs.is_symlink() or (inputs.stat().st_mode & 0o777) != 0o700:
            raise AgentTransportRefusal("unsafe local input directory")
        try:
            dependencies, pdf_inputs, pdf_requests = freeze_ordinary_pdf(
                self.ordinary_pdf,
                self.project_id,
                job_id,
                inputs,
                json.loads(manifest["documentJson"]),
                checked,
                # Drawing can outlast the transport lease, so keep it alive.
                lambda: self.transport.progress(
                    job_id,
                    epoch,
                    "transport",
                    "running",
                    None,
                    "preparing_pdf_pictures",
                ),
            )
        except FrozenInputRefusal as error:
            raise AgentTransportRefusal(str(error)) from None
        fetch_page = getattr(self.transport, "frozen_page_inputs", None)
        dependencies, page_inputs = _freeze_page_inputs(
            manifest,
            dependencies,
            inputs,
            (lambda payload_id: fetch_page(job_id, epoch, payload_id))
            if fetch_page is not None
            else None,
        )
        slated_sources: set[str] = set()
        if "build-document" in page_inputs:
            watch_ids = watch_page_placements(json.loads(manifest["documentJson"]))
            remaining = json.loads(dependencies)["occurrenceResolutions"]
            remaining_sources = {item["mediaReferenceId"] for item in remaining}
            slated_sources = {
                item["mediaReferenceId"]
                for item in json.loads(checked)["occurrenceResolutions"]
                if item["payloadId"] in watch_ids
            } - remaining_sources
        submission = json.dumps(
            {
                key: manifest[key]
                for key in (
                    "projectId",
                    "jobId",
                    "targetId",
                    "snapshotDigest",
                    "buildClass",
                    "mode",
                    "documentRevision",
                    "documentDigest",
                    "settingsRevision",
                    "settingsDigest",
                    "selectedSources",
                    "productionNotesDigest",
                )
                if key != "productionNotesDigest" or key in manifest
            },
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")
        for name, raw in (
            ("document", manifest["documentJson"].encode("utf-8")),
            ("settings", manifest["settingsJson"].encode("utf-8")),
            ("dependencies", dependencies),
            ("submission", submission),
        ):
            _immutable(
                inputs / f"{name}.json",
                raw,
                _MAX_MEDIA_DEPENDENCIES
                if name == "dependencies" and (pdf_inputs or page_inputs)
                else _MAX_INPUT,
            )
        source_inputs: dict[str, Path] = {}
        settings = json.loads(manifest["settingsJson"])
        descriptor = settings.get("wallOfTextCountdown")
        if descriptor is not None and has_wall_of_text(
            json.loads(manifest["documentJson"])
        ):
            fetch = getattr(self.transport, "countdown_bytes", None)
            try:
                if not callable(fetch):
                    raise AgentTransportRefusal(
                        "This transport cannot retrieve the countdown."
                    )
                local_manifest = inputs / "countdown-manifest.json"
                if local_manifest.exists() or local_manifest.is_symlink():
                    if (
                        "sha256:" + hash_file(local_manifest)
                        != descriptor["contentHash"]
                    ):
                        raise ValueError("Countdown manifest changed.")
                    with local_manifest.open("rb") as stream:
                        raw = stream.read(MAX_MANIFEST_BYTES + 1)
                else:
                    raw = fetch(job_id, epoch, 0, MAX_MANIFEST_BYTES)
                frames = countdown_frames(raw, descriptor, self.project_id)
                _immutable(local_manifest, raw, MAX_MANIFEST_BYTES)
                source_inputs["countdown:manifest.json"] = local_manifest
                downloaded = 0
                for ordinal, (name, length, frame_hash) in enumerate(frames, 1):
                    path = inputs / ("countdown-" + name)
                    if path.exists() or path.is_symlink():
                        if "sha256:" + hash_file(path) != frame_hash:
                            raise ValueError("Frozen countdown frame changed.")
                    else:
                        if downloaded % 16 == 0:
                            self.transport.progress(
                                job_id,
                                epoch,
                                "transport",
                                "running",
                                None,
                                "freezing_countdown",
                            )
                        raw = fetch(job_id, epoch, ordinal, length)
                        if len(raw) != length or countdown_digest(raw) != frame_hash:
                            raise ValueError(
                                "Countdown frame differs from the frozen manifest."
                            )
                        _immutable(path, raw, MAX_FRAME_BYTES)
                        downloaded += 1
                    source_inputs["countdown:" + name] = path
            except (
                AgentTransportRefusal,
                BuildJobError,
                OSError,
                ValueError,
                KeyError,
                TypeError,
            ):
                with suppress(AgentTransportRefusal, OSError):
                    self.transport.progress(
                        job_id,
                        epoch,
                        "transport",
                        "needs_action",
                        None,
                        "countdown_unavailable",
                    )
                raise AgentTransportRefusal(
                    "The selected countdown could not be retrieved and verified."
                ) from None
        unavailable_slates: set[str] = set()
        for source_id, (revision, digest) in pins.items():
            try:
                # A source used solely by a slate is not a build input. A
                # later successful read cannot change the snapshot identity.
                destination = (
                    None
                    if source_id in slated_sources
                    else inputs / f"source-{source_id}.bin"
                )
                frozen = frozen_source_file(
                    authority,
                    self.project_id,
                    source_id,
                    revision,
                    digest,
                    self.accepted_source_roots,
                    destination,
                    preserve_image_suffix=True,
                )
                if frozen is not None:
                    source_inputs[f"source:{source_id}"] = frozen
            except FrozenInputRefusal:
                if source_id not in slated_sources:
                    raise AgentTransportRefusal(
                        "trusted accepted source bytes unavailable"
                    ) from None
                unavailable_slates.add(source_id)

        def current() -> dict[str, Any]:
            live = _checked_frozen(
                self.transport.frozen(job_id, epoch), self.project_id, job_id, expected
            )
            if not _same_frozen_authority(manifest, live):
                raise AgentTransportRefusal("frozen authority changed")
            try:
                if (
                    checked_compiler_dependencies(
                        authority.frozen_dependencies(self.project_id, job_id),
                        live,
                        pins,
                    )
                    != checked
                ):
                    raise FrozenInputRefusal("compiler metadata changed")
                if self.ordinary_pdf is not None:
                    authorize_ordinary_pdf(
                        self.ordinary_pdf, self.project_id, job_id, pdf_requests
                    )
                for source_id, (revision, digest) in pins.items():
                    if source_id in unavailable_slates:
                        continue
                    frozen_source_file(
                        authority,
                        self.project_id,
                        source_id,
                        revision,
                        digest,
                        self.accepted_source_roots,
                        None,
                    )
            except FrozenInputRefusal:
                raise AgentTransportRefusal("accepted source changed") from None
            return live

        repository = SnapshotRepository(
            self.root / "snapshots",
            read_roots=(inputs,),
            write_root=self.root / "outputs",
            live_head=lambda _: (
                current()["documentRevision"],
                manifest["documentDigest"][7:],
                str(manifest["documentRevision"]),
            ),
            live_settings=lambda _: current()["settingsDigest"][7:],
        )
        snapshot = repository.freeze(
            project_id=self.project_id,
            build_id=job_id,
            build_class=manifest["buildClass"],
            mode=manifest["mode"],
            settings_hash=manifest["settingsDigest"][7:],
            inputs={
                **{
                    name: inputs / f"{name}.json"
                    for name in ("document", "settings", "dependencies", "submission")
                },
                **source_inputs,
                **pdf_inputs,
                **page_inputs,
            },
            adapter_versions=self.adapter_versions,
        )
        if plan:
            assert plan_ports is not None
            narration, media, package = plan_ports

            def prepare_inputs() -> Path:
                current()
                if (
                    media.authorization.project_id != snapshot.project_id
                    or media.authorization.snapshot_id != snapshot.snapshot_id
                ):
                    raise _PlanMediaAuthorizationPending()
                return self._prepare_plan_inputs(
                    snapshot, epoch, narration, media, package
                )

            return self._run_plan(
                manifest,
                epoch,
                _private_root(plan_root),
                prepare_inputs,
                build_document=snapshot.inputs.get("build-document"),
            )
        if manifest["mode"] == "studio" and (
            native_permission_missing
            or native is None
            or native.snapshot_id != snapshot.snapshot_id
        ):
            # Keep the original lease resumable while the owner supplies an
            # exact native snapshot approval. A terminal needs_action report
            # would invalidate the very epoch required for safe continuation.
            self.transport.progress(
                job_id,
                epoch,
                "transport",
                "running",
                None,
                "native_authorization_pending",
            )
            return "needs_action"
        local_job = BuildComposition(repository, self.ports).submit(
            self.store,
            BuildRequest(
                self.project_id, snapshot.snapshot_id, job_id, manifest["mode"]
            ),
        )
        _immutable(
            binding,
            json.dumps(
                {
                    "leaseEpoch": epoch,
                    "snapshotDigest": expected,
                    "localJobId": local_job,
                },
                sort_keys=True,
            ).encode(),
        )
        before = self.store.status(self.project_id, local_job)
        bars_enabled = (
            json.loads(dependencies)["authoringDefaults"].get("hideEncodedBars") is True
        )

        def report_package(completed: Mapping[str, Any]) -> bool:
            digest = "sha256:" + str(completed["sha256"])
            marker = snapshot.write_root / local_job / "bar-results-reported.json"
            marker_bytes = json.dumps(
                {"leaseEpoch": epoch, "receiptDigest": digest}, sort_keys=True
            ).encode()
            try:
                if marker.exists() or marker.is_symlink():
                    _immutable(marker, marker_bytes)
                    return True
                report = _verified_bar_results(snapshot, local_job, completed)
                self.transport.progress(
                    job_id, epoch, "verifying_import_package", "running", digest, None
                )
                self.transport.bar_results(job_id, epoch, report)
                # Free proof closes the transport lease: publish BEFORE inspection.
                self.transport.inspect(
                    job_id, epoch, "verifying_import_package", digest
                )
                _immutable(marker, marker_bytes)
            except (AgentTransportRefusal, OSError):
                return False
            return True

        if bars_enabled:
            prior = next(
                (
                    s
                    for s in before["stages"]
                    if s["name"] == "verifying_import_package"
                    and s["status"] == "complete"
                ),
                None,
            )
            if prior is not None and not report_package(prior):
                return "needs_action"

        if before["status"] in ("waiting", "failed"):
            self._report_problem(job_id, epoch, before)
            return str(before["status"])
        requested = [
            s["name"]
            for s in before["stages"]
            if s["status"] in ("requested", "running")
        ]
        if not requested:
            if isinstance(verify_port, VerifyStudioStagePort) and any(
                item["name"] == "verifying_timeline" and item["status"] == "complete"
                for item in before["stages"]
            ):
                self._remember_verified_timeline(snapshot.write_root / local_job)
            return str(before["status"])
        stage = str(requested[0])
        if (
            stage
            not in CORE_STAGES
            + (STUDIO_STAGES[:2] if manifest["mode"] == "studio" else ())
            or stage not in self.ports
        ):
            raise AgentTransportRefusal("unsupported local stage")
        current()  # Recheck remote scope, accepted bytes and v2 metadata at dispatch.
        self.transport.progress(job_id, epoch, stage, "running", None, None)
        self.store.run_one(
            self.project_id,
            local_job,
            "qa-agent",
            BuildComposition(repository, self.ports),
        )
        after = self.store.status(self.project_id, local_job)
        completed = next(s for s in after["stages"] if s["name"] == stage)
        if completed["status"] == "complete":
            digest = "sha256:" + str(completed["sha256"])
            if stage == "verifying_import_package" and bars_enabled:
                if not report_package(completed):
                    return "needs_action"
                return str(after["status"])
            if stage == "verifying_timeline" and isinstance(
                verify_port, VerifyStudioStagePort
            ):
                self._remember_verified_timeline(snapshot.write_root / local_job)
            self.transport.progress(job_id, epoch, stage, "running", digest, None)
            if stage in ("verifying_import_package", "verifying_timeline"):
                # The remote status remains unverified unless a real trusted
                # inspector correlates the exact reported stage receipt.
                inspector = getattr(self.transport, "inspect", None)
                if callable(inspector):
                    try:
                        inspector(job_id, epoch, stage, digest)
                    except AgentTransportRefusal:
                        return "needs_action"
        elif after["status"] in ("waiting", "failed"):
            self._report_problem(job_id, epoch, after, stage)
        return str(after["status"])
