// The data pipeline between a source and the app:
//
//   raw Wikimedia events ─► normalise ─► merge signals ─┐
//   relay messages ───────► decode ─────────────────────┼─► filter ─► 'edit' | 'silent' | 'newuser'
//                                                        └─► late signals ─► 'update'
//
// It also drops backlog that floods in after a reconnect, and keeps
// statistics about what is arriving (rates, bandwidth, delay, coverage).

import { normalizeEvent } from './normalize.js';
import { parseEnrichment, STREAMS } from './enrich.js';
import { Merger, applyEnrichment } from './merger.js';
import { decodeMessage } from './wire.js';
import { languageByWiki } from './languages.js';

export const STALE_MS = 30_000; // older than this (beyond the usual delay) = backlog
const RECENT_MS = 20_000;
const STATS_WINDOW_MS = 10_000;

/**
 * Typical feed delay, robust to a wrong system clock: we compare each
 * event's apparent delay with the smallest delay seen recently.
 */
export class DelayTracker {
  constructor() {
    this.baseline = null;
    this.windowMin = Infinity;
    this.windowStart = 0;
  }

  /** @returns {number} how far behind the usual delay this event is (ms) */
  observe(delayMs, now) {
    if (this.baseline === null) {
      this.baseline = delayMs;
      this.windowStart = now;
    }
    this.windowMin = Math.min(this.windowMin, delayMs);
    this.baseline = Math.min(this.baseline, delayMs);
    if (now - this.windowStart > 60_000) {
      // Let the baseline rise again if the clock or the feed shifted.
      this.baseline = this.windowMin;
      this.windowMin = Infinity;
      this.windowStart = now;
    }
    return delayMs - this.baseline;
  }
}

class RollingStats {
  constructor(now) {
    this.now = now;
    this.samples = []; // [time, stream, bytes, emitted]
    this.totals = { stale: 0, edits: 0, withRisk: 0, withTopics: 0, withRevertData: 0, reverts: 0 };
  }

  add(stream, bytes) {
    this.samples.push([this.now(), stream, bytes]);
    this.trim();
  }

  trim() {
    const cutoff = this.now() - STATS_WINDOW_MS;
    let i = 0;
    while (i < this.samples.length && this.samples[i][0] < cutoff) i++;
    if (i) this.samples.splice(0, i);
  }
}

export class FeedPipeline {
  /**
   * @param {object} opts
   * @param {() => { langs: Set<string>, tags: string[], debug?: boolean }} opts.getView
   * @param {number} [opts.holdMs] wait for extra signals (0 when none are subscribed)
   * @param {() => number} [opts.now]
   */
  constructor({ getView, holdMs = 0, now = () => Date.now() }) {
    this.getView = getView;
    this.now = now;
    this.handlers = {};
    this.recent = new Map();
    this.delay = new DelayTracker();
    this.stats = new RollingStats(now);
    this.emittedTimes = [];
    this.merger = new Merger({
      holdMs,
      now,
      onEmit: (edit) => this.route(edit),
      onUpdate: (edit, patch) => this.emit('update', edit, patch),
    });
  }

  on(type, fn) {
    (this.handlers[type] ||= []).push(fn);
    return this;
  }

  emit(type, ...args) {
    for (const fn of this.handlers[type] || []) fn(...args);
  }

  setHold(ms) {
    this.merger.holdMs = ms;
    if (ms <= 0) this.merger.drain();
  }

  /** Is this event so far behind that it's backlog after a reconnect? */
  isStale(eventTimeMs) {
    const now = this.now();
    if (!eventTimeMs) return false;
    const behind = this.delay.observe(now - eventTimeMs, now);
    if (behind > STALE_MS) {
      this.stats.totals.stale += 1;
      return true;
    }
    return false;
  }

  wants(edit) {
    return this.getView().langs.has(edit.langCode);
  }

  /** A raw event from Wikimedia (any of the streams in enrich.STREAMS). */
  ingestRaw(raw, { live = true, bytes = 0 } = {}) {
    const stream = raw?.meta?.stream || STREAMS.recentchange;
    this.stats.add(stream, bytes);
    if (stream === STREAMS.recentchange) {
      const edit = normalizeEvent(raw);
      if (!edit || !this.wants(edit)) return;
      const eventTime = raw.meta?.dt ? Date.parse(raw.meta.dt) : edit.time;
      if (live && this.isStale(eventTime)) return;
      this.merger.addEdit(edit);
      return;
    }
    const enr = parseEnrichment(raw);
    // Skip signals for wikis nobody is listening to, before they are held.
    if (enr && this.wantsWiki(enr.key.slice(0, enr.key.indexOf(':')))) this.merger.addEnrichment(enr);
  }

  wantsWiki(wiki) {
    const lang = languageByWiki(wiki);
    return Boolean(lang) && this.getView().langs.has(lang.code);
  }

  /** A compact message from the relay (already merged). */
  ingestRelay(msg, { live = true, bytes = 0 } = {}) {
    this.stats.add('relay', bytes);
    const m = decodeMessage(msg);
    if (!m) return;
    if (m.type === 'update') {
      const entry = this.recent.get(m.key);
      if (entry) {
        const patch = applyEnrichment(entry.edit, m.patch);
        if (Object.keys(patch).length) this.emit('update', entry.edit, patch);
      }
      return;
    }
    const { edit } = m;
    if (!this.wants(edit)) return;
    if (live && edit.kind !== 'newuser' && this.isStale(edit.time)) return;
    this.route(edit);
  }

  /** Call every ~100 ms: releases held edits and forgets old ones. */
  tick() {
    this.merger.flush();
    const cutoff = this.now() - RECENT_MS;
    for (const [k, r] of this.recent) {
      if (r.at >= cutoff) break;
      this.recent.delete(k);
    }
  }

  route(edit) {
    if (edit.key) this.recent.set(edit.key, { edit, at: this.now() });
    if (edit.kind === 'newuser') {
      this.emit('newuser', edit);
      return;
    }
    const view = this.getView();
    if (edit.ns !== 0 && !view.debug) return;
    if (edit.changeSize === null) return;

    const t = this.stats.totals;
    t.edits += 1;
    if (edit.risk !== null) t.withRisk += 1;
    if (edit.topics.length) t.withTopics += 1;
    if (edit.revert !== undefined) t.withRevertData += 1;
    if (edit.isRevert) t.reverts += 1;
    this.emittedTimes.push(this.now());

    const matches = view.tags.length === 0 || edit.hashtags.some((tag) => view.tags.includes(tag));
    this.emit(matches ? 'edit' : 'silent', edit);
  }

  /** A snapshot for the feed panel. */
  snapshot() {
    const now = this.now();
    this.stats.trim();
    const windowS = STATS_WINDOW_MS / 1000;
    const byStream = {};
    let bytes = 0;
    for (const [, stream, b] of this.stats.samples) {
      byStream[stream] = (byStream[stream] || 0) + 1;
      bytes += b;
    }
    this.emittedTimes = this.emittedTimes.filter((x) => now - x < STATS_WINDOW_MS);
    const t = this.stats.totals;
    const pct = (n) => (t.edits ? Math.round((100 * n) / t.edits) : 0);
    return {
      eventsPerSec: this.stats.samples.length / windowS,
      kbPerSec: bytes / 1024 / windowS,
      editsPerSec: this.emittedTimes.length / windowS,
      byStream: Object.fromEntries(Object.entries(byStream).map(([k, v]) => [k, v / windowS])),
      delayMs: this.delay.baseline,
      stale: t.stale,
      reverts: t.reverts,
      coverage: { risk: pct(t.withRisk), topics: pct(t.withTopics), revert: pct(t.withRevertData) },
      merger: { ...this.merger.stats },
    };
  }
}
