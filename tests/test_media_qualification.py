"""What invalidates the media qualification, and what must not (#1909)."""

from __future__ import annotations

import importlib.util
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
import vera_timeline_agent.media_preparation as media
from vera_timeline_agent import prep_media_inputs
from vera_timeline_agent.narration.models import identity_hash

REPOSITORY = Path(__file__).resolve().parents[1]
PACKAGE = Path("python/vera_timeline_agent")
EVIDENCE = Path("docs/verification/issue-174")
CHECK = Path("scripts/check_media_qualification.py")


class FakeBuild(media.MediaTools):
    """Canned tool output around real files, so each input can change alone."""

    def __init__(self, root: Path) -> None:
        self.binary = root / "ffmpeg"
        self.library = root / "libx264.so"
        self.version = "ffmpeg 1 libx264 pcm_s24le fps settb atrim aresample"
        self.binary.write_bytes(b"ffmpeg")
        self.binary.chmod(0o755)
        self.library.write_bytes(b"x264")
        super().__init__(str(self.binary), str(self.binary))

    def run(self, command: list[str], *, timeout: float = 600) -> bytes:
        if command[0] in {"ldd", "otool"}:
            return f"linked:\n\t{self.library} (linked)\n".encode()
        return self.version.encode()


def test_fingerprint_follows_source_and_ffmpeg_build(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    tools = FakeBuild(tmp_path)
    seen = [identity_hash(tools.fingerprint())]
    assert identity_hash(tools.fingerprint()) == seen[0]

    tools.binary.write_bytes(b"rebuilt ffmpeg")
    seen.append(identity_hash(tools.fingerprint()))
    tools.library.write_bytes(b"rebuilt x264")
    seen.append(identity_hash(tools.fingerprint()))
    tools.version += " --enable-something"
    seen.append(identity_hash(tools.fingerprint()))
    edited = tmp_path / "media_preparation.py"
    edited.write_bytes(Path(media.__file__).read_bytes() + b"\n")
    monkeypatch.setattr(media, "__file__", str(edited))
    seen.append(identity_hash(tools.fingerprint()))
    assert len(set(seen)) == 5


@pytest.fixture
def qualified_tree(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A throwaway checkout whose current source has a recorded qualification."""
    tree = tmp_path / "checkout"
    shutil.copytree(
        REPOSITORY / PACKAGE,
        tree / PACKAGE,
        ignore=shutil.ignore_patterns("__pycache__", "assets"),
    )
    for relative in (
        CHECK,
        EVIDENCE / "qualification.json",
        EVIDENCE / "qualified-tools.json",
    ):
        (tree / relative).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(REPOSITORY / relative, tree / relative)

    spec = importlib.util.spec_from_file_location(
        "qualify", REPOSITORY / EVIDENCE / "qualify.py"
    )
    assert spec is not None and spec.loader is not None
    qualify = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(qualify)
    monkeypatch.setattr(
        qualify, "QUALIFICATION", tree / EVIDENCE / "qualification.json"
    )
    monkeypatch.setattr(qualify, "REGISTRY", tree / EVIDENCE / "qualified-tools.json")

    source_hash = media.file_hash(tree / PACKAGE / "media_preparation.py")
    tools = {"adapterSourceHash": source_hash, "versionsAndCapabilities": ["a Mac"]}
    tool_hash = identity_hash(tools)
    measured = tmp_path / "measured.json"
    measured.write_text(
        json.dumps(
            {
                "tools": tools,
                "cases": [{"toolHash": tool_hash}],
                "implementationSourceHash": source_hash,
            }
        )
    )
    qualify.record(measured, tool_hash)
    return tree


def run_check(tree: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(tree / CHECK)],
        env={**os.environ, "PYTHONPATH": str(tree / "python")},
        capture_output=True,
        text=True,
    )


def edit(path: Path, old: str, new: str) -> None:
    text = path.read_text()
    assert old in text
    path.write_text(text.replace(old, new, 1))


@pytest.mark.parametrize(
    ("name", "old", "new"),
    [
        ("logged_clip_audio.py", "duration <= 0", "duration < 1"),
        ("media_preparation_support.py", "unqualified build", "unknown build"),
        ("prep_media_research.py", '"pcm_s16le"', '"pcm_s24le"'),
    ],
)
def test_unrelated_edits_stay_qualified(
    qualified_tree: Path, name: str, old: str, new: str
) -> None:
    edit(qualified_tree / PACKAGE / name, old, new)
    result = run_check(qualified_tree)
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize(
    ("old", "new"),
    [
        ('"crf": 18', '"crf": 20'),
        ('"18"', '"20"'),
        ("round=up:eof_action=pass", "round=near:eof_action=pass"),
        ("aresample=48000:async=0", "aresample=48000:async=1"),
    ],
)
def test_output_edits_need_a_new_qualification(
    qualified_tree: Path, old: str, new: str
) -> None:
    edit(qualified_tree / PACKAGE / "media_preparation.py", old, new)
    result = run_check(qualified_tree)
    assert result.returncode == 1
    assert "changed since the last qualification" in result.stderr


@pytest.mark.parametrize("name", ["qualification.json", "qualified-tools.json"])
def test_one_edited_record_is_not_enough(qualified_tree: Path, name: str) -> None:
    path = qualified_tree / EVIDENCE / name
    record: dict[str, Any] = json.loads(path.read_bytes())
    if name == "qualification.json":
        record["note"] = "edited by hand"
    else:
        record["qualifiedTools"].pop()
    path.write_text(json.dumps(record))
    result = run_check(qualified_tree)
    assert result.returncode == 1
    assert "unqualified_tools" in result.stderr


def test_clip_from_a_retired_qualification_is_prepared_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    descriptor = {"mediaReferenceId": "m", "sourceSnapshot": {}, "sourceFrameMap": {}}
    reused: list[str] = []

    def publish(tool_hash: str) -> None:
        inputs = {
            **descriptor,
            "videoStreamIndex": 0,
            "audioStreamIndex": 1,
            "requestedRange": {},
            "targetRate": {},
            "profile": {
                "policyHash": media.POLICY_HASH,
                "profileHash": media.PROFILE_HASH,
                "toolHash": tool_hash,
                "profileVersion": media.PROFILE["version"],
            },
        }
        key = identity_hash(inputs).removeprefix("sha256:")
        receipt = tmp_path / "published" / key / "receipt.json"
        receipt.parent.mkdir(parents=True)
        receipt.write_text(json.dumps({"inputs": inputs}))

    def reuse() -> object:
        return prep_media_inputs._reuse_cut(
            tmp_path / "cut.mp4", descriptor, {}, {}, tmp_path, media.MediaTools()
        )

    def fake_reuse(*args: Any) -> str:
        reused.append(args[2]["profile"]["toolHash"])
        return "reused"

    monkeypatch.setattr(prep_media_inputs, "_reuse", fake_reuse)
    for digit in "0123":
        publish("sha256:" + digit * 64)
    assert reuse() is None

    # The real gate still accepts whichever build the checked-in proof measured.
    proof = media.file_hash(REPOSITORY / EVIDENCE / "qualification.json")
    registry = json.loads((REPOSITORY / EVIDENCE / "qualified-tools.json").read_bytes())
    current = next(
        entry["toolHash"]
        for entry in registry["qualifiedTools"]
        if entry["qualificationRecordHash"] == proof
    )
    publish(current)
    assert reuse() == "reused"
    assert reused == [current]
