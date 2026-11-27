import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { parseEnrichment, parsePageChange, parseRevertRisk, parseTagsChange, parseTopics, STREAMS, topicParts } from '../src/data/enrich.js';
import { Merger } from '../src/data/merger.js';
import { normalizeEvent } from '../src/data/normalize.js';
import { decodeMessage, encodeEdit, encodeUpdate } from '../src/data/wire.js';
import { DelayTracker, FeedPipeline } from '../src/data/pipeline.js';
import { parseRecording, Recorder } from '../src/data/recording.js';

// Real events captured from stream.wikimedia.org (Nov 2026), trimmed.
// The edit, its revert tag, its page_change and its revert-risk score are
// all the same revision: enwiki:1388177877.
const live = JSON.parse(readFileSync(new URL('./fixtures/live-sample.json', import.meta.url)));
const byStream = (s, pred = () => true) => live.find((e) => e.meta.stream === s && pred(e));
const rcEdit = byStream(STREAMS.recentchange, (e) => e.type === 'edit');
const rcNew = byStream(STREAMS.recentchange, (e) => e.type === 'new');
const rcSignup = byStream(STREAMS.recentchange, (e) => e.type === 'log');
const tags = byStream(STREAMS.tags);
const pageChangeRevert = byStream(STREAMS.pageChange, (e) => e.revision.revert);
const pageChangePlain = byStream(STREAMS.pageChange, (e) => !e.revision.revert);
const risk = byStream(STREAMS.risk);
const topics = byStream(STREAMS.topics);

function clock(start = 1_000_000) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}

describe('parsing extra signals (real events)', () => {
  it('reads revert tags and editor experience from revision-tags-change', () => {
    expect(parseTagsChange(tags)).toEqual({
      key: 'enwiki:1388177877',
      revert: { method: 'manual' },
      editor: { editCount: 1052, isBot: false, registeredAt: '2026-11-04T02:09:34Z' },
    });
  });

  it('reads revert details and temporary-account status from page_change', () => {
    expect(parsePageChange(pageChangeRevert)).toMatchObject({
      key: 'enwiki:1388177877',
      revert: { method: 'manual', exact: true },
      editor: { editCount: 1052, isTemp: true, isBot: false },
    });
    expect(parsePageChange(pageChangePlain).revert).toBeNull();
  });

  it('reads revert risk and topics', () => {
    expect(parseRevertRisk(risk)).toEqual({ key: 'enwiki:1388177877', risk: 0.825 });
    expect(parseTopics(topics)).toEqual({
      key: 'enwiki:1388177874',
      topics: ['Culture.Sports', 'Geography.Regions.Americas.South_America'],
    });
    expect(topicParts('Geography.Regions.Americas.South_America')).toEqual({ area: 'Geography', topic: 'South America' });
    expect(topicParts('Culture.Biography.Biography*')).toEqual({ area: 'Culture', topic: 'Biography' });
  });

  it('dispatches by stream name and ignores recentchange', () => {
    expect(parseEnrichment(risk).risk).toBe(0.825);
    expect(parseEnrichment(rcEdit)).toBeNull();
  });

  it('normalises the real edit, sign-up and new article', () => {
    const edit = normalizeEvent(rcEdit);
    expect(edit).toMatchObject({ key: 'enwiki:1388177877', changeSize: -55, isAnon: true, kind: 'edit', revert: undefined });
    expect(normalizeEvent(rcNew)).toMatchObject({ kind: 'new', langCode: 'fr', changeSize: 13900 });
    expect(normalizeEvent(rcSignup)).toMatchObject({ kind: 'newuser', langCode: 'en', user: 'Munnaptkbd' });
  });
});

describe('Merger', () => {
  it('joins signals that arrive before and after the edit, within the hold', () => {
    const now = clock();
    const emitted = [];
    const m = new Merger({ holdMs: 1500, now, onEmit: (e) => emitted.push(e) });
    // In the real capture the revert tag arrived 36 ms before the edit.
    m.addEnrichment(parseTagsChange(tags));
    now.advance(36);
    m.addEdit(normalizeEvent(rcEdit));
    now.advance(70);
    m.addEnrichment(parsePageChange(pageChangeRevert));
    now.advance(130);
    m.addEnrichment(parseRevertRisk(risk));
    m.flush();
    expect(emitted).toHaveLength(0); // still holding
    now.advance(1400);
    m.flush();
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      isRevert: true,
      revert: { method: 'manual', exact: true },
      risk: 0.825,
      editor: { editCount: 1052, isTemp: true },
    });
    expect(m.stats).toMatchObject({ early: 1, onTime: 2, late: 0 });
  });

  it('passes late signals on as updates', () => {
    const now = clock();
    const updates = [];
    const m = new Merger({ holdMs: 500, now, onEmit: () => {}, onUpdate: (e, p) => updates.push(p) });
    m.addEdit(normalizeEvent(rcEdit));
    now.advance(600);
    m.flush();
    m.addEnrichment(parseRevertRisk(risk));
    expect(updates).toEqual([{ risk: 0.825 }]);
  });

  it('does not let a later "not a revert" override a revert tag', () => {
    const now = clock();
    const out = [];
    const m = new Merger({ holdMs: 100, now, onEmit: (e) => out.push(e) });
    m.addEdit(normalizeEvent(rcEdit));
    m.addEnrichment(parseTagsChange(tags));
    m.addEnrichment({ key: 'enwiki:1388177877', revert: null });
    now.advance(200);
    m.flush();
    expect(out[0].isRevert).toBe(true);
  });

  it('marks keyword-looking summaries as not reverts when the data says so', () => {
    const now = clock();
    const out = [];
    const m = new Merger({ holdMs: 100, now, onEmit: (e) => out.push(e) });
    m.addEdit(normalizeEvent({ ...rcEdit, comment: 'revert spacing in the infobox' }));
    expect(m.pending.size).toBe(1);
    m.addEnrichment({ key: 'enwiki:1388177877', revert: null });
    now.advance(200);
    m.flush();
    expect(out[0].isRevert).toBe(false);
  });

  it('passes edits straight through when nothing is being merged', () => {
    const out = [];
    const m = new Merger({ holdMs: 0, onEmit: (e) => out.push(e) });
    m.addEdit(normalizeEvent(rcEdit));
    expect(out).toHaveLength(1);
  });

  it('forgets signals whose edit never arrives', () => {
    const now = clock();
    const m = new Merger({ holdMs: 100, earlyMs: 1000, now, onEmit: () => {} });
    m.addEnrichment(parseTopics(topics));
    now.advance(1500);
    m.flush();
    expect(m.early.size).toBe(0);
    expect(m.stats.orphan).toBe(1);
  });
});

describe('wire format (relay -> browser)', () => {
  it('round-trips a merged edit compactly', () => {
    const edit = normalizeEvent(rcEdit);
    Object.assign(edit, { revert: { method: 'manual', exact: true }, isRevert: true, risk: 0.825, topics: ['Culture.Sports'], editor: { editCount: 1052, isTemp: true } });
    const wire = encodeEdit(edit);
    expect(JSON.stringify(wire).length).toBeLessThan(260);
    const { edit: back } = decodeMessage(JSON.parse(JSON.stringify(wire)));
    for (const k of ['key', 'title', 'changeSize', 'user', 'isAnon', 'isRevert', 'risk', 'url', 'userUrl', 'langCode']) {
      expect(back[k]).toEqual(edit[k]);
    }
    expect(back.revert).toEqual({ method: 'manual', exact: true });
    expect(back.topics).toEqual(['Culture.Sports']);
    expect(back.editor).toEqual({ editCount: 1052, isTemp: true });
  });

  it('keeps "unknown", "no" and "guessed" revert states apart', () => {
    const plain = normalizeEvent(rcEdit);
    expect(decodeMessage(encodeEdit(plain)).edit.revert).toBeUndefined();
    const no = { ...plain, revert: null, isRevert: false };
    expect(decodeMessage(encodeEdit(no)).edit.revert).toBeNull();
    const guessed = normalizeEvent({ ...rcEdit, comment: 'Undid revision 1 by X' });
    const back = decodeMessage(encodeEdit(guessed)).edit;
    expect(back.revert).toBeUndefined();
    expect(back.isRevert).toBe(true);
  });

  it('round-trips sign-ups and late updates', () => {
    const signup = normalizeEvent(rcSignup);
    expect(decodeMessage(encodeEdit(signup)).edit).toMatchObject({ kind: 'newuser', user: 'Munnaptkbd', langCode: 'en' });
    const update = decodeMessage(encodeUpdate(normalizeEvent(rcEdit), { risk: 0.825 }));
    expect(update).toEqual({ type: 'update', key: 'enwiki:1388177877', patch: { risk: 0.825 } });
  });
});

describe('FeedPipeline', () => {
  const view = (over = {}) => () => ({ langs: new Set(['en']), tags: [], ...over });

  it('filters by language, namespace and tags, and merges signals', () => {
    const now = clock();
    const p = new FeedPipeline({ getView: view(), holdMs: 1000, now });
    const got = { edit: [], silent: [], newuser: [] };
    p.on('edit', (e) => got.edit.push(e)).on('silent', (e) => got.silent.push(e)).on('newuser', (e) => got.newuser.push(e));
    for (const raw of live) p.ingestRaw(raw, { live: false });
    now.advance(1100);
    p.tick();
    expect(got.edit.map((e) => e.title)).toEqual(['Cow Belles']); // French article, talk page dropped
    expect(got.edit[0].risk).toBe(0.825);
    expect(got.newuser).toHaveLength(1);
    expect(p.snapshot().coverage).toEqual({ risk: 100, topics: 0, revert: 100 });
  });

  it('turns edits without the listened-for hashtag into silent ones', () => {
    const p = new FeedPipeline({ getView: view({ tags: ['1lib1ref'] }) });
    const silent = [];
    p.on('silent', (e) => silent.push(e));
    p.ingestRaw(rcEdit, { live: false });
    expect(silent).toHaveLength(1);
  });

  it('drops backlog that floods in after a reconnect, whatever the clock says', () => {
    // The listener's clock is 10 minutes fast: every event looks 10 min old.
    const skew = 10 * 60_000;
    const base = Date.parse('2026-11-26T22:44:18.822Z');
    const now = clock(base + skew + 800);
    const p = new FeedPipeline({ getView: view(), now });
    const out = [];
    p.on('edit', (e) => out.push(e));
    p.ingestRaw(rcEdit); // live, normal delay -> kept
    now.advance(60_000);
    const old = { ...rcEdit, meta: { ...rcEdit.meta, dt: new Date(base - 120_000).toISOString() }, revision: { old: 1, new: 2 } };
    p.ingestRaw(old); // 2 minutes behind the usual delay -> backlog
    expect(out).toHaveLength(1);
    expect(p.snapshot().stale).toBe(1);
  });

  it('accepts relay messages and applies late updates', () => {
    const p = new FeedPipeline({ getView: view() });
    const edits = [];
    const updates = [];
    p.on('edit', (e) => edits.push(e)).on('update', (e, patch) => updates.push(patch));
    const edit = normalizeEvent(rcEdit);
    p.ingestRelay(encodeEdit(edit), { live: false });
    p.ingestRelay(encodeUpdate(edit, { topics: ['Culture.Sports'] }), { live: false });
    expect(edits).toHaveLength(1);
    expect(updates).toEqual([{ topics: ['Culture.Sports'] }]);
    expect(edits[0].topics).toEqual(['Culture.Sports']);
  });
});

describe('DelayTracker', () => {
  it('measures delay relative to the usual delay', () => {
    const d = new DelayTracker();
    expect(d.observe(900, 0)).toBe(0);
    expect(d.observe(700, 1)).toBe(0);
    expect(d.observe(1700, 2)).toBe(1000);
  });
});

describe('recordings', () => {
  it('parses the bundled real recording', () => {
    const text = gunzipSync(readFileSync(new URL('../public/recordings/wiki-sample.ndjson.gz', import.meta.url))).toString('utf8');
    const rec = parseRecording(text);
    expect(rec.header.source).toBe('direct');
    expect(rec.entries.length).toBeGreaterThan(900);
    expect(rec.durationMs).toBe(90000);
  });

  it('replays the real recording through the pipeline with merged signals', () => {
    const text = gunzipSync(readFileSync(new URL('../public/recordings/wiki-sample.ndjson.gz', import.meta.url))).toString('utf8');
    const rec = parseRecording(text);
    const now = clock(0);
    const p = new FeedPipeline({ getView: () => ({ langs: new Set(['en', 'de', 'fr', 'es', 'ja', 'it']), tags: [] }), holdMs: 1500, now });
    const edits = [];
    p.on('edit', (e) => edits.push(e));
    for (const entry of rec.entries) {
      now.advance(entry.t - now()); // play in recorded time
      p.ingestRaw(entry.e, { live: false });
      p.tick();
    }
    now.advance(2000);
    p.tick();
    expect(edits.length).toBeGreaterThan(200);
    const withRisk = edits.filter((e) => e.risk !== null).length / edits.length;
    const withTopics = edits.filter((e) => e.topics.length).length / edits.length;
    // Most article edits get a risk score and topics within the 1.5 s hold.
    expect(withRisk).toBeGreaterThan(0.6);
    expect(withTopics).toBeGreaterThan(0.5);
    expect(edits.some((e) => e.revert)).toBe(true);
  });

  it('records and reads back', async () => {
    const now = clock(0);
    const r = new Recorder({ now });
    r.start({ source: 'direct', langs: ['en'] });
    r.addRaw(rcEdit);
    now.advance(250);
    r.addRaw(risk);
    now.advance(100);
    const { blob } = await r.stop();
    const text = await blob.text().catch(async () => Buffer.from(await blob.arrayBuffer()).toString());
    const parsed = parseRecording(text.startsWith('{') ? text : gunzipSync(Buffer.from(await blob.arrayBuffer())).toString());
    expect(parsed.entries.map((e) => e.t)).toEqual([0, 250]);
    expect(parsed.durationMs).toBe(350);
  });
});
