// The original sample set, with the pitch of every file measured.
// Each bank climbs the black-key pentatonic (C# D# F# G# A#) one step per
// file, which lets the engine retune any sample to any target note.

const PENTATONIC_STEPS = [0, 2, 5, 7, 9];

function pentatonicFrom(baseMidi, count) {
  return Array.from({ length: count }, (_, i) =>
    baseMidi + 12 * Math.floor(i / 5) + PENTATONIC_STEPS[i % 5]);
}

export const BANKS = {
  // c001-c025: C#3 ... A#7 (c026/c027 in the old repo were off-scale noise)
  celesta: { dir: 'celesta', midi: pentatonicFrom(49, 25) },
  // c001-c027: C#1 ... D#6
  clav: { dir: 'clav', midi: pentatonicFrom(25, 27) },
};

// String swells are major-chord recordings; `root` is the chord root.
export const SWELLS = [
  { file: 'swell1', root: 42 }, // F#2
  { file: 'swell2', root: 37 }, // C#2
  { file: 'swell3', root: 44 }, // G#2
];

function fileName(i) {
  return `c${String(i + 1).padStart(3, '0')}`;
}

function preferredExtension() {
  if (typeof Audio === 'undefined') return 'mp3';
  const probe = new Audio();
  return probe.canPlayType('audio/ogg; codecs="vorbis"') ? 'ogg' : 'mp3';
}

async function loadBuffer(ctx, url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to load ${url}: ${res.status}`);
  const data = await res.arrayBuffer();
  return ctx.decodeAudioData(data);
}

/**
 * Fetch and decode every sample.
 * @returns {Promise<{celesta: {buffer, midi}[], clav: {buffer, midi}[], swells: {buffer, root}[]}>}
 */
export async function loadSamples(ctx, { baseUrl = '/sounds', ext = preferredExtension(), onProgress } = {}) {
  const jobs = [];
  const result = { celesta: [], clav: [], swells: [] };
  let done = 0;
  const total = BANKS.celesta.midi.length + BANKS.clav.midi.length + SWELLS.length;
  const tick = () => onProgress && onProgress(++done / total);

  for (const [name, bank] of Object.entries(BANKS)) {
    bank.midi.forEach((midi, i) => {
      jobs.push(loadBuffer(ctx, `${baseUrl}/${bank.dir}/${fileName(i)}.${ext}`).then((buffer) => {
        result[name][i] = { buffer, midi };
        tick();
      }));
    });
  }
  SWELLS.forEach((s, i) => {
    jobs.push(loadBuffer(ctx, `${baseUrl}/swells/${s.file}.${ext}`).then((buffer) => {
      result.swells[i] = { buffer, root: s.root };
      tick();
    }));
  });
  await Promise.all(jobs);
  return result;
}

/** Pick the sample closest in pitch to `midi` and the playback rate to hit it. */
export function sampleFor(bank, midi) {
  let best = bank[0];
  for (const s of bank) if (Math.abs(s.midi - midi) < Math.abs(best.midi - midi)) best = s;
  return { sample: best, rate: 2 ** ((midi - best.midi) / 12) };
}
