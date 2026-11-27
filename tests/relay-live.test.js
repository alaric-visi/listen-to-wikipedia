import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FeedPipeline } from '../src/data/pipeline.js';

// Messages captured from the deployed relay (listen-to-wikipedia-relay.fly.dev,
// 27 Nov 2026, langs=en,de,fr), opened from another site's page.
const messages = JSON.parse(readFileSync(new URL('./fixtures/relay-live-sample.json', import.meta.url)));

describe('real messages from the deployed relay', () => {
  it('decode into complete edits, sign-ups and late updates', () => {
    const p = new FeedPipeline({ getView: () => ({ langs: new Set(['en', 'de', 'fr']), tags: [] }) });
    const edits = [];
    const newusers = [];
    const updates = [];
    p.on('edit', (e) => edits.push(e)).on('newuser', (e) => newusers.push(e)).on('update', (e, patch) => updates.push([e.title, patch]));
    for (const m of messages) p.ingestRelay(m, { live: false });

    expect(edits).toHaveLength(9);
    expect(newusers.map((e) => e.user)).toEqual(['ViolentForceBC']);
    // Topics that arrived after the edit was sent were applied as updates.
    expect(updates).toEqual([
      ['2019 Serbia FIBA Basketball World Cup team', { topics: ['Culture.Sports'] }],
      ['Weaponization of antisemitism', { topics: ['Culture.Philosophy_and_religion'] }],
    ]);

    const byTitle = Object.fromEntries(edits.map((e) => [e.title, e]));
    expect(byTitle['Batulo Jun']).toMatchObject({ kind: 'new', isNew: true, changeSize: 1442, url: 'https://en.wikipedia.org/w/index.php?oldid=1388190957' });
    expect(byTitle['Udon Banjan United F.C.']).toMatchObject({ isBot: true, isMinor: true, changeSize: 0 });
    expect(byTitle['Bayesian probability']).toMatchObject({ isBot: true, hashtags: ['ucb_webform'] });
    // A four-edit newcomer with a high revert-risk score, on German Wikipedia.
    expect(byTitle.Scharonebene).toMatchObject({ langCode: 'de', risk: 0.629, editor: { editCount: 4 }, isRevert: false, revert: null });
    expect(byTitle['Mein Freund der Scheich'].url).toBe('https://de.wikipedia.org/w/index.php?diff=272516564&oldid=272516353');
    expect(edits.every((e) => e.revert === null && e.risk !== null || e.kind === 'new')).toBe(true);
  });

  it('respects the language filter', () => {
    const p = new FeedPipeline({ getView: () => ({ langs: new Set(['de']), tags: [] }) });
    const titles = [];
    p.on('edit', (e) => titles.push(e.title));
    for (const m of messages) p.ingestRelay(m, { live: false });
    expect(titles).toEqual(['Mein Freund der Scheich', 'Scharonebene']);
  });
});
