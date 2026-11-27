// Musical presets. Intervals are semitones: `scale` and chord `root` are
// relative to the key; chord `tones` are relative to the chord root.
//
// The samples are tuned to the black-key pentatonic (C# D# F# G# A#), so
// moods in F# major / D# minor pentatonic play them at their true pitch.
// Other keys retune each note by at most a semitone and a half.

const F_SHARP = 6;
const D_SHARP = 3;
const D = 2;

export const MOODS = {
  classic: {
    id: 'classic',
    name: 'Classic',
    description: 'The original sound: notes play the instant edits arrive, with no harmony.',
    classic: true,
  },

  nocturne: {
    id: 'nocturne',
    name: 'Nocturne',
    description: 'Slow F# pentatonic over a warm pad that follows the chords.',
    key: F_SHARP,
    scale: [0, 2, 4, 7, 9],
    bpm: 66,
    subdivision: 2,
    swing: 0.12,
    beatsPerBar: 4,
    barsPerChord: 2,
    progression: [
      { name: 'F#add9', root: 0, tones: [0, 4, 7, 14] },
      { name: 'D#m7', root: 9, tones: [0, 3, 7, 10] },
      { name: 'Bmaj9', root: 5, tones: [0, 4, 7, 11, 14] },
      { name: 'C#7sus4', root: 7, tones: [0, 5, 7, 10] },
    ],
    celesta: [61, 94],
    clav: [42, 75],
    noteDecay: 3.2,
    reverbSend: 0.32,
    pad: { level: 0.11, wave: 'sawtooth', cutoff: 950, centre: 57 },
    bloom: 0.2,
  },

  rain: {
    id: 'rain',
    name: 'Rain',
    description: 'Quicker D# minor patter on a sixteenth-note grid, wetter and darker.',
    key: D_SHARP,
    scale: [0, 3, 5, 7, 10],
    bpm: 84,
    subdivision: 4,
    swing: 0.06,
    beatsPerBar: 4,
    barsPerChord: 2,
    progression: [
      { name: 'D#m9', root: 0, tones: [0, 3, 7, 10, 14] },
      { name: 'Bmaj7', root: 8, tones: [0, 4, 7, 11] },
      { name: 'F#add9', root: 3, tones: [0, 4, 7, 14] },
      { name: 'C#sus2', root: 10, tones: [0, 2, 7, 12] },
    ],
    celesta: [58, 90],
    clav: [39, 73],
    noteDecay: 2.4,
    reverbSend: 0.42,
    pad: { level: 0.085, wave: 'triangle', cutoff: 700, centre: 54 },
    bloom: 0.17,
  },

  aurora: {
    id: 'aurora',
    name: 'Aurora',
    description: 'Very slow, floating D Lydian with long tails.',
    key: D,
    scale: [0, 2, 4, 6, 7, 9, 11],
    bpm: 56,
    subdivision: 2,
    swing: 0,
    beatsPerBar: 4,
    barsPerChord: 2,
    progression: [
      { name: 'Dmaj7#11', root: 0, tones: [0, 4, 7, 11, 18] },
      { name: 'E/D', root: 0, tones: [0, 2, 6, 9] },
      { name: 'Bm9', root: 9, tones: [0, 3, 7, 10, 14] },
      { name: 'Aadd9', root: 7, tones: [0, 4, 7, 14] },
    ],
    celesta: [62, 93],
    clav: [43, 74],
    noteDecay: 4.2,
    reverbSend: 0.5,
    pad: { level: 0.1, wave: 'triangle', cutoff: 1300, centre: 59 },
    bloom: 0.16,
  },
};

export const DEFAULT_MOOD = 'nocturne';

export function getMood(id) {
  return MOODS[id] || MOODS[DEFAULT_MOOD];
}
