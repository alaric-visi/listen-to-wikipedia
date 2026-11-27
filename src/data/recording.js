// Recordings: a gzip-compressed NDJSON file. The first line is a header,
// then one line per input, with its time offset in milliseconds:
//
//   {"format":"listen-to-wikipedia-recording","version":1,"source":"direct"|"relay",...}
//   {"t":686,"e":{...raw EventStreams event...}}      (direct feed)
//   {"t":702,"w":{...relay wire message...}}           (relay feed)
//
// A recording replays through the same pipeline as the live feed, so it
// sounds and looks exactly as it did.

export const RECORDING_FORMAT = 'listen-to-wikipedia-recording';
const MAX_LINES = 250_000; // ~1 hour of six busy languages

const hasCompression = () => typeof CompressionStream !== 'undefined';

export class Recorder {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.lines = null;
  }

  get active() {
    return this.lines !== null;
  }

  get count() {
    return this.lines ? this.lines.length : 0;
  }

  start(header) {
    this.startedAt = this.now();
    this.header = { format: RECORDING_FORMAT, version: 1, recordedAt: new Date(this.startedAt).toISOString(), ...header };
    this.lines = [];
  }

  addRaw(raw) {
    if (this.lines && this.lines.length < MAX_LINES) {
      this.lines.push(JSON.stringify({ t: this.now() - this.startedAt, e: raw }));
    }
  }

  addWire(msg) {
    if (this.lines && this.lines.length < MAX_LINES) {
      this.lines.push(JSON.stringify({ t: this.now() - this.startedAt, w: msg }));
    }
  }

  /** Stop and return the recording as a Blob (gzip when the browser can). */
  async stop() {
    const header = { ...this.header, durationMs: this.now() - this.startedAt };
    const text = `${JSON.stringify(header)}\n${this.lines.join('\n')}\n`;
    this.lines = null;
    if (hasCompression()) {
      const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
      return { blob: await new Response(stream).blob(), name: 'wiki-recording.ndjson.gz' };
    }
    return { blob: new Blob([text], { type: 'application/x-ndjson' }), name: 'wiki-recording.ndjson' };
  }
}

/** Read a recording from bytes (gzip or plain). */
export async function readRecording(buffer) {
  const bytes = new Uint8Array(buffer);
  let text;
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot read compressed recordings.');
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    text = await new Response(stream).text();
  } else {
    text = new TextDecoder().decode(bytes);
  }
  return parseRecording(text);
}

export function parseRecording(text) {
  const lines = text.split('\n').filter((l) => l.trim());
  if (!lines.length) throw new Error('Empty recording.');
  const header = JSON.parse(lines[0]);
  if (header.format !== RECORDING_FORMAT) throw new Error('Not a Listen to Wikipedia recording.');
  const entries = [];
  for (let i = 1; i < lines.length; i++) {
    try {
      const entry = JSON.parse(lines[i]);
      if (typeof entry.t === 'number' && (entry.e || entry.w)) entries.push(entry);
    } catch {
      // skip a damaged line rather than the whole recording
    }
  }
  entries.sort((a, b) => a.t - b.t);
  const durationMs = header.durationMs || (entries.length ? entries[entries.length - 1].t : 0);
  return { header, entries, durationMs };
}

/** Plays a parsed recording back in real time (or faster), optionally looping. */
export class ReplaySource {
  /**
   * @param {object} opts
   * @param {{ header, entries, durationMs }} opts.recording
   * @param {(raw, info) => void} opts.onEvent   direct-feed entries
   * @param {(msg, info) => void} opts.onMessage relay entries
   * @param {(status: string) => void} [opts.onStatus]
   * @param {number} [opts.speed]
   * @param {boolean} [opts.loop]
   */
  constructor({ recording, onEvent, onMessage, onStatus = () => {}, speed = 1, loop = true }) {
    this.kind = 'replay';
    this.recording = recording;
    this.onEvent = onEvent;
    this.onMessage = onMessage;
    this.onStatus = onStatus;
    this.speed = speed;
    this.loop = loop;
    this.timer = null;
  }

  start() {
    if (this.timer) return;
    this.onStatus('open');
    this.index = 0;
    this.startedAt = performance.now();
    this.timer = setInterval(() => this.pump(), 50);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.onStatus('closed');
  }

  pump() {
    const { entries, durationMs } = this.recording;
    const elapsed = (performance.now() - this.startedAt) * this.speed;
    while (this.index < entries.length && entries[this.index].t <= elapsed) {
      const entry = entries[this.index++];
      const info = { live: false, bytes: 0 };
      if (entry.e) this.onEvent(entry.e, info);
      else this.onMessage(entry.w, info);
    }
    if (this.index >= entries.length && elapsed >= durationMs) {
      if (this.loop && entries.length) {
        this.index = 0;
        this.startedAt = performance.now();
      } else {
        this.stop();
        this.onStatus('ended');
      }
    }
  }
}
