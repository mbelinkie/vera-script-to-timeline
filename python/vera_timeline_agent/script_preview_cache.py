"""Private, single-writer script preview cache; no browser authority here.

Only completed recipe directories are published. The configured cache root is
dedicated to previews and must not overlap any configured original-media root.
Callers still verify current authorization and saved ownership on every use.
"""

from __future__ import annotations

import fcntl
import hashlib
import json
import os
import re
import stat
import subprocess
import time
import uuid
from collections.abc import Callable, Iterator
from contextlib import ExitStack, contextmanager, suppress
from dataclasses import dataclass
from pathlib import Path

from .local_media_import import _identity, _open_root, _source_fd
from .media_preparation import MediaPreparationError, MediaTools
from .script_preview_media import PreviewSource, prepare_preview

DEFAULT_CACHE_BYTES = 2 * 1024**3
_MARKER = ".vera-script-preview-cache-v1"
_LOCK = ".metadata.lock"
_WRITER = ".writer.lock"
_MANIFEST = "manifest.json"
_FILES = {"video.mp4", "sound.wav", "photo.webp"}
_KEY = re.compile(r"[0-9a-f]{64}")
_STAGE = re.compile(r"\.stage-[0-9a-f]{32}")


class PreviewCacheError(ValueError):
    """The preview is unavailable; verified original may still be usable."""


class _StagingTools(MediaTools):
    """Monitor output growth without changing the qualified shared media tools."""

    def __init__(self, base: MediaTools, account: Callable[[], None]) -> None:
        super().__init__(base.ffmpeg, base.ffprobe, base.cancel)
        self.base = base
        self.account = account
        self.commands = base.commands

    def check_cancel(self) -> None:
        self.base.check_cancel()
        self.account()

    def run(self, command: list[str], *, timeout: float = 600) -> bytes:
        self.check_cancel()
        if command[0] != self.ffmpeg:
            result = self.base.run(command, timeout=timeout)
            self.check_cancel()
            return result
        # Encoding can grow a file for minutes without returning to Python.
        # Account for staged bytes during each bounded communication interval.
        self.commands.append(command)
        start = time.monotonic()
        try:
            with subprocess.Popen(
                command, stdout=subprocess.PIPE, stderr=subprocess.PIPE
            ) as process:
                try:
                    while True:
                        try:
                            stdout, stderr = process.communicate(timeout=0.1)
                            break
                        except subprocess.TimeoutExpired:
                            self.check_cancel()
                            if time.monotonic() - start >= timeout:
                                raise MediaPreparationError(
                                    "tool_timeout", command[0]
                                ) from None
                    self.check_cancel()
                    if process.returncode != 0 or ("-v" in command and stderr.strip()):
                        raise MediaPreparationError(
                            "decode_or_tool_failure",
                            stderr.decode(errors="replace")[-4000:],
                        )
                    return stdout
                finally:
                    if process.poll() is None:
                        process.terminate()
                        try:
                            process.communicate(timeout=2)
                        except subprocess.TimeoutExpired:
                            process.kill()
                            process.communicate()
        except OSError as error:
            raise MediaPreparationError("tool_unavailable", command[0]) from error


@dataclass(frozen=True)
class PreviewArtifact:
    path: Path
    content_hash: str
    size_bytes: int

    def metadata(self) -> dict[str, str | int]:
        return {
            "path": str(self.path),
            "contentHash": self.content_hash,
            "sizeBytes": self.size_bytes,
        }


@dataclass(frozen=True)
class CachedPreview:
    key: str
    artifacts: tuple[PreviewArtifact, ...]

    def metadata(self) -> dict[str, object]:
        """Server-only worker metadata; never send private paths to the client."""
        return {
            "key": self.key,
            "artifacts": {a.path.name: a.metadata() for a in self.artifacts},
        }


def _ordinary(path: Path, *, directory: bool = False) -> os.stat_result:
    info = path.lstat()
    valid = (
        stat.S_ISDIR(info.st_mode)
        if directory
        else (stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
    )
    if not valid or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise PreviewCacheError("Unsafe private preview cache")
    return info


def _read_artifact(path: Path, tools: MediaTools) -> PreviewArtifact:
    with ExitStack() as stack:
        root, _ = _open_root(path.parent, stack)
        fd = _source_fd(root, (path.name,), stack)
        before = _identity(fd)
        digest = hashlib.sha256()
        pos = 0
        while pos < before[2]:
            tools.check_cancel()
            chunk = os.pread(fd, min(1024 * 1024, before[2] - pos), pos)
            if not chunk:
                raise PreviewCacheError("Preview bytes changed")
            digest.update(chunk)
            pos += len(chunk)
        current_root, _ = _open_root(path.parent, stack)
        current = _source_fd(current_root, (path.name,), stack)
        if _identity(fd) != before or _identity(current) != before or pos <= 0:
            raise PreviewCacheError("Preview bytes changed")
    return PreviewArtifact(path, "sha256:" + digest.hexdigest(), pos)


def verify_preview_source(source: PreviewSource, tools: MediaTools) -> None:
    verified = _read_artifact(source.path, tools)
    if (verified.content_hash, verified.size_bytes) != (
        source.content_hash,
        source.size_bytes,
    ):
        raise PreviewCacheError("Verified original changed")


def _overlaps(a: Path, b: Path) -> bool:
    return a == b or a in b.parents or b in a.parents


def _sync_dir(path: Path) -> None:
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


class ScriptPreviewCache:
    def __init__(
        self,
        root: Path,
        *,
        protected_roots: tuple[Path, ...],
        max_bytes: int = DEFAULT_CACHE_BYTES,
    ) -> None:
        if type(max_bytes) is not int or max_bytes <= 0:
            raise ValueError("Invalid preview cache budget")
        if (
            not root.is_absolute()
            or ".." in root.parts
            or not protected_roots
            or any(
                not p.is_absolute()
                or ".." in p.parts
                or _overlaps(root.resolve(), p.resolve())
                for p in protected_roots
            )
        ):
            raise PreviewCacheError("Preview cache must be separate from originals")
        self.root, self.max_bytes = root, max_bytes
        self.protected_roots = protected_roots
        with ExitStack() as stack:
            _open_root(root.parent, stack)
            with suppress(FileExistsError):
                root.mkdir(mode=0o700)
            _open_root(root, stack)
            _ordinary(root, directory=True)
        # Do not adopt a pre-existing nonempty directory as a preview cache.
        marker = root / _MARKER
        if not marker.exists():
            if any(root.iterdir()):
                raise PreviewCacheError("Not a dedicated preview cache")
            try:
                fd = os.open(marker, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                os.close(fd)
            except FileExistsError:
                pass
        if _ordinary(marker).st_size != 0:
            raise PreviewCacheError("Invalid preview cache marker")

    @contextmanager
    def _locked(self, tools: MediaTools, name: str = _LOCK) -> Iterator[None]:
        _ordinary(self.root, directory=True)
        fd = os.open(self.root / name, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            _ordinary(self.root / name)
            while True:
                tools.check_cancel()
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    time.sleep(0.05)
            tools.check_cancel()
            yield
        finally:
            os.close(fd)

    def _check_source(self, source: PreviewSource, tools: MediaTools) -> None:
        if _overlaps(self.root.resolve(), source.path.resolve()) or not any(
            p.resolve() in source.path.resolve().parents for p in self.protected_roots
        ):
            raise PreviewCacheError("Original outside configured media roots")
        verify_preview_source(source, tools)

    def _entry_size(self, path: Path) -> int:
        _ordinary(path, directory=True)
        size = 0
        for child in path.iterdir():
            if child.name not in _FILES | {_MANIFEST}:
                raise PreviewCacheError("Unknown preview cache contents")
            size += _ordinary(child).st_size
        return size

    def _stage_size(self, stage: Path) -> int:
        if not stage.exists():
            return 0
        _ordinary(stage, directory=True)
        size = 0
        for child in stage.iterdir():
            info = child.lstat()
            # Encoders may initially create files with the process umask.
            # The containing directory is private; reject foreign objects.
            if (
                child.name not in _FILES | {_MANIFEST}
                or not stat.S_ISREG(info.st_mode)
                or info.st_nlink != 1
                or info.st_uid != os.getuid()
            ):
                raise PreviewCacheError("Unsafe preview staging contents")
            size += info.st_size
        return size

    def _remove(self, path: Path) -> None:
        # Only our exact generated names; refuse symlinks, hardlinks and
        # unexpected children rather than walking arbitrary media trees.
        self._entry_size(path)
        for child in path.iterdir():
            child.unlink()
        path.rmdir()

    def _evict(self, path: Path) -> bool:
        """Never unlink a recipe while a reader holds its shared lease."""
        manifest = path / _MANIFEST
        try:
            fd = os.open(manifest, os.O_RDONLY | os.O_NOFOLLOW)
        except FileNotFoundError:
            self._remove(path)
            return True
        try:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return False
            self._remove(path)
            return True
        finally:
            os.close(fd)

    def _remove_stage(self, stage: Path) -> None:
        _ordinary(stage, directory=True)
        for path in stage.iterdir():
            if path.name in _FILES:
                info = path.lstat()
                if (
                    stat.S_ISREG(info.st_mode)
                    and info.st_nlink == 1
                    and info.st_uid == os.getuid()
                ):
                    path.chmod(0o600)
        self._remove(stage)

    def _entries(self, *, clean_stages: bool = False) -> list[tuple[Path, int]]:
        entries = []
        for path in self.root.iterdir():
            if path.name in {_MARKER, _LOCK, _WRITER}:
                _ordinary(path)
            elif _STAGE.fullmatch(path.name):
                # A crashed writer left a private unpublished directory.
                if clean_stages:
                    self._remove_stage(path)
            elif _KEY.fullmatch(path.name):
                entries.append((path, self._entry_size(path)))
            else:
                raise PreviewCacheError("Unknown preview cache contents")
        return sorted(entries, key=lambda e: (e[0].stat().st_mtime_ns, e[0].name))

    def _read(
        self,
        source: PreviewSource,
        tools: MediaTools,
    ) -> CachedPreview | None:
        path = self.root / source.key
        if not path.exists() and not path.is_symlink():
            return None
        self._entry_size(path)
        manifest = path / _MANIFEST
        try:
            if _ordinary(manifest).st_size > 4096:
                raise PreviewCacheError("Invalid preview manifest")
            saved = json.loads(manifest.read_text())
            names = (
                {"photo.webp"}
                if source.kind == "photo"
                else {"video.mp4", "sound.wav"}
                if source.clock and source.clock.audio_index is not None
                else {"video.mp4"}
            )
            if set(p.name for p in path.iterdir()) != names | {_MANIFEST}:
                raise PreviewCacheError("Incomplete preview")
            artifacts = tuple(_read_artifact(path / n, tools) for n in sorted(names))
            result = CachedPreview(source.key, artifacts)
            if saved != self._manifest(result):
                raise PreviewCacheError("Preview manifest differs from bytes")
            return result
        except (FileNotFoundError, json.JSONDecodeError, PreviewCacheError):
            if not self._evict(path):
                raise PreviewCacheError("Invalid preview is in use") from None
            return None

    @staticmethod
    def _manifest(result: CachedPreview) -> dict[str, object]:
        return {
            "key": result.key,
            "artifacts": {
                a.path.name: {"contentHash": a.content_hash, "sizeBytes": a.size_bytes}
                for a in result.artifacts
            },
        }

    def _trim(self, entries: list[tuple[Path, int]], incoming: int) -> None:
        if incoming > self.max_bytes:
            raise PreviewCacheError("Preview exceeds cache budget")
        usage = sum(size for _, size in entries)
        for path, size in entries:
            if usage + incoming <= self.max_bytes:
                break
            if self._evict(path):
                usage -= size
        if usage + incoming > self.max_bytes:
            raise PreviewCacheError("Preview cache budget is held by active readers")
        _sync_dir(self.root)

    def lookup(self, source: PreviewSource, tools: MediaTools) -> CachedPreview | None:
        self._check_source(source, tools)
        with self._locked(tools):
            self._trim(self._entries(), 0)
            result = self._read(source, tools)
            if result is not None:
                self._check_source(source, tools)
                os.utime(self.root / source.key, None)
            return result

    @contextmanager
    def pin(
        self, source: PreviewSource, tools: MediaTools
    ) -> Iterator[CachedPreview | None]:
        """Lease a checked recipe for a delivery; release after its stream closes.

        A caller must check current occurrence authorization before this call.
        Metadata returned by lookup/prepare alone is not an eviction lease.
        """
        self._check_source(source, tools)
        with ExitStack() as stack:
            with self._locked(tools):
                self._trim(self._entries(), 0)
                result = self._read(source, tools)
                if result is not None:
                    path = self.root / source.key
                    fd = os.open(path / _MANIFEST, os.O_RDONLY | os.O_NOFOLLOW)
                    stack.callback(os.close, fd)
                    fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
                    self._check_source(source, tools)
                    os.utime(path, None)
            yield result

    def prepare(self, source: PreviewSource, tools: MediaTools) -> CachedPreview:
        self._check_source(source, tools)
        # One encoder across workers, but no metadata lock during a long
        # encode: readers can pin existing entries and stream concurrently.
        with self._locked(tools, _WRITER):
            with self._locked(tools):
                self._trim(self._entries(clean_stages=True), 0)
                hit = self._read(source, tools)
                if hit is not None:
                    self._check_source(source, tools)
                    os.utime(self.root / source.key, None)
                    return hit
            stage = self.root / (".stage-" + uuid.uuid4().hex)
            reserved = 0

            def account_stage() -> None:
                nonlocal reserved
                size = self._stage_size(stage)
                if size <= reserved:
                    return
                # The writer lock excludes other staging/publishing jobs. Readers
                # can still use existing entries; only unleased recipes are evicted.
                with self._locked(tools):
                    self._trim(self._entries(), size)
                reserved = size

            try:
                paths = prepare_preview(
                    source, stage, _StagingTools(tools, account_stage)
                )
                account_stage()
                for path in paths:
                    path.chmod(0o600)
                result = CachedPreview(
                    source.key, tuple(_read_artifact(p, tools) for p in paths)
                )
                manifest = stage / _MANIFEST
                fd = os.open(manifest, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(fd, "w") as file:
                    json.dump(self._manifest(result), file, sort_keys=True)
                    file.flush()
                    os.fsync(file.fileno())
                for path in paths:
                    with path.open("rb") as artifact_file:
                        os.fsync(artifact_file.fileno())
                _sync_dir(stage)
                account_stage()
                size = self._entry_size(stage)
                with self._locked(tools):
                    self._check_source(source, tools)
                    self._trim(self._entries(), size)
                    tools.check_cancel()
                    target = self.root / source.key
                    os.rename(stage, target)
                    try:
                        _sync_dir(self.root)
                    except OSError:
                        self._remove(target)
                        raise
                return CachedPreview(
                    source.key,
                    tuple(
                        PreviewArtifact(
                            target / a.path.name, a.content_hash, a.size_bytes
                        )
                        for a in result.artifacts
                    ),
                )
            finally:
                if stage.exists():
                    self._remove_stage(stage)
