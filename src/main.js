import { LANGUAGES } from './data/languages.js';
import { FeedPipeline } from './data/pipeline.js';
import { FeedController } from './ui/feed.js';
import { AudioEngine } from './audio/engine.js';
import { loadSamples } from './audio/samples.js';
import { MOODS } from './audio/moods.js';
import { Renderer } from './visual/renderer.js';
import { ChangeLog } from './ui/log.js';
import {
  readSoundSettings, readViewSettings, writeSoundSettings, writeViewSettings,
} from './ui/settings.js';
import { EditRate } from './util/epm.js';
import { resolveRelayUrl } from './config.js';
import { buildSignalControls, renderKey } from './ui/signals.js';

const params = new URLSearchParams(window.location.search);
const DEBUG = params.has('debug'); // also play non-article namespaces
const WELCOME_DELAY_MS = 20_000; // the original waited before announcing sign-ups

const $ = (id) => document.getElementById(id);

const view = readViewSettings();
const sound = readSoundSettings();
let tags = [];
let totalEdits = 0;
const startedAt = Date.now();

const header = $('header');
const area = $('area');
const renderer = new Renderer(area);
renderer.showTitles = view.titles;
const log = new ChangeLog($('rc-log'));
const rate = new EditRate();
const engine = new AudioEngine();
engine.volume = sound.volume;
engine.muted = sound.muted;
engine.padEnabled = sound.pad;
engine.setSignals(sound.signals);
renderer.setSignals(sound.signals);
let audioStarted = false;

// ---- layout --------------------------------------------------------------

function layout() {
  area.style.height = `${Math.max(240, window.innerHeight - header.offsetHeight)}px`;
  renderer.resize();
}
window.addEventListener('resize', layout);
layout();

// ---- feed ----------------------------------------------------------------

// The relay: src/config.js by default, VITE_RELAY_URL at build time ("off"
// disables it), or ?relay=https://... / ?relay=off in the browser.
const RELAY_URL = params.has('relay')
  ? resolveRelayUrl(params.get('relay'))
  : resolveRelayUrl(import.meta.env.VITE_RELAY_URL);
const FORCED_MODE = { sim: 'sim', replay: 'replay', direct: 'direct', live: 'live' }[params.get('source')] || null;

const pipeline = new FeedPipeline({ getView: () => ({ langs: view.langs, tags, debug: DEBUG }) });
pipeline.on('edit', handleEdit);
pipeline.on('silent', (edit) => {
  rate.record(Date.now());
  renderer.addEdit(edit, { silent: true });
});
pipeline.on('newuser', handleNewUser);
// Signals that arrive after an edit has sounded still update its circle.
pipeline.on('update', (edit, patch) => renderer.updateEdit(edit, patch));
setInterval(() => pipeline.tick(), 100);

const feed = new FeedController({
  pipeline,
  getLangs: () => view.langs,
  relayUrl: RELAY_URL,
  forcedMode: FORCED_MODE,
  $,
});

/** Convert an AudioContext time to a performance.now() time. */
function audioTimeToPerf(time) {
  const ctx = engine.ctx;
  const latency = (ctx.outputLatency || ctx.baseLatency || 0) * 1000;
  return performance.now() + (time - ctx.currentTime) * 1000 + latency;
}

function handleEdit(edit) {
  rate.record(Date.now());
  log.addEdit(edit);
  totalEdits += 1;
  $('edit-counter').replaceChildren(
    totalEdits === 1 ? 'You have listened to ' : 'You have listened to a total of ',
    Object.assign(document.createElement('span'), {
      textContent: `${totalEdits.toLocaleString('en')} ${totalEdits === 1 ? 'edit' : 'edits'}`,
    }),
    '.',
  );

  const played = engine.ready ? engine.playEdit(edit, { pan: renderer.panFor(edit) * 0.6 }) : null;
  renderer.addEdit(edit, {
    at: played ? audioTimeToPerf(played.time) : performance.now(),
    lead: played && played.lead ? played.lead * 1000 : 0,
  });
}

const WELCOMES = [
  (u) => `Welcome to ${u}, Wikipedia's newest user!`,
  (u) => `Wikipedia has a new user, ${u}! Welcome!`,
  (u) => `Welcome, ${u} has joined Wikipedia!`,
];

function handleNewUser(edit) {
  // Announcements are off while filtering by tag, as in the original.
  if (!view.welcomes || tags.length) return;
  log.addNewUser(edit);
  if (Date.now() - startedAt < WELCOME_DELAY_MS) return;
  const played = engine.ready ? engine.playNewUser() : null;
  const message = WELCOMES[Math.floor(Math.random() * WELCOMES.length)](edit.user);
  renderer.addNewUser(edit, message, { at: played ? audioTimeToPerf(played.time) : performance.now() });
}

// Edits per minute, and the active tag filter, drawn on the canvas.
setInterval(() => {
  const lines = [];
  if (tags.length) lines.push(`Listening to: #${tags.join(', #')}`);
  lines.push(`${rate.compute(Date.now())} edits per minute`);
  renderer.setHud(lines);
}, 1000);

// ---- audio ---------------------------------------------------------------

// Samples are decoded up front with an OfflineAudioContext (allowed before
// any click); the real AudioContext is created on the first click, which
// is what browsers' autoplay rules require.
let preloaded = null;
const AudioCtx = window.AudioContext || window.webkitAudioContext;

async function prepareAudio() {
  const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const note = $('start-note');
  if (!AudioCtx || !OfflineCtx) {
    note.textContent = 'This browser cannot play Web Audio; showing visuals only.';
    return;
  }
  try {
    const decoder = new OfflineCtx(2, 1, 48000);
    preloaded = await loadSamples(decoder, {
      onProgress: (p) => { note.textContent = `Loading sounds… ${Math.round(p * 100)}%`; },
    });
    note.textContent = 'Sound needs a click to start.';
    $('start-button').disabled = false;
  } catch (err) {
    console.error(err);
    note.textContent = 'Could not load sounds. Visuals only.';
  }
}

async function beginListening() {
  if (audioStarted || !preloaded) return;
  audioStarted = true;
  try {
    const ctx = new AudioCtx({ latencyHint: 'playback' });
    await engine.init(ctx, { samples: preloaded });
    await ctx.resume();
  } catch (err) {
    console.error(err);
    audioStarted = false;
    $('start-note').textContent = 'Could not start audio. Try again, or use another browser.';
    return;
  }
  engine.setMood(sound.mood);
  $('start').hidden = true;
  setInterval(() => engine.tick(), 200);
}

$('start-button').addEventListener('click', beginListening);

// Browsers may suspend audio (e.g. on mobile when the screen locks).
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && engine.ready && engine.ctx.state !== 'running') engine.ctx.resume();
});

// ---- controls ------------------------------------------------------------

function saveSound() {
  writeSoundSettings(sound);
}

const moodSelect = $('mood-select');
const moodList = $('mood-list');
for (const mood of Object.values(MOODS)) {
  moodSelect.append(new Option(mood.name, mood.id, false, mood.id === sound.mood));

  const p = document.createElement('p');
  const input = Object.assign(document.createElement('input'), {
    type: 'radio', name: 'mood', id: `mood-${mood.id}`, value: mood.id, checked: mood.id === sound.mood,
  });
  const label = Object.assign(document.createElement('label'), { htmlFor: input.id });
  label.append(Object.assign(document.createElement('strong'), { textContent: mood.name }), ` — ${mood.description}`);
  p.append(input, ' ', label);
  moodList.append(p);
}

function chooseMood(id) {
  sound.mood = id;
  saveSound();
  moodSelect.value = id;
  const radio = $(`mood-${id}`);
  if (radio) radio.checked = true;
  $('pad').disabled = Boolean(MOODS[id].classic);
  if (engine.ready) engine.setMood(id);
}
moodSelect.addEventListener('change', () => chooseMood(moodSelect.value));
moodList.addEventListener('change', (e) => chooseMood(e.target.value));

const padBox = $('pad');
padBox.checked = sound.pad;
padBox.disabled = Boolean(MOODS[sound.mood].classic);
padBox.addEventListener('change', () => {
  sound.pad = padBox.checked;
  saveSound();
  engine.setPadEnabled(sound.pad);
});

const volume = $('volume');
const muteButton = $('mute');
function renderMute() {
  muteButton.setAttribute('aria-pressed', String(sound.muted));
  muteButton.title = sound.muted ? 'Unmute' : 'Mute';
  muteButton.querySelector('.speaker').textContent = sound.muted ? '🔇' : '🔊';
}
volume.value = String(Math.round(sound.volume * 100));
volume.addEventListener('input', () => {
  sound.volume = Number(volume.value) / 100;
  if (sound.muted && sound.volume > 0) sound.muted = false;
  engine.setMuted(sound.muted);
  engine.setVolume(sound.volume);
  renderMute();
  saveSound();
});
muteButton.addEventListener('click', () => {
  sound.muted = !sound.muted;
  engine.setMuted(sound.muted);
  renderMute();
  saveSound();
});
renderMute();

// Signals
function renderSignals() {
  renderKey($('key'), sound.signals);
  $('key').hidden = !sound.key;
}
buildSignalControls($('signal-list'), sound.signals, (id, enabled) => {
  sound.signals = { ...sound.signals, [id]: enabled };
  engine.setSignals(sound.signals);
  renderer.setSignals(sound.signals);
  renderSignals();
  saveSound();
});
const keyBox = $('show-key');
keyBox.checked = sound.key;
keyBox.addEventListener('change', () => {
  sound.key = keyBox.checked;
  renderSignals();
  saveSound();
});
renderSignals();

// Display toggles
const welcomeBox = $('welcome');
const titlesBox = $('titles');
function renderViewBoxes() {
  welcomeBox.checked = !view.welcomes;
  titlesBox.checked = !view.titles;
  renderer.showTitles = view.titles;
  for (const lang of LANGUAGES) {
    const box = $(`${lang.code}-enable`);
    if (box) box.checked = view.langs.has(lang.code);
  }
}
welcomeBox.addEventListener('change', () => { view.welcomes = !welcomeBox.checked; writeViewSettings(view); });
titlesBox.addEventListener('change', () => {
  view.titles = !titlesBox.checked;
  renderer.showTitles = view.titles;
  writeViewSettings(view);
});
$('hide-rc-box').addEventListener('change', (e) => { $('rc-log').hidden = e.target.checked; });
$('background-mode').addEventListener('change', (e) => {
  area.hidden = e.target.checked;
  renderer.setPaused(e.target.checked);
});

// Languages
const langBoxes = $('lang-boxes');
for (const lang of LANGUAGES) {
  const p = document.createElement('p');
  const box = Object.assign(document.createElement('input'), { type: 'checkbox', id: `${lang.code}-enable` });
  const label = Object.assign(document.createElement('label'), { htmlFor: box.id, textContent: lang.label });
  box.addEventListener('change', () => {
    if (box.checked) view.langs.add(lang.code);
    else view.langs.delete(lang.code);
    writeViewSettings(view);
    feed.languagesChanged();
  });
  p.append(box, ' ', label);
  langBoxes.append(p);
}

window.addEventListener('hashchange', () => {
  const next = readViewSettings();
  view.langs = next.langs;
  view.titles = next.titles;
  view.welcomes = next.welcomes;
  renderViewBoxes();
  feed.languagesChanged();
});

// Tags
$('filter').addEventListener('input', (e) => {
  tags = [...new Set(
    e.target.value.split(/[\s,]+/).map((t) => t.replace(/^[#＃]/, '').trim().toLowerCase()).filter(Boolean),
  )];
});

// ---- go ------------------------------------------------------------------

renderViewBoxes();
writeViewSettings(view);
feed.start();
prepareAudio();
