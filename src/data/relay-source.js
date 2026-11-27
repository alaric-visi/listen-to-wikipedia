// Feed from our own relay (see relay/): already merged, filtered to the
// listener's languages, in the compact wire format. Falls back to the
// direct feed (via onUnavailable) if the relay can't be reached.

import { sseBytes } from './eventstreams.js';

const OPEN_TIMEOUT_MS = 8_000;

export class RelaySource {
  /**
   * @param {object} opts
   * @param {string} opts.url  relay base URL, e.g. https://relay.example.org
   * @param {() => string[]} opts.getLangs
   * @param {(msg: object, info: { live: true, bytes: number }) => void} opts.onMessage
   * @param {(status: string) => void} [opts.onStatus]
   * @param {() => void} [opts.onUnavailable]  relay never opened
   */
  constructor({ url, getLangs, onMessage, onStatus = () => {}, onUnavailable = () => {} }) {
    this.kind = 'relay';
    this.base = url.replace(/\/+$/, '');
    this.getLangs = getLangs;
    this.onMessage = onMessage;
    this.onStatus = onStatus;
    this.onUnavailable = onUnavailable;
    this.es = null;
    this.running = false;
    this.everOpened = false;
    this.langsKey = '';
  }

  feedUrl() {
    const langs = [...this.getLangs()].sort();
    this.langsKey = langs.join(',');
    return `${this.base}/feed?langs=${encodeURIComponent(this.langsKey)}`;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.open();
  }

  stop() {
    this.running = false;
    clearTimeout(this.openTimer);
    this.close();
    this.onStatus('closed');
  }

  /** Call when the language selection changes. */
  refresh() {
    if (!this.running) return;
    const next = [...this.getLangs()].sort().join(',');
    if (next !== this.langsKey) this.open();
  }

  open() {
    this.close();
    this.onStatus('connecting');
    const es = new EventSource(this.feedUrl());
    this.es = es;
    clearTimeout(this.openTimer);
    if (!this.everOpened) {
      this.openTimer = setTimeout(() => {
        if (this.running && !this.everOpened) this.giveUp();
      }, OPEN_TIMEOUT_MS);
    }
    es.onopen = () => {
      this.everOpened = true;
      clearTimeout(this.openTimer);
      this.onStatus('open');
    };
    es.onerror = () => {
      if (!this.running) return;
      if (!this.everOpened && es.readyState === EventSource.CLOSED) {
        this.giveUp();
        return;
      }
      this.onStatus('reconnecting');
    };
    es.onmessage = (msg) => {
      let data;
      try {
        data = JSON.parse(msg.data);
      } catch {
        return;
      }
      this.onMessage(data, { live: true, bytes: sseBytes(msg) });
    };
  }

  giveUp() {
    this.running = false;
    this.close();
    this.onUnavailable();
  }

  close() {
    if (this.es) {
      this.es.onopen = this.es.onerror = this.es.onmessage = null;
      this.es.close();
      this.es = null;
    }
  }
}
