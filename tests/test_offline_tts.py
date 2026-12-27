"""These run the real engine; the first run downloads it and the voices."""

import io
import subprocess
import sys
import threading
import time
import wave
from concurrent.futures import ThreadPoolExecutor

import pytest

from offline_tts import SAMPLE_RATE, TTS, TTSError, Voice


@pytest.fixture(scope="module")
def tts():
    with TTS(lang="vi") as t:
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


def test_default_language_is_english(tts):
    with TTS() as t:
        assert t.synthesize("Hello") == tts.synthesize("Hello", lang="en-us")


def test_unknown_option(tts):
    with pytest.raises(TypeError, match="speed"):
        tts.stream("a", speed=2)


def test_abandoned_stream_does_not_corrupt_the_next_request(tts):
    expected = tts.synthesize("Xin chào")
    stream = tts.stream("Đây là một câu khá dài để kiểm tra việc dừng giữa chừng. " * 4)
    next(stream)
    with pytest.raises(TTSError, match="current stream"):
        tts.synthesize("Xin chào")
    stream.close()
    assert tts.synthesize("Xin chào") == expected


def test_recovers_after_the_engine_dies(tts):
    tts.synthesize("Xin chào")
    tts._process.kill()
    tts._process.wait()
    assert tts.synthesize("Xin chào")


def test_voices(tts):
    assert Voice("vi-vn", "vid", "male", True) in tts.voices("vi")
    assert {v.lang for v in tts.voices("vi")} == {"vi-vn"}
    assert len(tts.voices()) > 100


def test_threads_share_an_instance(tts):
    expected = tts.synthesize("Xin chào")
    with ThreadPoolExecutor(4) as pool:
        assert list(pool.map(tts.synthesize, ["Xin chào"] * 8)) == [expected] * 8


def test_close_from_another_thread_cancels(tts):
    tts.load()
    timer = threading.Timer(0.5, tts.close)
    timer.start()
    started = time.monotonic()
    with pytest.raises(TTSError, match="stopped"):
        tts.synthesize("Đây là một câu khá dài để kiểm tra việc hủy yêu cầu. " * 100)
    assert time.monotonic() - started < 5
    assert tts.synthesize("Xin chào")


def test_load_makes_the_first_request_fast():
    with TTS() as t:
        t.load()
        started = time.monotonic()
        next(t.stream("Xin chào"))
        assert time.monotonic() - started < 1.5


def test_missing_node(monkeypatch):
    monkeypatch.setenv("OFFLINE_TTS_NODE", "/nonexistent/node")
    with pytest.raises(TTSError, match="cannot run Node.js"):
        TTS().synthesize("Xin chào")


def test_cli(tmp_path):
    out = tmp_path / "a.wav"
    subprocess.run([sys.executable, "-m", "offline_tts", "-o", str(out), "Xin chào"], check=True)
    assert 0.5 < seconds(out.read_bytes()) < 5


def test_cli_pipes_wav():
    command = [sys.executable, "-m", "offline_tts", "Xin chào"]
    audio = subprocess.run(command, check=True, stdout=subprocess.PIPE).stdout
    assert audio[:4] == b"RIFF" and audio[36:40] == b"data"
    assert len(audio) > 10_000
