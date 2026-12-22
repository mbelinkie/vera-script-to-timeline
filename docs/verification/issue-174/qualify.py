"""Measure this Mac's media preparation and record the qualification.

Every source is generated here; no original media is read. Artifacts go to a new
directory under out/. Only after every case and the independent verifier pass are
qualification.json and qualified-tools.json beside this script replaced.
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import time
from fractions import Fraction
from pathlib import Path
from typing import Any, Literal, cast

HERE = Path(__file__).resolve().parent
REPOSITORY = HERE.parents[2]
QUALIFICATION = HERE / "qualification.json"
REGISTRY = HERE / "qualified-tools.json"
sys.path.insert(0, str(REPOSITORY))
sys.path.insert(0, str(REPOSITORY / "tests"))

from issue174_media_fixture import (  # noqa: E402
    decode_frame_ordinals,
    generate_synthetic_media,
)
from test_issue174_real_media import (  # noqa: E402
    _decoded_audio_samples,
    _decoded_flash_indices,
    assert_compiler_binding,
    issue174_descriptor,
    measure_issue174_sync,
)
from vera_timeline_agent.media_preparation import (  # noqa: E402
    POLICY_HASH,
    PROFILE_HASH,
    TARGET,
    MediaTools,
    PreparationAuthorization,
    _prepare_media,
    file_hash,
    inspect_media,
    preparation_geometry,
    wire,
)
from vera_timeline_agent.narration.models import identity_hash  # noqa: E402


def make_case(
    root: Path,
    name: str,
    *,
    rate: Fraction,
    count: int = 100,
    in_frame: int = 3,
    duration: Fraction = Fraction(1001, 400),
    markers: tuple[int, ...] = (),
    audio_rate: int | None = None,
    audio_codec: Literal["aac", "pcm_s24le"] = "pcm_s24le",
    audio_channels: int = 1,
    target: Fraction = TARGET,
    pre_handle: Fraction = Fraction(0),
    post_handle: Fraction = Fraction(0),
    extension: str | None = None,
    interior_marker_indices: tuple[int, ...] | None = None,
) -> dict[str, Any]:
    print(f"{time.strftime('%H:%M:%S')} {name}", flush=True)
    case = root / name
    case.mkdir()
    with tempfile.TemporaryDirectory(prefix="issue174-synthetic-") as scratch:
        generated = generate_synthetic_media(
            Path(scratch),
            extension=(
                extension
                or (".mov" if audio_rate and audio_codec == "pcm_s24le" else ".mp4")
            ),
            rate=rate,
            frame_count=count,
            start_pts=Fraction(2),
            flash_frames=markers,
            audio_sample_rate=audio_rate or 48000,
            audio_channels=audio_channels,
            mux_audio=audio_codec if audio_rate else None,
        )
        generated_path = generated.muxed_path or generated.path
        source = case / ("source" + generated_path.suffix)
        tools = MediaTools()
        shutil.copyfile(generated_path, source)
        generation = {
            "commands": [list(command) for command in generated.commands]
            + tools.commands,
            "generatorHashes": generated.hashes,
            "flashFrames": list(markers),
            "clickSamples": list(generated.click_samples),
        }
    inspection = inspect_media(
        source,
        video_stream_index=0,
        audio_stream_index=1 if audio_rate else None,
        tools=tools,
    )
    descriptor = cast(
        Any,
        issue174_descriptor(
            inspection,
            rate=rate,
            audio=audio_rate is not None,
            in_frame=3000 + in_frame,
        ),
    )
    request = cast(
        Any,
        {
            "sourceInFrame": 3000 + in_frame,
            "duration": wire(duration),
            "preHandle": wire(pre_handle),
            "postHandle": wire(post_handle),
        },
    )
    tool_hash = identity_hash(tools.fingerprint())
    authorization = PreparationAuthorization(
        reference="issue-174-synthetic-qualification",
        read_roots=(case,),
        write_root=case / "prepared",
        tool_hash=tool_hash,
        minimum_free_bytes=64 * 1024 * 1024,
    )
    prepared = _prepare_media(
        source,
        descriptor,
        request,
        cast(Any, wire(target)),
        authorization=authorization,
        video_stream_index=0,
        audio_stream_index=1 if audio_rate else None,
        tools=tools,
        qualification_run=True,
    )
    observed = decode_frame_ordinals(prepared.video_path)
    geometry = preparation_geometry(
        source_rate=rate,
        target_rate=target,
        origin_frame=3000,
        lower_frame=3000,
        upper_frame=3000 + count,
        in_frame=3000 + in_frame,
        duration=duration,
        pre_handle=pre_handle,
        post_handle=post_handle,
    )
    expected = tuple(
        geometry.selected_package_frame(index) for index in range(geometry.frame_count)
    )
    if rate == target:
        assert observed == tuple(range(count))
        selected_observed = tuple(observed[index] for index in expected)
    else:
        assert observed == expected
        selected_observed = observed
    assert selected_observed == expected
    assert all(
        Fraction(index, 1) / rate
        <= geometry.start + j / target
        < Fraction(index + 1, 1) / rate
        and geometry.start + j / target < geometry.end
        for j, index in enumerate(expected)
    )
    repeated = _prepare_media(
        source,
        descriptor,
        request,
        cast(Any, wire(target)),
        authorization=authorization,
        video_stream_index=0,
        audio_stream_index=1 if audio_rate else None,
        qualification_run=True,
    )
    assert repeated.reused and repeated.binding == prepared.binding
    with tempfile.TemporaryDirectory(prefix="issue174-independent-repeat-") as repeat:
        independent = _prepare_media(
            source,
            descriptor,
            request,
            cast(Any, wire(target)),
            authorization=PreparationAuthorization(
                reference=authorization.reference,
                read_roots=authorization.read_roots,
                write_root=Path(repeat).resolve(),
                tool_hash=tool_hash,
                minimum_free_bytes=authorization.minimum_free_bytes,
            ),
            video_stream_index=0,
            audio_stream_index=1 if audio_rate else None,
            qualification_run=True,
        )
        assert file_hash(independent.video_path) == file_hash(prepared.video_path)
        repeat_video_hash = file_hash(independent.video_path)
        repeat_audio_hash = (
            file_hash(independent.audio_path) if independent.audio_path else None
        )
        assert repeat_audio_hash == (
            file_hash(prepared.audio_path) if prepared.audio_path else None
        )
    record = json.loads(prepared.receipt_path.read_bytes())
    result: dict[str, Any] = {
        "case": name,
        "source": str(source.relative_to(root)),
        "sourceHash": file_hash(source),
        "generation": generation,
        "toolHash": tool_hash,
        "descriptor": descriptor,
        "requestedRange": request,
        "receipt": str(prepared.receipt_path.relative_to(root)),
        "receiptHash": file_hash(prepared.receipt_path),
        "video": str(prepared.video_path.relative_to(root)),
        "videoHash": file_hash(prepared.video_path),
        "expectedSelectedOrdinals": list(expected),
        "decodedOrdinals": list(observed),
        "decodedSelectedOrdinals": list(selected_observed),
        "qualificationTags": [
            *(["handles"] if pre_handle or post_handle else []),
            *(["reuseAudio"] if rate == target and audio_rate else []),
        ],
        "exactReusePassed": True,
        "independentRepeatVideoHash": repeat_video_hash,
        "independentRepeatAudioHash": repeat_audio_hash,
        "geometry": record["geometry"],
        "audio": record["audio"],
    }
    if prepared.audio_path:
        assert audio_rate and inspection.audio_origin is not None
        if markers:
            measurements = measure_issue174_sync(
                source_samples=_decoded_audio_samples(
                    source, stream_index=1, sample_rate=audio_rate
                ),
                source_sample_rate=audio_rate,
                source_audio_origin=inspection.audio_origin,
                output_start=inspection.pts_origin + geometry.start,
                output_audio_path=prepared.audio_path,
                click_samples=generated.click_samples,
                generated_start_pts=generated.start_pts,
                output_boundary_offset=Fraction(
                    record["audio"]["boundaryOffset"]["numerator"],
                    record["audio"]["boundaryOffset"]["denominator"],
                ),
                interior_marker_indices=interior_marker_indices,
                source_path=source,
            )
            assert measurements["sourceTruthMaxResidualMilliseconds"] <= 1
            assert measurements["sourceTruthDriftMilliseconds"] <= 1
            assert measurements["outputTruthMaxResidualMilliseconds"] <= 1
            assert measurements["outputTruthDriftMilliseconds"] <= 1
            result["syncMeasurements"] = measurements
            flashes = _decoded_flash_indices(prepared.video_path)
            assert flashes == (
                markers
                if rate == target
                else tuple(expected.index(marker) for marker in markers)
            )
            result["decodedFlashIndices"] = flashes
        result["audioPath"] = str(prepared.audio_path.relative_to(root))
        result["audioHash"] = file_hash(prepared.audio_path)
        if (duration * rate).denominator == 1:
            result["compilerBindingProbe"] = assert_compiler_binding(
                descriptor, cast(dict[str, Any], prepared.binding)
            )
        preview = case / "operator-pair.mkv"
        # Stream-copy a synthetic viewing container; the canonical pair stays unchanged.
        preview_command = [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-n",
            "-i",
            str(prepared.video_path),
            *(
                [
                    "-itsoffset",
                    str(
                        float(
                            geometry.start
                            + Fraction(
                                record["audio"]["boundaryOffset"]["numerator"],
                                record["audio"]["boundaryOffset"]["denominator"],
                            )
                        )
                    ),
                ]
                if rate == target
                else []
            ),
            "-i",
            str(prepared.audio_path),
            "-map",
            "0:v",
            "-map",
            "1:a",
            "-c",
            "copy",
            str(preview),
        ]
        tools.run(preview_command)
        result["operatorPair"] = str(preview.relative_to(root))
        result["operatorPairHash"] = file_hash(preview)
        result["operatorPairCommand"] = preview_command
    if prepared.audio_path:
        audio_record = cast(dict[str, Any], record["audio"])
        if "compilerBindingProbe" in result:
            assert result["compilerBindingProbe"]["sourceAudioSampleRange"] == {
                "startFrame": audio_record["sourceFirstSample"],
                "endFrame": audio_record["sourceExclusiveSample"],
            }
    with (case / "case.json").open("x") as stream:
        json.dump(result, stream, indent=2)
        stream.write("\n")
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--output",
        type=Path,
        default=REPOSITORY / time.strftime("out/issue174/qualify-%Y%m%d-%H%M%S"),
        help="new directory; must not exist (default: out/issue174/qualify-<time>)",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="measure and verify, but leave the two checked-in records alone",
    )
    arguments = parser.parse_args()
    if platform.system() != "Darwin" and not arguments.dry_run:
        parser.error("record only on the Producer's Mac; use --dry-run elsewhere")
    for command in ("ffmpeg", "ffprobe", "node"):
        located = shutil.which(command)
        if located is None:
            parser.error(f"{command} is not on PATH")
        print(f"{command}: {located}")
    fingerprint = MediaTools().fingerprint()
    output = arguments.output.resolve()
    output.mkdir(parents=True, exist_ok=False)
    cases = [
        make_case(output, name, rate=rate)
        for name, rate in (
            ("23976-reuse", TARGET),
            ("24-convert", Fraction(24)),
            ("25-convert", Fraction(25)),
            ("2997-convert", Fraction(30000, 1001)),
            ("30-convert", Fraction(30)),
        )
    ]
    cases.extend(
        make_case(
            output,
            f"{name}-handles",
            rate=rate,
            count=330,
            in_frame=10,
            duration=Fraction(1001, 240),
            pre_handle=1 / TARGET,
            post_handle=1 / TARGET,
        )
        for name, rate in (
            ("24-convert", Fraction(24)),
            ("25-convert", Fraction(25)),
            ("2997-convert", Fraction(30000, 1001)),
            ("30-convert", Fraction(30)),
        )
    )
    cases.append(
        make_case(
            output,
            "50-reuse",
            rate=Fraction(50),
            target=Fraction(50),
            duration=Fraction(1),
        )
    )
    for codec in ("aac", "pcm_s24le"):
        for sample_rate, channels in ((44100, 1), (44100, 2), (48000, 1), (48000, 2)):
            cases.append(
                make_case(
                    output,
                    f"{codec}-{sample_rate}-{channels}-convert",
                    rate=Fraction(25),
                    count=330,
                    in_frame=10,
                    duration=Fraction(10),
                    markers=(12, 135, 258),
                    audio_rate=sample_rate,
                    audio_codec=cast(Literal["aac", "pcm_s24le"], codec),
                    audio_channels=channels,
                )
            )
    for extension in (".mov", ".mkv"):
        cases.append(
            make_case(
                output,
                f"aac-48000-1-{extension[1:]}",
                rate=Fraction(25),
                count=330,
                in_frame=10,
                duration=Fraction(1001, 240),
                markers=(12, 60, 109),
                audio_rate=48000,
                audio_codec="aac",
                audio_channels=1,
                extension=extension,
            )
        )
    for codec, extension in (("aac", ".mp4"), ("pcm_s24le", ".mov")):
        cases.append(
            make_case(
                output,
                f"target-reuse-{codec}",
                rate=TARGET,
                target=TARGET,
                count=330,
                in_frame=10,
                duration=Fraction(1001, 240),
                markers=(12, 60, 109),
                audio_rate=48000,
                audio_codec=cast(Literal["aac", "pcm_s24le"], codec),
                audio_channels=1,
                extension=extension,
            )
        )
    cases.append(
        make_case(
            output,
            "target-reuse-handles",
            rate=TARGET,
            target=TARGET,
            count=330,
            in_frame=10,
            duration=Fraction(1001, 240),
            pre_handle=1 / TARGET,
            post_handle=1 / TARGET,
        )
    )
    cases.append(
        make_case(
            output,
            "sync-grid",
            rate=Fraction(25),
            count=2003,
            in_frame=0,
            duration=Fraction(2003, 25),
            markers=(0, 1001, 2002),
            audio_rate=48000,
        )
    )
    tool_hash = identity_hash(fingerprint)
    if {case["toolHash"] for case in cases} != {tool_hash}:
        raise SystemExit("The tools or source changed during the run; nothing recorded")
    with (output / "qualification.json").open("x") as stream:
        json.dump(
            {
                "recordVersion": "issue-174-installed-tool-qualification/v1",
                "tools": fingerprint,
                "cases": cases,
                "caseRecordHashes": {
                    case["case"]: file_hash(output / case["case"] / "case.json")
                    for case in cases
                },
                "implementationSourceHash": file_hash(
                    REPOSITORY / "python/vera_timeline_agent/media_preparation.py"
                ),
                "fixtureSourceHash": file_hash(
                    REPOSITORY / "tests/issue174_media_fixture.py"
                ),
                "qualifierSourceHash": file_hash(Path(__file__)),
                "matrixSourceHash": file_hash(
                    REPOSITORY / "tests/test_issue174_real_media.py"
                ),
                "compilerProbeHash": file_hash(
                    Path(__file__).with_name("compiler-binding-probe.mjs")
                ),
                "humanVisualAudibleAcceptance": "pending",
            },
            stream,
            indent=2,
        )
        stream.write("\n")
    subprocess.run(
        [sys.executable, str(HERE / "verify_retained.py"), str(output)], check=True
    )
    print(
        f"Measured {len(cases)} synthetic cases in {output}; "
        "visual/audible operator review pending."
    )
    if arguments.dry_run:
        print("Dry run: no qualification recorded.")
        return
    record(output / "qualification.json", tool_hash)
    subprocess.run(
        [sys.executable, str(REPOSITORY / "scripts/check_media_qualification.py")],
        check=True,
    )
    print("Commit both records together:")
    for path in (QUALIFICATION, REGISTRY):
        print(f"  {path.relative_to(REPOSITORY)}")


def record(measured: Path, tool_hash: str) -> None:
    """Replace the checked-in proof and list its tool hash in the registry."""
    registry = json.loads(REGISTRY.read_bytes())
    entry = {
        "toolHash": tool_hash,
        "profileHash": PROFILE_HASH,
        "policyHash": POLICY_HASH,
        "qualificationRecordHash": file_hash(measured),
    }
    keys = ("toolHash", "profileHash", "policyHash")
    registry["qualifiedTools"] = [
        kept
        for kept in registry["qualifiedTools"]
        if any(kept[key] != entry[key] for key in keys)
    ] + [entry]
    replace(QUALIFICATION, measured.read_bytes())
    replace(REGISTRY, (json.dumps(registry, indent=2) + "\n").encode())


def replace(path: Path, content: bytes) -> None:
    temporary = path.with_name(path.name + ".new")
    temporary.write_bytes(content)
    os.replace(temporary, path)


if __name__ == "__main__":
    main()
