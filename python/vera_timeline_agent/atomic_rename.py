"""Publish a staged filesystem entry under an unused name."""

from __future__ import annotations

import ctypes
import errno
import os
import sys


def rename_no_replace(directory: int, source: str, target: str) -> None:
    """Atomically rename between names in one directory without overwriting."""
    libc = ctypes.CDLL(None, use_errno=True)
    if sys.platform == "linux":
        function = getattr(libc, "renameat2", None)
        flag = 1  # RENAME_NOREPLACE
    elif sys.platform == "darwin":
        function = getattr(libc, "renameatx_np", None)
        flag = 4  # RENAME_EXCL
    else:
        function = None
        flag = 0
    if function is None:
        raise OSError(errno.ENOSYS, "exclusive rename unavailable")
    function.argtypes = [
        ctypes.c_int,
        ctypes.c_char_p,
        ctypes.c_int,
        ctypes.c_char_p,
        ctypes.c_uint,
    ]
    function.restype = ctypes.c_int
    if function(directory, os.fsencode(source), directory, os.fsencode(target), flag):
        code = ctypes.get_errno()
        raise OSError(code, "exclusive publication failed")
