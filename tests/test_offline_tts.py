"""These run the real engine; the first run downloads it and the voices."""

import io
import subprocess
import sys
import wave

import pytest

from offline_tts import SAMPLE_RATE, TTS, TTSError


@pytest.fixture(scope="module")
def tts():
    with TTS() as t:
        yield t


def seconds(wav: bytes) -> float:
    with wave.open(io.BytesIO(wav)) as f:
        return f.getnframes() / f.getframerate()


def test_save_writes_wav(tts, tmp_path):
    tts.save("Xin chào các bạn", tmp_path / "a.wav")
    with wave.open(str(tmp_path / "a.wav")) as f:
        assert (f.getnchannels(), f.getsampwidth(), f.getframerate()) == (1, 2, SAMPLE_RATE)
        assert 0.5 < f.getnframes() / SAMPLE_RATE < 5


def test_rate_changes_duration(tts):
    text = "Hôm nay trời đẹp quá, chúng ta đi chơi nhé."
    assert seconds(tts.synthesize(text, rate=2)) < 0.7 * seconds(tts.synthesize(text))


def test_switching_voices_reuses_the_process(tts):
    first = tts.synthesize("Xin chào")
    process = tts._process
    assert tts.synthesize("Hello", lang="en-us")
    assert tts.synthesize("Xin chào", speaker="vid") != first
    assert tts.synthesize("Xin chào", basic=True) != first
    assert tts.synthesize("Xin chào") == first
    assert tts._process is process


@pytest.mark.parametrize(
    "text, options, message",
    [
        ("a", {"lang": "xx"}, "No voice"),
        ("a", {"speaker": "zzz"}, "no speaker"),
        ("a", {"rate": 99}, "rate must be"),
        ("...", {}, "No text"),
    ],
)
def test_bad_requests_leave_the_engine_usable(tts, text, options, message):
    with pytest.raises(TTSError, match=message):
        tts.synthesize(text, **options)
    assert tts.synthesize("Xin chào")


def test_unknown_option(tts):
    with pytest.raises(TypeError, match="speed"):
        tts.stream("a", speed=2)


def test_abandoned_stream_does_not_corrupt_the_next_request(tts):
    expected = tts.synthesize("Xin chào")
    stream = tts.stream("Đây là một câu khá dài để kiểm tra việc dừng giữa chừng. " * 4)
    next(stream)
    with pytest.raises(TTSError, match="busy"):
        tts.synthesize("Xin chào")
    stream.close()
    assert tts.synthesize("Xin chào") == expected


def test_recovers_after_the_engine_dies(tts):
    tts.synthesize("Xin chào")
    tts._process.kill()
    tts._process.wait()
    assert tts.synthesize("Xin chào")


def test_voices(tts):
    ids = {v["id"] for v in tts.voices()}
    assert {"vi-vn-x-multi", "vi-vn-x-multi-seanet"} <= ids


def test_cli(tmp_path):
    out = tmp_path / "a.wav"
    subprocess.run([sys.executable, "-m", "offline_tts", "-o", str(out), "Xin chào"], check=True)
    assert 0.5 < seconds(out.read_bytes()) < 5


def test_cli_pipes_wav():
    command = [sys.executable, "-m", "offline_tts", "Xin chào"]
    audio = subprocess.run(command, check=True, stdout=subprocess.PIPE).stdout
    assert audio[:4] == b"RIFF" and audio[36:40] == b"data"
    assert len(audio) > 10_000
