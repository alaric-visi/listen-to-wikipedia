import { mulberry32 } from '../util/random.js';

/**
 * Build a synthetic hall impulse response: a short pre-delay, a few early
 * reflections, then a decaying noise tail that darkens as it fades.
 */
export function makeImpulseResponse(ctx, { seconds = 4.5, decay = 3.0, preDelay = 0.02, seed = 7 } = {}) {
  const rate = ctx.sampleRate;
  const length = Math.floor(rate * seconds);
  const buffer = ctx.createBuffer(2, length, rate);
  const rand = mulberry32(seed);
  const start = Math.floor(preDelay * rate);

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let lp = 0;
    for (let i = start; i < length; i++) {
      const t = (i - start) / (length - start);
      const noise = rand() * 2 - 1;
      // One-pole low-pass whose cutoff falls over time: bright start, dark tail.
      const a = 0.65 - 0.6 * t;
      lp += a * (noise - lp);
      data[i] = lp * (1 - t) ** decay;
    }
    // Early reflections, slightly different per channel for width.
    for (let k = 0; k < 6; k++) {
      const pos = start + Math.floor((0.008 + rand() * 0.07) * rate);
      if (pos < length) data[pos] += (rand() < 0.5 ? -1 : 1) * (0.5 - k * 0.06);
    }
  }
  return buffer;
}
