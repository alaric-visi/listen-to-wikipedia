// Offline stand-in for the live feed. Emits raw events shaped like
// EventStreams `recentchange` messages, with roughly realistic rates and
// edit-size distributions, so sound and visuals can be developed and
// demoed without a network connection. Open the app with ?source=sim.

import { LANGUAGES } from './languages.js';
import { STREAMS } from './enrich.js';
import { mulberry32 } from '../util/random.js';

const TOPICS = [
  ['Culture.Sports'], ['Culture.Biography.Biography*'], ['Culture.Media.Music'],
  ['STEM.Physics', 'STEM.STEM*'], ['Geography.Regions.Europe.Europe*'], ['History_and_Society.History'],
  ['STEM.Biology'], ['Culture.Media.Films'], ['Geography.Geographical'], ['Culture.Literature'],
];

const TITLES = [
  'Albert Einstein', 'Climate change', 'Photosynthesis', 'Ada Lovelace', 'Mount Everest',
  'Jazz', 'Byzantine Empire', 'Octopus', 'Quantum mechanics', 'Great Barrier Reef',
  'Marie Curie', 'Silk Road', 'Volcano', 'Haiku', 'Printing press', 'Saturn',
  'Football World Cup', 'Leonardo da Vinci', 'Penicillin', 'Amazon rainforest',
  'Ballet', 'Black hole', 'Roman Republic', 'Coffee', 'Tardigrade', 'Mozart',
  'Industrial Revolution', 'Monsoon', 'Origami', 'Moon landing', 'Hummingbird',
  'Sahara', 'Chess', 'Plate tectonics', 'Shakespeare', 'Northern lights',
  'Bicycle', 'DNA', 'Kyoto', 'Blues', 'Lighthouse', 'Wikipedia', 'Glacier',
  'Electric guitar', 'Coral reef', 'Ancient Egypt', 'Telescope', 'Tea',
  'List of rivers by length', 'Eurovision Song Contest 2026', 'Opera',
];

const USERS = ['Rosalind', 'Kestrel42', 'Tamsin.L', 'Okonkwo', 'Hilde', 'Marisol_88', 'Pemberton', 'Yusuf'];
const BOTS = ['ClueBot NG', 'InternetArchiveBot', 'Citation bot', 'AnomieBOT'];

// Approximate main-namespace edits per second, by language.
const RATES = { en: 1.6, de: 0.5, fr: 0.45, es: 0.4, ru: 0.35, ja: 0.3, it: 0.3, zh: 0.25, wikidata: 3.0 };
const DEFAULT_RATE = 0.08;

export function createSimulator({ seed = 1 } = {}) {
  const rand = mulberry32(seed);
  const gauss = () => {
    const u = rand() || 1e-9;
    const v = rand();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  let serial = 0;

  function makeEvent(lang) {
    const timeMs = Date.now();
    serial += 1;
    const r = rand();
    if (r < 0.006) {
      return {
        type: 'log', log_type: 'newusers', log_action: 'create', namespace: 2,
        server_name: 'auth.wikimedia.org', wiki: lang.wiki,
        user: `${pick(USERS)}${Math.floor(rand() * 900 + 100)}`,
        bot: false, timestamp: Math.floor(timeMs / 1000), meta: { id: `sim-${serial}`, stream: STREAMS.recentchange },
      };
    }
    const isBot = rand() < 0.14;
    const isAnon = !isBot && rand() < 0.15;
    const isNew = rand() < 0.012;
    // Edit sizes are roughly log-normal: mostly tiny, occasionally huge.
    const magnitude = Math.round(Math.exp(3.4 + 1.7 * gauss()));
    const zero = rand() < 0.05;
    const sign = rand() < 0.62 ? 1 : -1;
    const oldLen = 2000 + Math.floor(rand() * 60000);
    const delta = zero ? 0 : sign * magnitude;
    const year = new Date(timeMs).getUTCFullYear();
    const user = isBot
      ? pick(BOTS)
      : isAnon
        ? `~${year}-${Math.floor(rand() * 90000 + 10000)}-${Math.floor(rand() * 90 + 10)}`
        : pick(USERS);
    const revOld = 1_200_000_000 + serial * 7;
    return {
      meta: { id: `sim-${serial}`, stream: STREAMS.recentchange, dt: new Date(timeMs).toISOString() },
      type: isNew ? 'new' : 'edit',
      namespace: 0,
      title: lang.code === 'wikidata' ? `Q${Math.floor(rand() * 1e8)}` : pick(TITLES),
      server_name: lang.server,
      server_url: `https://${lang.server}`,
      server_script_path: '/w',
      wiki: lang.wiki,
      user,
      bot: isBot,
      minor: rand() < 0.2,
      comment: rand() < 0.08 ? 'Reverted edits by vandal' : rand() < 0.02 ? 'copyedit #1lib1ref' : 'copyedit',
      length: isNew ? { new: Math.max(200, magnitude * 8) } : { old: oldLen, new: Math.max(0, oldLen + delta) },
      revision: isNew ? { new: revOld + 1 } : { old: revOld, new: revOld + 1 },
      timestamp: Math.floor(timeMs / 1000),
    };
  }

  /** The extra signals a real edit would get, with measured typical delays. */
  function signalsFor(raw, at) {
    if (raw.type === 'log' || raw.namespace !== 0) return [];
    const rev = raw.revision.new;
    const out = [];
    const isRevert = /revert/i.test(raw.comment);
    // Tags (and the editor's edit count) arrive for every edit, ~0.25 s
    // after it, sometimes before it. About one human edit in six is by a
    // newcomer with 50 edits or fewer.
    const newcomer = !raw.bot && rand() < 0.17;
    const editCount = newcomer ? Math.floor(rand() * 50) : 51 + Math.floor(rand() ** 3 * 50000);
    out.push({ at: at + 0.25 * gauss() * 0.5 + 0.2, raw: {
      meta: { stream: STREAMS.tags }, database: raw.wiki, rev_id: rev,
      tags: isRevert ? [pick(['mw-undo', 'mw-rollback', 'mw-manual-revert'])] : [],
      performer: { user_edit_count: editCount },
    } });
    if (raw.wiki !== 'wikidatawiki') {
      const risk = raw.bot ? rand() * 0.1 : isRevert ? 0.05 + rand() * 0.2 : Math.min(0.99, rand() ** 2.5 * (raw.user.startsWith('~') ? 2.2 : 1));
      out.push({ at: at + 0.3 + rand() * 0.9, raw: {
        meta: { stream: STREAMS.risk }, wiki_id: raw.wiki, revision: { rev_id: rev },
        predicted_classification: { probabilities: { true: Math.round(risk * 1000) / 1000 } },
      } });
      const topics = pick(TOPICS);
      out.push({ at: at + 0.6 + rand() * 0.7, raw: {
        meta: { stream: STREAMS.topics }, wiki_id: raw.wiki, revision: { rev_id: rev },
        predicted_classification: { probabilities: Object.fromEntries(topics.map((t) => [t, 0.6 + rand() * 0.39])) },
      } });
    }
    return out;
  }

  /**
   * Generate every event in [t, t + dt) seconds for the given languages.
   * Rates drift slowly and occasionally burst (bot runs, edit-a-thons).
   * With `signals`, also emits revert/risk/topic events like the real feed.
   */
  function eventsBetween(langCodes, tSec, dtSec, { signals = false } = {}) {
    const out = [];
    const drift = 0.75 + 0.35 * Math.sin(tSec / 23) + 0.15 * Math.sin(tSec / 7.3);
    for (const code of langCodes) {
      const lang = LANGUAGES.find((l) => l.code === code);
      if (!lang) continue;
      const rate = (RATES[code] ?? DEFAULT_RATE) * drift;
      // Poisson arrivals
      let t = tSec;
      for (;;) {
        t += -Math.log(1 - rand()) / rate;
        if (t >= tSec + dtSec) break;
        const raw = makeEvent(lang);
        out.push({ at: t, raw });
        if (signals) out.push(...signalsFor(raw, t));
      }
    }
    return out.sort((a, b) => a.at - b.at);
  }

  return { eventsBetween };
}

/** Real-time driver with the same interface as EventStreamSource. */
export class SimulatedSource {
  constructor({ onEvent, onStatus = () => {}, getLangs, signals = () => false, seed = Date.now() % 100000 }) {
    this.kind = 'sim';
    this.onEvent = onEvent;
    this.signals = signals;
    this.onStatus = onStatus;
    this.getLangs = getLangs;
    this.sim = createSimulator({ seed });
    this.timer = null;
  }

  start() {
    if (this.timer) return;
    this.onStatus('open');
    const tick = 250;
    let t = performance.now() / 1000;
    this.timer = setInterval(() => {
      const events = this.sim.eventsBetween(this.getLangs(), t, tick / 1000, { signals: this.signals() });
      const base = t;
      t += tick / 1000;
      for (const { at, raw } of events) {
        setTimeout(() => this.onEvent(raw, { live: false, bytes: 0 }), Math.max(0, (at - base) * 1000));
      }
    }, tick);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.onStatus('closed');
  }
}
