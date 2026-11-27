import http from 'node:http';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRelay } from '../relay/relay.mjs';
import { readSse } from '../relay/sse.mjs';
import { decodeMessage } from '../src/data/wire.js';

const live = JSON.parse(readFileSync(new URL('./fixtures/live-sample.json', import.meta.url)));

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

/** Read SSE messages from a URL until `until(messages)` is true. */
async function collect(url, until, timeoutMs = 5000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const res = await fetch(url, { signal: ac.signal });
  const messages = [];
  try {
    for await (const ev of readSse(res.body)) {
      messages.push({ event: ev.event, data: JSON.parse(ev.data) });
      if (until(messages)) break;
    }
  } catch (err) {
    if (err.name !== 'AbortError') throw err;
  } finally {
    clearTimeout(timer);
    ac.abort();
  }
  return { res, messages };
}

describe('relay (end to end over HTTP)', () => {
  let upstream;
  let relayServer;
  let relay;
  let base;
  let upstreamRequests = [];

  beforeAll(async () => {
    // A fake EventStreams: sends the real fixtures with fresh timestamps
    // once a listener is connected, then a canary, then stays open.
    upstream = http.createServer((req, res) => {
      upstreamRequests.push({ url: req.url, ua: req.headers['user-agent'] });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': hello\n\n');
      const send = () => {
        if (!relay || relay.snapshot().listeners === 0) {
          setTimeout(send, 20);
          return;
        }
        const now = Date.now();
        live.forEach((raw, i) => {
          const fresh = { ...raw, meta: { ...raw.meta, dt: new Date(now - 800).toISOString() } };
          res.write(`id: [{"offset":${i}}]\ndata: ${JSON.stringify(fresh)}\n\n`);
        });
        res.write(`data: ${JSON.stringify({ meta: { domain: 'canary', stream: 'mediawiki.recentchange' } })}\n\n`);
      };
      send();
    });
    const upPort = await listen(upstream);
    relay = createRelay({
      upstreamBase: `http://127.0.0.1:${upPort}/v2/stream/`,
      holdMs: 200,
      maxPerIp: 3,
      statsLogMs: 0,
      allowedOrigins: ['https://example.netlify.app'],
      userAgent: 'l2w-relay-test/1.0 (test)',
      log: { info() {}, warn() {} },
    });
    relayServer = http.createServer(relay.handleRequest);
    base = `http://127.0.0.1:${await listen(relayServer)}`;
    relay.start();
  });

  afterAll(() => {
    relay.stop();
    relayServer.close();
    upstream.closeAllConnections?.();
    upstream.close();
  });

  it('subscribes upstream once, with a User-Agent, to the composed streams', async () => {
    await new Promise((r) => setTimeout(r, 100));
    expect(upstreamRequests).toHaveLength(1);
    expect(upstreamRequests[0].url).toBe('/v2/stream/mediawiki.recentchange,mediawiki.page_change.v1,mediawiki.page_revert_risk_prediction_change.v1,mediawiki.page_outlink_topic_prediction_change.v1');
    expect(upstreamRequests[0].ua).toBe('l2w-relay-test/1.0 (test)');
  });

  it('sends a listener merged edits for their languages only', async () => {
    const { res, messages } = await collect(`${base}/feed?langs=en`, (m) => m.some((x) => x.data.k === 'e'));
    expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
    expect(messages[0].event).toBe('hello');
    const editMsg = messages.find((x) => x.data.k === 'e').data;
    // The real edit, merged with its page_change and revert-risk events.
    expect(editMsg).toMatchObject({ w: 'enwiki', r: 1388177877, t: 'Cow Belles', s: -55, rv: 'manual', rx: 1, rk: 0.825, ec: 1052, tmp: 1 });
    expect(JSON.stringify(editMsg).length).toBeLessThan(200);
    const { edit } = decodeMessage(editMsg);
    expect(edit).toMatchObject({ isRevert: true, isAnon: true, risk: 0.825, langCode: 'en' });
    // No French article, no talk page, no canary.
    expect(messages.some((x) => x.data.w === 'frwiki')).toBe(false);
  });

  it('only sends French to a French listener', async () => {
    // Fresh upstream events only flow to listeners connected at the time,
    // so drive the relay directly for this one.
    const got = collect(`${base}/feed?langs=fr`, (m) => m.some((x) => x.data.k === 'n'));
    await new Promise((r) => setTimeout(r, 100));
    const fr = live.find((e) => e.wiki === 'frwiki');
    relay.ingest({ ...fr, meta: { ...fr.meta, dt: new Date(Date.now() - 800).toISOString() } });
    const { messages } = await got;
    const n = messages.find((x) => x.data.k === 'n').data;
    expect(n).toMatchObject({ w: 'frwiki', t: 'Fashion Freak Show', s: 13900 });
  });

  it('checks the origin, the language list and health', async () => {
    const ok = await fetch(`${base}/health`, { headers: { Origin: 'https://example.netlify.app' } });
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://example.netlify.app');
    const health = await ok.json();
    expect(health.upstream.connected).toBe(true);
    expect(health.upstream.events).toBeGreaterThanOrEqual(8);

    const other = await fetch(`${base}/health`, { headers: { Origin: 'https://evil.example' } });
    expect(other.headers.get('access-control-allow-origin')).toBeNull();

    const bad = await fetch(`${base}/feed?langs=xx`);
    expect(bad.status).toBe(400);

    const liveness = await fetch(`${base}/live`);
    expect(liveness.status).toBe(200);
    expect(health.memoryMb.rss).toBeGreaterThan(0);
  });

  it('limits connections per address and reports listeners by language', async () => {
    const opened = [];
    for (let i = 0; i < 3; i++) {
      const ac = new AbortController();
      const res = await fetch(`${base}/feed?langs=en,de`, { signal: ac.signal });
      expect(res.status).toBe(200);
      opened.push(ac);
    }
    const refused = await fetch(`${base}/feed?langs=en`);
    expect(refused.status).toBe(429);
    const h = await (await fetch(`${base}/health`)).json();
    expect(h.listenersByLanguage).toMatchObject({ en: 3, de: 3 });
    expect(h.refusedPerAddress).toBe(1);
    for (const ac of opened) ac.abort();
    await new Promise((r) => setTimeout(r, 100));
    const after = await fetch(`${base}/feed?langs=en`);
    expect(after.status).toBe(200);
    await after.body.cancel();
  });

  it('ignores a spoofed Fly-Client-IP header when not behind Fly', async () => {
    const tries = [];
    for (let i = 0; i < 4; i++) {
      tries.push(await fetch(`${base}/feed?langs=fr`, { headers: { 'Fly-Client-IP': `10.0.0.${i}` } }));
    }
    expect(tries.map((r) => r.status)).toContain(429);
    for (const r of tries) if (r.status === 200) await r.body.cancel();
  });
});
