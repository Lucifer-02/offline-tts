# offline-tts

Offline text-to-speech for Linux, as a command and a Python library. It uses the on-device voices
Google ships for Android and Chrome: 30 languages, no API key, and no network once a voice
is downloaded.

> **Unofficial.** Not affiliated with or endorsed by Google. The engine and voices are not part of
> this package: they are downloaded from Google on first use and remain Google's proprietary software.

## Install

Requires Linux and Python 3.12 or newer. The engine runs on Node.js 18.3 or newer, which the `node`
extra can install for you.

```sh
pip install 'offline-tts[node]'    # includes Node.js
pip install offline-tts            # if you already have Node.js
uv tool install offline-tts        # if you only want the command
```

## Quick start

```sh
offline-tts -l en-us -o hello.wav "Hello, world"
```

The first run downloads the engine (25 MB) and the voice (about 10 to 60 MB per language) to
`~/.local/share/offline-tts` and verifies their SHA-256 checksums. After that it works offline.

## Command line

```sh
offline-tts -l en-us -o out.wav "Hello"                # write a WAV file
offline-tts -l en-us -s iol -r 1.2 -o out.wav < a.txt  # another speaker, faster, text from stdin
offline-tts -l en-us "Hello" | mpv -                   # without -o, the WAV goes to stdout
offline-tts --list                                     # languages and speakers
offline-tts -l ja --install                            # download a voice for later
offline-tts --update-engine                            # update the engine and installed voices
```

| Option | Meaning | Default |
|---|---|---|
| `-l`, `--lang` | language, such as `en-us`, `vi`, `ja` | `vi` |
| `-s`, `--speaker` | speaker id from `--list` | the first one |
| `-r`, `--rate` | speed, 0.1 to 10 | `1` |
| `-p`, `--pitch` | pitch, 0 to 2 | `1` |
| `-o`, `--output` | WAV file to write, or `-` for stdout | `-` |
| `--basic` | use the lighter vocoder instead of the "Natural" one | off |

The default language is Vietnamese, so pass `-l` for any other language.

## Python

```python
from offline_tts import TTS, TTSError

tts = TTS(lang="en-us", speaker="iol", rate=1.1)
tts.load()                                 # optional: download and load the voice up front

tts.save("Hello", "out.wav")
wav = tts.synthesize("Hello")              # the contents of a WAV file, as bytes
tts.save("Xin chào", "vi.wav", lang="vi")  # override options for one call
for pcm in tts.stream("A long text..."):   # raw 16-bit little-endian mono PCM at 24 kHz
    ...

for voice in tts.voices("en-us"):          # Voice(lang, speaker, gender, natural)
    print(voice.speaker, voice.gender)

tts.close()                                # or use `with TTS(...) as tts:`
```

- **Reuse the `TTS` object.** The first request takes a few seconds to load the engine; later ones
  start producing audio in about 0.2 seconds.
- **Errors:** any failure to produce speech raises `TTSError`.
- **Threads** can share one object; requests run one at a time. To synthesize in parallel, create
  several objects, each using about 400 MB of memory.
- **Cancelling:** call `close()` from another thread, or stop iterating over `stream()`. The next
  request loads the engine again.
- **Logging:** download progress goes to the `offline_tts` logger at INFO level.

## Other languages and tools

Run the command, send the text on stdin and read the WAV from stdout. Errors go to stderr with exit
code 1. Each run takes a few seconds to load the engine.

```sh
echo "Hello" | offline-tts -l en-us > out.wav
```

## Environment variables

| Variable | Meaning |
|---|---|
| `OFFLINE_TTS_HOME` | where the engine and voices are stored |
| `OFFLINE_TTS_NODE` | path of the Node.js executable to use |
| `OFFLINE_TTS_DEBUG` | set to `1` to show the engine's log |

`--update-engine` keeps the replaced engine in `engine.prev/` in the data directory and does not
delete old voice files.

## How it works

Chrome ships Google's on-device speech engine as a WebAssembly component, `WasmTtsEngine`, and loads
the same kind of voice packages as Android. This package runs that component under Node.js, so it
needs neither Android nor a browser. Google may change the component or its download servers at any
time, which could break new installs until this package is updated.

## Development

```sh
git clone https://github.com/Lucifer-02/offline-tts
cd offline-tts
uv run pytest    # uses the real engine and downloads voices on the first run
```

## License

The code of this package is under the [MIT license](https://github.com/Lucifer-02/offline-tts/blob/main/LICENSE). The engine and voices are
not covered by it; you are responsible for complying with Google's terms.
