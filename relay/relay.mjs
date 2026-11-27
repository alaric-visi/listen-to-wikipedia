// The relay: one upstream connection to Wikimedia EventStreams (several
// streams composed), merged into compact edits once, then fanned out to
// listeners over SSE, each receiving only the languages they asked for.
//
// Measured Nov 2026: upstream ~150 KB/s for recentchange + page_change +
// revert risk + topics; a listener on English Wikipedia gets ~0.5 KB/s.

import { readSse } from './sse.mjs';
import { normalizeEvent } from '../src/data/normalize.js';
import { parseEnrichment, STREAMS } from '../src/data/enrich.js';
import { Merger } from '../src/data/merger.js';
import { DelayTracker, STALE_MS } from '../src/data/pipeline.js';
import { encodeEdit, encodeUpdate } from '../src/data/wire.js';
import { LANGUAGES, languageByCode, languageByWiki } from '../src/data/languages.js';

export const DEFAULT_STREAMS = [STREAMS.recentchange, STREAMS.pageChange, STREAMS.risk, STREAMS.topics];
const VERSION = 1;

export function createRelay({
  upstreamBase = 'https://stream.wikimedia.org/v2/stream/',
  streams = DEFAULT_STREAMS,
  holdMs = 1500,
  allowedOrigins = ['*'],
  maxClients = 2000,
  userAgent = 'listen-to-wikipedia-relay/1.0',
  heartbeatMs = 20_000,
  staleUpstreamMs = 60_000,
  maxPerIp = 8,
  trustProxy = false, // read the client address from Fly-Client-IP (only behind Fly's proxy)
  statsLogMs = 10 * 60_000,
  log = console,
  now = () => Date.now(),
} = {}) {
  const clients = new Set(); // { res, langs: Set, ip }
  const perIp = new Map();
  const delay = new DelayTracker();
  const stats = {
    startedAt: now(),
    upstream: { connected: false, connects: 0, lastEventAt: 0, events: 0, bytes: 0, stale: 0, lastError: null },
    sent: 0,
    connectionsTotal: 0,
    refusedPerIp: 0,
  };
  let lastEventId = null;
  let abort = null;
  let running = false;
  let timers = [];

  const broadcast = (langCode, msg) => {
    const line = `data: ${JSON.stringify(msg)}\n\n`;
    for (const c of clients) {
      if (!c.langs.has(langCode)) continue;
      if (c.res.writableLength > 1_000_000) {
        c.res.destroy(); // a listener that can't keep up
        continue;
      }
      c.res.write(line);
      stats.sent += 1;
    }
  };

  const merger = new Merger({
    holdMs,
    now,
    onEmit: (edit) => broadcast(edit.langCode, encodeEdit(edit)),
    onUpdate: (edit, patch) => {
      const msg = encodeUpdate(edit, patch);
      if (Object.keys(msg).length > 3) broadcast(edit.langCode, msg);
    },
  });

  function ingest(raw) {
    stats.upstream.events += 1;
    const stream = raw?.meta?.stream;
    if (stream === STREAMS.recentchange) {
      const edit = normalizeEvent(raw);
      if (!edit) return;
      if (edit.kind !== 'newuser' && (edit.ns !== 0 || edit.changeSize === null)) return;
      const t = raw.meta?.dt ? Date.parse(raw.meta.dt) : edit.time;
      if (delay.observe(now() - t, now()) > STALE_MS) {
        stats.upstream.stale += 1;
        return;
      }
      merger.addEdit(edit);
      return;
    }
    const enr = parseEnrichment(raw);
    // Only wikis in the app's language list.
    if (enr && languageByWiki(enr.key.slice(0, enr.key.indexOf(':')))) merger.addEnrichment(enr);
  }

  async function connectUpstream() {
    let backoff = 1000;
    while (running) {
      abort = new AbortController();
      const url = upstreamBase + streams.join(',');
      try {
        const headers = { Accept: 'text/event-stream', 'User-Agent': userAgent };
        if (lastEventId) headers['Last-Event-ID'] = lastEventId;
        const res = await fetch(url, { headers, signal: abort.signal });
        if (!res.ok || !res.body) throw new Error(`upstream HTTP ${res.status}`);
        stats.upstream.connected = true;
        stats.upstream.connects += 1;
        stats.upstream.lastEventAt = now();
        log.info?.(`[relay] connected to ${url}`);
        backoff = 1000;
        for await (const ev of readSse(res.body)) {
          stats.upstream.lastEventAt = now();
          stats.upstream.bytes += ev.data.length;
          if (ev.id) lastEventId = ev.id;
          let raw;
          try {
            raw = JSON.parse(ev.data);
          } catch {
            continue;
          }
          if (raw?.meta?.domain === 'canary') continue;
          ingest(raw);
        }
        throw new Error('upstream closed');
      } catch (err) {
        stats.upstream.connected = false;
        if (!running) return;
        stats.upstream.lastError = String(err.message || err);
        log.warn?.(`[relay] upstream: ${stats.upstream.lastError}; retrying in ${backoff} ms`);
        await new Promise((r) => setTimeout(r, backoff));
        backoff = Math.min(backoff * 2, 30_000);
      }
    }
  }

  function corsOrigin(req) {
    if (allowedOrigins.includes('*')) return '*';
    const origin = req.headers.origin;
    return origin && allowedOrigins.includes(origin) ? origin : null;
  }

  function clientIp(req) {
    const forwarded = trustProxy ? req.headers['fly-client-ip'] : null;
    return (typeof forwarded === 'string' && forwarded) || req.socket.remoteAddress || 'unknown';
  }

  function handleFeed(req, res, url) {
    if ((url.searchParams.get('langs') || '').length > 400) {
      res.writeHead(414, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Language list too long.\n');
      return;
    }
    const langs = new Set(
      (url.searchParams.get('langs') || '').split(',').map((s) => s.trim()).filter((c) => languageByCode(c)),
    );
    const origin = corsOrigin(req);
    const base = { 'Cache-Control': 'no-cache, no-transform', Vary: 'Origin' };
    if (origin) base['Access-Control-Allow-Origin'] = origin;
    if (!langs.size) {
      res.writeHead(400, { ...base, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Pass ?langs=en,de (codes from the app\'s language list).\n');
      return;
    }
    if (clients.size >= maxClients) {
      res.writeHead(503, { ...base, 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '30' });
      res.end('Too many listeners right now.\n');
      return;
    }
    const ip = clientIp(req);
    if ((perIp.get(ip) || 0) >= maxPerIp) {
      stats.refusedPerIp += 1;
      res.writeHead(429, { ...base, 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '30' });
      res.end('Too many connections from this address.\n');
      return;
    }
    perIp.set(ip, (perIp.get(ip) || 0) + 1);
    res.writeHead(200, {
      ...base,
      'Content-Type': 'text/event-stream; charset=utf-8',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`retry: 3000\nevent: hello\ndata: ${JSON.stringify({ version: VERSION, langs: [...langs] })}\n\n`);
    const client = { res, langs, ip };
    clients.add(client);
    stats.connectionsTotal += 1;
    req.on('close', () => {
      clients.delete(client);
      const n = (perIp.get(ip) || 1) - 1;
      if (n <= 0) perIp.delete(ip);
      else perIp.set(ip, n);
    });
  }

  function snapshot() {
    const t = now();
    const uptimeSec = Math.max(1, Math.round((t - stats.startedAt) / 1000));
    const byLang = {};
    for (const c of clients) for (const l of c.langs) byLang[l] = (byLang[l] || 0) + 1;
    const mem = typeof process !== 'undefined' ? process.memoryUsage() : null;
    return {
      ok: stats.upstream.connected && t - stats.upstream.lastEventAt < staleUpstreamMs,
      version: VERSION,
      uptimeSec,
      listeners: clients.size,
      listenersByLanguage: byLang,
      addresses: perIp.size,
      connectionsTotal: stats.connectionsTotal,
      refusedPerAddress: stats.refusedPerIp,
      upstream: {
        ...stats.upstream,
        eventsPerSec: Math.round((stats.upstream.events / uptimeSec) * 10) / 10,
        lastEventAgoMs: stats.upstream.lastEventAt ? t - stats.upstream.lastEventAt : null,
        streams,
      },
      merger: merger.stats,
      messagesSent: stats.sent,
      memoryMb: mem ? { rss: Math.round(mem.rss / 1048576), heapUsed: Math.round(mem.heapUsed / 1048576) } : null,
    };
  }

  /** Node http request handler. */
  function handleRequest(req, res) {
    const url = new URL(req.url, 'http://relay');
    if (req.method === 'OPTIONS') {
      const origin = corsOrigin(req);
      res.writeHead(204, origin ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Last-Event-ID' } : {});
      res.end();
      return;
    }
    if (url.pathname === '/feed') return handleFeed(req, res, url);
    if (url.pathname === '/live') {
      // Liveness for the host's health checks: the process is up. (Use
      // /health to see whether Wikimedia is connected.)
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('ok\n');
      return;
    }
    if (url.pathname === '/health') {
      const body = snapshot();
      const origin = corsOrigin(req);
      res.writeHead(body.ok ? 200 : 503, {
        'Content-Type': 'application/json',
        ...(origin ? { 'Access-Control-Allow-Origin': origin } : {}),
      });
      res.end(JSON.stringify(body));
      return;
    }
    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`Listen to Wikipedia relay. Languages: ${LANGUAGES.map((l) => l.code).join(', ')}.\nGET /feed?langs=en,de  ·  GET /health  ·  GET /live\n`);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found\n');
  }

  function start() {
    if (running) return;
    running = true;
    connectUpstream();
    timers.push(setInterval(() => merger.flush(), 100));
    timers.push(setInterval(() => {
      for (const c of clients) c.res.write(': ping\n\n');
    }, heartbeatMs));
    // One line of stats now and then, for `fly logs`.
    if (statsLogMs > 0) {
      timers.push(setInterval(() => {
        const h = snapshot();
        log.info?.(`[relay] stats ${JSON.stringify({
          ok: h.ok, listeners: h.listeners, addresses: h.addresses, upstreamEventsPerSec: h.upstream.eventsPerSec,
          upstreamConnects: h.upstream.connects, stale: h.upstream.stale, sent: h.messagesSent, memoryMb: h.memoryMb,
        })}`);
      }, statsLogMs));
    }
    // Reconnect if the upstream goes quiet without closing.
    timers.push(setInterval(() => {
      if (stats.upstream.connected && now() - stats.upstream.lastEventAt > staleUpstreamMs) {
        log.warn?.('[relay] upstream silent; reconnecting');
        abort?.abort();
      }
    }, 5_000));
  }

  function stop() {
    running = false;
    abort?.abort();
    for (const t of timers) clearInterval(t);
    timers = [];
    for (const c of clients) c.res.end();
    clients.clear();
  }

  return { handleRequest, start, stop, snapshot, ingest, merger };
}
