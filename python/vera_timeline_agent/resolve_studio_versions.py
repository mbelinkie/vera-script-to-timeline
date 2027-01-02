"""Studio versions qualified for each delivery route, as (version, build)."""

from __future__ import annotations

import re
from collections.abc import Sequence

STUDIO_21_1_0 = ("21.1.0", "14")
STUDIO_21_1_1 = ("21.1.1", "10")
STUDIO_21_2_0 = ("21.2.0", "6")
STUDIO_21_2_1 = ("21.2.1", "7")

LEGACY_BUILD_IDENTITIES = (STUDIO_21_1_0, STUDIO_21_1_1)
BUILD_IDENTITIES = (STUDIO_21_1_0, STUDIO_21_1_1, STUDIO_21_2_0, STUDIO_21_2_1)
QUOTE_TEMPLATE_IDENTITIES = (STUDIO_21_1_0, STUDIO_21_1_1, STUDIO_21_2_0)
CROSS_DISSOLVE_IDENTITIES = (STUDIO_21_1_1, STUDIO_21_2_0, STUDIO_21_2_1)
OPENING_FADE_IDENTITIES = (STUDIO_21_1_1, STUDIO_21_2_0, STUDIO_21_2_1)
# Exact 24-frame transitions through Local scripting in a fresh 24 fps project.
RESTRICTED_TRANSITION_IDENTITIES = (STUDIO_21_2_0, STUDIO_21_2_1)
EDGE_WIPE_IDENTITIES = (STUDIO_21_2_0, STUDIO_21_2_1)
SWISH_IDENTITIES = (STUDIO_21_2_1,)
INTRO_OUTRO_IDENTITIES = (STUDIO_21_2_1,)  # Measured for #2559.
STILL_WITH_MUSIC_IDENTITIES = (STUDIO_21_2_0, STUDIO_21_2_1)
ROW_AUDIO_IDENTITIES = (STUDIO_21_2_0, STUDIO_21_2_1)
IMAGE_MOTION_IDENTITIES = (STUDIO_21_1_1, STUDIO_21_2_0, STUDIO_21_2_1)
EXPANDED_STILL_OTIO_IDENTITIES = (STUDIO_21_2_0, STUDIO_21_2_1)
BAR_REMOVAL_IDENTITIES = (STUDIO_21_2_0, STUDIO_21_2_1)
SOURCE_AUDIO_IDENTITIES = (STUDIO_21_2_0,)
# (Studio identity, exact applied effect set followed by exact Full gain set).
# Empty until Claude records the actual 24 fps mono sidecar native readback.
SOURCE_AUDIO_24FPS_PROFILES: tuple[tuple[tuple[str, str], tuple[str, ...]], ...] = ()
UPDATE_IN_PLACE_IDENTITIES = (STUDIO_21_1_1, STUDIO_21_2_0, STUDIO_21_2_1)
RETIME_IDENTITIES = (STUDIO_21_2_0, STUDIO_21_2_1)


def unsupported_resolve_message(
    edition: object,
    version: object,
    build: object,
    accepted: Sequence[tuple[str, str]],
) -> str:
    # Only report expected identity fields, never arbitrary text from the SDK.
    found_edition = {"studio": "Studio", "free": "Free"}.get(
        edition if isinstance(edition, str) else "", "unknown edition"
    )
    found_version = (
        version
        if isinstance(version, str) and re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version)
        else "unknown"
    )
    found_build = (
        build
        if isinstance(build, str) and re.fullmatch(r"[0-9]+", build)
        else "unknown"
    )
    supported = ", ".join(f"{version} build {build}" for version, build in accepted)
    return (
        "unsupported connected Resolve edition or build. "
        f"Found Resolve {found_edition} {found_version} build {found_build}. "
        f"VERA accepts Resolve Studio {supported}."
    )
