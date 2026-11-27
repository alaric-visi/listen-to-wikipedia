// Minimal stand-in for the Web Audio API, enough to drive AudioEngine in
// Node and record which notes it schedules.

function param(value = 0) {
  return {
    value,
    setValueAtTime() {}, setTargetAtTime() {}, linearRampToValueAtTime() {},
    exponentialRampToValueAtTime() {}, cancelScheduledValues() {}, cancelAndHoldAtTime() {},
  };
}

function node(extra = {}) {
  return {
    connect(target) { return target; },
    disconnect() {},
    ...extra,
  };
}

export class FakeAudioContext {
  constructor() {
    this.sampleRate = 8000;
    this.currentTime = 0;
    this.destination = node();
    this.started = []; // { kind, buffer, rate, time }
  }
  createGain() { return node({ gain: param(1) }); }
  createStereoPanner() { return node({ pan: param(0) }); }
  createBiquadFilter() { return node({ type: 'lowpass', frequency: param(350), Q: param(1) }); }
  createDynamicsCompressor() {
    return node({ threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() });
  }
  createConvolver() { return node({ buffer: null }); }
  createBuffer(channels, length) {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      getChannelData: (c) => data[c], length, numberOfChannels: channels,
      sampleRate: this.sampleRate, duration: length / this.sampleRate,
    };
  }
  createOscillator() {
    const ctx = this;
    return node({
      type: 'sine', frequency: param(440), detune: param(0),
      start(time) { ctx.started.push({ kind: 'osc', osc: this, time }); },
      stop() {},
    });
  }
  createBufferSource() {
    const ctx = this;
    return node({
      buffer: null, playbackRate: param(1), onended: null,
      start(time, offset = 0) { ctx.started.push({ kind: 'sample', buffer: this.buffer, rate: this.playbackRate.value, time, offset }); },
      stop() {},
    });
  }
}

/** Fake sample banks whose buffers remember their pitch. */
export function fakeSamples(BANKS, SWELLS, { withData = false } = {}) {
  const rate = 8000;
  const mk = (midi) => {
    const b = { duration: 4.4, midi };
    if (withData) {
      const length = Math.round(4.4 * rate);
      // A decaying ramp, so reversal is easy to check.
      const data = Float32Array.from({ length }, (_, i) => 1 - i / length);
      Object.assign(b, { length, sampleRate: rate, numberOfChannels: 1, getChannelData: () => data });
    }
    return b;
  };
  return {
    celesta: BANKS.celesta.midi.map((midi) => ({ midi, buffer: mk(midi) })),
    clav: BANKS.clav.midi.map((midi) => ({ midi, buffer: mk(midi) })),
    swells: SWELLS.map((s) => ({ root: s.root, buffer: { duration: 11, midi: s.root } })),
  };
}

/** The pitch a started sample actually sounds at. */
export function soundingMidi(entry) {
  return Math.round((entry.buffer.midi + 12 * Math.log2(entry.rate)) * 100) / 100;
}
