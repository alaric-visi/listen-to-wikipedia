// Pitch helpers shared by the conductor and tests.

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function noteName(midi) {
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

export function midiToFreq(midi) {
  return 440 * 2 ** ((midi - 69) / 12);
}

/** Pitch classes (0-11) for a key root and a list of intervals. */
export function pitchClasses(root, intervals) {
  return new Set(intervals.map((i) => (((root + i) % 12) + 12) % 12));
}

/** Every MIDI note in [lo, hi] whose pitch class is in `pcs`. */
export function notesInRange(pcs, lo, hi) {
  const out = [];
  for (let m = lo; m <= hi; m++) if (pcs.has(((m % 12) + 12) % 12)) out.push(m);
  return out;
}

/** The value in a sorted list closest to `target` (ties go lower). */
export function nearest(sorted, target) {
  let best = sorted[0];
  for (const v of sorted) if (Math.abs(v - target) < Math.abs(best - target)) best = v;
  return best;
}

// The original's size-to-pitch mapping: an edit's circle radius goes
// through a log curve; bigger edits give deeper notes. Returns a "height"
// in [0, 1], where 0 is the lowest note. Typical edits land in 0.1-0.8.
const LOG_BASE = 1.0715307808111486871978099;
export const MAX_HEIGHT = 0.8;

export function circleRadius(changeSize) {
  return Math.max(Math.sqrt(Math.abs(changeSize)) * 5, 3);
}

export function sizeToHeight(changeSize) {
  const r = circleRadius(changeSize);
  const v = Math.min(100, Math.log(r + LOG_BASE) / Math.log(LOG_BASE));
  return (100 - v) / 100;
}

/**
 * Place chord tones (relative pitch classes) near a centre pitch, choosing
 * octaves that move as little as possible from the previous voicing.
 */
export function voiceChord(absPcs, centre, previous = []) {
  const voicing = absPcs.map((pc) => {
    let best = null;
    for (let m = centre - 9; m <= centre + 9; m++) {
      if (((m % 12) + 12) % 12 !== pc) continue;
      const cost = previous.length
        ? Math.min(...previous.map((p) => Math.abs(p - m)))
        : Math.abs(m - centre);
      if (best === null || cost < best.cost) best = { m, cost };
    }
    return best.m;
  });
  return [...new Set(voicing)].sort((a, b) => a - b);
}
