"""Write the TL#1403 review-scenario fixtures (TL#137 examples) to this folder.

Run from the repository root:

    uv run python tests/data/review_scenarios/generate.py

Every example becomes the existing formats, unchanged:

* ``inbound.json`` / ``outbound.json``: the #102 three-way input, exactly the
  keys of ``tests/data/three_way_compare/example.json`` (baselineDocument,
  baselineManifest, baselineMap, currentDocument, currentManifest,
  observation).
  C02 also has ``baselineWordTiming``: when each narrated word is spoken, as
  the build's own package records it.
* ``outbound.delivery.json``: the #104 delivery views (baselineView,
  currentView) and take counts that ``timeline_update.plan_rows`` reads.
* ``design.json``: what the hand-decided #137 design shows for the example.

The timeline is a synthetic 22-row harbour story (r1..r22, 300 frames a row,
three sections) shaped after the S03 row bank in the #128 paired scenario
content spec. Frames
and file names are illustrative; the structure (which clip, which row, which
track, what moves) follows the spec. The Resolve read-back is produced by the
real #101 helpers (``observe_timeline_cli._item_change`` and
``_row_for_addition``) from a before/after clip list, so it is exactly what the
observer would report for that edit.
"""

from __future__ import annotations

import copy
import json
from collections.abc import Callable, Iterable, Sequence
from pathlib import Path
from typing import Any

from vera_timeline_agent.observe_timeline_cli import _item_change, _row_for_addition
from vera_timeline_agent.row_timeline_map import make_row_timeline_map

HERE = Path(__file__).resolve().parent
DOC = "doc-harbor"
ROW = 300  # frames per row (10 s at 30 fps)
TRACKS = {
    "v1": ("video", 1),
    "v2": ("video", 2),
    "v3": ("video", 3),
    "a1": ("audio", 1),
    "m": ("audio", 5),
}
IMAGE = {"image"}

Json = dict[str, Any]
ScriptEdit = Callable[[Json], None]
ResolveEdit = Callable[[dict[str, Json], Json], None]
Edits = tuple[Sequence[ScriptEdit], Sequence[ResolveEdit]]


# --------------------------------------------------------------------------
# The script model: sections and rows with clips at row-local offsets.


def clip(
    kind: str, track: str, media: str, start: int, length: int, **extra: Any
) -> Json:
    source = "audio" if track in {"a1", "m"} else "video"
    if media.startswith(("still-", "gfx-", "ph-")):
        source = "image"
    return {
        "kind": kind,
        "track": track,
        "media": media,
        "slot": media,
        "start": start,
        "length": length,
        "srcStart": extra.pop("srcStart", 0),
        "source": source,
        "extra": extra,
    }


def narr(row: str, length: int = ROW, media: str | None = None) -> Json:
    return clip("narration", "a1", media or f"vo-{row}", 0, length)


def footage(
    media: str, start: int = 0, length: int = ROW, track: str = "v1", **kw: Any
) -> Json:
    kind = "primary_visual" if track == "v1" else "overlay_visual"
    return clip(kind, track, media, start, length, **kw)


def on_camera(media: str, framing: str, track: str = "v1", length: int = ROW) -> Json:
    return clip(
        "primary_visual",
        track,
        media,
        0,
        length,
        pictureTreatment={"kind": "video", "composition": {"framingPolicy": framing}},
    )


def graphic(media: str, start: int, length: int, track: str = "v2") -> Json:
    return clip("overlay_visual", track, media, start, length)


def placeholder(media: str, start: int = 0, length: int = ROW) -> Json:
    return clip("placeholder", "v1", media, start, length)


def base_model() -> Json:
    """The agreed v3 script: S03-shaped rows r1..r22 in three sections."""
    rows: dict[str, Json] = {}

    def row(rid: str, text: str, clips: list[Json], length: int = ROW) -> None:
        rows[rid] = {
            "id": rid,
            "type": "narration",
            "text": text,
            "length": length,
            "clips": [narr(rid, length), *clips],
        }

    row("r1", "I'm standing at the harbor mouth.", [on_camera("oc-intro", "wide")])
    row(
        "r2",
        "I'm Wren Alvarez, and this is what the sensor is actually doing.",
        [on_camera("oc-wren", "wide")],
    )
    row(
        "r3",
        "The tide runs out past the harbor mouth.",
        [footage("harbour-mouth-wide_0812")],
    )
    row("r4", "The tide has just turned.", [footage("tide-turn_0813")])
    row(
        "r5",
        "Down at the piling, the probe responds.",
        [
            footage("piling-housing_0815", 0, 180),
            footage("probe-response_0816", 180, 120),
        ],
    )
    row(
        "r6",
        "From here, you can see the sensor opening, just below it.",
        [
            on_camera("oc-dock", "tight"),
            footage("sensor-opening_0817", 0, 230, track="v2"),
        ],
    )
    row(
        "r7",
        "Channel light: the wake reaches the piling.",
        [
            on_camera("oc-dock-2", "tight"),
            footage("channel-light_0818", 0, 264, track="v2"),
        ],
    )
    row(
        "r8",
        "From the western pier, the wake disappears beneath the surface.",
        [
            footage("western-pier_0819", 0, 100),
            graphic("gfx-wake-timing", 50, 100),
            footage("buoy-current_0820", 100, 100),
            footage("harbor-wake_0821", 200, 100),
        ],
    )
    row(
        "r9",
        "The camera holds on the narrow opening at the housing.",
        [footage("narrow-opening_0822")],
    )
    row(
        "r10",
        "Following the evidence starts with a line chart.",
        [placeholder("ph-future-line-chart")],
    )
    row(
        "r11",
        "The agency posted a status page.",
        [footage("still-status-page", 0, ROW)],
    )
    row(
        "r12",
        "An archival photograph shows the old housing.",
        [footage("still-archival-photo", 0, ROW)],
    )
    row(
        "r13",
        "The video attracted 50,000 views.",
        [
            footage("still-maintenance-video-page", 0, ROW),
            graphic("gfx-highlight-50000", 100, 200),
        ],
    )
    row("r14", "The gauge shows a slow change.", [footage("gauge_0823")])
    row(
        "r15",
        "Slow, then sudden: in a phrase that is easier to remember.",
        [
            footage("signal-trace_0824"),
            graphic("gfx-slow-then-sudden", 0, 200),
            graphic("gfx-recorded-signal", 200, 100, track="v3"),
        ],
    )
    row("r16", "The dock crew checks the housing.", [footage("dock-crew_0825")])
    row(
        "r17",
        "We still need a closer view before the reading changed.",
        [placeholder("ph-need-to-find-cleaning")],
    )
    row("r18", "The keeper records every reading.", [on_camera("oc-keeper", "wide")])
    row("r19", "The harbor lights come on.", [footage("harbor-lights_0826")])
    row("r20", "And the reading settles.", [placeholder("ph-ending")])
    row(
        "r21",
        "The final maintenance report closed the case.",
        [
            footage("maintenance-report_0921", 0, 138),
            footage("debris-at-opening_0922", 138, 162),
        ],
    )
    row("r22", "The tide did not.", [footage("closing-wide_0827")])

    order = [
        "sec1",
        *[f"r{i}" for i in range(1, 10)],
        "sec2",
        *[f"r{i}" for i in range(10, 19)],
        "sec3",
        *[f"r{i}" for i in range(19, 23)],
    ]
    sections = {
        "sec1": {"id": "sec1", "type": "section", "title": "At the Harbor"},
        "sec2": {"id": "sec2", "type": "section", "title": "Following the Evidence"},
        "sec3": {"id": "sec3", "type": "section", "title": "Closing the Loop"},
    }
    music = {
        "M1": {
            "id": "M1",
            "media": "harbor-tide-bed",
            "startRow": "r8",
            "endRow": "r10",
            "offset": 0,
            "length": None,
            "gainDb": -14,
        },
        "M2": {
            "id": "M2",
            "media": "harbor-lights-theme",
            "startRow": "r19",
            "endRow": "r20",
            "offset": 120,
            "length": 390,
            "gainDb": -10,
        },
    }
    return {"order": order, "rows": rows, "sections": sections, "music": music}


def compile_model(model: Json, build: str, revision: int) -> tuple[Json, Json, Json]:
    """Document, manifest and delivery view, laid out end to end."""
    blocks: list[Json] = []
    events: list[Json] = []
    view_events: list[Json] = []
    sources: dict[str, Json] = {}
    markers: list[Json] = []
    starts: dict[str, int] = {}
    cursor = 0
    pending_sections: list[str] = []
    for block_id in model["order"]:
        if block_id in model["sections"]:
            blocks.append(dict(model["sections"][block_id]))
            pending_sections.append(block_id)
            continue
        row = model["rows"][block_id]
        blocks.append(
            {
                "id": row["id"],
                "type": row["type"],
                "text": row["text"],
                **({"state": "active"} if row["type"] == "narration" else {}),
            }
        )
        starts[block_id] = cursor
        for section_id in pending_sections:
            section = model["sections"][section_id]
            marker = {
                "eventId": f"section-marker-{section_id}",
                "kind": "script_marker",
                "trackId": "mk",
                "trackRole": "marker",
                "recordRange": {"startFrame": cursor, "endFrame": cursor + 1},
                "provenance": {"documentId": DOC, "blockId": section_id},
                "sourceRange": None,
                "marker": {"supportingItemId": section_id, "text": section["title"]},
            }
            events.append(marker)
            markers.append(
                {"id": marker["eventId"], "frame": cursor, "text": section["title"]}
            )
        pending_sections = []
        for index, item in enumerate(row["clips"]):
            event_id = f"{row['id']}-{item['track']}-{item['slot']}"
            add_event(
                events,
                view_events,
                sources,
                event_id,
                row["id"],
                item,
                cursor + item["start"],
                index,
            )
        cursor += row["length"]
    for span in model["music"].values():
        if span["startRow"] not in starts or span["endRow"] not in starts:
            continue
        start = starts[span["startRow"]] + span["offset"]
        end_row = model["rows"][span["endRow"]]
        requested_end = starts[span["endRow"]] + end_row["length"]
        length = span["length"] or requested_end - start
        item = clip("music", "m", span["media"], 0, length)
        item["extra"] = {
            "music": {
                "spanId": span["id"],
                "startRowId": span["startRow"],
                "endRowId": span["endRow"],
                "gainDb": span["gainDb"],
                "requestedEndFrame": requested_end,
            }
        }
        add_event(
            events,
            view_events,
            sources,
            f"music-{span['id']}",
            span["startRow"],
            item,
            start,
            0,
        )
    document = {
        "schemaVersion": "script-document/v2",
        "id": DOC,
        "projectId": "project-harbor",
        "activeDraft": {"blocks": blocks},
    }
    manifest = {
        "schemaVersion": "timeline-manifest/v2",
        "id": f"manifest-{build}",
        "buildId": build,
        "document": {
            "documentId": DOC,
            "projectId": "project-harbor",
            "revision": revision,
            "contentHash": f"sha256:{build}",
        },
        "tracks": [{"id": track} for track in (*TRACKS, "mk")],
        "events": events,
        "transitions": [],
    }
    view = {
        "timeline": {"startFrame": 0, "durationFrames": cursor},
        "tracks": [
            {"id": t, "kind": k, "index": i, "name": t} for t, (k, i) in TRACKS.items()
        ],
        "events": view_events,
        "sources": list(sources.values()),
        "markers": markers,
    }
    return document, manifest, view


def add_event(
    events: list[Json],
    view_events: list[Json],
    sources: dict[str, Json],
    event_id: str,
    row_id: str,
    item: Json,
    start: int,
    _index: int,
) -> None:
    source_id = f"src-{item['media']}"
    length = item["length"]
    event = {
        "eventId": event_id,
        "kind": item["kind"],
        "trackId": item["track"],
        "provenance": {
            "documentId": DOC,
            "blockId": row_id,
            "sourceId": source_id,
            "deliveredSourceHash": f"sha256:{item['media']}",
        },
        "recordRange": {"startFrame": start, "endFrame": start + length},
        "sourceRange": {
            "startFrame": item["srcStart"],
            "endFrame": item["srcStart"] + length,
        },
        **copy.deepcopy(item["extra"]),
    }
    events.append(event)
    kind, _ = TRACKS[item["track"]]
    view_events.append(
        {
            "id": event_id,
            "sourceId": source_id,
            "kind": item["kind"],
            "trackId": item["track"],
            "trackKind": kind,
            "recordRange": {"startFrame": start, "durationFrames": length},
            "sourceRange": {"startFrame": item["srcStart"], "durationFrames": length},
            "v2Event": event,
        }
    )
    sources[source_id] = {
        "id": source_id,
        "kind": item["source"],
        "path": f"Media/{item['media']}",
        "contentHash": f"sha256:{item['media']}",
    }


# --------------------------------------------------------------------------
# Resolve: the verified baseline clips, then the editor's changes.


def resolve_clips(manifest: Json, view: Json) -> tuple[Json, dict[str, Json]]:
    """The saved row map and the clips as Resolve holds them after the build."""
    placed = []
    for event in view["events"]:
        kind, index = TRACKS[event["trackId"]]
        start = event["recordRange"]["startFrame"]
        length = event["recordRange"]["durationFrames"]
        src = event["sourceRange"]["startFrame"]
        placed.append(
            {
                "eventId": event["id"],
                "resolveItemId": f"res-{event['id']}",
                "trackId": event["trackId"],
                "trackKind": kind,
                "trackIndex": index,
                "startFrame": start,
                "durationFrames": length,
                "name": event["sourceId"].removeprefix("src-"),
                "mediaId": f"media-{event['sourceId'].removeprefix('src-')}",
                "sourceStartFrame": src,
                "sourceEndFrame": src + length,
            }
        )
    saved = make_row_timeline_map(
        manifest,
        view,
        placed,
        project_name="Harbor",
        resolve_project_id="resolve-project-harbor",
        timeline_name="Harbor v3",
        timeline_id="timeline-harbor-v3",
        version=2,
    )
    current = {
        item["resolveItemId"]: {
            k: item[k]
            for k in (
                "resolveItemId",
                "trackKind",
                "trackIndex",
                "startFrame",
                "durationFrames",
                "name",
                "mediaId",
                "sourceStartFrame",
                "sourceEndFrame",
            )
        }
        for item in placed
    }
    return saved, current


def observe(saved: Json, current: dict[str, Json], view: Json) -> Json:
    """The #101 read-back, as ``observe_current`` assembles it."""
    saved_ids = {
        item["resolveItemId"] for row in saved["rows"] for item in row["items"]
    }
    rows = [
        {
            "rowId": row["rowId"],
            "items": [
                _item_change(item, current.get(item["resolveItemId"]))
                for item in row["items"]
            ],
        }
        for row in saved["rows"]
    ]
    by_id = {row["rowId"]: row["items"] for row in rows}
    kinds = {event["id"]: event["v2Event"]["kind"] for event in view["events"]}
    for uid, item in current.items():
        if uid in saved_ids:
            continue
        added = {"status": ["added"], **item}
        row_id = _row_for_addition(item, saved["rows"], current, kinds)
        if row_id is None:
            added["rowAttribution"] = "cannot tell from the current row boundaries"
            if None not in by_id:
                by_id[None] = []
                rows.append({"rowId": None, "items": by_id[None]})
        by_id[row_id].append(added)
    return {
        "buildId": saved["buildId"],
        "documentId": saved["documentId"],
        "documentRevision": saved["documentRevision"],
        "timelineId": saved["timelineId"],
        "timelineName": saved["timelineName"],
        "differenceCount": sum(
            bool(i.get("changes") or set(i["status"]) & {"added", "removed"})
            for row in rows
            for i in row["items"]
        ),
        "cannotRead": ["grades", "effects", "media availability and source bytes"],
        "notCompared": [
            "timeline markers",
            "track settings",
            "clip inspector settings",
        ],
        "rows": rows,
    }


def uid(row: str, track: str, media: str) -> str:
    return f"res-{row}-{track}-{media}"


def ripple(
    current: dict[str, Json], from_frame: int, delta: int, *, skip: Iterable[str] = ()
) -> None:
    """The editor's ripple edit: every clip starting at or after a frame moves."""
    for key, item in current.items():
        if key not in skip and item["startFrame"] >= from_frame:
            item["startFrame"] += delta


def new_clip(name: str, track: str, start: int, length: int) -> Json:
    kind, index = TRACKS[track]
    return {
        "resolveItemId": f"res-editor-{name}",
        "trackKind": kind,
        "trackIndex": index,
        "startFrame": start,
        "durationFrames": length,
        "name": name,
        "mediaId": f"media-{name}",
        "sourceStartFrame": 0,
        "sourceEndFrame": length,
    }


def row_start(view: Json, row: str) -> int:
    return min(  # type: ignore[no-any-return]
        e["recordRange"]["startFrame"]
        for e in view["events"]
        if e["v2Event"]["provenance"]["blockId"] == row and e["kind"] != "music"
    )


# --------------------------------------------------------------------------
# Script edits (outbound) and Resolve edits (inbound), one per example.


def set_clip(model: Json, row: str, slot: str, **change: Any) -> Json:
    for item in model["rows"][row]["clips"]:
        if item["slot"] == slot:
            item.update({k: v for k, v in change.items() if k != "extra"})
            if "extra" in change:
                item["extra"] = change["extra"]
            return item  # type: ignore[no-any-return]
    raise KeyError((row, slot))


def drop_clip(model: Json, row: str, media: str) -> None:
    clips = model["rows"][row]["clips"]
    clips[:] = [item for item in clips if item["slot"] != media]


def move_rows(model: Json, rows: list[str], after: str) -> None:
    order = [b for b in model["order"] if b not in rows]
    at = order.index(after) + 1
    model["order"] = order[:at] + rows + order[at:]


def remove_rows(model: Json, rows: list[str]) -> None:
    model["order"] = [b for b in model["order"] if b not in rows]
    for rid in rows:
        model["rows"].pop(rid)


def script_C01(m: Json) -> None:
    set_clip(
        m,
        "r18",
        "oc-keeper",
        extra={
            "pictureTreatment": {
                "kind": "video",
                "composition": {"framingPolicy": "tight"},
            }
        },
    )


def script_C02(m: Json) -> None:
    m["rows"]["r8"]["length"] = 267
    set_clip(m, "r8", "vo-r8", media="vo-r8-cut", length=267)
    set_clip(m, "r8", "buoy-current_0820", length=67)
    set_clip(m, "r8", "harbor-wake_0821", start=167)


def script_C03a(m: Json) -> None:
    set_clip(m, "r6", "sensor-opening_0817", length=186)


def script_C03b(m: Json) -> None:
    set_clip(m, "r13", "gfx-highlight-50000", start=150, length=150, srcStart=50)


def script_C04(m: Json) -> None:
    m["rows"]["r4b"] = {
        "id": "r4b",
        "type": "visual_only",
        "text": "Marker buoy quote",
        "length": 276,
        "clips": [footage("marker-buoy_0830", 0, 276)],
    }
    m["order"].insert(m["order"].index("r5"), "r4b")


def script_C05(m: Json) -> None:
    remove_rows(m, ["r11", "r12", "r13"])


def script_C06(m: Json) -> None:
    move_rows(m, ["r11", "r12", "r13"], "r16")


def script_C07(m: Json) -> None:
    move_rows(m, ["r5"], "r7")
    set_clip(m, "r5", "piling-housing_0815", length=210)
    set_clip(m, "r5", "probe-response_0816", start=210, length=90, srcStart=30)


def script_C08(m: Json) -> None:
    set_clip(m, "r3", "harbour-mouth-wide_0812", media="gull-liftoff_0731")


def script_C09(m: Json) -> None:
    m["rows"]["r5"]["clips"].append(
        footage("salt-crystal-cu_0915", 60, 168, track="v2")
    )


def script_C10(m: Json) -> None:
    m["rows"]["r2"]["clips"].append(graphic("gfx-lower-third-wren", 0, 240))


def script_C11(m: Json) -> None:
    drop_clip(m, "r7", "channel-light_0818")


def script_C12(m: Json) -> None:
    r8, r9 = m["rows"]["r8"], m["rows"]["r9"]
    r8["length"] = 600
    r8["text"] += " " + r9["text"]
    set_clip(m, "r8", "vo-r8", media="vo-r8-merged", length=600)
    r8["clips"].append(footage("narrow-opening_0822", 300, 300))
    r8["clips"].append(graphic("gfx-sensor-response", 150, 300, track="v3"))
    remove_rows(m, ["r9"])


def script_C13(m: Json) -> None:
    set_clip(m, "r6", "sensor-opening_0817", media="channel-light_0818")
    set_clip(m, "r7", "channel-light_0818", media="sensor-opening_0817")


def script_C14(m: Json) -> None:
    drop_clip(m, "r21", "maintenance-report_0921")
    drop_clip(m, "r21", "debris-at-opening_0922")
    m["rows"]["r21"]["clips"].append(on_camera("oc-report", "wide"))


def script_C15b(m: Json) -> None:
    m["music"].pop("M1")


def script_C15c(m: Json) -> None:
    m["music"]["M1"].update(startRow="r13", endRow="r15")


def script_C16(m: Json) -> None:
    m["music"]["M2"]["length"] = 480


def script_C17_words(m: Json) -> None:
    set_clip(m, "r15", "vo-r15", media="vo-r15-in-words")
    m["rows"]["r15"]["text"] = (
        "Slow, then sudden: in words that are easier to remember than the graph."
    )


def script_C17b(m: Json) -> None:
    script_C17_words(m)
    set_clip(m, "r15", "gfx-slow-then-sudden", length=230)


def script_C18(m: Json) -> None:
    set_clip(m, "r6", "sensor-opening_0817", start=30)


def script_O05(m: Json) -> None:
    m["rows"]["r18b"] = {
        "id": "r18b",
        "type": "narration",
        "text": "Every reading is kept.",
        "length": ROW,
        "clips": [narr("r18b"), footage("archive-shelf_0831")],
    }
    m["order"].insert(m["order"].index("sec3"), "r18b")


def script_O07a(m: Json) -> None:
    m["order"].remove("sec2")
    m["sections"].pop("sec2")


def script_O07b(m: Json) -> None:
    m["sections"]["sec2"]["title"] = "What the Evidence Shows"


def script_O07c(m: Json) -> None:
    m["order"].remove("sec2")
    m["order"].insert(m["order"].index("r11"), "sec2")


# Resolve edits: functions of (current clips, baseline view).


def resolve_C01(cur: dict[str, Json], view: Json) -> None:
    """Framing is a clip inspector setting; the #101 read-back does not read it."""


def resolve_C02(cur: dict[str, Json], view: Json) -> None:
    s = row_start(view, "r8")
    cut = 33
    n = cur[uid("r8", "a1", "vo-r8")]
    n["durationFrames"] -= cut
    n["sourceEndFrame"] -= cut
    f3 = cur[uid("r8", "v1", "buoy-current_0820")]
    f3["durationFrames"] -= cut
    f3["sourceEndFrame"] -= cut
    skip = {n["resolveItemId"], f3["resolveItemId"], uid("r8", "v2", "gfx-wake-timing")}
    ripple(cur, s + 200, -cut, skip=skip)


def resolve_C03a(cur: dict[str, Json], view: Json) -> None:
    c = cur[uid("r6", "v2", "sensor-opening_0817")]
    c["durationFrames"] -= 44
    c["sourceEndFrame"] -= 44


def resolve_C03b(cur: dict[str, Json], view: Json) -> None:
    c = cur[uid("r13", "v2", "gfx-highlight-50000")]
    c["startFrame"] += 50
    c["durationFrames"] -= 50
    c["sourceStartFrame"] += 50


def resolve_C04(cur: dict[str, Json], view: Json) -> None:
    s = row_start(view, "r5")
    ripple(cur, s, 276)
    cur["res-editor-marker-buoy"] = new_clip("marker-buoy_0830", "v1", s, 276)


def resolve_C05(cur: dict[str, Json], view: Json) -> None:
    s = row_start(view, "r11")
    for key in [
        k for k in cur if any(k.startswith(f"res-{r}-") for r in ("r11", "r12", "r13"))
    ]:
        cur.pop(key)
    ripple(cur, s + 900, -900)


def resolve_C06(cur: dict[str, Json], view: Json) -> None:
    s11, s17 = row_start(view, "r11"), row_start(view, "r17")
    for key, item in cur.items():
        start = item["startFrame"]
        if any(key.startswith(f"res-{r}-") for r in ("r11", "r12", "r13")):
            item["startFrame"] += 900  # after r16
        elif s11 + 900 <= start < s17:
            item["startFrame"] -= 900


def resolve_C07(cur: dict[str, Json], view: Json) -> None:
    s5 = row_start(view, "r5")
    for key, item in cur.items():
        if key.startswith("res-r5-"):
            item["startFrame"] += 600
        elif key.startswith(("res-r6-", "res-r7-")):
            item["startFrame"] -= 300
    f1 = cur[uid("r5", "v1", "piling-housing_0815")]
    f1["durationFrames"] += 30
    f1["sourceEndFrame"] += 30
    f2 = cur[uid("r5", "v1", "probe-response_0816")]
    f2["startFrame"] += 30
    f2["durationFrames"] -= 30
    f2["sourceStartFrame"] += 30
    _ = s5


def resolve_C08(cur: dict[str, Json], view: Json) -> None:
    c = cur[uid("r3", "v1", "harbour-mouth-wide_0812")]
    c["name"], c["mediaId"] = "gull-liftoff_0731", "media-gull-liftoff_0731"


def resolve_C09(cur: dict[str, Json], view: Json) -> None:
    s = row_start(view, "r5")
    cur["res-editor-salt"] = new_clip("salt-crystal-cu_0915", "v2", s + 60, 168)


def resolve_C10(cur: dict[str, Json], view: Json) -> None:
    s = row_start(view, "r2")
    cur["res-editor-lower-third"] = new_clip("gfx-lower-third-wren", "v2", s, 240)


def resolve_C11(cur: dict[str, Json], view: Json) -> None:
    cur.pop(uid("r7", "v2", "channel-light_0818"))


def resolve_C12(cur: dict[str, Json], view: Json) -> None:
    s = row_start(view, "r8")
    cur["res-editor-sensor-response"] = new_clip(
        "gfx-sensor-response", "v3", s + 150, 300
    )


def resolve_C13(cur: dict[str, Json], view: Json) -> None:
    a = cur[uid("r6", "v2", "sensor-opening_0817")]
    b = cur[uid("r7", "v2", "channel-light_0818")]
    for field in ("name", "mediaId"):
        a[field], b[field] = b[field], a[field]


def resolve_C14(cur: dict[str, Json], view: Json) -> None:
    s = row_start(view, "r21")
    cur.pop(uid("r21", "v1", "maintenance-report_0921"))
    cur.pop(uid("r21", "v1", "debris-at-opening_0922"))
    cur["res-editor-oc-report"] = new_clip("oc-report", "v1", s, ROW)


def resolve_C15a(cur: dict[str, Json], view: Json) -> None:
    s = row_start(view, "r8")
    cur["res-editor-m1"] = new_clip("harbor-tide-bed", "m", s, 900)


def resolve_C15b(cur: dict[str, Json], view: Json) -> None:
    cur.pop("res-music-M1")


def resolve_C15c(cur: dict[str, Json], view: Json) -> None:
    cur["res-music-M1"]["startFrame"] = row_start(view, "r13")


def resolve_C16(cur: dict[str, Json], view: Json) -> None:
    c = cur["res-music-M2"]
    c["durationFrames"] += 90
    c["sourceEndFrame"] += 90


def resolve_C17(cur: dict[str, Json], view: Json) -> None:
    c = cur[uid("r15", "v2", "gfx-slow-then-sudden")]
    c["durationFrames"] -= 30
    c["sourceEndFrame"] -= 30


def resolve_C18(cur: dict[str, Json], view: Json) -> None:
    cur[uid("r6", "v2", "sensor-opening_0817")]["startFrame"] += 30


def resolve_I01(cur: dict[str, Json], view: Json) -> None:
    s9, s10 = row_start(view, "r9"), row_start(view, "r10")
    c = cur[uid("r9", "v1", "narrow-opening_0822")]
    c["durationFrames"] = 150
    c["sourceEndFrame"] = 150
    cur["res-editor-flatline"] = new_clip(
        "gauge-screen-flatline_0814", "v2", s9 + 150, s10 + 150 - (s9 + 150)
    )


def resolve_I02(cur: dict[str, Json], view: Json) -> None:
    s = row_start(view, "r8")
    cur["res-editor-wake-overview"] = new_clip("wake-overview_0918", "v3", s, ROW)


def resolve_I03(cur: dict[str, Json], view: Json) -> None:
    s = row_start(view, "r17")
    cur["res-editor-housing-waterline"] = new_clip(
        "housing-waterline_0911", "v2", s, ROW
    )


def resolve_I09(cur: dict[str, Json], view: Json) -> None:
    """C04's gap, with a second clip stacked on V2 over the first one."""
    s = row_start(view, "r5")
    resolve_C04(cur, view)
    cur["res-editor-salt"] = new_clip("salt-crystal-cu_0915", "v2", s + 60, 168)


# --------------------------------------------------------------------------
# Writing one example.


def three_way(
    script: Sequence[ScriptEdit],
    resolve: Sequence[ResolveEdit],
    *,
    base_hook: ScriptEdit | None = None,
) -> tuple[Json, Json]:
    baseline_model = base_model()
    if base_hook:
        base_hook(baseline_model)
    current_model = copy.deepcopy(baseline_model)
    for script_edit in script:
        script_edit(current_model)
    b_doc, b_man, b_view = compile_model(baseline_model, "build-v3", 3)
    c_doc, c_man, c_view = compile_model(current_model, "build-v4-draft", 4)
    saved, current = resolve_clips(b_man, b_view)
    for resolve_edit in resolve:
        resolve_edit(current, b_view)
    observation = observe(saved, current, b_view)
    takes = {item["resolveItemId"]: 0 for row in saved["rows"] for item in row["items"]}
    fixture = {
        "baselineDocument": b_doc,
        "baselineManifest": b_man,
        "baselineMap": saved,
        "currentDocument": c_doc,
        "currentManifest": c_man,
        "observation": observation,
    }
    delivery = {"baselineView": b_view, "currentView": c_view, "takes": takes}
    return fixture, delivery


def no_m1(model: Json) -> None:
    model["music"].pop("M1")


EXAMPLES: dict[str, Json] = {}


def example(
    eid: str,
    *,
    inbound: Edits | None = None,
    outbound: Edits | None = None,
    both: Edits | None = None,
    base_hook: ScriptEdit | None = None,
    design: Json,
) -> None:
    EXAMPLES[eid] = {
        "inbound": inbound,
        "outbound": outbound,
        "both": both,
        "base_hook": base_hook,
        "design": design,
    }


def _design(
    story: str,
    inbound: Json | None = None,
    outbound: Json | None = None,
    not_expressible: list[str] | None = None,
    note: str | None = None,
) -> Json:
    value: Json = {"story": story}
    if inbound is not None:
        value["inbound"] = inbound
    if outbound is not None:
        value["outbound"] = outbound
    if not_expressible:
        value["notExpressible"] = not_expressible
    if note:
        value["note"] = note
    return value


DECIDE = ["Accept Resolve", "Keep current script", "Defer"]


def in_row(
    rows: list[str],
    choices: list[str] = DECIDE,
    blocked: bool = False,
    reason: str | None = None,
    **extra: Any,
) -> Json:
    return {
        "rows": rows,
        "state": "resolve_changed",
        "blocked": blocked,
        "choices": [] if blocked else choices,
        "blockedReason": reason,
        **extra,
    }


def out_rows(
    rows: list[str],
    disposition: str = "selected",
    reason: str | None = None,
    **extra: Any,
) -> Json:
    return {"rows": rows, "disposition": disposition, "blockedReason": reason, **extra}


def define() -> None:
    shared: dict[
        str, tuple[str, list[str], list[ScriptEdit], list[ResolveEdit], Json]
    ] = {
        "C01": (
            "On Camera framing Wide to Tight",
            ["r18"],
            [script_C01],
            [resolve_C01],
            {},
        ),
        "C02": (
            "Words cut and Footage 3 endpoint",
            ["r8"],
            [script_C02],
            [resolve_C02],
            {
                "cutWords": "beneath the surface.",
                "notExpressible": [
                    "Visual offline and unverified-audio Blocked states: "
                    "media availability is not in the #101 read-back."
                ],
            },
        ),
        "C03a": ("Footage 1 ends earlier", ["r6"], [script_C03a], [resolve_C03a], {}),
        "C03b": ("Graphic 2 starts later", ["r13"], [script_C03b], [resolve_C03b], {}),
        "C04": ("Visual-only row added", ["r4b"], [script_C04], [resolve_C04], {}),
        "C05": (
            "Three rows removed, one update",
            ["r11", "r12", "r13"],
            [script_C05],
            [resolve_C05],
            {"cards": [["r11", "r12", "r13"]]},
        ),
        "C06": (
            "Three-row passage moved",
            ["r11", "r12", "r13"],
            [script_C06],
            [resolve_C06],
            {"cards": [["r11", "r12", "r13"]]},
        ),
        "C07": (
            "Row moved plus Footage cut point, one decision",
            ["r5"],
            [script_C07],
            [resolve_C07],
            {},
        ),
        "C08": (
            "Footage replaced, same range",
            ["r3"],
            [script_C08],
            [resolve_C08],
            {},
        ),
        "C09": ("Opaque cutaway inside a row", ["r5"], [script_C09], [resolve_C09], {}),
        "C10": ("Transparent Graphic added", ["r2"], [script_C10], [resolve_C10], {}),
        "C11": ("One visual removed", ["r7"], [script_C11], [resolve_C11], {}),
        "C12": (
            "2 rows merged beneath a Graphic",
            ["r8"],
            [script_C12],
            [resolve_C12],
            {
                "notExpressible": [
                    "Offline Graphic Blocked state: media availability is not read."
                ],
                "inboundNote": "Resolve cannot merge rows; the read-back shows "
                "only the new spanning Graphic.",
            },
        ),
        "C13": (
            "2 Footage clips trade rows",
            ["r6", "r7"],
            [script_C13],
            [resolve_C13],
            {"cards": [["r6", "r7"]]},
        ),
        "C14": (
            "Voice Over to On Camera; two Footage removed",
            ["r21"],
            [script_C14],
            [resolve_C14],
            {
                "notExpressible": [
                    "Ambiguous presenter-visibility Blocked state: no presenter "
                    "evidence in the read-back."
                ]
            },
        ),
        "C15a": (
            "Music bed M1 added (one document-wide item, owned by its first row)",
            ["r8"],
            [],
            [resolve_C15a],
            {"base_hook": no_m1},
        ),
        "C15b": ("Music bed M1 removed", ["r8"], [script_C15b], [resolve_C15b], {}),
        "C15c": (
            "Music bed M1 moves across sections (one bed, two locations, one move)",
            ["r8"],
            [script_C15c],
            [resolve_C15c],
            {},
        ),
        "C16": (
            "Music M2 plays 16.0s instead of 13.0s",
            ["r19"],
            [script_C16],
            [resolve_C16],
            {
                "notExpressible": [
                    "Audio offline Blocked state (used in CR-O/O09): media "
                    "availability is not in the #101 read-back."
                ]
            },
        ),
        "C18": (
            "Clip starts later, keeps its length (ex-I06)",
            ["r6"],
            [script_C18],
            [resolve_C18],
            {},
        ),
    }
    for eid, (story, rows, script, resolve, extra) in shared.items():
        base_hook = extra.get("base_hook")
        outbound_script = script
        if eid == "C15a":
            # Outbound: the script adds M1 to a v3 that had none.
            def add_m1(m: Json) -> None:
                m["music"]["M1"] = base_model()["music"]["M1"]

            outbound_script = [add_m1]
        # Rows one decision covers, so two cards for one change can't pass.
        together = {"cards": extra["cards"]} if "cards" in extra else {}
        design = _design(
            story,
            inbound=in_row(
                rows,
                **together,
                **({"cutWords": extra["cutWords"]} if "cutWords" in extra else {}),
            ),
            outbound=out_rows(rows, **together),
            not_expressible=extra.get("notExpressible"),
            note=extra.get("inboundNote"),
        )
        example(
            eid,
            inbound=([], resolve),
            outbound=(outbound_script, []),
            base_hook=base_hook,
            design=design,
        )

    example(
        "C17a",
        both=([script_C17_words], [resolve_C17]),
        design=_design(
            "Script rewrites r15's words; Resolve ends Graphic 1 earlier (compatible)",
            inbound=in_row(
                ["r15"],
                choices=[
                    "Accept Resolve",
                    "Keep current script",
                    "Combine both changes",
                    "Defer",
                ],
                compatible=True,
                state="both_compatible",
            ),
            outbound=out_rows(
                ["r15"],
                "blocked",
                "Resolve changed this row too. Review Resolve changes first.",
            ),
            note="r13 shows four choices (Producer decision, Dec 10). Outbound "
            "route 'Review Resolve changes'.",
        ),
    )
    EXAMPLES["C17a"]["design"]["inbound"]["state"] = "both_compatible"
    example(
        "C17b",
        both=([script_C17b], [resolve_C17]),
        design=_design(
            "Script and Resolve both move Graphic 1's end, differently (incompatible)",
            inbound={**in_row(["r15"]), "state": "both_conflict"},
            note="C17's picker is inbound-only (Producer decision).",
        ),
    )

    example(
        "I01",
        inbound=([], [resolve_I01]),
        design=_design(
            "Resolve visual crosses the 'Following the Evidence' heading (r9 into r10)",
            inbound=in_row(
                ["r9", "r10"],
                blocked=True,
                reason="One script visual cannot cross a section heading.",
                cards=[["r9", "r10"]],
            ),
        ),
    )
    example(
        "I02",
        inbound=([], [resolve_I02]),
        design=_design(
            "Opaque cover over r8 hides four visuals, kept dormant",
            inbound=in_row(["r8"], dormant=True),
        ),
    )
    example(
        "I03",
        inbound=([], [resolve_I03]),
        design=_design(
            "Need to Find in r17 apparently fulfilled by a Resolve clip",
            inbound=in_row(["r17"]),
        ),
    )
    example(
        "I07",
        design=_design(
            "Reconciliation lifecycle (checking, unavailable, read error, "
            "already match, partial, "
            "can't bound, changed again)",
            not_expressible=[
                "Lifecycle states of the review screen, not a comparison input."
            ],
        ),
    )
    example(
        "I08",
        inbound=([], [resolve_C03b]),
        design=_design(
            "Graphic 2 still starts later; deferred last review",
            inbound=in_row(["r13"], carriedOver=True),
        ),
    )
    example(
        "I09",
        inbound=([], [resolve_I09]),
        design=_design(
            "Two clips stacked on V1 and V2 in one gap, one new row",
            inbound=in_row(["r4b"], summary="1 to decide"),
            note="Added after r14 from the Producer's decision on TL#1895 "
            "(Dec 21, 2026); the design has no screen for it.",
        ),
    )

    example(
        "O01a",
        design=_design(
            "First creation, no timeline yet",
            not_expressible=[
                "No baseline build exists, so there is no three-way input."
            ],
        ),
    )
    example(
        "O01b",
        outbound=([], []),
        design=_design(
            "Already current: script and Resolve match v3",
            outbound=out_rows([], "none"),
        ),
    )
    example(
        "O02",
        outbound=([script_C03b, script_C01], []),
        design=_design(
            "Second update after C03b was skipped; C01 is new; both Selected",
            outbound=out_rows(
                ["r13", "r18"], rowFlags={"r13": {"skippedLastUpdate": True}}
            ),
        ),
    )
    example(
        "O03",
        outbound=([script_C17_words], []),
        design=_design(
            "Reviewed row r15 changed again ('in plain words'); newer script version",
            outbound=out_rows(["r15"], newerVersion=True),
        ),
    )
    example(
        "O05",
        outbound=([script_O05], []),
        design=_design(
            "Narrated row inserted after r18, before 'Closing the Loop'; "
            "generated on Update",
            outbound=out_rows(["r18b"]),
        ),
    )
    for eid, edit, story in (
        ("O07a", script_O07a, "Section marker removed"),
        ("O07b", script_O07b, "Section marker renamed"),
        ("O07c", script_O07c, "Section marker moved"),
    ):
        example(
            eid,
            outbound=([edit], []),
            design=_design(story, outbound=out_rows(["sec2"], marker=True)),
        )
    example(
        "O08",
        design=_design(
            "Resolve connection and capability states",
            not_expressible=["Connection/capability state; not a comparison input."],
        ),
    )
    example(
        "O09",
        outbound=([script_C09, script_C05, script_C01, script_C16], []),
        design=_design(
            "Frozen CR-O run: partial failure and Retry",
            outbound={
                "rows": ["r5", "r11", "r12", "r13", "r18", "r19"],
                "cards": [["r11", "r12", "r13"]],
                "disposition": "mixed",
                "perRow": {
                    "r5": "selected",
                    "r11": "selected",
                    "r12": "selected",
                    "r13": "selected",
                    "r18": "selected",
                    "r19": "blocked",
                },
            },
            not_expressible=[
                "Partial failure, receipts and Retry happen during the write; only the "
                "frozen plan is checked.",
                "C16's Blocked cause (audio offline).",
            ],
        ),
    )
    example(
        "O10",
        design=_design(
            "Render settings and lifecycle",
            not_expressible=["Render settings and lifecycle; not a comparison input."],
        ),
    )

    example(
        "CR-I",
        inbound=(
            [],
            [resolve_C01, resolve_C03a, resolve_C08, resolve_C03b, resolve_I01],
        ),
        both=None,
        design=_design(
            "Combined inbound review: C01, C03a, C08, C17a, I01 (Blocked), I08",
            inbound={
                "rows": ["r18", "r6", "r3", "r15", "r9", "r10", "r13"],
                "cards": [["r9", "r10"]],
                "perRow": {
                    "r18": "decide",
                    "r6": "decide",
                    "r3": "decide",
                    "r15": "decide",
                    "r13": "decide",
                    "r9": "blocked",
                    "r10": "blocked",
                },
                "states": {"r15": "both_compatible"},
                "rowFlags": {"r13": {"carriedOver": True}},
                "summary": "5 to decide · 1 blocked",
            },
        ),
    )
    EXAMPLES["CR-I"]["both"] = (
        [script_C17_words],
        [
            resolve_C01,
            resolve_C03a,
            resolve_C08,
            resolve_C17,
            resolve_I01,
            resolve_C03b,
        ],
    )
    EXAMPLES["CR-I"]["inbound"] = None
    example(
        "CR-O",
        outbound=([script_C09, script_C05, script_C01, script_C16], []),
        design=_design(
            "Combined outbound review: C09, C05, C01, C16 (Blocked)",
            outbound={
                "rows": ["r5", "r11", "r12", "r13", "r18", "r19"],
                "cards": [["r11", "r12", "r13"]],
                "disposition": "mixed",
                "perRow": {
                    "r5": "selected",
                    "r11": "selected",
                    "r12": "selected",
                    "r13": "selected",
                    "r18": "selected",
                    "r19": "blocked",
                },
                "summary": "3 selected · 1 blocked",
            },
            not_expressible=[
                "C16's Blocked cause (audio offline) is not in the read-back, "
                "so it is encoded online."
            ],
        ),
    )


RETIRED = {
    "I04": "Retired by the Producer.",
    "I05": "Retired by the Producer.",
    "I06": "Became C18.",
    "O04": "Retired by the Producer (O04a/O04b).",
    "O06": "Retired by the Producer.",
}


# What a future read-back would add (TL#1403 target rules).
# Kept apart from the #101/#102 formats, which these facts are not part of.
KEEPER = "res-r18-v1-oc-keeper"
FUTURE: dict[str, Json] = {
    "C01": {"framing": {KEEPER: {"before": "wide", "after": "tight"}}},
    "CR-I": {"framing": {KEEPER: {"before": "wide", "after": "tight"}}},
    "C14": {"presenter": {"media-oc-report": True}},
    "CR-O": {"offline": ["src-harbor-lights-theme"]},
    "O02": {"skipped": ["r13"]},
    "O09": {"offline": ["src-harbor-lights-theme"]},
}


def main() -> None:
    define()
    index = {"live": list(EXAMPLES), "retired": RETIRED}
    for eid, spec in EXAMPLES.items():
        folder = HERE / eid
        folder.mkdir(exist_ok=True)
        for old in folder.glob("*.json"):
            old.unlink()
        hook = spec["base_hook"]
        if spec["both"]:
            script, resolve = spec["both"]
            fixture, delivery = three_way(script, resolve, base_hook=hook)
            write(folder / "inbound.json", fixture)
            write(folder / "outbound.json", fixture)
            write(folder / "outbound.delivery.json", delivery)
        if spec["inbound"]:
            script, resolve = spec["inbound"]
            fixture, _ = three_way(script, resolve, base_hook=hook)
            if eid == "C02":
                fixture["baselineWordTiming"] = {"r8": r8_words(fixture)}
            write(folder / "inbound.json", fixture)
        if spec["outbound"]:
            script, resolve = spec["outbound"]
            fixture, delivery = three_way(script, resolve, base_hook=hook)
            write(folder / "outbound.json", fixture)
            write(folder / "outbound.delivery.json", delivery)
        if eid in {"I08", "CR-I"}:
            # In both stories the earlier review was the single C03b graphic edit.
            write(
                folder / "previous-review.json",
                {"example": "C03b", "answers": {"r13": "Defer"}},
            )
        if eid == "O03":
            latest = copy.deepcopy(fixture["currentDocument"])
            row = next(b for b in latest["activeDraft"]["blocks"] if b["id"] == "r15")
            row["text"] = row["text"].replace("in words", "in plain words")
            write(folder / "latest-script.json", latest)
        write(folder / "design.json", spec["design"])
        if eid in FUTURE:
            write(folder / "future.json", FUTURE[eid])
    write(HERE / "index.json", index)


def r8_words(fixture: Json) -> Json:
    """r8's words as recorded: the last three start where C02 cuts, frame 267."""
    blocks = fixture["baselineDocument"]["activeDraft"]["blocks"]
    words = next(b["text"] for b in blocks if b["id"] == "r8").split()
    kept = len(words) - 3
    starts = [i * 267 // kept for i in range(kept)] + [267, 278, 289]
    return {
        "blockId": "r8",
        "tokens": [
            {
                "tokenId": f"r8-word-{i}",
                "quotedText": word,
                "startTime": {"numerator": start, "denominator": 24},
            }
            for i, (word, start) in enumerate(zip(words, starts, strict=True), 1)
        ],
    }


def write(path: Path, value: Any) -> None:
    path.write_text(json.dumps(value, sort_keys=True, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    main()
