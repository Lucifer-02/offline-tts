# Google TTS offline trên Linux

Chạy engine TTS on-device của Google bằng Node (>= 18.3), không cần Android hay mở Chrome.

- `engine/`: component `WasmTtsEngine` của Chrome (bản WASM), tải từ máy chủ cập nhật của Google;
  nếu không tải được thì chép từ Chrome đã cài trên máy.
- `voices/`: các file `.zvoice`, tải từ máy chủ giọng Android của Google, có kiểm tra SHA-256.

Cả hai thư mục được tạo tự động ở lần chạy đầu, sau đó không cần mạng.

```sh
./gtts.js "Xin chào"                       # phát qua aplay
./gtts.js -s vid -r 1.2 -o out.wav < a.txt # giọng khác, nhanh hơn, ghi WAV
./gtts.js -l en-us "Hello"                 # ngôn ngữ khác (tải giọng lần đầu)
./gtts.js --list                           # danh sách ngôn ngữ và giọng
./gtts.js --basic "Xin chào"               # vocoder nhẹ hơn
./gtts.js -o - "Xin chào" | ...            # PCM s16le 24 kHz mono
```

## Cập nhật

`./gtts.js --update-engine` tải engine mới nhất cùng bản mới của các giọng đã cài. Bản cũ được giữ ở
`engine.prev/`. Để quay lại: `rm -r engine && mv engine.prev engine`. File giọng cũ trong `voices/`
không tự xóa.

`GTTS_DEBUG=1` in log của engine.

Engine và giọng là phần mềm độc quyền của Google: chỉ dùng cá nhân, không phân phối lại
(`engine/`, `engine.prev/` và `voices/` đã nằm trong `.gitignore`).
