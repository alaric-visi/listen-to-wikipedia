// Web Audio engine. Owns the audio graph, the samples and the "conductor"
// that turns edits into music: a key, a chord progression, a beat grid,
// and a pad. Every scheduling method takes an explicit `now` so the same
// code can drive a live AudioContext or an OfflineAudioContext render.

import { loadSamples, sampleFor } from './samples.js';
import { makeImpulseResponse } from './reverb.js';
import { Pad } from './pad.js';
import { getMood, DEFAULT_MOOD } from './moods.js';
import {
  MAX_HEIGHT, midiToFreq, nearest, notesInRange, pitchClasses, sizeToHeight, voiceChord,
} from './theory.js';
import {
  areaOf, defaultSignals, isNewcomer, isRevertEdit, isRisky,
} from '../data/signals.js';

const LOOKAHEAD = 0.05; // seconds between "now" and the earliest note
const PAD_LOOKAHEAD = 1.5; // background tabs may only tick once a second
const ACTIVITY_WINDOW = 10;

// Level trims, balanced by ear and by measured loudness.
const TRIM = {
  classicNote: 0.2,
  classicSwell: 1.0,
  celesta: 0.5,
  clav: 0.6,
  swell: 0.42,
};

// Classic mode voice limit, as in the original: at most 15 notes per 300 ms.
const CLASSIC_MAX_NOTES = 15;
const CLASSIC_WINDOW = 0.3;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// How each topic area colours a note. `register` shifts the note's height
// (0..1 scale), `send` adds reverb, `spread` widens the stereo position and
// `tone` routes through a shared filter.
export const AREA_VOICES = {
  STEM: { register: 0.12, send: -0.06, spread: 1, tone: 'bright' },
  Culture: { register: 0, send: 0.1, spread: 1, tone: null },
  History_and_Society: { register: -0.08, send: 0.02, spread: 1, tone: 'warm' },
  Geography: { register: 0, send: 0.06, spread: 1.7, tone: null },
};

// Reverts play the start of a note backwards, so it swells in and stops.
const REVERSE_SECONDS = 1.3;
// How far ahead a revert is placed, so its backwards swell has room to grow.
export const REVERT_LEAD = 0.75;

export class AudioEngine {
  constructor({ random = Math.random } = {}) {
    this.random = random;
    this.ready = false;
    this.padEnabled = true;
    this.volume = 0.8;
    this.muted = false;
    this.mood = getMood(DEFAULT_MOOD);
    this.noteTimes = [];
    this.classicTimes = [];
    this.lastActivityUpdate = -Infinity;
    this.lastBloomAt = -Infinity;
    this.signals = defaultSignals();
    this.reversed = new WeakMap();
  }

  /**
   * Build the graph and load samples. `ctx` may be an OfflineAudioContext.
   * Pass `samples` to skip loading (tests, offline renders).
   */
  async init(ctx, { baseUrl = '/sounds', ext, onProgress, samples } = {}) {
    this.ctx = ctx;

    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -3;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.002;
    this.limiter.release.value = 0.08;
    this.limiter.connect(ctx.destination);

    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume ** 2;
    this.master.connect(this.limiter);

    // Gentle "glue" compression so dense passages don't swamp quiet ones.
    this.glue = ctx.createDynamicsCompressor();
    this.glue.threshold.value = -14;
    this.glue.knee.value = 10;
    this.glue.ratio.value = 2.5;
    this.glue.attack.value = 0.015;
    this.glue.release.value = 0.25;
    this.glue.connect(this.master);

    this.dry = ctx.createGain();
    this.dry.connect(this.glue);

    this.reverb = ctx.createConvolver();
    this.reverb.buffer = makeImpulseResponse(ctx);
    this.reverbReturn = ctx.createGain();
    this.reverbReturn.gain.value = 0.9;
    this.reverb.connect(this.reverbReturn).connect(this.glue);
    this.reverbSend = ctx.createGain();
    this.reverbSend.connect(this.reverb);

    // Bot edits are slightly muffled, so human activity stands out.
    this.botFilter = ctx.createBiquadFilter();
    this.botFilter.type = 'lowpass';
    this.botFilter.frequency.value = 1800;
    this.botFilter.Q.value = 0.5;
    this.botFilter.connect(this.dry);

    // Tone colours for topic areas.
    this.tones = {
      warm: ctx.createBiquadFilter(),
      bright: ctx.createBiquadFilter(),
    };
    this.tones.warm.type = 'lowpass';
    this.tones.warm.frequency.value = 2400;
    this.tones.warm.Q.value = 0.4;
    this.tones.bright.type = 'highshelf';
    this.tones.bright.frequency.value = 3500;
    if (this.tones.bright.gain) this.tones.bright.gain.value = 4;
    this.tones.warm.connect(this.dry);
    this.tones.bright.connect(this.dry);

    this.pad = new Pad(ctx, { destination: this.dry, reverbSend: this.reverbSend });

    this.samples = samples || await loadSamples(ctx, { baseUrl, ext, onProgress });
    this.ready = true;
    this.setMood(this.mood.id, ctx.currentTime);
  }

  get now() {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  // ---- settings -----------------------------------------------------

  setVolume(volume) {
    this.volume = clamp(volume, 0, 1);
    this.applyVolume();
  }

  setMuted(muted) {
    this.muted = muted;
    this.applyVolume();
  }

  applyVolume() {
    if (!this.master) return;
    const target = this.muted ? 0 : this.volume ** 2;
    this.master.gain.setTargetAtTime(target, this.now, 0.03);
  }

  /** Switch individual signals on or off: { reverts, risk, topics, newcomers }. */
  setSignals(changes) {
    this.signals = { ...this.signals, ...changes };
  }

  setPadEnabled(enabled, now = this.now) {
    this.padEnabled = enabled;
    if (!this.ready) return;
    if (!enabled) {
      this.pad.release(now, 1.5);
      this.pad.setLevel(0, now, 0.5);
    } else if (!this.mood.classic) {
      // Pick up the progression where it currently is.
      this.nextChordIndex = Math.max(0, Math.floor((now - this.t0) / this.chordDur));
      this.padChordAt(this.nextChordIndex, Math.max(now + 0.05, this.t0));
      this.nextChordIndex += 1;
    }
  }

  setMood(id, now = this.now) {
    this.mood = getMood(id);
    this.slots = new Map();
    if (!this.ready) return;
    this.pad.release(now, 1.5);
    this.pad.setLevel(0, now, 0.5);
    this.lastVoicing = [];
    const m = this.mood;
    if (m.classic) return;
    this.step = 60 / m.bpm / m.subdivision;
    this.beat = 60 / m.bpm;
    this.chordDur = this.beat * m.beatsPerBar * m.barsPerChord;
    this.t0 = now + 0.1;
    this.nextChordIndex = 0;
    this.scalePcs = pitchClasses(m.key, m.scale);
    this.chordPcs = m.progression.map((c) => pitchClasses(m.key + c.root, c.tones));
    this.pad.configure(m.pad, now);
    this.lastActivityUpdate = -Infinity;
    this.tick(now);
  }

  // ---- timeline -----------------------------------------------------

  chordIndexAt(time) {
    return Math.floor((time - this.t0) / this.chordDur);
  }

  chordAt(time) {
    const n = this.mood.progression.length;
    const i = ((this.chordIndexAt(time) % n) + n) % n;
    return { chord: this.mood.progression[i], pcs: this.chordPcs[i] };
  }

  /** Call regularly (live: every ~200 ms). Schedules pad chords and levels. */
  tick(now = this.now) {
    if (!this.ready) return;
    const m = this.mood;
    this.noteTimes = this.noteTimes.filter((t) => t > now - ACTIVITY_WINDOW);

    if (m.classic) return;

    if (this.padEnabled) {
      while (this.t0 + this.nextChordIndex * this.chordDur < now + PAD_LOOKAHEAD) {
        const t = this.t0 + this.nextChordIndex * this.chordDur;
        this.padChordAt(this.nextChordIndex, Math.max(t, now + 0.02));
        this.nextChordIndex += 1;
      }
    }

    if (now - this.lastActivityUpdate >= 1) {
      this.lastActivityUpdate = now;
      const perSecond = this.noteTimes.length / ACTIVITY_WINDOW;
      const idle = this.noteTimes.length === 0;
      const target = this.padEnabled && !idle ? m.pad.level * clamp(0.4 + perSecond / 5, 0.4, 1) : 0;
      this.pad.setLevel(target, now, idle ? 3 : 2);
    }

    // Forget slots that are well in the past.
    const current = Math.floor((now - this.t0) / this.step);
    for (const k of this.slots.keys()) if (k < current - 8) this.slots.delete(k);
  }

  padChordAt(index, time) {
    const m = this.mood;
    const n = m.progression.length;
    const chord = m.progression[((index % n) + n) % n];
    const rootPc = (((m.key + chord.root) % 12) + 12) % 12;
    const tonePcs = chord.tones.map((t) => (rootPc + t) % 12);
    const voicing = voiceChord([...new Set(tonePcs)], m.pad.centre, this.lastVoicing);
    this.lastVoicing = voicing;
    // Add the root an octave or so below for grounding.
    const bass = notesInRange(new Set([rootPc]), m.pad.centre - 20, m.pad.centre - 9)[0];
    this.pad.playChord(bass ? [bass, ...voicing] : voicing, time, 2.5);
  }

  /** Reserve a place on the beat grid at or after `now`. */
  reserveSlot(now) {
    const m = this.mood;
    let slot = Math.max(0, Math.ceil((now + LOOKAHEAD - this.t0) / this.step - 1e-9));
    for (let tries = 0; tries < 3; tries++, slot++) {
      const strong = slot % m.subdivision === 0;
      const cap = strong ? 3 : 2;
      let entry = this.slots.get(slot);
      if (!entry) {
        entry = { count: 0, notes: new Set() };
        this.slots.set(slot, entry);
      }
      if (entry.count < cap) {
        entry.count += 1;
        let time = this.t0 + slot * this.step;
        if (slot % 2 === 1) time += m.swing * this.step;
        time += (this.random() - 0.5) * 0.012; // a touch of human timing
        return { slot, strong, notes: entry.notes, time: Math.max(time, now + 0.01) };
      }
    }
    return null;
  }

  // ---- playing ------------------------------------------------------

  /**
   * Play an edit. Returns { time } (AudioContext time the note sounds) or
   * null if nothing was played (not ready, no size, or the grid is full).
   */
  playEdit(edit, { pan = 0, now = this.now } = {}) {
    if (!this.ready || typeof edit.changeSize !== 'number') return null;
    const add = edit.changeSize > 0;
    const height = sizeToHeight(edit.changeSize);
    return this.mood.classic
      ? this.playClassic(add, height, now)
      : this.playMusical(edit, add, height, pan, now);
  }

  playClassic(add, height, now) {
    this.classicTimes = this.classicTimes.filter((t) => t > now - CLASSIC_WINDOW);
    if (this.classicTimes.length >= CLASSIC_MAX_NOTES) return null;
    this.classicTimes.push(now);
    const bank = add ? this.samples.celesta : this.samples.clav;
    const fuzz = Math.floor(this.random() * 4) - 2;
    const index = clamp(Math.floor(height * bank.length) + fuzz, 0, bank.length - 1);
    const time = now + 0.005;
    this.playBuffer(bank[index].buffer, { time, gain: TRIM.classicNote });
    this.noteTimes.push(time);
    return { time };
  }

  playMusical(edit, add, height, pan, now) {
    const m = this.mood;
    const sig = this.signals;
    const reverted = sig.reverts && isRevertEdit(edit);
    const slot = this.reserveSlot(reverted ? now + REVERT_LEAD : now);
    if (!slot) return null;
    const { time } = slot;
    const { pcs: chordPcs } = this.chordAt(time);
    const [lo, hi] = add ? m.celesta : m.clav;

    const area = sig.topics ? areaOf(edit) : null;
    const voice = area ? AREA_VOICES[area] : null;
    const risky = sig.risk && !reverted && isRisky(edit);
    const newcomer = sig.newcomers && isNewcomer(edit);

    const shift = voice ? voice.register : 0;
    const h = clamp(height / MAX_HEIGHT + shift + (this.random() - 0.5) * 0.08, 0, 1);
    const target = lo + h * (hi - lo);
    const preferChord = slot.strong ? this.random() < 0.8 : this.random() < 0.3;
    const pool = notesInRange(preferChord ? chordPcs : this.scalePcs, lo, hi);
    let midi = nearest(pool, target);
    if (slot.notes.has(midi)) {
      const free = pool.filter((n) => !slot.notes.has(n));
      if (free.length) midi = nearest(free, target);
    }
    slot.notes.add(midi);

    const size = Math.abs(edit.changeSize);
    let velocity = 0.55 + 0.35 * clamp(Math.log10(size + 1) / 4, 0, 1) + (this.random() - 0.5) * 0.1;
    if (edit.isBot) velocity *= 0.6;
    if (edit.isMinor) velocity *= 0.85;
    if (size === 0) velocity *= 0.7;

    const bank = add ? 'celesta' : 'clav';
    const note = {
      time,
      gain: velocity * (add ? TRIM.celesta : TRIM.clav),
      pan: clamp(pan * (voice ? voice.spread : 1), -1, 1),
      send: Math.max(0, m.reverbSend + (voice ? voice.send : 0)),
      decay: m.noteDecay,
      bot: edit.isBot,
      tone: voice ? voice.tone : null,
    };
    const gestures = [];
    const result = { time, midi, area, gestures, lead: 0 };

    if (reverted) {
      // The note is heard backwards, arriving exactly on the beat.
      const lead = this.playNote(bank, midi, { ...note, gain: note.gain * 1.25, reverse: true, now });
      gestures.push('revert');
      result.lead = lead || 0;
    } else if (risky) {
      // Lean on the semitone above, then resolve into the real note.
      const lean = Math.min(this.step / 2, 0.14);
      this.playNote(bank, midi + 1, { ...note, gain: note.gain * 0.75, decay: 0, endAt: time + lean + 0.05 });
      this.playNote(bank, midi, { ...note, time: time + lean });
      gestures.push('risk');
    } else {
      this.playNote(bank, midi, note);
    }

    if (newcomer) {
      // A soft, high glint above the note.
      const [, top] = m.celesta;
      const pcs = new Set([((midi % 12) + 12) % 12]);
      const up = notesInRange(pcs, midi + 12, Math.max(top + 12, midi + 12))[0] ?? midi + 12;
      this.playNote('celesta', up, {
        time: time + 0.03,
        gain: TRIM.celesta * 0.22,
        pan: clamp(note.pan + 0.15, -1, 1),
        send: note.send + 0.2,
        decay: Math.min(m.noteDecay || 1, 1),
      });
      gestures.push('newcomer');
    }

    if (edit.isNew) this.flourish(time, chordPcs, midi, pan);
    if (size >= 2000 && !edit.isBot) this.bloom(time);

    this.noteTimes.push(time);
    return result;
  }

  /** A new article: a short rising arpeggio through the chord. */
  flourish(time, chordPcs, fromMidi, pan) {
    const m = this.mood;
    const pool = notesInRange(chordPcs, m.celesta[0], m.celesta[1] + 7);
    let i = pool.indexOf(nearest(pool, fromMidi));
    const gap = m.subdivision >= 4 ? this.step : this.step / 2;
    for (let k = 1; k <= 3 && i + k < pool.length; k++) {
      this.playNote('celesta', pool[i + k], {
        time: time + k * gap,
        gain: TRIM.celesta * (0.62 - k * 0.1),
        pan: clamp(pan + k * 0.12, -1, 1),
        send: m.reverbSend + 0.1,
        decay: m.noteDecay,
      });
    }
  }

  /** A big edit: a soft, deep sine swell on the chord root. */
  bloom(time) {
    if (time - this.lastBloomAt < this.beat * 2) return;
    this.lastBloomAt = time;
    const m = this.mood;
    const { chord } = this.chordAt(time);
    const rootPc = (((m.key + chord.root) % 12) + 12) % 12;
    const midi = notesInRange(new Set([rootPc]), 33, 44)[0];
    const ctx = this.ctx;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, time);
    env.gain.linearRampToValueAtTime(m.bloom, time + 0.35);
    env.gain.setTargetAtTime(0, time + 0.4, 1.4);
    // Bypass the glue compressor: deep sine energy would otherwise make it
    // turn everything else down for several seconds.
    env.connect(this.master);
    const send = ctx.createGain();
    send.gain.value = 0.25;
    env.connect(send).connect(this.reverbSend);
    [[midi, 1], [midi + 12, 0.25]].forEach(([n, g]) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = midiToFreq(n);
      const og = ctx.createGain();
      og.gain.value = g;
      osc.connect(og).connect(env);
      osc.start(time);
      osc.stop(time + 7);
    });
  }

  /** Someone joined Wikipedia: a string swell, tuned to the chord. */
  playNewUser({ now = this.now } = {}) {
    if (!this.ready) return null;
    const swells = this.samples.swells;
    const swell = swells[Math.floor(this.random() * swells.length)];
    if (this.mood.classic) {
      const time = now + 0.005;
      this.playBuffer(swell.buffer, { time, gain: TRIM.classicSwell });
      return { time };
    }
    const m = this.mood;
    // Land on the next beat.
    const beatsFromT0 = Math.max(0, Math.ceil((now + LOOKAHEAD - this.t0) / this.beat));
    const time = this.t0 + beatsFromT0 * this.beat;
    const { chord } = this.chordAt(time);
    let rootPc = m.key + chord.root;
    // Swells are major chords; over a minor chord use its relative major.
    if (chord.tones.includes(3) && !chord.tones.includes(4)) rootPc += 3;
    let shift = (((rootPc - swell.root) % 12) + 12) % 12;
    if (shift > 6) shift -= 12;
    this.playBuffer(swell.buffer, {
      time,
      rate: 2 ** (shift / 12),
      gain: TRIM.swell,
      pan: (this.random() - 0.5) * 0.6,
      send: m.reverbSend + 0.1,
    });
    if (this.padEnabled) this.pad.bloom(time);
    return { time };
  }

  playNote(bankName, midi, opts) {
    const { sample, rate } = sampleFor(this.samples[bankName], midi);
    if (opts.reverse) {
      const reversed = this.reversedBuffer(sample.buffer);
      if (reversed) return this.playReversed(reversed, { ...opts, rate });
    }
    this.playBuffer(sample.buffer, { ...opts, rate });
    return 0;
  }

  /** The first REVERSE_SECONDS of a buffer, backwards. Cached. */
  reversedBuffer(buffer) {
    if (!buffer || typeof buffer.getChannelData !== 'function') return null;
    let out = this.reversed.get(buffer);
    if (out) return out;
    const length = Math.min(buffer.length, Math.round(REVERSE_SECONDS * buffer.sampleRate));
    if (!length) return null;
    out = this.ctx.createBuffer(buffer.numberOfChannels || 1, length, buffer.sampleRate);
    for (let c = 0; c < (buffer.numberOfChannels || 1); c++) {
      const src = buffer.getChannelData(c);
      const dst = out.getChannelData(c);
      for (let i = 0; i < length; i++) dst[i] = src[length - 1 - i];
      // Fade the far tail in so the cut-off start of the sample is silent.
      const fade = Math.min(length, Math.round(0.05 * buffer.sampleRate));
      for (let i = 0; i < fade; i++) dst[i] *= i / fade;
    }
    this.reversed.set(buffer, out);
    return out;
  }

  /** Play a reversed buffer so that it ends at `time`. Returns how long it swells. */
  playReversed(buffer, { time, rate = 1, now = this.now, ...opts }) {
    const length = buffer.duration / rate;
    let start = time - length;
    let offset = 0;
    const earliest = now + 0.01;
    if (start < earliest) {
      offset = (earliest - start) * rate;
      start = earliest;
    }
    if (offset >= buffer.duration - 0.02) return 0;
    this.playBuffer(buffer, {
      ...opts, time: start, rate, offset, decay: 0, endAt: time,
    });
    return time - start;
  }

  playBuffer(buffer, {
    time, rate = 1, gain = 0.3, pan = 0, send = 0, decay = 0, bot = false, tone = null,
    offset = 0, endAt = null,
  }) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = rate;

    const env = ctx.createGain();
    env.gain.setValueAtTime(gain, time);
    let stopAt = time + (buffer.duration - offset) / rate + 0.05;
    if (decay > 0) {
      env.gain.setTargetAtTime(0, time + 0.08, decay / 2);
      stopAt = Math.min(stopAt, time + decay * 2.4 + 0.1);
    }
    if (endAt !== null) {
      // A short release so the reversed note stops cleanly on the beat.
      env.gain.setValueAtTime(gain, endAt - 0.012);
      env.gain.linearRampToValueAtTime(0, endAt + 0.006);
      stopAt = endAt + 0.02;
    }
    src.connect(env);

    let out = env;
    if (pan && ctx.createStereoPanner) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = clamp(pan, -1, 1);
      env.connect(panner);
      out = panner;
    }
    let dest = this.dry;
    if (bot) dest = this.botFilter;
    else if (tone && this.tones && this.tones[tone]) dest = this.tones[tone];
    out.connect(dest);
    let sendGain = null;
    if (send > 0) {
      sendGain = ctx.createGain();
      sendGain.gain.value = send;
      out.connect(sendGain).connect(this.reverbSend);
    }
    src.onended = () => {
      src.disconnect();
      out.disconnect();
      if (out !== env) env.disconnect();
      if (sendGain) sendGain.disconnect();
    };
    src.start(time, offset);
    src.stop(stopAt);
  }
}
