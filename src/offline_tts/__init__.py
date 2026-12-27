"""Offline text-to-speech with Google's on-device voices.

    from offline_tts import TTS

    with TTS(lang="vi", speaker="vid") as tts:
        tts.save("Xin chào", "out.wav")
        wav_bytes = tts.synthesize("Xin chào")
"""

from ._client import SAMPLE_RATE, TTS, Options, Voice
from ._node import TTSError

__all__ = ["SAMPLE_RATE", "TTS", "Options", "TTSError", "Voice"]
