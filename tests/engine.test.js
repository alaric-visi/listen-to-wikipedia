import { beforeEach, describe, expect, it } from 'vitest';
import { AudioEngine } from '../src/audio/engine.js';
import { BANKS, SWELLS, sampleFor } from '../src/audio/samples.js';
import { MOODS } from '../src/audio/moods.js';
import { pitchClasses, sizeToHeight, voiceChord } from '../src/audio/theory.js';
import { mulberry32 } from '../src/util/random.js';
import { FakeAudioContext, fakeSamples, soundingMidi } from './fake-audio.js';

async function makeEngine(mood) {
  const ctx = new FakeAudioContext();
  const engine = new AudioEngine({ random: mulberry32(42) });
  await engine.init(ctx, { samples: fakeSamples(BANKS, SWELLS) });
  engine.setMood(mood, 0);
  ctx.started.length = 0;
  return { ctx, engine };
}

const edit = (changeSize, extra = {}) => ({ changeSize, isBot: false, isMinor: false, isNew: false, ...extra });

describe('theory', () => {
  it('maps bigger edits to lower notes', () => {
    expect(sizeToHeight(10)).toBeGreaterThan(sizeToHeight(1000));
    expect(sizeToHeight(1000)).toBeGreaterThan(sizeToHeight(100000));
    expect(sizeToHeight(0)).toBeLessThanOrEqual(0.8);
  });

  it('voices chords close to the previous voicing', () => {
    const first = voiceChord([6, 10, 1], 57);
    const next = voiceChord([3, 6, 10, 1], 57, first);
    for (const n of next) expect(Math.min(...first.map((f) => Math.abs(f - n)))).toBeLessThanOrEqual(3);
  });

  it('retunes by at most 1.5 semitones', () => {
    const bank = fakeSamples(BANKS, SWELLS).celesta;
    for (let m = 49; m <= 106; m++) {
      const { rate } = sampleFor(bank, m);
      expect(Math.abs(12 * Math.log2(rate))).toBeLessThanOrEqual(1.5);
    }
  });
});

describe('sample banks', () => {
  it('match the measured pitches', () => {
    expect(BANKS.celesta.midi[0]).toBe(49); // C#3
    expect(BANKS.celesta.midi.at(-1)).toBe(106); // A#7
    expect(BANKS.clav.midi[0]).toBe(25); // C#1
    expect(BANKS.clav.midi.at(-1)).toBe(87); // D#6
  });
});

describe('Classic mood', () => {
  it('plays immediately at the original pitch and limits overlapping notes', async () => {
    const { ctx, engine } = await makeEngine('classic');
    const played = [];
    for (let i = 0; i < 20; i++) played.push(engine.playEdit(edit(50), { now: 1 }));
    expect(played.filter(Boolean)).toHaveLength(15);
    expect(ctx.started.every((s) => s.time === 1.005 && s.rate === 1)).toBe(true);
  });

  it('can reach the lowest sample (the original never played it)', async () => {
    const { ctx, engine } = await makeEngine('classic');
    for (let i = 0; i < 40; i++) engine.playEdit(edit(500000), { now: i });
    const lowest = Math.min(...ctx.started.map(soundingMidi));
    expect(lowest).toBe(BANKS.celesta.midi[0]);
  });
});

describe.each(['nocturne', 'rain', 'aurora'])('%s mood', (moodId) => {
  const mood = MOODS[moodId];
  let ctx;
  let engine;
  beforeEach(async () => {
    ({ ctx, engine } = await makeEngine(moodId));
  });

  it('keeps every melody note in key and on the beat grid', () => {
    const scale = pitchClasses(mood.key, mood.scale);
    const step = 60 / mood.bpm / mood.subdivision;
    const allowed = new Set(scale);
    mood.progression.forEach((c) => pitchClasses(mood.key + c.root, c.tones).forEach((pc) => allowed.add(pc)));

    const rand = mulberry32(9);
    for (let i = 0; i < 400; i++) {
      const size = Math.round((rand() < 0.6 ? 1 : -1) * Math.exp(rand() * 9));
      engine.playEdit(edit(size), { now: 0.2 + i * 0.07, pan: rand() * 2 - 1 });
    }
    const notes = ctx.started.filter((s) => s.kind === 'sample');
    // Slow moods thin out dense input on purpose (limited room per beat).
    expect(notes.length).toBeGreaterThan(100);
    for (const n of notes) {
      const midi = soundingMidi(n);
      expect(Number.isInteger(midi)).toBe(true);
      expect(allowed.has(((midi % 12) + 12) % 12)).toBe(true);
      // On the grid, allowing for swing and ±6 ms of humanising.
      const pos = (n.time - engine.t0) / step;
      const frac = pos - Math.floor(pos);
      const swing = mood.swing;
      const nearGrid = Math.min(frac, 1 - frac) * step < 0.007
        || Math.abs(frac - swing) * step < 0.007;
      expect(nearGrid).toBe(true);
    }
  });

  it('never stacks more than three notes on one beat', () => {
    for (let i = 0; i < 30; i++) engine.playEdit(edit(40), { now: 1 });
    const times = ctx.started.filter((s) => s.kind === 'sample').map((s) => Math.round((s.time - engine.t0) / engine.step));
    const counts = {};
    for (const t of times) counts[t] = (counts[t] || 0) + 1;
    expect(Math.max(...Object.values(counts))).toBeLessThanOrEqual(3);
  });

  it('tunes new-user swells to the current chord', () => {
    const res = engine.playNewUser({ now: 3 });
    expect(res).not.toBeNull();
    const swell = ctx.started.find((s) => s.kind === 'sample');
    const pc = ((Math.round(soundingMidi(swell)) % 12) + 12) % 12;
    const { chord } = engine.chordAt(res.time);
    const chordPcs = pitchClasses(mood.key + chord.root, chord.tones);
    expect(chordPcs.has(pc)).toBe(true);
  });

  it('starts the pad and plays a flourish for new articles', () => {
    expect(engine.pad.voices.length).toBeGreaterThanOrEqual(3);
    // The next chord is scheduled ahead of time as the progression advances.
    const before = engine.nextChordIndex;
    engine.tick(engine.t0 + engine.chordDur - 1);
    expect(engine.nextChordIndex).toBe(before + 1);
    ctx.started.length = 0;
    engine.playEdit(edit(800, { isNew: true }), { now: 2 });
    expect(ctx.started.filter((s) => s.kind === 'sample').length).toBeGreaterThanOrEqual(3);
  });
});

describe('signals', () => {
  let ctx;
  let engine;
  beforeEach(async () => {
    ctx = new FakeAudioContext();
    engine = new AudioEngine({ random: mulberry32(7) });
    await engine.init(ctx, { samples: fakeSamples(BANKS, SWELLS, { withData: true }) });
    engine.setMood('nocturne', 0);
    ctx.started.length = 0;
  });
  const samples = () => ctx.started.filter((s) => s.kind === 'sample');

  it('plays reverts backwards, ending on the beat', () => {
    const res = engine.playEdit(edit(-300, { revert: { method: 'rollback' }, isRevert: true }), { now: 2 });
    expect(res.gestures).toContain('revert');
    const [note] = samples();
    // A reversed copy, not the original sample.
    expect(note.buffer.midi).toBeUndefined();
    const data = note.buffer.getChannelData(0);
    expect(data[data.length - 1]).toBeCloseTo(1, 2); // the attack comes last
    expect(note.time + (note.buffer.duration - note.offset) / note.rate).toBeCloseTo(res.time, 3);
    // The same sample is reversed only once.
    const src = engine.samples.clav[5].buffer;
    expect(engine.reversedBuffer(src)).toBe(engine.reversedBuffer(src));
  });

  it('starts part-way through when there is no time for the whole swell', () => {
    const res = engine.playEdit(edit(-300, { isRevert: true }), { now: 0 });
    const [note] = samples();
    expect(note.offset).toBeGreaterThan(0);
    expect(note.time).toBeGreaterThanOrEqual(0.01);
    expect(note.time + (note.buffer.duration - note.offset) / note.rate).toBeCloseTo(res.time, 3);
  });

  it('leans on the semitone above for risky edits, then resolves', () => {
    const res = engine.playEdit(edit(120, { risk: 0.9 }), { now: 2 });
    expect(res.gestures).toEqual(['risk']);
    const [lean, main] = samples();
    expect(soundingMidi(lean)).toBe(res.midi + 1);
    expect(soundingMidi(main)).toBe(res.midi);
    expect(main.time).toBeGreaterThan(lean.time);
    // Bots and low risk play plainly.
    ctx.started.length = 0;
    engine.playEdit(edit(120, { risk: 0.3 }), { now: 4 });
    engine.playEdit(edit(120, { risk: 0.9, isBot: true }), { now: 6 });
    expect(samples()).toHaveLength(2);
  });

  it('adds a high glint for newcomers', () => {
    const res = engine.playEdit(edit(120, { editor: { editCount: 3 } }), { now: 2 });
    expect(res.gestures).toEqual(['newcomer']);
    const [main, glint] = samples();
    expect(soundingMidi(glint) - soundingMidi(main)).toBeGreaterThanOrEqual(12);
    expect(soundingMidi(glint) % 12).toBe(soundingMidi(main) % 12);
    ctx.started.length = 0;
    engine.playEdit(edit(120, { editor: { editCount: 5000 } }), { now: 4 });
    expect(samples()).toHaveLength(1);
  });

  it('lifts science edits and lowers history edits', () => {
    const avg = (topic) => {
      const e = new AudioEngine({ random: mulberry32(3) });
      const c = new FakeAudioContext();
      return e.init(c, { samples: fakeSamples(BANKS, SWELLS) }).then(() => {
        e.setMood('nocturne', 0);
        let sum = 0;
        let n = 0;
        for (let i = 0; i < 60; i++) {
          const r = e.playEdit(edit(200, { topics: topic ? [topic] : [] }), { now: 1 + i * 0.5 });
          if (r) { sum += r.midi; n += 1; }
        }
        return sum / n;
      });
    };
    return Promise.all([avg('STEM.Physics'), avg(null), avg('History_and_Society.History')]).then(([stem, none, hist]) => {
      expect(stem).toBeGreaterThan(none + 1);
      expect(hist).toBeLessThan(none - 1);
    });
  });

  it('can switch each signal off', () => {
    engine.setSignals({ reverts: false, risk: false, newcomers: false, topics: false });
    const res = engine.playEdit(edit(-300, {
      isRevert: true, risk: 0.95, editor: { editCount: 1 }, topics: ['STEM.Physics'],
    }), { now: 2 });
    expect(res.gestures).toEqual([]);
    expect(res.area).toBeNull();
    expect(samples()).toHaveLength(1);
    expect(samples()[0].buffer.midi).toBeDefined();
  });

  it('falls back to a normal note when a buffer cannot be read', async () => {
    const e = new AudioEngine({ random: mulberry32(1) });
    const c = new FakeAudioContext();
    await e.init(c, { samples: fakeSamples(BANKS, SWELLS) });
    e.setMood('rain', 0);
    c.started.length = 0;
    e.playEdit(edit(-50, { isRevert: true }), { now: 2 });
    expect(c.started.filter((s) => s.kind === 'sample')[0].buffer.midi).toBeDefined();
  });
});
