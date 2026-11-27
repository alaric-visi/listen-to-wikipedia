import { describe, expect, it } from 'vitest';
import { parseHash, readViewSettings, viewSettingsToHash } from '../src/ui/settings.js';
import { describeChange } from '../src/ui/log.js';
import { EditRate } from '../src/util/epm.js';
import { LANGUAGES, languageForEvent } from '../src/data/languages.js';

describe('hash settings (compatible with the original links)', () => {
  it('reads languages and flags', () => {
    const v = readViewSettings('#en,de,notitles,bogus');
    expect([...v.langs]).toEqual(['en', 'de']);
    expect(v.titles).toBe(false);
    expect(v.welcomes).toBe(true);
  });
  it('defaults to English', () => {
    expect([...readViewSettings('').langs]).toEqual(['en']);
  });
  it('round-trips', () => {
    const v = readViewSettings('#fr,wikidata,nowelcomes');
    expect(viewSettingsToHash(v)).toBe('#fr,wikidata,nowelcomes');
    expect(parseHash('#,en,,de,')).toEqual(['en', 'de']);
  });
});

describe('languages', () => {
  it('labels Marathi correctly and maps Wikidata', () => {
    expect(LANGUAGES.find((l) => l.code === 'mr').name).toBe('Marathi');
    expect(languageForEvent({ server_name: 'www.wikidata.org' }).code).toBe('wikidata');
    expect(languageForEvent({ server_name: 'auth.wikimedia.org', wiki: 'nowiki' }).code).toBe('no');
    expect(languageForEvent({ server_name: 'en.wiktionary.org', wiki: 'enwiktionary' })).toBeNull();
  });
});

describe('change descriptions', () => {
  it('reads naturally', () => {
    expect(describeChange(-1)).toBe(' removed 1 byte from ');
    expect(describeChange(0)).toBe(' edited ');
    expect(describeChange(12345)).toBe(' added 12,345 bytes to ');
  });
});

describe('edits per minute', () => {
  it('reports a steady rate correctly', () => {
    const r = new EditRate();
    const now = 1_000_000;
    for (let i = 0; i < 120; i++) r.record(now - i * 500); // 2 per second for a minute
    expect(r.compute(now)).toBe(120);
  });
  it('forgets edits older than a minute', () => {
    const r = new EditRate();
    r.record(0);
    expect(r.compute(61_000)).toBe(0);
    expect(r.times).toHaveLength(0);
  });
});
