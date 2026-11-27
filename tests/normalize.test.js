import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isAnonymousUser, normalizeEvent, parseHashtags, looksLikeRevert } from '../src/data/normalize.js';
import { createSimulator } from '../src/data/simulator.js';

// Hand-written events in the EventStreams recentchange format.
const fixtures = JSON.parse(readFileSync(new URL('./fixtures/recentchange.json', import.meta.url)))
  .filter((e) => e.meta?.domain !== 'canary'); // canaries are dropped by the stream client


describe('isAnonymousUser', () => {
  it('recognises temporary accounts', () => {
    expect(isAnonymousUser('~2026-93757-24')).toBe(true);
    expect(isAnonymousUser('~2025-1234-5')).toBe(true);
  });
  it('recognises IP addresses', () => {
    expect(isAnonymousUser('192.168.1.1')).toBe(true);
    expect(isAnonymousUser('2001:558:6033:77:453B:B384:FEF:E2D9')).toBe(true);
    expect(isAnonymousUser('::1')).toBe(true);
  });
  it('treats registered names as registered', () => {
    expect(isAnonymousUser('Slaporte')).toBe(false);
    expect(isAnonymousUser('Édouard')).toBe(false);
    expect(isAnonymousUser('~Tilde fan')).toBe(false);
    expect(isAnonymousUser('')).toBe(false);
    expect(isAnonymousUser('999.1.1.1')).toBe(false);
  });
});

describe('parseHashtags', () => {
  it('finds hashtags, including non-Latin and full-width #', () => {
    expect(parseHashtags('copyedit #1Lib1Ref and #Wikipédia ＃日本')).toEqual(['1lib1ref', 'wikipédia', '日本']);
  });
  it('ignores # inside words and section links', () => {
    expect(parseHashtags('see Foo#Bar')).toEqual([]);
    expect(parseHashtags('')).toEqual([]);
  });
});

describe('looksLikeRevert', () => {
  it('spots common revert summaries', () => {
    expect(looksLikeRevert('Reverted edits by X to last version by Y')).toBe(true);
    expect(looksLikeRevert('Undid revision 123 by Foo')).toBe(true);
    expect(looksLikeRevert('rv vandalism')).toBe(true);
    expect(looksLikeRevert('Added reverb pedal to gear list')).toBe(false);
  });
});

describe('normalizeEvent on EventStreams-format fixtures', () => {
  it('skips wikis we do not serve, autocreates, logs and categorisation', () => {
    const kept = fixtures.map(normalizeEvent).filter(Boolean);
    expect(kept.map((e) => `${e.kind}:${e.langCode}`)).toEqual([
      'new:wikidata', 'newuser:en', 'newuser:de', 'edit:en',
    ]);
    // The talk-page edit is kept here; the app drops non-article namespaces.
    expect(kept[3].ns).toBe(1);
  });

  it('turns a Wikidata page creation into a "new" edit', () => {
    const raw = fixtures.find((e) => e.type === 'new' && e.wiki === 'wikidatawiki');
    const edit = normalizeEvent(raw);
    expect(edit).toMatchObject({
      kind: 'new', langCode: 'wikidata', isNew: true, ns: 0, changeSize: raw.length.new,
    });
    expect(edit.url).toBe(`https://www.wikidata.org/w/index.php?oldid=${raw.revision.new}`);
    expect(edit.userUrl.startsWith('https://www.wikidata.org/wiki/User:')).toBe(true);
  });

  it('maps sign-ups from auth.wikimedia.org back to their wiki', () => {
    const raw = fixtures.find((e) => e.log_type === 'newusers');
    const edit = normalizeEvent(raw);
    expect(edit.kind).toBe('newuser');
    expect(edit.langCode).toBe('en');
    expect(edit.userTalkUrl).toMatch(/^https:\/\/en\.wikipedia\.org\/w\/index\.php\?title=User_talk:/);
  });
});

describe('normalizeEvent on edits', () => {
  const base = {
    type: 'edit', namespace: 0, title: 'Ada Lovelace', server_name: 'en.wikipedia.org',
    server_url: 'https://en.wikipedia.org', server_script_path: '/w', wiki: 'enwiki',
    user: '~2026-11111-22', bot: false, minor: false, comment: 'fix #typo',
    length: { old: 1000, new: 958 }, revision: { old: 10, new: 11 }, timestamp: 1_800_000_000,
    meta: { id: 'abc' },
  };

  it('computes size, diff URL, flags and hashtags', () => {
    const edit = normalizeEvent(base);
    expect(edit).toMatchObject({
      kind: 'edit', changeSize: -42, isAnon: true, isBot: false, hashtags: ['typo'],
      url: 'https://en.wikipedia.org/w/index.php?diff=11&oldid=10',
    });
  });

  it('ignores autocreated accounts and accounts made by others', () => {
    for (const action of ['autocreate', 'byemail', 'create2']) {
      expect(normalizeEvent({ ...base, type: 'log', log_type: 'newusers', log_action: action })).toBeNull();
    }
  });

  it('escapes nothing itself but encodes user paths safely', () => {
    const edit = normalizeEvent({ ...base, user: 'A "quoted" name?&x=1' });
    expect(edit.userUrl).toBe('https://en.wikipedia.org/wiki/User:A_%22quoted%22_name%3F%26x%3D1');
  });

  it('accepts everything the simulator produces', () => {
    const sim = createSimulator({ seed: 3 });
    const events = sim.eventsBetween(['en', 'de', 'wikidata'], 0, 120);
    expect(events.length).toBeGreaterThan(300);
    const edits = events.map((e) => normalizeEvent(e.raw));
    expect(edits.every(Boolean)).toBe(true);
    expect(edits.some((e) => e.kind === 'newuser')).toBe(true);
    expect(edits.some((e) => e.isAnon)).toBe(true);
  });
});
