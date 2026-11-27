// The Feed panel: chooses the source (relay, direct, simulated, recording),
// subscribes to extra streams, records and replays, and shows live stats.

import { STREAMS } from '../data/enrich.js';
import { DIRECT_EXTRA_STREAMS, EventStreamSource } from '../data/eventstreams.js';
import { RelaySource } from '../data/relay-source.js';
import { SimulatedSource } from '../data/simulator.js';
import { readRecording, Recorder, ReplaySource } from '../data/recording.js';

const FEED_KEY = 'l2w.feed.v1';
const HOLD_MS = 1500; // measured: catches risk for ~99% and topics for ~89% of edits
const SAMPLE_URL = '/recordings/wiki-sample.ndjson.gz';

const STATUS_TEXT = {
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting…',
  error: 'Connection problem — retrying',
  closed: 'Paused',
  ended: 'Recording finished',
};

function readFeedSettings() {
  try {
    return { mode: 'live', extras: false, ...JSON.parse(localStorage.getItem(FEED_KEY) || '{}') };
  } catch {
    return { mode: 'live', extras: false };
  }
}

function fmtRate(n) {
  return n >= 10 ? Math.round(n).toString() : n.toFixed(1);
}

export class FeedController {
  /**
   * @param {object} opts
   * @param {import('../data/pipeline.js').FeedPipeline} opts.pipeline
   * @param {() => Set<string>} opts.getLangs
   * @param {string} opts.relayUrl  '' when no relay is configured
   * @param {string|null} opts.forcedMode  from ?source=
   * @param {(id: string) => HTMLElement} opts.$
   */
  constructor({ pipeline, getLangs, relayUrl, forcedMode, $ }) {
    this.pipeline = pipeline;
    this.getLangs = getLangs;
    this.relayUrl = relayUrl;
    this.$ = $;
    this.settings = readFeedSettings();
    if (forcedMode) this.settings.mode = forcedMode;
    this.recorder = new Recorder();
    this.recording = null; // parsed recording for replay
    this.source = null;
    this.relayFailed = false;
    this.status = 'connecting';
    this.bindUi();
  }

  save() {
    try {
      localStorage.setItem(FEED_KEY, JSON.stringify({ mode: this.settings.mode, extras: this.settings.extras }));
    } catch {
      // storage may be unavailable
    }
  }

  /** Which live transport "live" means right now. */
  get liveKind() {
    return this.relayUrl && !this.relayFailed ? 'relay' : 'direct';
  }

  // ---- sources ------------------------------------------------------------

  onRaw = (raw, info) => {
    if (this.recorder.active) this.recorder.addRaw(raw);
    this.pipeline.ingestRaw(raw, info);
  };

  onWire = (msg, info) => {
    if (this.recorder.active) this.recorder.addWire(msg);
    this.pipeline.ingestRelay(msg, info);
  };

  onStatus = (status) => {
    this.status = status;
    this.renderStatus();
  };

  async start() {
    await this.switchTo(this.settings.mode);
  }

  async switchTo(mode) {
    const generation = (this.generation = (this.generation || 0) + 1);
    this.source?.stop();
    this.source = null;
    this.pipeline.merger.drain();
    this.settings.mode = mode;
    this.$('source-select').value = mode;
    if (!this.getLangs().size) {
      this.onStatus('closed');
      this.renderControls();
      return;
    }

    const langs = () => [...this.getLangs()];
    let hold = 0;
    if (mode === 'live' && this.liveKind === 'relay') {
      this.source = new RelaySource({
        url: this.relayUrl,
        getLangs: langs,
        onMessage: this.onWire,
        onStatus: this.onStatus,
        onUnavailable: () => {
          console.warn('Relay unreachable; connecting to Wikimedia directly.');
          this.relayFailed = true;
          this.switchTo(this.settings.mode);
        },
      });
    } else if (mode === 'live' || mode === 'direct') {
      const streams = this.settings.extras ? [STREAMS.recentchange, ...DIRECT_EXTRA_STREAMS] : [STREAMS.recentchange];
      this.source = new EventStreamSource({ onEvent: this.onRaw, onStatus: this.onStatus, streams });
      hold = this.settings.extras ? HOLD_MS : 0;
    } else if (mode === 'sim') {
      this.source = new SimulatedSource({
        onEvent: this.onRaw, onStatus: this.onStatus, getLangs: langs, signals: () => this.settings.extras,
      });
      hold = this.settings.extras ? HOLD_MS : 0;
    } else if (mode === 'replay') {
      try {
        if (!this.recording) this.recording = await this.fetchRecording(SAMPLE_URL);
      } catch (err) {
        console.error(err);
        this.onStatus('error');
        return;
      }
      if (generation !== this.generation) return; // switched again while loading
      this.source = new ReplaySource({
        recording: this.recording, onEvent: this.onRaw, onMessage: this.onWire, onStatus: this.onStatus,
      });
      hold = this.recording.header.source === 'relay' ? 0 : HOLD_MS;
    }
    this.pipeline.setHold(hold);
    this.save();
    this.renderControls();
    this.source?.start();
  }

  async fetchRecording(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Could not load ${url}`);
    return readRecording(await res.arrayBuffer());
  }

  /** Languages changed. */
  languagesChanged() {
    if (!this.getLangs().size) {
      this.source?.stop();
      this.source = null;
      this.onStatus('closed');
      return;
    }
    if (!this.source) this.switchTo(this.settings.mode);
    else if (this.source.kind === 'relay') this.source.refresh();
  }

  // ---- UI -----------------------------------------------------------------

  bindUi() {
    const $ = this.$;
    const select = $('source-select');
    if (!this.relayUrl) {
      select.querySelector('option[value="direct"]').remove();
      select.querySelector('option[value="live"]').textContent = 'Live, direct from Wikimedia';
      if (this.settings.mode === 'direct') this.settings.mode = 'live';
    }
    select.addEventListener('change', () => {
      this.relayFailed = false; // choosing "Live" again retries the relay
      this.switchTo(select.value);
    });

    const extras = $('extras');
    extras.checked = this.settings.extras;
    extras.addEventListener('change', () => {
      this.settings.extras = extras.checked;
      this.switchTo(this.settings.mode);
    });

    const file = $('recording-file');
    $('load-recording').addEventListener('click', () => file.click());
    file.addEventListener('change', async () => {
      const f = file.files?.[0];
      if (!f) return;
      try {
        this.recording = await readRecording(await f.arrayBuffer());
        $('recording-name').textContent = `${f.name} (${Math.round(this.recording.durationMs / 1000)} s)`;
        await this.switchTo('replay');
      } catch (err) {
        $('recording-name').textContent = `Couldn't open that file: ${err.message}`;
      }
      file.value = '';
    });

    $('record').addEventListener('click', () => this.toggleRecording());
    setInterval(() => this.renderStats(), 2000);
  }

  async toggleRecording() {
    const button = this.$('record');
    if (!this.recorder.active) {
      const source = this.source?.kind === 'relay' ? 'relay' : 'direct';
      const streams = this.source?.streams || (source === 'relay' ? ['relay'] : [STREAMS.recentchange]);
      this.recorder.start({ source, langs: [...this.getLangs()], streams });
      button.textContent = '■ Stop and save';
      button.setAttribute('aria-pressed', 'true');
      return;
    }
    const { blob, name } = await this.recorder.stop();
    button.textContent = '● Record';
    button.setAttribute('aria-pressed', 'false');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    this.$('record-status').textContent = `Saved ${name} (${Math.max(1, Math.round(blob.size / 1024))} KB).`;
  }

  renderControls() {
    const mode = this.settings.mode;
    const direct = mode === 'direct' || (mode === 'live' && this.liveKind === 'direct') || mode === 'sim';
    this.$('extras-row').hidden = !direct;
    this.$('recording-name').hidden = mode !== 'replay';
    if (mode === 'replay' && !this.$('recording-name').textContent) {
      this.$('recording-name').textContent = 'Built-in sample: 90 s of real edits (Nov 2026)';
    }
    this.renderStatus();
  }

  statusLabel() {
    const mode = this.settings.mode;
    if (!this.getLangs().size) return 'Pick a language below';
    if (this.status !== 'open') return STATUS_TEXT[this.status] || this.status;
    if (mode === 'sim') return 'Simulated feed';
    if (mode === 'replay') return 'Playing a recording';
    return this.source?.kind === 'relay' ? 'Live' : 'Live (direct)';
  }

  renderStatus() {
    const el = this.$('status');
    el.textContent = this.statusLabel();
    el.dataset.state = this.status;
  }

  renderStats() {
    const s = this.pipeline.snapshot();
    const parts = [];
    const kind = this.source?.kind;
    if (kind === 'relay') parts.push('Via relay');
    else if (kind === 'direct') parts.push('Direct from Wikimedia');
    else if (kind === 'sim') parts.push('Simulated');
    else if (kind === 'replay') parts.push('Recording');
    if (kind === 'relay' || kind === 'direct') {
      parts.push(`receiving ${fmtRate(s.eventsPerSec)} events/s (≈ ${fmtRate(s.kbPerSec)} KB/s)`);
    }
    parts.push(`${fmtRate(s.editsPerSec)} article edits/s for your languages`);
    if ((kind === 'direct' || kind === 'relay') && s.delayMs !== null && s.delayMs >= 0 && s.delayMs < 60_000) {
      parts.push(`delay ${(s.delayMs / 1000).toFixed(1)} s`);
    }
    const c = s.coverage;
    if (c.risk || c.topics) parts.push(`revert risk on ${c.risk}%, topics on ${c.topics}%`);
    if (s.reverts) parts.push(`${s.reverts} ${s.reverts === 1 ? 'revert' : 'reverts'} so far`);
    if (s.stale) parts.push(`${s.stale} late events skipped`);
    this.$('feed-stats').textContent = parts.join(' · ');
    if (this.recorder.active) {
      this.$('record-status').textContent = `Recording… ${this.recorder.count.toLocaleString('en')} events`;
    }
  }
}
