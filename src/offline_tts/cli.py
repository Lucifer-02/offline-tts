"""The ``offline-tts`` command: hands over to the bundled Node.js script."""

import os
import sys

from ._node import TTSError, node_command


def main() -> None:
    try:
        command = node_command()
        os.execvp(command[0], [*command, *sys.argv[1:]])
    except (TTSError, OSError) as e:
        sys.exit(f"offline-tts: {e}")
