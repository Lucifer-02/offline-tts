# offline-tts

Chuyển văn bản thành file WAV offline trên Linux bằng giọng on-device của Google (cùng bộ giọng với Android).
Package chạy engine WASM `WasmTtsEngine` của Chrome bằng Node.js, không cần Android hay mở Chrome.

## Cài đặt

Cần Python >= 3.12 và Node.js >= 18.3.

```sh
uv tool install /data/IMPORTANT/lab/offline-tts            # lệnh offline-tts dùng ở mọi nơi
uv add --editable /data/IMPORTANT/lab/offline-tts          # dùng trong một dự án khác
uv tool install '/data/IMPORTANT/lab/offline-tts[node]'    # máy không có sẵn Node.js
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

## Python

```python
from offline_tts import TTS

with TTS(lang="vi", speaker="vid", rate=1.1) as tts:
    tts.save("Xin chào", "out.wav")
    wav = tts.synthesize("Xin chào")            # nội dung file WAV, dạng bytes
    tts.save("Hello", "en.wav", lang="en-us")   # ghi đè tùy chọn cho một lần gọi
    for pcm in tts.stream("Văn bản dài..."):    # PCM thô s16le 24 kHz mono, nhận ngay khi có
        ...
```

Engine được nạp ở lần gọi đầu (vài giây) và giữ lại cho các lần sau. Mỗi đối tượng `TTS` xử lý
một yêu cầu tại một thời điểm; nếu dùng nhiều luồng, tạo mỗi luồng một đối tượng.

## Ghi chú

- `--update-engine` giữ bản cũ ở `engine.prev/` trong thư mục dữ liệu; file giọng cũ không tự xóa.
- `OFFLINE_TTS_DEBUG=1` in log của engine. `OFFLINE_TTS_NODE` chỉ định file chạy Node.js.
- Chạy test: `uv run pytest`.
- Engine và giọng là phần mềm độc quyền của Google: chỉ dùng cá nhân, không phân phối lại.
  Chúng không nằm trong package.
