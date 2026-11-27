// Live feed straight from Wikimedia's public EventStreams service.
// Several streams can share one connection (comma-separated in the URL);
// each event says which stream it came from in meta.stream.
// https://wikitech.wikimedia.org/wiki/Event_Platform/EventStreams_HTTP_Service

import { STREAMS } from './enrich.js';

export const EVENTSTREAMS_BASE = 'https://stream.wikimedia.org/v2/stream/';

// Extra streams for the browser-direct mode. revision-tags-change carries
// revert tags more cheaply than page_change (~23 vs ~62 KB/s, Nov 2026).
export const DIRECT_EXTRA_STREAMS = [STREAMS.tags, STREAMS.risk, STREAMS.topics];

const STALE_AFTER_MS = 45_000; // reopen if nothing arrives for this long
const WATCHDOG_EVERY_MS = 5_000;

/** Approximate bytes on the wire for one SSE message. */
export function sseBytes(msg) {
  return msg.data.length + (msg.lastEventId ? msg.lastEventId.length : 0) + 24;
}

export class EventStreamSource {
  /**
   * @param {object} opts
   * @param {(raw: object, info: { live: true, bytes: number }) => void} opts.onEvent
   * @param {(status: string) => void} [opts.onStatus]
   * @param {string[]} [opts.streams]
   * @param {string} [opts.base]
   */
  constructor({ onEvent, onStatus = () => {}, streams = [STREAMS.recentchange], base = EVENTSTREAMS_BASE }) {
    this.kind = 'direct';
    this.onEvent = onEvent;
    this.onStatus = onStatus;
    this.streams = streams;
    this.base = base;
    this.es = null;
    this.lastMessageAt = 0;
    this.watchdog = null;
    this.running = false;
  }

  get url() {
    return this.base + this.streams.join(',');
  }

  setStreams(streams) {
    const changed = streams.join(',') !== this.streams.join(',');
    this.streams = streams;
    if (changed && this.running) this.open();
  }

  start() {
    if (this.running) return;
    if (typeof EventSource === 'undefined') {
      this.onStatus('error');
      return;
    }
    this.running = true;
    this.open();
    this.watchdog = setInterval(() => this.checkStale(), WATCHDOG_EVERY_MS);
  }

  stop() {
    this.running = false;
    clearInterval(this.watchdog);
    this.watchdog = null;
    this.closeSocket();
    this.onStatus('closed');
  }

  open() {
    this.closeSocket();
    this.onStatus('connecting');
    this.lastMessageAt = Date.now();
    const es = new EventSource(this.url);
    this.es = es;
    es.onopen = () => {
      this.lastMessageAt = Date.now();
      this.onStatus('open');
    };
    // EventSource reconnects by itself (sending Last-Event-ID so the
    // server resumes); any backlog that floods in is dropped downstream.
    es.onerror = () => {
      if (!this.running) return;
      this.onStatus(es.readyState === EventSource.CLOSED ? 'error' : 'reconnecting');
      if (es.readyState === EventSource.CLOSED) {
        setTimeout(() => this.running && this.es === es && this.open(), 5_000);
      }
    };
    es.onmessage = (msg) => {
      this.lastMessageAt = Date.now();
      let raw;
      try {
        raw = JSON.parse(msg.data);
      } catch {
        return;
      }
      // The stream occasionally emits canary events used for monitoring.
      if (raw?.meta?.domain === 'canary') return;
      this.onEvent(raw, { live: true, bytes: sseBytes(msg) });
    };
  }

  checkStale() {
    if (!this.running) return;
    if (Date.now() - this.lastMessageAt > STALE_AFTER_MS) {
      this.onStatus('reconnecting');
      this.open();
    }
  }

  closeSocket() {
    if (this.es) {
      this.es.onopen = this.es.onerror = this.es.onmessage = null;
      this.es.close();
      this.es = null;
    }
  }
}
