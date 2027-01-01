"""Private quote-only install receipt boundary; no Resolve calls or public paths.

The trusted host supplies the authorization and native probe ports. A successful
probe is evidence for the exact bytes and profile, not authority to use them in
another project. The private store publishes one immutable receipt atomically.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import stat
import tempfile
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any
from uuid import UUID

from .quote_box_native import QUOTE_BOX_TEMPLATE_REVISION, InstalledQuoteTemplate

_HASH = re.compile(r"sha256:[a-f0-9]{64}")
_ID = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_REVISION = re.compile(r"revision_[a-f0-9]{24}")


class QuoteRegistryError(ValueError):
    """An exact quote install or authorization could not be verified."""


def _sha(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def profile_digest(profile: Mapping[str, Any]) -> str:
    return _sha(json.dumps(profile, sort_keys=True, separators=(",", ":")).encode())


def _native_id(value: object) -> bool:
    return isinstance(value, str) and _ID.fullmatch(value) is not None


def _positive_int(value: object) -> bool:
    return type(value) is int and 0 < value <= 2**53 - 1


_QUOTE_FIELDS = frozenset({"quote", "citation", "italicStart", "italicEnd"})


def required_quote_fields(fields: Mapping[str, Any]) -> frozenset[str]:
    """Fields a quote title must expose, given how it carries the speaker."""
    if "speaker" in fields:
        return _QUOTE_FIELDS | {"speaker"}
    return _QUOTE_FIELDS | {"speakerName", "speakerTitle"}


def validate_profile(profile: Mapping[str, Any]) -> frozenset[str]:
    """Mirror the strict version-one semantic ABI, returning writable IDs."""
    if (
        set(profile) != {"version", "settingSha256", "fields", "graph", "fit"}
        or type(profile["version"]) is not int
        or profile["version"] != 1
        or not isinstance(profile["settingSha256"], str)
        or not _HASH.fullmatch(profile["settingSha256"])
    ):
        raise QuoteRegistryError("Invalid quote profile version or setting SHA")
    fields = profile["fields"]
    if not isinstance(fields, dict):
        raise QuoteRegistryError("Invalid quote field map")
    combined = "speaker" in fields
    separate = "speakerName" in fields or "speakerTitle" in fields
    if combined == separate:
        raise QuoteRegistryError("Require combined speaker or separate name/title")
    required = required_quote_fields(fields)
    for field in sorted(required):
        if not _native_id(fields.get(field)):
            raise QuoteRegistryError(
                f"Missing or invalid mandatory quote control: {field}"
            )
    if set(fields) != required:
        raise QuoteRegistryError("Unknown quote control")
    graph = profile["graph"]
    if (
        not isinstance(graph, dict)
        or set(graph) != {"root", "controls", "output", "outputType", "controlsType"}
        or not all(_native_id(value) for value in graph.values())
        or len({graph["root"], graph["controls"], graph["output"]}) != 3
    ):
        raise QuoteRegistryError("Invalid quote graph identities")
    fit = profile["fit"]
    if (
        not isinstance(fit, dict)
        or set(fit)
        != {
            "size",
            "width",
            "opacity",
            "height",
            "sizeCandidates",
            "widthValue",
            "opacityValue",
            "holdFrame",
        }
        or not all(
            _native_id(fit[key]) for key in ("size", "width", "opacity", "height")
        )
        or not isinstance(fit["sizeCandidates"], list)
        or not fit["sizeCandidates"]
        or not all(_positive_int(value) for value in fit["sizeCandidates"])
        or len(set(fit["sizeCandidates"])) != len(fit["sizeCandidates"])
        or not _positive_int(fit["widthValue"])
        or type(fit["opacityValue"]) is not int
        or not 0 <= fit["opacityValue"] <= 100
        or type(fit["holdFrame"]) is not int
        or not 0 <= fit["holdFrame"] <= 2**53 - 1
    ):
        raise QuoteRegistryError("Invalid quote fit protocol")
    names = [*fields.values(), fit["size"], fit["width"], fit["opacity"]]
    if len(set(names)) != len(names):
        raise QuoteRegistryError("Quote control IDs must be unique")
    if (
        profile["settingSha256"] == QUOTE_BOX_TEMPLATE_REVISION
        and profile != ev24_profile()
    ):
        raise QuoteRegistryError("EV24 profile must preserve its pinned controls")
    return frozenset(names)


def ev24_profile() -> dict[str, Any]:
    return {
        "version": 1,
        "settingSha256": QUOTE_BOX_TEMPLATE_REVISION,
        "fields": {
            "quote": "Quote",
            "speaker": "Speaker",
            "citation": "Citation",
            "italicStart": "ItalicStart",
            "italicEnd": "ItalicEnd",
        },
        "graph": {
            "root": "EV24QuoteBox",
            "controls": "Controls",
            "output": "CitationOver",
            "outputType": "Merge",
            "controlsType": "Background",
        },
        "fit": {
            "size": "QuoteSize",
            "width": "BoxWidth",
            "opacity": "PanelOpacity",
            "height": "PanelH",
            "sizeCandidates": [70, 58, 50],
            "widthValue": 1600,
            "opacityValue": 82,
            "holdFrame": 18,
        },
    }


@dataclass(frozen=True)
class QuoteInstallIdentity:
    project_id: str
    project_revision_id: str
    package_digest: str
    setting_sha256: str
    profile_digest: str


@dataclass(frozen=True)
class QuoteProbeEvidence:
    setting_sha256: str
    profile_digest: str
    verified_controls: tuple[str, ...]
    graph: dict[str, str]
    studio_version: str
    panel_height: float
    timeline_height: int


@dataclass(frozen=True)
class QuoteInstallRecord:
    identity: QuoteInstallIdentity
    profile: dict[str, Any]
    evidence: QuoteProbeEvidence
    display_name: str = ""
    revision_label: str = ""

    def frozen_binding(self) -> dict[str, str]:
        identity = self.identity
        return {
            "projectId": identity.project_id,
            "projectRevisionId": identity.project_revision_id,
            "settingSha256": identity.setting_sha256,
            "packageDigest": identity.package_digest,
            "profileDigest": identity.profile_digest,
            "receiptDigest": _sha(
                json.dumps(
                    asdict(self), sort_keys=True, separators=(",", ":"), allow_nan=False
                ).encode()
            ),
        }

    def registration_proof(self) -> dict[str, Any]:
        """Safe metadata for the TypeScript registration port; no local path."""
        return {
            "projectId": self.identity.project_id,
            "projectRevisionId": self.identity.project_revision_id,
            "packageDigest": self.identity.package_digest,
            "settingSha256": self.identity.setting_sha256,
            "profileDigest": self.identity.profile_digest,
            "verifiedControls": list(self.evidence.verified_controls),
            "graph": dict(self.evidence.graph),
            "studioVersion": self.evidence.studio_version,
            "panelHeight": self.evidence.panel_height,
            "timelineHeight": self.evidence.timeline_height,
        }


# Host-owned ports. Authorization must check the exact project revision, package,
# profile, rights and lifecycle, not just a raw SHA or a caller-supplied flag.
Authorize = Callable[[QuoteInstallIdentity], bool]
Probe = Callable[[bytes, Mapping[str, Any]], QuoteProbeEvidence]
Locate = Callable[[QuoteInstallIdentity], Path]


def _validate_record(record: QuoteInstallRecord) -> None:
    identity, profile, evidence = record.identity, record.profile, record.evidence
    controls = validate_profile(profile)
    if (
        not _REVISION.fullmatch(identity.project_revision_id)
        or not identity.project_id
        or not all(
            _HASH.fullmatch(value)
            for value in (
                identity.package_digest,
                identity.setting_sha256,
                identity.profile_digest,
            )
        )
        or identity.setting_sha256 != profile["settingSha256"]
        or identity.profile_digest != profile_digest(profile)
        or evidence.setting_sha256 != identity.setting_sha256
        or evidence.profile_digest != identity.profile_digest
    ):
        raise QuoteRegistryError("Quote revision or profile SHA mismatch")
    missing = controls.difference(evidence.verified_controls)
    if missing:
        raise QuoteRegistryError(
            "Native quote control missing or not writable: "
            + ", ".join(sorted(missing))
        )
    if (
        evidence.graph != profile["graph"]
        or not evidence.studio_version.strip()
        or isinstance(evidence.panel_height, bool)
        or not math.isfinite(evidence.panel_height)
        or not 0 < evidence.panel_height <= evidence.timeline_height
        or not _positive_int(evidence.timeline_height)
    ):
        raise QuoteRegistryError("Native quote graph or measured fit is unverified")


def _read_regular(path: Path, limit: int = 512 * 1024 * 1024) -> bytes:
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as stream:
            if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                raise QuoteRegistryError("Quote registry requires a regular file")
            data = stream.read(limit + 1)
            if len(data) > limit:
                raise QuoteRegistryError("Quote registry file exceeds intake limit")
            return data
    except OSError as error:
        raise QuoteRegistryError("Quote registry file is unavailable") from error


class QuoteTemplateRegistry:
    """A host-private local receipt store, keyed by exact project revision."""

    def __init__(self, root: Path, authorize: Authorize, locate: Locate) -> None:
        self._root = root
        self._authorize = authorize
        self._locate = locate

    def _record_path(self, identity: QuoteInstallIdentity) -> Path:
        if not _REVISION.fullmatch(identity.project_revision_id):
            raise QuoteRegistryError("Invalid project revision identity")
        return self._root / (identity.project_revision_id + ".json")

    def _check_authority(self, identity: QuoteInstallIdentity) -> None:
        if not self._authorize(identity):
            raise QuoteRegistryError("Unauthorized exact quote project revision")

    def _setting(self, identity: QuoteInstallIdentity) -> bytes:
        data = _read_regular(self._locate(identity))
        if _sha(data) != identity.setting_sha256:
            raise QuoteRegistryError("Installed quote setting SHA mismatch")
        return data

    def _check_root(self, *, create: bool = False) -> None:
        if create:
            self._root.mkdir(mode=0o700, parents=True, exist_ok=True)
        try:
            info = self._root.lstat()
        except OSError as error:
            raise QuoteRegistryError("Private quote registry is unavailable") from error
        if (
            not stat.S_ISDIR(info.st_mode)
            or info.st_mode & 0o077
            or info.st_uid != os.getuid()
        ):
            raise QuoteRegistryError("Quote registry directory must be private")

    def install(
        self,
        identity: QuoteInstallIdentity,
        profile: dict[str, Any],
        probe: Probe,
        *,
        display_name: str = "",
        revision_label: str = "",
    ) -> QuoteInstallRecord:
        self._check_authority(identity)
        path = self._record_path(identity)
        validate_profile(profile)
        if (
            profile_digest(profile) != identity.profile_digest
            or profile["settingSha256"] != identity.setting_sha256
        ):
            raise QuoteRegistryError("Quote profile SHA mismatch")
        if self._root.exists() or self._root.is_symlink():
            self._check_root()
        if path.exists() or path.is_symlink():
            raise QuoteRegistryError("Exact quote revision already registered")
        data = self._setting(identity)
        # A native adapter receives only verified bytes, on a disposable target.
        evidence = probe(data, json.loads(json.dumps(profile)))
        record = QuoteInstallRecord(
            identity, profile, evidence, display_name, revision_label
        )
        _validate_record(record)
        self._check_authority(identity)
        self._setting(identity)
        self._check_root(create=True)
        # Atomic no-replace publication: racing registrations cannot overwrite.
        fd, temp_name = tempfile.mkstemp(dir=self._root, prefix=".quote-")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as stream:
                json.dump(asdict(record), stream, sort_keys=True, allow_nan=False)
                stream.flush()
                os.fsync(stream.fileno())
            try:
                os.link(temp_name, path)
            except FileExistsError as error:
                raise QuoteRegistryError(
                    "Exact quote revision already registered"
                ) from error
        finally:
            Path(temp_name).unlink(missing_ok=True)
        return record

    def resolve_pin(
        self, project_id: str, project_revision_id: str, setting_sha256: str
    ) -> QuoteInstallRecord:
        """Resolve an exact authored pin using private receipt and live authority."""
        self._check_root()
        if not _REVISION.fullmatch(project_revision_id):
            raise QuoteRegistryError("Invalid project revision identity")
        record = self._read_record(self._root / (project_revision_id + ".json"))
        identity = record.identity
        if (
            identity.project_id,
            identity.project_revision_id,
            identity.setting_sha256,
        ) != (project_id, project_revision_id, setting_sha256):
            raise QuoteRegistryError("Exact quote receipt identity mismatch")
        self._check_authority(identity)
        self._setting(identity)
        return record

    def installed_template(self, record: QuoteInstallRecord) -> InstalledQuoteTemplate:
        """Resolve the exact receipt again and return a verified host-only locator."""
        if self.resolve(record.identity).frozen_binding() != record.frozen_binding():
            raise QuoteRegistryError("Quote receipt changed before native admission")
        template = InstalledQuoteTemplate(self._locate(record.identity), record.profile)
        template.verify()
        return template

    def resolve(self, identity: QuoteInstallIdentity) -> QuoteInstallRecord:
        self._check_authority(identity)
        self._check_root()
        record = self._read_record(self._record_path(identity))
        if record.identity != identity:
            raise QuoteRegistryError("Exact quote receipt identity mismatch")
        self._setting(identity)
        return record

    @staticmethod
    def _read_record(path: Path) -> QuoteInstallRecord:
        try:
            data = json.loads(_read_regular(path, 256 * 1024))
            record = QuoteInstallRecord(
                QuoteInstallIdentity(**data["identity"]),
                data["profile"],
                QuoteProbeEvidence(
                    **{
                        **data["evidence"],
                        "verified_controls": tuple(
                            data["evidence"]["verified_controls"]
                        ),
                    }
                ),
                data.get("display_name", ""),
                data.get("revision_label", ""),
            )
            _validate_record(record)
        except (KeyError, TypeError, ValueError, AttributeError) as error:
            raise QuoteRegistryError("Invalid private quote install receipt") from error
        return record


def _project_uuid(project_id: str) -> bool:
    try:
        return str(UUID(project_id)) == project_id
    except (ValueError, TypeError, AttributeError):
        return False


def _operator_identity(
    project_id: str, profile: dict[str, Any], display_name: str, revision_label: str
) -> QuoteInstallIdentity:
    if not _project_uuid(project_id):
        raise QuoteRegistryError("Expected an exact VERA project UUID")
    for label in (display_name, revision_label):
        if (
            not isinstance(label, str)
            or not 1 <= len(label) <= 100
            or not label.isprintable()
            or label != label.strip()
        ):
            raise QuoteRegistryError(
                "Quote template name and revision must be printable text"
            )
    validate_profile(profile)
    package_digest = profile_digest(
        {
            "displayName": display_name,
            "revisionLabel": revision_label,
            "profile": profile,
        }
    )
    revision = _sha(f"{project_id}\0{package_digest}".encode())[7:31]
    return QuoteInstallIdentity(
        project_id,
        f"revision_{revision}",
        package_digest,
        profile["settingSha256"],
        profile_digest(profile),
    )


class LocalQuoteTemplateRegistry(QuoteTemplateRegistry):
    """Operator-installed titles in the Mac user's private, shared registry.

    Only a published probe receipt admits a title. Removing its receipt
    withdraws it from new placements and subsequent native builds.
    """

    def __init__(self, root: Path) -> None:
        super().__init__(
            root,
            lambda identity: _project_uuid(identity.project_id),
            self._installed_setting,
        )

    def _installed_setting(self, identity: QuoteInstallIdentity) -> Path:
        return self._record_path(identity).with_suffix(".setting")

    def install_local(
        self,
        project_id: str,
        display_name: str,
        revision_label: str,
        profile: dict[str, Any],
        setting_path: Path,
        probe: Probe,
    ) -> QuoteInstallRecord:
        identity = _operator_identity(project_id, profile, display_name, revision_label)
        data = _read_regular(setting_path)
        if _sha(data) != identity.setting_sha256:
            raise QuoteRegistryError("Quote setting SHA differs from its profile")
        self._check_root(create=True)
        installed = self._installed_setting(identity)
        with tempfile.NamedTemporaryFile(dir=self._root, prefix=".setting-") as staged:
            staged.write(data)
            staged.flush()
            os.fsync(staged.fileno())
            try:
                os.link(staged.name, installed)
            except FileExistsError:
                self._setting(identity)
        return self.install(
            identity,
            profile,
            probe,
            display_name=display_name,
            revision_label=revision_label,
        )

    def installed_profiles(
        self, project_id: str | None = None
    ) -> dict[str, dict[str, Any]]:
        """Validated titles on this Mac by exact setting SHA, for one project or all."""
        if not self._root.exists() and not self._root.is_symlink():
            return {}
        self._check_root()
        found: dict[str, dict[str, Any]] = {}
        for path in sorted(self._root.glob("revision_*.json")):
            try:
                record = self._read_record(path)
                if path != self._record_path(record.identity) or (
                    project_id is not None and record.identity.project_id != project_id
                ):
                    continue
                self._setting(record.identity)
            except QuoteRegistryError:
                continue
            found[record.identity.setting_sha256] = record.profile
        return found

    def choices(self, project_id: str) -> list[dict[str, str]]:
        if not _project_uuid(project_id):
            raise QuoteRegistryError("Expected an exact VERA project UUID")
        if not self._root.exists() and not self._root.is_symlink():
            return []
        self._check_root()
        result: list[dict[str, str]] = []
        for path in sorted(self._root.glob("revision_*.json")):
            try:
                record = self._read_record(path)
                identity = record.identity
                if identity.project_id != project_id or path != self._record_path(
                    identity
                ):
                    continue
                self._setting(identity)
            except QuoteRegistryError:
                continue
            result.append(
                {
                    "projectId": project_id,
                    "projectRevisionId": identity.project_revision_id,
                    "displayName": record.display_name,
                    "revisionLabel": record.revision_label,
                    "settingSha256": identity.setting_sha256,
                    "attribution": "combined"
                    if "speaker" in record.profile["fields"]
                    else "separate",
                }
            )
        return result

    @staticmethod
    def _read_record(path: Path) -> QuoteInstallRecord:
        record = QuoteTemplateRegistry._read_record(path)
        if record.identity != _operator_identity(
            record.identity.project_id,
            record.profile,
            record.display_name,
            record.revision_label,
        ):
            raise QuoteRegistryError(
                "Local quote install metadata differs from its immutable identity"
            )
        return record


def local_quote_template_registry() -> LocalQuoteTemplateRegistry:
    root = Path(
        os.environ.get(
            "VERA_QUOTE_TEMPLATE_ROOT",
            str(Path.home() / ".local/share/vera/quote-templates"),
        )
    )
    if not root.is_absolute():
        raise QuoteRegistryError("Quote template registry path must be absolute")
    return LocalQuoteTemplateRegistry(root)
