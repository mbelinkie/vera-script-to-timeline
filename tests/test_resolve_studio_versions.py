import pytest
from vera_timeline_agent import resolve_studio_versions as studio


@pytest.mark.parametrize(
    ("identity", "accepted"),
    [
        pytest.param(
            ("21.1.0", "14"),
            {"legacy_build", "build", "quote_template"},
            id="21.1.0.14",
        ),
        pytest.param(
            ("21.1.1", "10"),
            {
                "legacy_build",
                "build",
                "quote_template",
                "cross_dissolve",
                "opening_fade",
                "image_motion",
                "update_in_place",
            },
            id="21.1.1.10",
        ),
        pytest.param(
            ("21.2.0", "6"),
            {
                "build",
                "quote_template",
                "cross_dissolve",
                "opening_fade",
                "restricted_transition",
                "edge_wipe",
                "still_with_music",
                "row_audio",
                "image_motion",
                "expanded_still_otio",
                "bar_removal",
                "source_audio",
                "update_in_place",
                "retime",
            },
            id="21.2.0.6",
        ),
        pytest.param(
            ("21.2.1", "7"),
            {
                "build",
                "cross_dissolve",
                "opening_fade",
                "restricted_transition",
                "edge_wipe",
                "swish",
                "still_with_music",
                "row_audio",
                "image_motion",
                "expanded_still_otio",
                "bar_removal",
                "update_in_place",
                "retime",
            },
            id="21.2.1.7",
        ),
    ],
)
def test_studio_qualification_by_ability(
    identity: tuple[str, str], accepted: set[str]
) -> None:
    qualifications = {
        "legacy_build": studio.LEGACY_BUILD_IDENTITIES,
        "build": studio.BUILD_IDENTITIES,
        "quote_template": studio.QUOTE_TEMPLATE_IDENTITIES,
        "cross_dissolve": studio.CROSS_DISSOLVE_IDENTITIES,
        "opening_fade": studio.OPENING_FADE_IDENTITIES,
        "restricted_transition": studio.RESTRICTED_TRANSITION_IDENTITIES,
        "edge_wipe": studio.EDGE_WIPE_IDENTITIES,
        "swish": studio.SWISH_IDENTITIES,
        "still_with_music": studio.STILL_WITH_MUSIC_IDENTITIES,
        "row_audio": studio.ROW_AUDIO_IDENTITIES,
        "image_motion": studio.IMAGE_MOTION_IDENTITIES,
        "expanded_still_otio": studio.EXPANDED_STILL_OTIO_IDENTITIES,
        "bar_removal": studio.BAR_REMOVAL_IDENTITIES,
        "source_audio": studio.SOURCE_AUDIO_IDENTITIES,
        "update_in_place": studio.UPDATE_IN_PLACE_IDENTITIES,
        "retime": studio.RETIME_IDENTITIES,
    }
    assert {
        ability for ability, builds in qualifications.items() if identity in builds
    } == accepted
