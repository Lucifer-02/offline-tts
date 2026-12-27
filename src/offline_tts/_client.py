"""Python API on top of a long-running ``engine.js --serve`` process."""

import io
import json
import os
import struct
import subprocess
import threading
import wave
from collections.abc import Iterator
from pathlib import Path
from typing import Any, Self

from ._node import node_command

SAMPLE_RATE = 24000
"""Audio is always 16-bit mono at this rate."""


class TTSError(RuntimeError):
    """The engine rejected a request or stopped unexpectedly."""


class TTS:
    """A Google voice.

    The engine starts on the first request and stays loaded, so later requests
    are much faster. The first use downloads the engine and the voice.

    The options given here are defaults; every synthesis method also takes them
    as keyword arguments, e.g. ``tts.save("Hello", "a.wav", lang="en-us")``.

    lang:    language, e.g. "vi", "en-us", "ja"
    speaker: speaker id from ``voices()``; None picks the first one, and is
             what a call that changes ``lang`` falls back to
    rate:    speed, 0.1 to 10
    pitch:   0 to 2
    basic:   use the lighter vocoder instead of the "Natural" one

    An instance handles one request at a time; use one per thread.
    """

    def __init__(
        self,
        lang: str = "vi",
        speaker: str | None = None,
        rate: float = 1.0,
        pitch: float = 1.0,
        basic: bool = False,
    ) -> None:
        self._defaults = {"lang": lang, "speaker": speaker, "rate": rate, "pitch": pitch, "basic": basic}
        self._process: subprocess.Popen[bytes] | None = None
        self._busy = threading.Lock()

    def stream(self, text: str, **options: Any) -> Iterator[bytes]:
        """Yield raw PCM chunks (signed 16-bit little-endian mono) as they are synthesized."""
        unknown = options.keys() - self._defaults.keys()
        if unknown:
            raise TypeError(f"unknown option: {', '.join(sorted(unknown))}")
        if "lang" in options:
            options.setdefault("speaker", None)
        request = {k: v for k, v in (self._defaults | options).items() if v is not None}
        return (data for kind, data in self._request({**request, "text": text}) if kind == b"A")

    def synthesize(self, text: str, **options: Any) -> bytes:
        """Return the speech as the contents of a WAV file."""
        pcm = b"".join(self.stream(text, **options))
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as f:
            f.setnchannels(1)
            f.setsampwidth(2)
            f.setframerate(SAMPLE_RATE)
            f.writeframes(pcm)
        return buffer.getvalue()

    def save(self, text: str, path: str | os.PathLike[str], **options: Any) -> None:
        """Write the speech to a WAV file."""
        audio = self.synthesize(text, **options)  # first, so that an error leaves no broken file
        Path(path).write_bytes(audio)

    def voices(self) -> list[dict[str, Any]]:
        """Return every available voice with its speakers, as listed by Google."""
        return json.loads(b"".join(data for kind, data in self._request({"op": "voices"}) if kind == b"J"))

    def close(self) -> None:
        """Stop the engine. A later request starts it again."""
        process, self._process = self._process, None
        if process is None:
            return
        process.kill()
        process.wait()
        for pipe in (process.stdin, process.stdout):
            try:
                if pipe:
                    pipe.close()
            except BrokenPipeError:
                pass

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def __del__(self) -> None:
        if getattr(self, "_process", None):
            self.close()

    def _request(self, request: dict[str, Any]) -> Iterator[tuple[bytes, bytes]]:
        """Send one request and yield its (type, payload) frames; see serve() in engine.js."""
        if not self._busy.acquire(blocking=False):
            raise TTSError("this TTS instance is busy with another request")
        finished = False
        try:
            if self._process is None or self._process.poll() is not None:
                self.close()
                self._process = subprocess.Popen(
                    [*node_command(), "--serve"], stdin=subprocess.PIPE, stdout=subprocess.PIPE
                )
            process = self._process
            assert process.stdin is not None and process.stdout is not None
            try:
                process.stdin.write(json.dumps(request).encode() + b"\n")
                process.stdin.flush()
            except BrokenPipeError:
                raise TTSError("the engine process stopped unexpectedly") from None
            while True:
                head = process.stdout.read(5)
                if len(head) < 5:
                    raise TTSError("the engine process stopped unexpectedly")
                kind, size = struct.unpack("<cI", head)
                data = process.stdout.read(size)
                if kind in b"EX":
                    finished = True
                    if kind == b"X":
                        raise TTSError(data.decode())
                    return
                yield kind, data
        finally:
            # Unread frames would be mistaken for the answer to the next request.
            if not finished:
                self.close()
            self._busy.release()
