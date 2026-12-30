"""Place a new row's clips on a finished timeline (#593).

The clips go in through the same ``place_event`` the normal build uses, so a
still keeps its scaling and every clip its VERA marker. Doing that on a
finished timeline is NOT measured on Resolve; ``docs/investigations/issue-593``
lists what to check on the Mac.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from .timeline_retime_native import check_placement_tracks
from .timeline_update_native import _require
from .workflow_v2 import PublicResolveAdapter


class RowPlacer(PublicResolveAdapter):
    """The build's clip placement, pointed at the timeline being updated."""

    def __init__(
        self,
        resolve: Any,
        project: Any,
        timeline: Any,
        view: Mapping[str, Any],
        media: Mapping[str, Any],
    ) -> None:
        super().__init__(resolve)
        self.manager = resolve.GetProjectManager()
        self.project, self.timeline = project, timeline
        self.pool = project.GetMediaPool()
        self.expected_project_id = project.GetUniqueId()
        self.expected_timeline_id = timeline.GetUniqueId()
        self._v2_timeline = view["timeline"]
        self._v2_tracks = tuple(dict(track) for track in view["tracks"])
        self._v2_sources = {source["id"]: source for source in view["sources"]}
        self.media_by_source = dict(media)
        self._events = {event["id"]: event for event in view["events"]}

    def place(self, edit: Mapping[str, Any]) -> Any:
        """Put one new clip on the timeline and return it."""

        def track() -> dict[str, Any]:
            kind, index = edit["slot"]
            return {
                item.GetUniqueId(): item
                for item in self.timeline.GetItemListInTrack(kind, index) or ()
            }

        before = track()
        self.place_event(
            self._events[edit["eventId"]],
            before_append=lambda: check_placement_tracks(self.timeline, [edit]),
        )
        new = [item for uid, item in track().items() if uid not in before]
        _require(len(new) == 1, "Resolve did not place exactly one new clip")
        return new[0]
