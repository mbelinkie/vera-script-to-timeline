"""Materialize the pinned EV24 Lower Third on a V2 transparent carrier."""

from __future__ import annotations

import hashlib
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from .ev24_fusion_spike import (
    EV24_SETTING_SHA256,
    Ev24SpikeError,
    _ev24_composition_tools,
    _ev24_root_tool,
    _verify_ev24_media_out,
    connect_ev24_to_media_out,
    discover_ev24_controls,
)
from .studio_graphics_runtime import (
    ATLAS,
    ATLAS_REFERENCE,
    ATLAS_SHA256,
    SETTING,
    BadgeBuildCopy,
    TEMPLATE_REL,
    graphic_controls,
    map_badge_loader,
)
from .studio_graphics_runtime import (
    StudioGraphicError as StudioGraphicError,
)

LOWER_THIRD_TEMPLATE_REVISION = "sha256:" + EV24_SETTING_SHA256
TITLE = "EV24 Lower Third"


def verify_installed_lower_third() -> Path:
    templates = (
        Path.home()
        / "Library/Application Support/Blackmagic Design/DaVinci Resolve"
        / "Fusion/Templates"
    )
    setting = templates / "Edit/Titles/Eurovision" / SETTING
    _verify_pinned_template(setting)
    return setting


def _verify_pinned_template(setting: Path) -> None:
    if setting.name != SETTING:
        raise StudioGraphicError("The Lower Third setting name differs.")
    for name, expected in ((SETTING, EV24_SETTING_SHA256), (ATLAS, ATLAS_SHA256)):
        path = setting.with_name(name)
        try:
            if path.is_symlink() or not path.is_file():
                raise StudioGraphicError(f"Install the pinned {name} and build again.")
            actual = hashlib.sha256(path.read_bytes()).hexdigest()
        except OSError as error:
            raise StudioGraphicError(
                f"Could not read {name}. Reinstall it and build again."
            ) from error
        if actual != expected:
            raise StudioGraphicError(f"Restore the pinned {name} and build again.")


def lower_third_controls(
    snapshot: Mapping[str, Any], *, badge: BadgeBuildCopy | None = None
) -> dict[str, str | int]:
    if snapshot.get("templateRevision") != LOWER_THIRD_TEMPLATE_REVISION:
        raise StudioGraphicError(
            "The Lower Third template revision differs from the pinned setting."
        )
    values = snapshot.get("values")
    if not isinstance(values, Mapping):
        raise StudioGraphicError("The Lower Third fields are missing.")
    return graphic_controls(values, badge_asset_id=badge.asset_id if badge else None)


def verify_lower_third(
    item: Any,
    setting: Path,
    values: Mapping[str, str | int],
    *,
    badge: BadgeBuildCopy | None = None,
) -> None:
    try:
        if item.GetName() != TITLE:
            raise StudioGraphicError("The EV24 Lower Third title name differs.")
        actual = discover_ev24_controls(item).read_values(tuple(values))
        if actual != values:
            raise StudioGraphicError(
                "The EV24 Lower Third fields differ after readback."
            )
        _verify_ev24_media_out(item)
        comp = item.GetFusionCompByIndex(1)
        if (
            Path(comp.MapPath(ATLAS_REFERENCE)).resolve()
            != setting.with_name(ATLAS).resolve()
        ):
            raise StudioGraphicError(
                "The EV24 built-in badge atlas could not be resolved."
            )
        if badge is not None:
            composition, tools = _ev24_composition_tools(item)
            map_badge_loader(
                composition, _ev24_root_tool(tools), badge, configure=False
            )
    except (Ev24SpikeError, AttributeError, TypeError, ValueError) as error:
        raise StudioGraphicError(
            f"EV24 Lower Third readback failed: {error}"
        ) from error


def configure_lower_third(
    item: Any,
    setting: Path,
    snapshot: Mapping[str, Any],
    *,
    badge: BadgeBuildCopy | None = None,
) -> None:
    values = lower_third_controls(snapshot, badge=badge)
    if badge is not None:
        expected_setting = (
            badge.templates / TEMPLATE_REL.relative_to("Templates") / SETTING
        )
        if setting.absolute() != expected_setting.absolute():
            raise StudioGraphicError("The project badge belongs to another build")
        _verify_pinned_template(setting)
        badge.verify()
    try:
        if item.ImportFusionComp(str(setting)) is None:
            raise StudioGraphicError(
                "Resolve rejected the pinned EV24 Lower Third setting."
            )
        connect_ev24_to_media_out(item)
        comp = item.GetFusionCompByIndex(1)
        comp.SetPrefs({"Comp.Paths.Map.Templates:": str(setting.parents[3]) + "/"})
        if badge is not None:
            composition, tools = _ev24_composition_tools(item)
            map_badge_loader(composition, _ev24_root_tool(tools), badge, configure=True)
        discover_ev24_controls(item).set_values(values)
        if not item.SetName(TITLE):
            raise StudioGraphicError(
                "Resolve could not name the EV24 Lower Third item."
            )
    except (Ev24SpikeError, AttributeError, TypeError, ValueError) as error:
        raise StudioGraphicError(
            f"EV24 Lower Third configuration failed: {error}"
        ) from error
    verify_lower_third(item, setting, values, badge=badge)
