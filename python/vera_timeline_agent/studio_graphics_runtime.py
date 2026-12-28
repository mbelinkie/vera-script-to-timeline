"""Standard-library EV24 semantics and native placement, shared by both bridges."""

from __future__ import annotations

import copy
import hashlib
import json
import os
import re
import stat
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, cast

from .ev24_fusion_spike import (
    EV24_COUNTRIES,
    EV24_SETTING_SHA256,
    EV24_TEST_BADGE_SHA256,
    _connected_ev24_stop,
    _ev24_composition_tools,
    _ev24_root_tool,
    _verify_ev24_media_out,
    connect_ev24_to_media_out,
    discover_ev24_controls,
)
from .studio_spike import PublicResolveAdapter


def _canonical_json(value: object) -> bytes:
    return (
        json.dumps(value, indent=2, sort_keys=True, ensure_ascii=False) + "\n"
    ).encode("utf-8")


JsonObject = dict[str, Any]
SETTING = "EV24 Lower Third.setting"
ATLAS = "ev24_badges_atlas.png"
TEST_BADGE = "badge_override_test_only.png"
ATLAS_SHA256 = "008cea751e3d18a15436fe5701755c0fd7a3a023f1b7f5c585f9796007c766fd"
ATLAS_REFERENCE = "Templates:/Edit/Titles/Eurovision/ev24_badges_atlas.png"
FILE_HASHES = {
    SETTING: EV24_SETTING_SHA256,
    ATLAS: ATLAS_SHA256,
    TEST_BADGE: EV24_TEST_BADGE_SHA256,
}
TEMPLATE_REL = Path("Templates/Edit/Titles/Eurovision")
BADGE_SIGNATURES = {".png": b"\x89PNG\r\n\x1a\n", ".jpg": b"\xff\xd8\xff"}
_BADGE_REQUIRED = "BADGE_OVERRIDE_DEFERRED: a verified project badge is required"


class StudioGraphicError(RuntimeError):
    """A visible blocker; no graphic is treated as successfully placed."""


def _hash(raw: bytes) -> str:
    return "sha256:" + hashlib.sha256(raw).hexdigest()


def _compact(value: object) -> bytes:
    return json.dumps(
        value,
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
        allow_nan=False,
    ).encode()


def graphic_controls(
    values: Mapping[str, Any], *, badge_asset_id: str | None = None
) -> dict[str, str | int]:
    if values.get("badgeOverrideAssetId") != badge_asset_id:
        raise StudioGraphicError(_BADGE_REQUIRED)
    required = {
        "country",
        "topLineOverride",
        "bottomLineOverride",
        "badgeOverrideAssetId",
    }
    country = values.get("country")
    if country not in EV24_COUNTRIES:
        raise StudioGraphicError("unknown registered country")
    expected = required if country == "otis" else required | {"year"}
    if set(values) != expected:
        raise StudioGraphicError("semantic inputs differ; Otis must omit Year")
    controls: dict[str, str | int] = {"Country": EV24_COUNTRIES.index(country)}
    if country != "otis":
        year = values["year"]
        if type(year) is not int or year < 1:
            raise StudioGraphicError("Year must be a positive integer")
        controls["Year"] = year
    for field, target in (
        ("topLineOverride", "TopLine"),
        ("bottomLineOverride", "BottomLine"),
    ):
        value = values[field]
        if value is not None and (not isinstance(value, str) or not value):
            raise StudioGraphicError("text override must be nonempty or null")
        controls[target] = value if value is not None else ""
    return controls


def _checked_badge_pin(asset_id: object, content_hash: object) -> tuple[str, str]:
    if (
        not isinstance(asset_id, str)
        or not re.fullmatch(r"asset_[A-Za-z0-9_-]+", asset_id)
        or not isinstance(content_hash, str)
        or not re.fullmatch(r"sha256:[0-9a-f]{64}", content_hash)
    ):
        raise StudioGraphicError("Invalid project badge identity or digest")
    return asset_id, content_hash


def _badge_pin(snapshot: Mapping[str, Any]) -> tuple[str, str] | None:
    asset_id = snapshot["values"].get("badgeOverrideAssetId")
    badge = snapshot.get("badgeAsset")
    if asset_id is None and badge is None:
        return None
    if asset_id is None or not isinstance(badge, Mapping):
        raise StudioGraphicError(_BADGE_REQUIRED)
    pin = _checked_badge_pin(asset_id, badge.get("contentHash"))
    if badge.get("assetId") != pin[0]:
        raise StudioGraphicError("Project badge identity differs from its snapshot")
    return pin


def graphic_badge_pins(graphics: Sequence[JsonObject]) -> dict[str, str]:
    pins: dict[str, str] = {}
    for event in graphics:
        pin = _badge_pin(event["semanticSnapshot"])
        if pin:
            asset_id, content_hash = pin
            if pins.setdefault(asset_id, content_hash) != content_hash:
                raise StudioGraphicError("Project badge has conflicting digests")
    return pins


@dataclass(frozen=True)
class BadgeBuildCopy:
    templates: Path
    asset_id: str
    content_hash: str
    suffix: str

    def __post_init__(self) -> None:
        _checked_badge_pin(self.asset_id, self.content_hash)
        if self.suffix not in BADGE_SIGNATURES:
            raise StudioGraphicError("Project badge must be PNG or JPEG")

    @property
    def relative_path(self) -> Path:
        return (
            Path("BadgeOverrides")
            / self.asset_id
            / self.content_hash.removeprefix("sha256:")
            / ("badge" + self.suffix)
        )

    @property
    def path(self) -> Path:
        return self.templates / self.relative_path

    @property
    def fusion_reference(self) -> str:
        return "Templates:/" + self.relative_path.as_posix()

    def verify(self) -> None:
        try:
            relative = self.relative_path
            if any(
                (self.templates / parent).is_symlink() for parent in relative.parents
            ):
                raise StudioGraphicError("Unsafe badge build copy")
            fd = os.open(self.path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            with os.fdopen(fd, "rb") as stream:
                before = os.fstat(fd)
                if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1:
                    raise StudioGraphicError("Unsafe badge build copy")
                signature = BADGE_SIGNATURES[self.suffix]
                if stream.read(len(signature)) != signature:
                    raise StudioGraphicError("Badge build copy image format differs")
                stream.seek(0)
                digest = "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest()
                if digest != self.content_hash:
                    raise StudioGraphicError("Badge build copy digest differs")
                after = os.fstat(fd)
                if (before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (
                    after.st_size,
                    after.st_mtime_ns,
                    after.st_ctime_ns,
                ):
                    raise StudioGraphicError(
                        "Badge build copy changed during verification"
                    )
        except OSError as error:
            raise StudioGraphicError(
                "Missing or unreadable badge build copy"
            ) from error


def verify_graphic_badges(
    root: Path, graphics: Sequence[JsonObject]
) -> dict[str, BadgeBuildCopy]:
    return verify_badge_copies(root / "Templates", graphic_badge_pins(graphics))


def verify_badge_copies(
    templates: Path, pins: Mapping[str, str]
) -> dict[str, BadgeBuildCopy]:
    copies: dict[str, BadgeBuildCopy] = {}
    for asset_id, content_hash in pins.items():
        candidates = [
            BadgeBuildCopy(templates, asset_id, content_hash, suffix)
            for suffix in BADGE_SIGNATURES
        ]
        present = [
            copy for copy in candidates if copy.path.exists(follow_symlinks=False)
        ]
        if len(present) != 1:
            raise StudioGraphicError("Missing or ambiguous badge build copy")
        present[0].verify()
        copies[asset_id] = present[0]
    return copies


def _named_child(parent: Any, name: str, registration: str) -> Any:
    children = parent.GetChildrenList(False)
    if isinstance(children, dict):
        matches = [
            tool for tool in children.values() if tool.GetAttrs("TOOLS_Name") == name
        ]
        if len(matches) == 1 and matches[0].GetAttrs("TOOLS_RegID") == registration:
            return matches[0]
    raise StudioGraphicError("Expected the pinned Badge Override Loader in RibbonUnit")


def map_badge_loader(
    composition: Any, root: Any, badge: BadgeBuildCopy, *, configure: bool
) -> None:
    badge.verify()
    reference = badge.fusion_reference
    try:
        ribbon = _named_child(root, "RibbonUnit", "GroupOperator")
        loader = _named_child(ribbon, "BadgeOverride", "Loader")
        if Path(composition.MapPath(reference)).resolve() != badge.path.resolve():
            raise StudioGraphicError("Badge Override build copy path mapping differs")
        if configure and loader.SetInput("Clip", reference) is False:
            raise StudioGraphicError("Resolve rejected the Badge Override Loader clip")
        if loader.GetInput("Clip") != reference:
            raise StudioGraphicError(
                "Badge Override Loader clip differs after readback"
            )
    except (AttributeError, TypeError, ValueError) as error:
        raise StudioGraphicError("Badge Override Loader is unavailable") from error


def validate_graphics(manifest: JsonObject) -> list[JsonObject]:
    sources = {source["id"]: source for source in manifest["sources"]}
    tracks = {track["id"]: track for track in manifest["tracks"]}
    graphics = [
        event for event in manifest["events"] if event["kind"] == "fusion_graphic"
    ]
    if not graphics:
        raise StudioGraphicError(
            "Studio graphics package requires a compiled occurrence"
        )
    for event in graphics:
        snapshot = event["semanticSnapshot"]
        if _hash(_canonical_json(snapshot)) != event["semanticSnapshotHash"]:
            raise StudioGraphicError("semantic snapshot hash differs")
        pin = _badge_pin(snapshot)
        graphic_controls(snapshot["values"], badge_asset_id=pin[0] if pin else None)
        source = sources.get(event["sourceId"], {})
        if (
            source.get("kind") != "fusion_template"
            or source.get("templateKey") != "ev24-lower-third"
            or source.get("entryAssetHash") != "sha256:" + EV24_SETTING_SHA256
        ):
            raise StudioGraphicError("unregistered template identity")
        track = tracks.get(event["trackId"], {})
        if track.get("kind") != "video" or track.get("index") != 4:
            raise StudioGraphicError("graphic destination must be V4")
        if event["recordRange"]["durationFrames"] < 64:
            raise StudioGraphicError("EV24 requires at least 64 frames")
    return cast(list[JsonObject], graphics)


def _require_live_plan(manifest: JsonObject, report: JsonObject) -> None:
    results = {item["eventId"]: item for item in report["eventResults"]}
    for event in manifest["events"]:
        if event["kind"] != "fusion_graphic":
            continue
        result = results.get(event["id"], {})
        if (
            result.get("graphicMaterialization") != "live"
            or result.get("manualCompletionRequired") is not False
        ):
            raise StudioGraphicError(
                "compiler must explicitly plan live Studio graphics"
            )


def _package_digest(manifest: JsonObject) -> str:
    """The accepted template-library/v1 identity, independent of file order."""
    value = copy.deepcopy(manifest)
    value["files"].sort(key=lambda item: item["path"])
    value["compatibility"]["requiredCapabilities"].sort()
    value["rights"]["declarations"].sort(key=lambda item: item["id"])
    if isinstance(value["rights"]["allowedProjectIds"], list):
        value["rights"]["allowedProjectIds"].sort()
    return _hash(
        _compact(
            {
                "canonicalization": "vera-external-template-v1",
                "manifest": value,
                "fileSet": [
                    {key: item[key] for key in ("path", "byteLength", "sha256")}
                    for item in value["files"]
                ],
            }
        )
    )


def transport_artifacts(
    manifest: JsonObject, report: JsonObject
) -> tuple[JsonObject, JsonObject]:
    """Internal placement plan only; never published as the compiler's output."""
    media = copy.deepcopy(manifest)
    result = copy.deepcopy(report)
    for index, source in enumerate(media["sources"]):
        if source["kind"] == "fusion_template":
            media["sources"][index] = {
                "id": source["id"],
                "kind": "still",
                "width": 5120,
                "height": 3072,
                "contentHash": "sha256:" + ATLAS_SHA256,
                "path": f"Media/Resolved/{source['id']}.png",
            }
    for event in media["events"]:
        if event["kind"] == "fusion_graphic":
            event["kind"] = "still"
            for key in ("semanticSnapshot", "semanticSnapshotHash", "anchor"):
                del event[key]
    for event in result["eventResults"]:
        event.pop("graphicMaterialization", None)
        event.pop("manualCompletionRequired", None)
    result["manifest"]["contentHash"] = _hash(_canonical_json(media))
    return media, result


@dataclass(frozen=True)
class StudioGraphicPackage:
    root: Path
    manifest: JsonObject
    report: JsonObject
    template: JsonObject
    transport: JsonObject


class PublicStudioGraphicAdapter(PublicResolveAdapter):
    """The existing media adapter plus the exact pinned EV24 composition seam."""

    def __init__(self, resolve: Any, package: StudioGraphicPackage) -> None:
        super().__init__(resolve)
        self.graphic_package = package
        self.graphic_fingerprints: dict[str, str] = {}
        self.graphic_observations: list[JsonObject] = []
        self.template_bin_name = (
            "VERA Templates " + _package_digest(package.template)[7:23]
        )

    def verify_package(self) -> None:
        from .studio_graphics import verify_studio_graphic_package

        verify_studio_graphic_package(self.graphic_package.root)

    def probe(self, settings: Mapping[str, str]) -> tuple[str, ...]:
        connected = self.connected_facts()
        stop = _connected_ev24_stop(connected)
        if stop is not None:
            raise StudioGraphicError(
                stop + " Fresh EV24 runtime qualification is required."
            )
        return super().probe(settings)

    def import_media(self, sources: Sequence[tuple[str, Path]]) -> None:
        graphic_sources = {
            source["id"]
            for source in self.graphic_package.manifest["sources"]
            if source["kind"] == "fusion_template"
        }
        regular = [entry for entry in sources if entry[0] not in graphic_sources]
        if regular:
            super().import_media(regular)
        media = dict(self.media_by_source)
        media_ids = dict(self.media_id_by_source)
        parent = self.pool.GetCurrentFolder()
        folder = self.pool.AddSubFolder(
            self.pool.GetRootFolder(), self.template_bin_name
        )
        if folder is None or not self.pool.SetCurrentFolder(folder):
            raise StudioGraphicError("could not create deterministic VERA template bin")
        super().import_media(
            [entry for entry in sources if entry[0] in graphic_sources]
        )
        for item in self.media_by_source.values():
            provenance = _package_digest(self.graphic_package.template)
            if not item.SetMetadata("Comments", provenance):
                raise StudioGraphicError(
                    "template provenance metadata could not be retained"
                )
        self.media_by_source = {**media, **self.media_by_source}
        self.media_id_by_source = {**media_ids, **self.media_id_by_source}
        if not self.pool.SetCurrentFolder(parent):
            raise StudioGraphicError("could not restore package media bin")

    def place_events(self, events: Sequence[Mapping[str, Any]]) -> None:
        package = self.graphic_package
        graphics = validate_graphics(package.manifest)
        self.verify_package()
        badges = verify_graphic_badges(package.root, graphics)
        # Place each still separately so repeated seed media retains each exact range.
        for event in events:
            super().place_events([event])
        for event in graphics:
            item = self._graphic_item(event)
            setting = package.root / TEMPLATE_REL / SETTING
            if item.ImportFusionComp(str(setting)) is None:
                raise StudioGraphicError(
                    "ImportFusionComp rejected the pinned EV24 setting"
                )
            connect_ev24_to_media_out(item)
            composition, tools = _ev24_composition_tools(item)
            root = _ev24_root_tool(tools)
            _strict_controls(root)
            # Keep the authored reference scoped to this composition.
            composition.SetPrefs(
                {"Comp.Paths.Map.Templates:": str(package.root / "Templates") + "/"}
            )
            if (
                Path(composition.MapPath(ATLAS_REFERENCE)).resolve()
                != (package.root / TEMPLATE_REL / ATLAS).resolve()
            ):
                raise StudioGraphicError(
                    "package atlas composition path mapping failed"
                )
            values = event["semanticSnapshot"]["values"]
            badge = badges.get(values["badgeOverrideAssetId"])
            controls = graphic_controls(
                values, badge_asset_id=badge.asset_id if badge else None
            )
            if badge is not None:
                map_badge_loader(composition, root, badge, configure=True)
            discover_ev24_controls(item).set_values(controls)
            if discover_ev24_controls(item).read_values(tuple(controls)) != controls:
                raise StudioGraphicError("EV24 semantic values differ before save")
            identity = _graphic_identity(package, event)
            composition.SetData("VERA.Graphic", _compact(identity).decode())
            self.graphic_fingerprints[event["id"]] = _graph_fingerprint(root)
            composition.SetData(
                "VERA.GraphFingerprint", self.graphic_fingerprints[event["id"]]
            )

    def _graphic_item(self, event: Mapping[str, Any]) -> Any:
        matches = [
            item
            for item in self.timeline.GetItemListInTrack("video", 4)
            if item.GetStart(False) == event["recordRange"]["startFrame"]
            and item.GetDuration(False) == event["recordRange"]["durationFrames"]
        ]
        if len(matches) != 1:
            raise StudioGraphicError(
                "expected exactly one graphic at its compiled V4 range"
            )
        return matches[0]

    def verify(self, manifest: Mapping[str, Any]) -> tuple[str, ...]:
        discrepancies = list(super().verify(manifest))
        package = self.graphic_package
        try:
            self.verify_package()
            folders = [
                folder
                for folder in self.pool.GetRootFolder().GetSubFolderList()
                if folder.GetName() == self.template_bin_name
            ]
            if len(folders) != 1:
                raise StudioGraphicError(
                    "deterministic template bin differs after reopen"
                )
            seeds = folders[0].GetClipList()
            expected_ids = {
                self.media_id_by_source[source["id"]]
                for source in package.manifest["sources"]
                if source["kind"] == "fusion_template"
            }
            if {item.GetMediaId() for item in seeds} != expected_ids:
                raise StudioGraphicError("template bin seed identity differs")
            if any(
                item.GetMetadata("Comments") != _package_digest(package.template)
                for item in seeds
            ):
                raise StudioGraphicError("template provenance differs after reopen")
            graphics = validate_graphics(package.manifest)
            badges = verify_graphic_badges(package.root, graphics)
            for event in graphics:
                item = self._graphic_item(event)
                composition, tools = _ev24_composition_tools(item)
                root = _ev24_root_tool(tools)
                _strict_controls(root)
                _verify_ev24_media_out(item)
                values = event["semanticSnapshot"]["values"]
                badge = badges.get(values["badgeOverrideAssetId"])
                controls = graphic_controls(
                    values, badge_asset_id=badge.asset_id if badge else None
                )
                if badge is not None:
                    map_badge_loader(composition, root, badge, configure=False)
                actual = discover_ev24_controls(item).read_values(tuple(controls))
                if actual != controls:
                    raise StudioGraphicError("reopened semantic values differ")
                if (
                    composition.GetData("VERA.Graphic")
                    != _compact(_graphic_identity(package, event)).decode()
                ):
                    raise StudioGraphicError(
                        "reopened stable graphic-use identity differs"
                    )
                expected = self.graphic_fingerprints[event["id"]]
                if (
                    _graph_fingerprint(root) != expected
                    or composition.GetData("VERA.GraphFingerprint") != expected
                ):
                    raise StudioGraphicError(
                        "reopened Fusion graph fingerprint differs"
                    )
                if (
                    Path(composition.MapPath(ATLAS_REFERENCE)).resolve()
                    != (package.root / TEMPLATE_REL / ATLAS).resolve()
                ):
                    raise StudioGraphicError("reopened package atlas mapping differs")
                self.graphic_observations.append(
                    {
                        **_graphic_identity(package, event),
                        "graphFingerprint": expected,
                        "controlReadback": actual,
                        "semanticSnapshot": event["semanticSnapshot"],
                        "startFrame": item.GetStart(False),
                        "durationFrames": item.GetDuration(False),
                        "track": "V4",
                        "itemUid": item.GetUniqueId(),
                        "verifiedAfterReopen": True,
                    }
                )
        except Exception as error:
            discrepancies.append(f"EV24 verification failed: {error}")
        return tuple(discrepancies)


def _strict_controls(root: Any) -> None:
    inputs = root.GetInputList()
    if not isinstance(inputs, dict):
        raise StudioGraphicError("trusted control list is unavailable")
    expected = {
        "Country": "Number",
        "Year": "Number",
        "TopLine": "Text",
        "BottomLine": "Text",
        "BadgeOverride": "Clip",
    }
    for name, datatype in expected.items():
        matches = [
            value for value in inputs.values() if value.GetAttrs("INPS_ID") == name
        ]
        if len(matches) != 1 or matches[0].GetAttrs("INPS_DataType") != datatype:
            raise StudioGraphicError(
                f"trusted control {name} missing, duplicated or type-incompatible"
            )


def _graph_fingerprint(root: Any) -> str:
    settings = root.SaveSettings()
    if not isinstance(settings, dict):
        raise StudioGraphicError("Fusion graph settings are unavailable")

    def normalize(value: Any) -> Any:
        if isinstance(value, dict):
            # Fusion's Lua tables may mix integer keys with named keys.
            entries = {str(key): normalize(item) for key, item in value.items()}
            if len(entries) != len(value):
                raise StudioGraphicError("Fusion graph has ambiguous table keys")
            return entries
        if isinstance(value, (list, tuple)):
            return [normalize(item) for item in value]
        return value

    try:
        canonical = normalize(settings)

        def table(*path: str) -> dict[str, Any]:
            value = canonical
            for key in ("Tools", "EV24LowerThird", "Tools", *path):
                if not isinstance(value, dict):
                    return {}
                value = value.get(key)
            return value if isinstance(value, dict) else {}

        # Only the four exact Studio21.1.1/10 persistence forms approved for EV24.
        for path, flag in (
            (("ControlHub", "UserControls", "Country"), 256),
            (("ControlHub", "UserControls"), 3145984),
            (("Metrics", "UserControls"), 3145984),
        ):
            controls = table(*path)
            if type(controls.get("__flags")) is int and controls["__flags"] == flag:
                del controls["__flags"]
        ribbon = table("RibbonUnit")
        inputs = ribbon.get("Inputs")
        badge = inputs.get("BadgeImage") if isinstance(inputs, dict) else None
        if (
            isinstance(badge, dict)
            and inputs
            == {"BadgeImage": {"Value": 0.0, "__ctor": "Input", "__flags": 256}}
            and type(badge["Value"]) is float
            and _compact(badge["Value"]) == b"0.0"
            and type(badge["__flags"]) is int
        ):
            del ribbon["Inputs"]
        return _hash(_compact(canonical))
    except (TypeError, ValueError) as error:
        raise StudioGraphicError(
            "Fusion graph settings cannot be fingerprinted"
        ) from error


def _graphic_identity(
    package: StudioGraphicPackage, event: Mapping[str, Any]
) -> JsonObject:
    source = next(
        source
        for source in package.manifest["sources"]
        if source["id"] == event["sourceId"]
    )
    return {
        "buildId": package.manifest["buildId"],
        "graphicUseId": event["id"],
        "provenance": event["provenance"],
        "source": source,
        "semanticSnapshotHash": event["semanticSnapshotHash"],
        "graphSourceHash": "sha256:" + EV24_SETTING_SHA256,
        "atlasHash": "sha256:" + ATLAS_SHA256,
        "recordRange": event["recordRange"],
        "trackId": event["trackId"],
    }
