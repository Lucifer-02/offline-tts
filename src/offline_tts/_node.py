"""Locates Node.js and the bundled engine script."""

import importlib.util
import os
import shutil
from pathlib import Path


class TTSError(RuntimeError):
    """Speech could not be produced: bad request, failed download, engine or Node.js problem."""


SCRIPT = Path(__file__).with_name("engine.js")


def node_command() -> list[str]:
    """Command that runs engine.js, without arguments."""
    node = os.environ.get("OFFLINE_TTS_NODE") or shutil.which("node") or _wheel_node()
    if not node:
        raise TTSError(
            "Node.js 18.3 or newer is required: install it from your distribution, "
            "or install this package with the 'node' extra"
        )
    return [node, str(SCRIPT)]


def _wheel_node() -> str | None:
    spec = importlib.util.find_spec("nodejs_wheel")
    if spec is None or spec.origin is None:
        return None
    node = Path(spec.origin).parent / "bin" / "node"
    return str(node) if node.exists() else None
