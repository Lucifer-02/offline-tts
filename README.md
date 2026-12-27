# offline-tts

Offline text-to-speech for Linux, as a command and a Python library, using the on-device voices
Google ships for Android and Chrome (30+ languages). Unofficial: not affiliated with or endorsed by
Google. The engine and voices are not part of this package; they are downloaded from Google on first
use and remain Google's proprietary software.

```sh
pip install 'offline-tts[node]'
offline-tts -l en-us -o hello.wav "Hello"
```

---

Chuyển văn bản thành file WAV offline trên Linux bằng giọng on-device của Google (cùng bộ giọng với
Android). Package chạy engine WASM `WasmTtsEngine` của Chrome bằng Node.js, không cần Android hay mở
Chrome. Đây là dự án không chính thức, không liên kết với Google.

## Cài đặt

Cần Python >= 3.12 và Node.js >= 18.3.

```sh
pip install offline-tts            # máy đã có Node.js
pip install 'offline-tts[node]'    # cài kèm Node.js
uv tool install offline-tts        # chỉ cần lệnh offline-tts
```

Lần chạy đầu tải engine và giọng (có kiểm tra SHA-256) vào `~/.local/share/offline-tts`,
sau đó không cần mạng. Đổi vị trí bằng biến `OFFLINE_TTS_HOME`.

## Dòng lệnh

```sh
offline-tts -o out.wav "Xin chào"            # ghi file WAV
offline-tts -s vid -r 1.2 -o out.wav < a.txt # giọng khác, nhanh hơn, ghi WAV
offline-tts -l en-us -o en.wav "Hello"       # ngôn ngữ khác (tải giọng lần đầu)
offline-tts --list                           # danh sách ngôn ngữ và giọng
offline-tts "Xin chào" | mpv -               # không có -o: xuất WAV ra stdout cho trình phát
offline-tts --update-engine                  # cập nhật engine và các giọng đã cài
```

## Thư viện Python

```python
from offline_tts import TTS, TTSError

tts = TTS(lang="vi", speaker="vid", rate=1.1)
tts.load()                                  # tải và nạp giọng trước (không bắt buộc)

tts.save("Xin chào", "out.wav")
wav = tts.synthesize("Xin chào")            # nội dung file WAV, dạng bytes
tts.save("Hello", "en.wav", lang="en-us")   # ghi đè tùy chọn cho một lần gọi
for pcm in tts.stream("Văn bản dài..."):    # PCM thô s16le 24 kHz mono, nhận ngay khi có
    ...

for voice in tts.voices("vi"):              # Voice(lang, speaker, gender, natural)
    print(voice.speaker, voice.gender)

tts.close()                                 # hoặc dùng `with TTS() as tts:`
```

- Lần gọi đầu nạp engine mất vài giây, các lần sau có tiếng sau khoảng 0,2 giây. Hãy giữ lại đối
  tượng `TTS` thay vì tạo mới cho mỗi câu.
- Mọi lỗi khi tạo giọng nói đều là `TTSError`.
- Nhiều luồng dùng chung một đối tượng được: các yêu cầu lần lượt chờ nhau. Muốn chạy song song thì
  tạo nhiều đối tượng, mỗi cái tốn khoảng 400 MB RAM.
- Hủy giữa chừng: gọi `close()` từ luồng khác, hoặc ngừng lặp `stream()`. Lần gọi sau sẽ nạp lại engine.
- Tiến trình tải được ghi vào logger `offline_tts` (mức INFO).

## Dùng từ ngôn ngữ khác

Gọi lệnh, truyền văn bản qua stdin và đọc WAV từ stdout. Lỗi in ra stderr với mã thoát 1. Mỗi lần
gọi mất vài giây để nạp engine.

```sh
echo "Xin chào" | offline-tts -l vi > out.wav
```

## Ghi chú

- `--update-engine` giữ bản cũ ở `engine.prev/` trong thư mục dữ liệu; file giọng cũ không tự xóa.
- `OFFLINE_TTS_DEBUG=1` in log của engine. `OFFLINE_TTS_NODE` chỉ định file chạy Node.js.
- Chạy test: `uv run pytest`.
- Mã nguồn của package theo giấy phép MIT. Engine và giọng là phần mềm độc quyền của Google, không nằm
  trong package và không thuộc giấy phép này; bạn tự chịu trách nhiệm tuân thủ điều khoản của Google.
