import { midiToFreq } from './theory.js';

// Freeze a parameter at its current value, so a fade can start from there.
function holdParam(param, time) {
  if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(time);
  else param.cancelScheduledValues(time);
}

/**
 * A soft synth pad that sustains the current chord. Its level follows how
 * busy the wikis are, so a quiet night is sparse and a busy hour is lush.
 */
export class Pad {
  constructor(ctx, { destination, reverbSend }) {
    this.ctx = ctx;
    this.wave = 'sawtooth';
    this.voices = [];

    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.Q.value = 0.6;
    this.filter.frequency.value = 900;

    // Slow wobble on the filter so the pad breathes.
    this.lfo = ctx.createOscillator();
    this.lfo.frequency.value = 0.06;
    this.lfoDepth = ctx.createGain();
    this.lfoDepth.gain.value = 220;
    this.lfo.connect(this.lfoDepth).connect(this.filter.frequency);
    this.lfo.start();

    this.level = ctx.createGain();
    this.level.gain.value = 0;
    this.filter.connect(this.level);
    this.level.connect(destination);
    this.level.connect(reverbSend);
  }

  configure({ wave, cutoff }, time) {
    this.wave = wave;
    this.filter.frequency.setTargetAtTime(cutoff, time, 0.5);
    this.baseCutoff = cutoff;
  }

  /** Crossfade to a new chord at `time`. */
  playChord(midis, time, fade = 2.5) {
    this.release(time, fade + 0.5);
    const ctx = this.ctx;
    const perVoice = 0.5 / Math.max(3, midis.length);
    this.voices = midis.map((midi, i) => {
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0, time);
      gain.gain.linearRampToValueAtTime(perVoice, time + fade);
      gain.connect(this.filter);
      const oscs = [-7, 7].map((cents) => {
        const osc = ctx.createOscillator();
        osc.type = this.wave;
        osc.frequency.value = midiToFreq(midi);
        osc.detune.value = cents + (i % 2 ? 2 : -2);
        osc.connect(gain);
        osc.start(time);
        return osc;
      });
      return { gain, oscs };
    });
  }

  release(time, fade = 3) {
    for (const v of this.voices) {
      holdParam(v.gain.gain, time);
      v.gain.gain.setTargetAtTime(0, time, fade / 4);
      for (const o of v.oscs) o.stop(time + fade + 0.2);
    }
    this.voices = [];
  }

  setLevel(target, time, tau = 2) {
    this.level.gain.setTargetAtTime(target, time, tau);
  }

  /** Open the filter briefly, e.g. when someone joins Wikipedia. */
  bloom(time) {
    const f = this.filter.frequency;
    const base = this.baseCutoff || 900;
    holdParam(f, time);
    f.setTargetAtTime(base * 2.2, time, 0.6);
    f.setTargetAtTime(base, time + 2.5, 1.5);
  }
}
