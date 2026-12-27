"""The ``offline-tts`` command: hands over to the bundled Node.js script."""

import os
import sys

from ._node import node_command


def main() -> None:
    try:
        command = node_command()
        os.execvp(command[0], [*command, *sys.argv[1:]])
    except OSError as e:
        sys.exit(f"offline-tts: {e}")
