"""Python API on top of a long-running ``engine.js --serve`` process."""

import io
import json
import logging
import os
import struct
import subprocess
import threading
import wave
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import IO, Any, Self, TypedDict, Unpack

from ._node import TTSError, node_command

SAMPLE_RATE = 24000
"""Audio is always 16-bit mono at this rate."""

logger = logging.getLogger("offline_tts")


class Options(TypedDict, total=False):
    """Voice options; see ``TTS`` for their meaning."""

    lang: str
    speaker: str | None
    rate: float
    pitch: float
    basic: bool


@dataclass(frozen=True)
class Voice:
    """One speaker: use it as ``TTS(lang=voice.lang, speaker=voice.speaker)``."""

    lang: str
    speaker: str
    gender: str
    natural: bool
    """Has the "Natural" version, used unless ``basic=True``."""


class TTS:
    """A Google voice.

    The engine starts on the first request and stays loaded, so later requests
    are much faster. The first use downloads the engine and the voice; call
    ``load()`` to get both delays out of the way. Progress messages go to the
    "offline_tts" logger.

    The options given here are defaults; every synthesis method also takes them
    as keyword arguments, e.g. ``tts.save("Xin chào", "a.wav", lang="vi")``.

    lang:    language, e.g. "en-us", "vi", "ja"
    speaker: speaker id from ``voices()``; None picks the first one, and is
             what a call that changes ``lang`` falls back to
    rate:    speed, 0.1 to 10
    pitch:   0 to 2
    basic:   use the lighter vocoder instead of the "Natural" one

    Threads may share an instance: requests run one at a time and the others
    wait. Use several instances to synthesize in parallel (about 400 MB each).
    """

    def __init__(
        self,
        lang: str = "en-us",
        speaker: str | None = None,
        rate: float = 1.0,
        pitch: float = 1.0,
        basic: bool = False,
    ) -> None:
        self._defaults = Options(lang=lang, speaker=speaker, rate=rate, pitch=pitch, basic=basic)
        self._process: subprocess.Popen[bytes] | None = None
        self._lock = threading.Lock()
        self._owner: int | None = None

    def load(self, **options: Unpack[Options]) -> None:
        """Download the voice if needed and load it, so that the next request starts fast."""
        for _ in self._request({"op": "load", **self._merge(options)}):
            pass

    def stream(self, text: str, **options: Unpack[Options]) -> Iterator[bytes]:
        """Yield raw PCM chunks (signed 16-bit little-endian mono) as they are synthesized.

        Stopping early is fine, but it unloads the engine. Other requests wait
        until the stream ends or is closed.
        """
        request = {**self._merge(options), "text": text}
        return (data for kind, data in self._request(request) if kind == b"A")

    def synthesize(self, text: str, **options: Unpack[Options]) -> bytes:
        """Return the speech as the contents of a WAV file."""
        pcm = b"".join(self.stream(text, **options))
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as f:
            f.setnchannels(1)
            f.setsampwidth(2)
            f.setframerate(SAMPLE_RATE)
            f.writeframes(pcm)
        return buffer.getvalue()

    def save(self, text: str, path: str | os.PathLike[str], **options: Unpack[Options]) -> None:
        """Write the speech to a WAV file."""
        audio = self.synthesize(text, **options)  # first, so that an error leaves no broken file
        Path(path).write_bytes(audio)

    def voices(self, lang: str | None = None) -> list[Voice]:
        """Return the available voices, optionally only those of one language."""
        data = b"".join(data for kind, data in self._request({"op": "voices"}) if kind == b"J")
        packs = {pack["id"]: pack for pack in json.loads(data)}
        prefix = f"{lang.lower().replace('_', '-')}-" if lang else ""
        found: dict[tuple[str, str], Voice] = {}
        for pack_id, pack in packs.items():
            if not pack_id.startswith(prefix):
                continue
            locale = pack_id.partition("-x-")[0]
            natural = pack_id.endswith("-seanet")
            for s in pack["speakers"]:
                key = locale, s["speaker"]
                if natural or key not in found:
                    found[key] = Voice(locale, s["speaker"], s["gender"], natural)
        return sorted(found.values(), key=lambda v: (v.lang, v.speaker))

    def close(self) -> None:
        """Stop the engine; a later request starts it again.

        May be called from another thread to cancel a running request, which
        then raises TTSError.
        """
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

    def _merge(self, options: Options) -> dict[str, Any]:
        unknown = options.keys() - self._defaults.keys()
        if unknown:
            raise TypeError(f"unknown option: {', '.join(sorted(unknown))}")
        merged = {**self._defaults, **options}
        if "lang" in options and "speaker" not in options:
            merged["speaker"] = None
        return {k: v for k, v in merged.items() if v is not None}

    def _start(self) -> subprocess.Popen[bytes]:
        if self._process is None or self._process.poll() is not None:
            self.close()
            pipe = subprocess.PIPE
            try:
                self._process = subprocess.Popen([*node_command(), "--serve"], stdin=pipe, stdout=pipe, stderr=pipe)
            except OSError as e:
                raise TTSError(f"cannot run Node.js: {e}") from e
            threading.Thread(target=_log_lines, args=[self._process.stderr], daemon=True).start()
        return self._process

    def _request(self, request: dict[str, Any]) -> Iterator[tuple[bytes, bytes]]:
        """Send one request and yield its (type, payload) frames; see serve() in engine.js."""
        if self._owner == threading.get_ident():  # waiting for ourselves would never end
            raise TTSError("finish or close the current stream before making another request")
        with self._lock:
            self._owner = threading.get_ident()
            finished = False
            try:
                process = self._start()
                assert process.stdin is not None and process.stdout is not None
                process.stdin.write(json.dumps(request).encode() + b"\n")
                process.stdin.flush()
                while head := process.stdout.read(5):
                    kind, size = struct.unpack("<cI", head)
                    data = process.stdout.read(size)
                    if kind == b"A" or kind == b"J":
                        yield kind, data
                        continue
                    finished = True
                    if kind == b"X":
                        raise TTSError(data.decode())
                    return
                raise TTSError("the engine stopped before finishing")
            except (BrokenPipeError, ValueError, struct.error) as e:  # died, or closed by another thread
                raise TTSError("the engine stopped before finishing") from e
            finally:
                # Unread frames would be mistaken for the answer to the next request.
                if not finished:
                    self.close()
                self._owner = None


def _log_lines(pipe: IO[bytes]) -> None:
    with pipe:
        for line in pipe:
            logger.info("%s", line.decode(errors="replace").rstrip())
