#!/usr/bin/env node
// Runs Google's on-device TTS engine (the WASM build Chrome ships as
// "WasmTtsEngine") under Node, using the same .zvoice files as Android.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { parseArgs } = require('node:util');

const DATA_DIR = path.resolve(process.env.OFFLINE_TTS_HOME ||
  path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'offline-tts'));
const ENGINE_DIR = path.join(DATA_DIR, 'engine');
const VOICE_DIR = path.join(DATA_DIR, 'voices');
const PREV_ENGINE_DIR = path.join(DATA_DIR, 'engine.prev');
const ENGINE_FILES = ['bindings_main.js', 'bindings_main.wasm', 'manifest.json', 'voices.json'];
const COMPONENT_ID = 'bjbcblmdcnggnibecjikpoljcgkbgphl'; // Chrome's "WASM TTS Engine"
const SAMPLE_RATE = 24000;

const USAGE = `Usage: offline-tts [options] [text...]   (reads stdin if no text is given)

  -l, --lang LANG       language, e.g. en-us, vi, ja        (default: en-us)
  -s, --speaker ID      speaker id, see --list              (default: first one)
  -r, --rate N          speed, 0.1-10                       (default: 1)
  -p, --pitch N         pitch, 0-2                          (default: 1)
  -o, --output FILE     write a WAV file; by default, or with "-", the WAV goes to
                        stdout so it can be piped to a player
      --basic           use the lighter vocoder instead of the "Natural" SEANet one
      --list            list languages and speakers
      --install         only download the voice, do not speak
      --update-engine   get the latest engine and installed voices from Google
  -h, --help

Engine and voices are stored in ${DATA_DIR} (set OFFLINE_TTS_HOME to change).`;

class UserError extends Error {}

// ---------- engine and voice files ----------

function findChromeEngine() {
  const cfg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  const found = [];
  for (const browser of ['google-chrome', 'google-chrome-beta', 'google-chrome-unstable', 'chromium']) {
    const base = path.join(cfg, browser, 'WasmTtsEngine');
    if (!fs.existsSync(base)) continue;
    for (const version of fs.readdirSync(base)) {
      const dir = path.join(base, version);
      if (fs.existsSync(path.join(dir, 'bindings_main.wasm'))) found.push({ version, dir });
    }
  }
  found.sort((a, b) => a.version.localeCompare(b.version, 'en', { numeric: true }));
  return found.at(-1);
}

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

// Tries each URL in turn, twice: Google's edge servers sometimes time out.
async function download(urls, sha256) {
  let error;
  for (const url of [...urls, ...urls]) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = Buffer.from(await res.arrayBuffer());
      if (crypto.createHash('sha256').update(data).digest('hex') !== sha256) throw new Error('checksum mismatch');
      return data;
    } catch (e) { error = `${url}: ${e.cause?.message || e.message}`; }
  }
  throw new UserError(`Download failed: ${error}`);
}

async function latestEngine() {
  const url = 'https://update.googleapis.com/service/update2/json';
  const request = {
    protocol: '3.1', acceptformat: 'crx3', prodversion: '159.0.0.0', '@os': 'linux', arch: 'x64',
    os: { platform: 'Linux', arch: 'x86_64' }, // without this the server answers "noupdate"
    app: [{ appid: COMPONENT_ID, version: '0.0.0.0', updatecheck: {} }],
  };
  let body;
  try {
    const res = await fetch(url, { method: 'POST', body: JSON.stringify({ request }) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    body = await res.text();
  } catch (e) { throw new UserError(`Cannot check for updates: ${e.cause?.message || e.message}`); }
  const check = JSON.parse(body.slice(body.indexOf('{'))).response.app[0].updatecheck; // skips the )]}' prefix
  if (check?.status !== 'ok') throw new UserError(`Update server offered no engine (${check?.status})`);
  const { version, packages: { package: [pkg] } } = check.manifest;
  const bases = check.urls.url.map(u => u.codebase).filter(u => u.startsWith('https:'));
  return { version, sha256: pkg.hash_sha256, size: pkg.size, urls: bases.map(b => b + pkg.name) };
}

// Extracts the named files from a zip. Also works on .crx3, a zip behind a
// header, because offsets are taken relative to where the zip really starts.
function unzip(buf, names) {
  const end = buf.lastIndexOf('PK\x05\x06', undefined, 'latin1');
  if (end < 0) throw new Error('Not a zip file');
  let p = end - buf.readUInt32LE(end + 12);
  const start = p - buf.readUInt32LE(end + 16);
  const files = {};
  for (let n = buf.readUInt16LE(end + 10); n > 0; n--) {
    const nameLen = buf.readUInt16LE(p + 28);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (names.includes(name)) {
      const local = start + buf.readUInt32LE(p + 42);
      const from = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(from, from + buf.readUInt32LE(p + 20));
      files[name] = buf.readUInt16LE(p + 10) === 0 ? data : zlib.inflateRawSync(data);
    }
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  for (const name of names) if (!files[name]) throw new Error(`${name} missing from the package`);
  return files;
}

// Swaps in a complete engine; the replaced one is kept in engine.prev.
function installEngine(files) {
  const tmp = `${ENGINE_DIR}.${process.pid}.part`;
  fs.mkdirSync(tmp, { recursive: true });
  for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(tmp, name), data);
  if (fs.existsSync(ENGINE_DIR)) {
    fs.rmSync(PREV_ENGINE_DIR, { recursive: true, force: true });
    fs.renameSync(ENGINE_DIR, PREV_ENGINE_DIR);
  }
  fs.renameSync(tmp, ENGINE_DIR);
}

function engineVersion() {
  const file = path.join(ENGINE_DIR, 'manifest.json');
  return fs.existsSync(file) ? readJson(file).version : undefined;
}

async function updateEngine() {
  const current = engineVersion();
  const latest = await latestEngine();
  if (latest.version === current) return console.error(`Engine ${current} is already the latest`);
  console.error(`Downloading engine ${latest.version} (${(latest.size / 1e6).toFixed(1)} MB)...`);
  const files = unzip(await download(latest.urls, latest.sha256), ENGINE_FILES);
  // Fetch new versions of the installed voices before switching, so that a
  // failure leaves the current setup working and speech still works offline.
  const list = path.join(ENGINE_DIR, 'voices.json');
  if (fs.existsSync(list)) {
    const installed = readJson(list).filter(v => fs.existsSync(voicePath(v))).map(v => v.id);
    for (const v of JSON.parse(files['voices.json'])) if (installed.includes(v.id)) await voiceFile(v);
  }
  installEngine(files);
  console.error(`Installed engine ${latest.version}`);
}

async function ensureEngine() {
  if (fs.existsSync(path.join(ENGINE_DIR, 'voices.json'))) return;
  try { return await updateEngine(); } catch (e) {
    const chrome = findChromeEngine();
    if (!chrome) throw e;
    console.error(`${e.message}\nUsing engine ${chrome.version} from Chrome instead`);
    installEngine(Object.fromEntries(ENGINE_FILES.map(f => [f, fs.readFileSync(path.join(chrome.dir, f))])));
  }
}

const voicePath = voice => path.join(VOICE_DIR, `${voice.fileId}.zvoice`);

async function voiceFile(voice) {
  const file = voicePath(voice);
  if (fs.existsSync(file)) return file;
  console.error(`Downloading ${voice.fileId} (${(voice.compressedSize / 1e6).toFixed(1)} MB)...`);
  const mirror = voice.url.replace('redirector.gvt1.com/edgedl/', 'dl.google.com/');
  const data = await download([voice.url, mirror], voice.sha256Checksum);
  fs.mkdirSync(VOICE_DIR, { recursive: true });
  const tmp = `${file}.${process.pid}.part`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
  return file;
}

function pickVoice(voices, lang, basic) {
  const want = lang.toLowerCase().replace('_', '-');
  const matches = voices.filter(v => v.id.startsWith(`${want}-`));
  if (!matches.length) throw new UserError(`No voice for language "${lang}" (see --list)`);
  const natural = v => v.id.endsWith('-seanet');
  return matches.find(v => natural(v) !== basic) || matches[0];
}

// ---------- minimal protobuf ----------

function varint(n) {
  const out = [];
  while (n > 127) { out.push((n % 128) | 128); n = Math.floor(n / 128); }
  out.push(n);
  return Buffer.from(out);
}
function pbBytes(field, data) {
  const b = Buffer.from(data);
  return Buffer.concat([varint(field * 8 + 2), varint(b.length), b]);
}
function pbFloat(field, x) {
  const b = Buffer.alloc(4);
  b.writeFloatLE(x);
  return Buffer.concat([varint(field * 8 + 5), b]);
}
function pbDecode(buf) {
  const fields = new Map();
  let i = 0;
  const readVarint = () => {
    let r = 0, m = 1, b;
    do { b = buf[i++]; r += (b & 127) * m; m *= 128; } while (b & 128);
    return r;
  };
  while (i < buf.length) {
    const tag = readVarint();
    const type = tag % 8;
    let v;
    if (type === 0) v = readVarint();
    else if (type === 1) { v = buf.subarray(i, i + 8); i += 8; }
    else if (type === 2) { const n = readVarint(); v = buf.subarray(i, i + n); i += n; }
    else if (type === 5) { v = buf.subarray(i, i + 4); i += 4; }
    else throw new Error(`Unexpected protobuf wire type ${type}`);
    fields.set(Math.floor(tag / 8), v);
  }
  return fields;
}

// Field numbers come from the schema in Chrome's offscreen_compiled.js.
function buildRequest(text, rate, pitch) {
  const textPart = pbBytes(1, pbBytes(2, pbBytes(1, pbBytes(2, text))));
  const prosody = Buffer.concat([pbFloat(1, rate), pbFloat(6, 2 ** ((pitch - 1) * 20 / 12))]);
  return pbBytes(2, Buffer.concat([textPart, pbBytes(2, pbBytes(3, prosody))]));
}

// ---------- engine ----------

// The engine prints verbose logs through fs.writeSync(1|2, string) and this
// build rejects the usual print/printErr hooks. Keep the last lines for error
// reports instead. Node's own streams write Buffers, so they are unaffected.
const engineLog = [];
function captureEngineLog() {
  if (process.env.OFFLINE_TTS_DEBUG) return;
  const writeSync = fs.writeSync;
  fs.writeSync = (fd, data, ...rest) => {
    if ((fd !== 1 && fd !== 2) || typeof data !== 'string') return writeSync(fd, data, ...rest);
    engineLog.push(data.trimEnd());
    if (engineLog.length > 15) engineLog.shift();
    return Buffer.byteLength(data);
  };
}

class Engine {
  static async load() {
    captureEngineLog();
    const e = new Engine();
    e.m = await require(path.join(ENGINE_DIR, 'bindings_main.js'))();
    e.m.FS.mkdir('/voices');
    return e;
  }
  withBuffers(buffers, fn) {
    const ptrs = buffers.map(b => {
      const p = this.m._malloc(b.length);
      this.m.HEAPU8.set(b, p);
      return p;
    });
    try { return fn(...ptrs); } finally { ptrs.forEach(p => this.m._free(p)); }
  }
  install(fileId, data) {
    const dir = `/voices/${fileId}`;
    this.m.FS.mkdir(dir);
    const ok = this.withBuffers([Buffer.from(`${dir}\0`), data],
      (d, z) => this.m._GoogleTtsInstallVoice(d, z, data.length));
    if (ok !== 1) throw new Error(`Engine rejected voice ${fileId}`);
  }
  init(fileId) {
    const dir = `/voices/${fileId}`;
    const ok = this.withBuffers([Buffer.from(`${dir}/pipeline.pb\0`), Buffer.from(`${dir}\0`)],
      (p, d) => this.m._GoogleTtsInit(p, d));
    if (ok !== 1) throw new Error(`Engine could not load voice ${fileId}`);
  }
  // Yields Buffers of s16le mono PCM as the engine produces them.
  *speak(text, { speaker, rate, pitch }) {
    const m = this.m;
    const req = buildRequest(text, rate, pitch);
    const cfg = pbBytes(1, speaker);
    const ok = this.withBuffers([req, cfg], (r, c) => m._GoogleTtsInitBuffered(r, c, req.length, cfg.length));
    if (!ok) throw new Error('Engine rejected the request');
    try {
      for (;;) {
        const status = m._GoogleTtsReadBuffered();
        if (status === -1) throw new Error('Synthesis failed');
        if (status !== 1) return;
        const ptr = m._GoogleTtsGetEventBufferPtr();
        const event = pbDecode(Buffer.from(m.HEAPU8.slice(ptr, ptr + m._GoogleTtsGetEventBufferLen())));
        const audio = event.get(4) && pbDecode(event.get(4));
        if (!audio?.get(1)) continue;
        if (audio.get(2) !== SAMPLE_RATE) throw new Error(`Unexpected sample rate ${audio.get(2)}`);
        yield audio.get(1);
      }
    } finally {
      m._GoogleTtsFinalizeBuffered();
    }
  }
}

// The engine analyses the whole request before producing any audio, and that
// cost grows faster than the text does. Feeding it a few sentences at a time
// keeps long texts fast and lets playback start early.
const MIN_CHUNK = 60;
const MAX_CHUNK = 300;

function splitText(text, lang) {
  const chunks = [];
  const segmenter = new Intl.Segmenter(lang, { granularity: 'sentence' });
  for (const line of text.split(/\n+/)) {
    let cur = '';
    for (const { segment } of segmenter.segment(line)) {
      cur += segment;
      // "TP. ", "Mr. ", "A. ": most likely an abbreviation, not a sentence end.
      const abbreviation = /(^|[\s(])\p{Lu}\p{L}{0,2}\.\s*$/u.test(cur);
      if (cur.length >= MIN_CHUNK && !abbreviation) { chunks.push(cur); cur = ''; }
    }
    chunks.push(cur);
  }
  return chunks.flatMap(splitLong).map(c => c.trim()).filter(c => /[\p{L}\p{N}\p{S}]/u.test(c));
}

// Breaks an oversized chunk at a clause mark, else at a space.
function splitLong(chunk) {
  const out = [];
  while (chunk.length > MAX_CHUNK) {
    const head = chunk.slice(0, MAX_CHUNK);
    const clause = Math.max(...[...head.matchAll(/[,;:.!?]\s|[、，；。！？]/g)].map(m => m.index + 1), 0);
    const cut = clause >= MIN_CHUNK ? clause : head.lastIndexOf(' ') + 1 || MAX_CHUNK;
    out.push(chunk.slice(0, cut));
    chunk = chunk.slice(cut);
  }
  return [...out, chunk];
}

// Keeps one engine alive and switches voices on demand.
class Session {
  installed = new Set();
  constructor() { this.voices = readJson(path.join(ENGINE_DIR, 'voices.json')); }

  // Validates the request and makes sure the voice files are on disk.
  async prepare({ lang = 'en-us', speaker, basic = false }) {
    const voice = pickVoice(this.voices, lang, basic);
    const ids = voice.speakers.map(s => s.speaker);
    if (speaker && !ids.includes(speaker)) {
      throw new UserError(`${voice.id} has no speaker "${speaker}": ${ids.join(', ')}`);
    }
    // SEANet voices only hold the vocoder; the rest comes from the base voice.
    const needed = [voice];
    if (voice.dependentVoiceId) needed.unshift(this.voices.find(v => v.id === voice.dependentVoiceId));
    const files = [];
    for (const v of needed) files.push([v.fileId, await voiceFile(v)]);
    return { voice, speaker: speaker || ids[0], files };
  }

  // Returns an iterable of PCM Buffers.
  async speak({ text, rate = 1, pitch = 1, ...voiceOptions }) {
    rate = checkRange('rate', rate, 0.1, 10);
    pitch = checkRange('pitch', pitch, 0, 2);
    const prepared = await this.prepare(voiceOptions);
    const chunks = splitText(text, prepared.voice.id.split('-')[0]);
    if (!chunks.length) throw new UserError('No text to speak');
    if (process.env.OFFLINE_TTS_DEBUG) console.error(chunks);
    await this.load(prepared);
    const { engine } = this;
    const { speaker } = prepared;
    return (function* () { for (const c of chunks) yield* engine.speak(c, { speaker, rate, pitch }); })();
  }

  // Makes a prepared voice the engine's current one.
  async load({ voice, files }) {
    this.engine ??= await Engine.load();
    for (const [id, file] of files) {
      if (this.installed.has(id)) continue;
      this.engine.install(id, fs.readFileSync(file));
      this.installed.add(id);
    }
    if (this.current !== voice.fileId) {
      this.current = undefined;
      this.engine.init(voice.fileId);
      this.current = voice.fileId;
    }
  }
}

function checkRange(name, value, min, max) {
  const n = Number(value);
  if (!(n >= min && n <= max)) throw new UserError(`${name} must be between ${min} and ${max}`);
  return n;
}

// ---------- output ----------

// Without a length, writes the "unknown" size that players accept on a pipe.
function wavHeader(bytes) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(bytes === undefined ? 0xffffffff : 36 + bytes, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(SAMPLE_RATE, 24); h.writeUInt32LE(SAMPLE_RATE * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(bytes ?? 0xffffffff, 40);
  return h;
}

// Waits until the data is handed over, so a slow reader slows us down too.
const write = data => new Promise(resolve => process.stdout.write(data, () => resolve()));

async function emit(chunks, output) {
  const toStdout = output === '-';
  // A file, including "> out.wav", gets a header with the real length.
  if (!toStdout || fs.fstatSync(1).isFile()) {
    const pcm = Buffer.concat([...chunks]);
    const wav = Buffer.concat([wavHeader(pcm.length), pcm]);
    if (toStdout) return write(wav);
    fs.writeFileSync(output, wav);
    console.error(`${output}: ${(pcm.length / 2 / SAMPLE_RATE).toFixed(2)} s`);
    return;
  }
  let started = false;
  for (const pcm of chunks) {
    await write(started ? pcm : Buffer.concat([wavHeader(), pcm]));
    started = true;
  }
}

// ---------- server mode (used by the Python API) ----------

// Reads one JSON request per line on stdin. Answers on stdout with frames:
// a type byte, a uint32le length, then the payload.
//   A = PCM audio, J = JSON result, E = end of request, X = error message
async function serve() {
  const send = async (type, payload = '') => {
    const data = Buffer.from(payload);
    const head = Buffer.alloc(5);
    head.write(type, 0, 'latin1');
    head.writeUInt32LE(data.length, 1);
    await write(Buffer.concat([head, data]));
  };
  let session;
  for await (const line of readline.createInterface({ input: process.stdin })) {
    try {
      const { op, ...request } = JSON.parse(line);
      if (!session) {
        await ensureEngine();
        session = new Session();
      }
      if (op === 'voices') await send('J', JSON.stringify(session.voices));
      else if (op === 'load') await session.load(await session.prepare(request));
      else for (const pcm of await session.speak(request)) await send('A', pcm);
      await send('E');
    } catch (e) {
      await send('X', e.message);
      if (!(e instanceof UserError)) throw e; // engine state is unknown: let the client restart us
    }
  }
}

// ---------- main ----------

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        lang: { type: 'string', short: 'l', default: 'en-us' },
        speaker: { type: 'string', short: 's' },
        rate: { type: 'string', short: 'r', default: '1' },
        pitch: { type: 'string', short: 'p', default: '1' },
        output: { type: 'string', short: 'o', default: '-' },
        basic: { type: 'boolean', default: false },
        list: { type: 'boolean' },
        install: { type: 'boolean' },
        'update-engine': { type: 'boolean' },
        serve: { type: 'boolean' }, // internal, see serve()
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (e) { throw new UserError(`${e.message}\n\n${USAGE}`); }
  const { values: opt, positionals } = parsed;
  if (opt.help) return console.log(USAGE);
  if (opt.serve) return serve();

  if (opt['update-engine']) await updateEngine();
  else await ensureEngine();
  if (opt['update-engine'] && !positionals.length && !opt.install && !opt.list) return;

  const session = new Session();
  if (opt.list) {
    for (const v of session.voices) {
      console.log(`${v.id.padEnd(26)}${v.speakers.map(s => `${s.speaker}(${s.gender[0]})`).join(' ')}`);
    }
    return;
  }
  if (opt.install) return void await session.prepare(opt);
  if (!positionals.length && process.stdin.isTTY) throw new UserError(USAGE);
  if (opt.output === '-' && process.stdout.isTTY) {
    throw new UserError('Refusing to write audio to the terminal: use -o FILE, or pipe it to a player');
  }
  const text = positionals.length ? positionals.join(' ') : fs.readFileSync(0, 'utf8');
  await emit(await session.speak({ ...opt, text }), opt.output);
}

process.stdout.on('error', e => {
  if (e.code === 'EPIPE') process.exit(0); // the reader stopped listening
  throw e;
});

main().then(() => process.exit(0), e => {
  if (e instanceof UserError) console.error(e.message);
  else console.error([...engineLog, e.stack].join('\n'));
  process.exit(1);
});
