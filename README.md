# Listen to Wikipedia

Real-time musical sonification and visualization of live Wikipedia and Wikidata edits, rebuilt on the **Web Audio API**, **HTML5 2D Canvas**, and **Wikimedia EventStreams**, with an optional zero-dependency Node.js SSE fan-out relay.

> **Fork Notice:** This project is a fork and modernization of [hatnote/listen-to-wikipedia](https://github.com/hatnote/listen-to-wikipedia) by Stephen LaPorte and Mahmoud Hashemi (Hatnote), originally inspired by Maximillian Laumeister's [BitListen](https://www.bitlisten.com/). It preserves the original BSD 3-Clause and MIT license notices in [`LICENSE`](LICENSE) and [`public/LICENSE.txt`](public/LICENSE.txt). Hatnote and the original authors have not endorsed or sponsored this version.

---

## Table of Contents

1. [What Changed from the Original](#what-changed-from-the-original)
2. [System Architecture](#system-architecture)
3. [Audio Engine & Musical Sonification](#audio-engine--musical-sonification)
4. [Data Pipeline, Signal Enrichment & Wire Protocol](#data-pipeline-signal-enrichment--wire-protocol)
5. [Visual Renderer & UI](#visual-renderer--ui)
6. [Relay Service & Deployment](#relay-service--deployment)
7. [Recording, Replay & Offline Simulation](#recording-replay--offline-simulation)
8. [Local Development & Testing](#local-development--testing)
9. [License & Credits](#license--credits)

---

## What Changed from the Original

This fork rewrites the frontend, audio engine, visual renderer, and data ingestion layer from scratch while preserving the original's iconic audio samples, visual grammar, URL hash compatibility, and spirit.

### Summary Comparison

| Area | Original (`hatnote/listen-to-wikipedia`) | This Fork (`alaric-visi/listen-to-wikipedia`) |
| --- | --- | --- |
| **Data transport** | Custom Python/gevent WebSocket server (`wikimon`) scraping MediaWiki IRC channels | Wikimedia public [EventStreams](https://wikitech.wikimedia.org/wiki/Event_Platform/EventStreams_HTTP_Service) SSE directly in the browser, or via a zero-dependency Node.js fan-out relay (`relay/`) |
| **Edit metadata & signals** | Edit size, bot/anon/minor/new flags, and edit-summary heuristics | Multi-stream join across up to 4 EventStreams: authoritative revert detection (any language), ML revert-risk scores, ML article topic predictions, and editor edit-count experience |
| **MediaWiki compatibility** | IPv4/IPv6 anonymous editors; legacy account creation events | Adds MediaWiki **Temporary Accounts** (`~YYYY-NNNNN-NN`, live on English Wikipedia since Nov 2025) and filters `auth.wikimedia.org` global sign-ups (`log_action === 'create'`, ignoring `autocreate`) |
| **Audio engine** | Howler.js firing unquantized samples on arrival (capped at 15 notes / 300 ms) | Native **Web Audio API** musical conductor: key/scale quantization, beat grid with swing, voice-led chord progressions, dynamic synth pad, convolution hall reverb, dual-stage dynamics, pitch-retuned samples, and signal gestures (original behavior preserved as the **Classic** mood) |
| **Visuals** | D3.js manipulating SVG DOM elements | Single DPR-scaled **HTML5 2D Canvas** synced to `AudioContext` output latency, with deterministic spatial layout, stereo-coupled panning, signal marks, late-update patching, and background-listening mode |
| **Offline & replay** | Live WebSocket only | Built-in Poisson-process simulator (`?source=sim`), gzipped NDJSON stream recorder & replayer (`?source=replay`), and a bundled 90-second real-world sample |
| **Frontend stack** | jQuery, D3.js, Howler.js, legacy asset pipeline | Zero runtime dependencies; modular ES2022 source bundled with Vite 8 and tested with Vitest 5 |
| **Security & privacy** | HTML string assembly for log entries | Safe DOM construction (`textContent` only) preventing XSS from usernames/titles; build-time Content Security Policy (`dist/_headers`); no analytics or cookies |

### Detailed Changelog from the Original

1. **Direct EventStreams & Fan-Out Relay (`src/data/`, `relay/`)**
   - Replaced the deprecated IRC/WebSocket architecture with Wikimedia's `stream.wikimedia.org/v2/stream/` SSE API.
   - Added a `Merger` (`src/data/merger.js`) that joins `mediawiki.recentchange` with three enrichment streams by `<wiki>:<rev_id>` over a 1.5-second hold window, emitting late-arriving signals as visual updates.
   - Built a standalone Node.js relay (`relay/`) sharing `src/data/` with the browser. It holds a single upstream EventStreams connection, performs normalization and merging once, filters by each listener's requested languages, and transmits a compact JSON wire format (`~150–250 B/edit`), reducing per-listener bandwidth for English Wikipedia from **~120–130 KB/s** (direct with extra data) to **~0.6 KB/s**.
   - Added a clock-skew-tolerant `DelayTracker` (`src/data/pipeline.js`) that discards stale reconnect backlogs (> 30 s behind baseline) so bursts of old events do not flood the audio engine.

2. **Web Audio Musical Engine (`src/audio/`)**
   - Measured the exact pitch of every original celesta (`c001`–`c025`, C#3–A#7) and clavinet (`c001`–`c027`, C#1–D#6) recording along the black-key pentatonic scale, plus the chord roots of the three string swells (`F#2`, `C#2`, `G#2`). Excluded `c026`/`c027` in celesta which were off-scale noise in the original repo.
   - Added four selectable **Moods** (`Classic`, `Nocturne`, `Rain`, `Aurora`), each defining key, scale, BPM, subdivision, swing, 4-chord progression, register ranges, note decay, reverb send, pad timbre, and sub-bass bloom level.
   - Added a real-time musical conductor with beat-grid slot reservation, chord-tone weighting (80% on strong beats, 30% on weak beats), voice-led chord progressions, and an activity-responsive dual-oscillator detuned synth `Pad` with LFO filter breathing.
   - Added signal-driven musical gestures: reversed-buffer swells for reverts, semitone-above appoggiaturas for high revert-risk edits, high octave sparkles for newcomers, topic-area register/filter/pan/reverb voicing, rising chord arpeggios for new articles, and sub-bass sine blooms for edits ≥ 2,000 bytes.
   - Added a deterministic synthetic hall impulse-response convolver (`reverb.js`), a shared bot low-pass filter (`1800 Hz`), a glue compressor, and a brickwall output limiter.

3. **HTML5 Canvas Renderer & Audio–Visual Sync (`src/visual/renderer.js`)**
   - Replaced SVG DOM manipulation with a 60 fps `requestAnimationFrame` Canvas 2D renderer with high-DPI (`devicePixelRatio`) scaling and automatic pruning when tabs are backgrounded.
   - Synchronized circle appearance to scheduled `AudioContext` note times compensated for `outputLatency` / `baseLatency` (`audioTimeToPerf`).
   - Replaced random screen coordinates with deterministic FNV-1a hashing (`langCode:title` → `mulberry32`), so repeat edits to the same article appear in the same spot and pan consistently in stereo.
   - Added visual indicators for all four enrichment signals (converging ring + anticlockwise arrow for reverts, dashed red halo for revert risk, outward star burst + rim star for newcomers, topic-colored ring outlines) plus a toggleable on-canvas key.

4. **Recording, Replay, Simulation & Testing**
   - Added browser-native gzipped NDJSON recording (`CompressionStream`) and replay (`DecompressionStream`), plus a bundled 90-second multi-language recording (`public/recordings/wiki-sample.ndjson.gz`).
   - Added a deterministic offline simulator (`src/data/simulator.js`) with Poisson arrivals, log-normal edit sizes, and simulated enrichment streams.
   - Added a Vitest test suite (`tests/`) covering normalization, signal classification, audio engine scheduling (via `tests/fake-audio.js`), data pipeline/merger/wire encoding, UI helpers, and relay integration.

### Preserved from the Original

- Original celesta, clavinet, and string swell audio recordings (prepared by Hatnote with SoX).
- Core visual palette and semantics: white circles for registered editors, green for logged-out editors, purple for bots, blue top banner for new users.
- Logarithmic edit-size-to-radius and pitch-height mapping (`circleRadius` and `sizeToHeight`).
- Weighted 6×10-second moving-average edits-per-minute HUD counter (`src/util/epm.js`).
- 43 supported wikis (42 Wikipedia language editions + Wikidata), hashtag filtering, and URL hash format (`#en,de,wikidata,notitles,nowelcomes`).

---

## System Architecture

```text
Wikimedia EventStreams (SSE)
  ├──► [relay/ (Node.js)]
  │      normalize ─► Merger (1.5 s hold) ─► filter by ?langs= ─► compact wire SSE ──┐
  │                                                                                   │
  └──► [Browser Direct (EventStreamSource)]                                           │
         normalize ─► Merger (1.5 s hold) ────────────────────────────────────────────┤
                                                                                      ▼
  [SimulatedSource / ReplaySource (.ndjson.gz)] ─────────────────────────────► FeedPipeline
                                                                     (filter, stale guard, stats)
                                                                          │         │         │
                                              ┌───────────────────────────┘         │         └──────────────────┐
                                              ▼                                     ▼                            ▼
                                    AudioEngine (conductor)                Renderer (Canvas 2D)           ChangeLog (DOM)
                                   Web Audio API graph + Pad          Audio-synced circles & signals     XSS-safe RC feed
```

### Repository Structure

| Path | Purpose |
| --- | --- |
| `index.html`, `src/main.js`, `src/style.css` | Application entry point, layout, audio bootstrap, and UI wiring |
| `src/config.js` | Shared default relay URL (`DEFAULT_RELAY_URL`) and `VITE_RELAY_URL` resolution |
| `src/audio/engine.js` | Web Audio graph, beat-grid conductor, signal gestures, reversed-buffer cache |
| `src/audio/moods.js` | Musical presets (`classic`, `nocturne`, `rain`, `aurora`) |
| `src/audio/theory.js` | MIDI/frequency math, scale/chord pitch classes, `sizeToHeight`, `voiceChord` |
| `src/audio/samples.js` | Sample bank pitch table, Ogg/MP3 format probing, `sampleFor` retuning |
| `src/audio/pad.js` | Detuned dual-oscillator chord pad with LFO-modulated low-pass filter |
| `src/audio/reverb.js` | Deterministic synthetic stereo hall impulse response generator |
| `src/data/languages.js` | 43 wiki definitions (`code`, `server`, `wiki` DB name) and lookup maps |
| `src/data/normalize.js` | Raw `recentchange` → `Edit` normalizer, temporary account & IP detection, hashtag parser |
| `src/data/enrich.js` | Parsers for `revision-tags-change`, `page_change.v1`, revert risk, and outlink topics |
| `src/data/signals.js` | Shared thresholds (`RISK_THRESHOLD`, `NEWCOMER_MAX_EDITS`), topic areas, and predicates |
| `src/data/merger.js` | Time-windowed multi-stream join (`pending`, `early`, `recent` maps) |
| `src/data/wire.js` | Compact relay wire protocol encoder/decoder |
| `src/data/pipeline.js` | `FeedPipeline`, `DelayTracker`, rolling telemetry, and tag/namespace routing |
| `src/data/eventstreams.js` | Browser `EventSource` client for Wikimedia EventStreams with stale watchdog |
| `src/data/relay-source.js` | Browser `EventSource` client for `relay/` with automatic direct fallback |
| `src/data/recording.js` | Gzipped NDJSON `Recorder`, parser, and `ReplaySource` |
| `src/data/simulator.js` | Seeded Poisson-process offline edit & signal generator |
| `src/visual/renderer.js` | DPR-scaled Canvas 2D renderer, hit-testing, signal drawing, and HUD |
| `src/ui/` | `feed.js` (source/recording UI), `log.js` (RC console), `settings.js` (hash/storage), `signals.js` (toggles/key) |
| `src/util/` | `random.js` (`mulberry32` PRNG, `hashString` FNV-1a), `epm.js` (weighted EPM) |
| `relay/` | Zero-dependency Node.js SSE fan-out relay (`server.mjs`, `relay.mjs`, `sse.mjs`, `Dockerfile`) |
| `public/` | Audio samples (`sounds/`), bundled recording (`recordings/`), `favicon.svg`, `LICENSE.txt` |
| `tests/` | Vitest unit and integration tests with fixtures and `fake-audio.js` mock |

---

## Audio Engine & Musical Sonification

### Web Audio Signal Graph

Every sound passes through a deterministic Web Audio graph created in `AudioEngine.init()` (`src/audio/engine.js`):

```text
  [BufferSource (celesta / clav / swell)]
         │
         ▼
    [Voice Gain] ──► [StereoPanner (optional)]
                           │
           ┌───────────────┼──────────────────────┐
           │ (routing)     │                      │ (reverb send)
           ▼               ▼                      ▼
  ┌────────┴────────┐   [Dry Bus]         [Send Gain] ──► [Reverb Send Bus]
  │ Bot: LPF 1800Hz │      │                                     │
  │ Warm: LPF 2400Hz│      │                                     ▼
  │ Bright: HS +4dB │      │                           [Convolver (4.5 s Hall IR)]
  │   @ 3500 Hz     │      │                                     │
  └────────┬────────┘      │                           [Reverb Return (0.9)]
           └───────► [Dry Bus] ◄── [Pad (level)] ──► [Reverb Send Bus]
                           │                                     │
                           └──────────────────┬──────────────────┘
                                              ▼
                                 [Glue Compressor (-14 dB, 2.5:1)]
                                              │
  [Sub-Bass Bloom (sine + octave)] ───────────┼──► [Master Gain (vol²)] ──► [Limiter (-3 dB, 20:1)] ──► Destination
           └──► (0.25 send) ──► [Reverb Send]
```

- **Autoplay compliance**: Samples are fetched and decoded up front into an `OfflineAudioContext(2, 1, 48000)` before user interaction (`src/main.js`). Clicking **Start listening** creates the live `AudioContext({ latencyHint: 'playback' })` and attaches the pre-decoded buffers. A `visibilitychange` listener automatically resumes the context if the browser suspends it on mobile lock/backgrounding.
- **Volume taper**: Master gain uses a quadratic curve (`volume ** 2`) smoothed with `setTargetAtTime(..., 0.03)` for natural perceived loudness control.
- **Bloom bypass**: Sub-bass sine blooms bypass the glue compressor and connect directly to `master` so low-frequency energy does not pump or duck higher notes.
- **Synthetic Hall Reverb (`src/audio/reverb.js`)**: Generates a 4.5-second stereo impulse response (`seed = 7`, 20 ms pre-delay, 6 per-channel early reflections) using a one-pole low-pass filter whose coefficient sweeps from `0.65` to `0.05` over the tail (bright onset, dark decay, exponent `3.0`).
- **Dynamic Harmony Pad (`src/audio/pad.js`)**: For each chord tone (plus a grounding bass root), spawns two detuned oscillators (`±7 cents` with alternating `±2 cents` voice spread) into a low-pass filter modulated by a `0.06 Hz` LFO (`±220 Hz` depth). Crossfades over `2.5 s` on chord changes, scales amplitude from `40%` to `100%` of the mood's pad level based on the 10-second rolling note rate (fading to `0` when idle), and briefly opens the filter cutoff (`2.2×`) when a new user joins.

### Sample Bank Calibration & Retuning

In `src/audio/samples.js`, every original recording is mapped to its measured MIDI pitch along the black-key pentatonic (`[0, 2, 5, 7, 9]`):

| Bank | Files | Pitch Range | Notes |
| --- | --- | --- | --- |
| `celesta` | `c001`–`c025` (25 files) | C#3 (MIDI 49) → A#7 (MIDI 94) | Additions (bells). `c026`/`c027` from the old repo are omitted. |
| `clav` | `c001`–`c027` (27 files) | C#1 (MIDI 25) → D#6 (MIDI 87) | Removals (plucked strings). |
| `swells` | `swell1`–`swell3` (3 files) | Roots: F#2 (42), C#2 (37), G#2 (44) | Major-chord string swells for new users. |

When playing any target MIDI note, `sampleFor()` selects the closest sample in the bank and sets `playbackRate = 2 ** ((midi - sample.midi) / 12)`—retuning by at most ±1.5 semitones. In F# major / D# minor pentatonic moods (`Nocturne`, `Rain`), samples play at their native pitch (`rate = 1`). For minor chords during new-user welcomes, swells transpose to the chord's relative major (`rootPc + 3`).

### Beat Grid, Quantization & Voice-Leading

In musical moods (`!mood.classic`), `AudioEngine.reserveSlot(now)` snaps incoming edits to a quantized beat grid with `LOOKAHEAD = 0.05 s`:
- **Slot capacity**: Up to **3 notes** on strong beats (`slot % subdivision === 0`) and **2 notes** on subdivisions. If a slot is full, it searches up to 2 subsequent slots before dropping the note.
- **Groove**: Odd slots are delayed by `mood.swing * step`, plus `±6 ms` of random humanization.
- **Pitch selection**: Edit byte size maps to a normalized height via `sizeToHeight(changeSize)` (larger edits → lower pitch). On strong beats, notes choose from the active chord's pitch classes with **80% probability** (30% on weak beats), otherwise from the mood's full scale. Duplicate MIDI pitches within the same slot are avoided when another tone is available.
- **Voice-leading**: `voiceChord()` in `src/audio/theory.js` places each chord pitch class within `±9 semitones` of `pad.centre` by minimizing semitone distance to the previous voicing.

### Moods

Moods are defined declaratively in `src/audio/moods.js`. Adding an entry to `MOODS` automatically adds it to the header dropdown and Settings panel.

| Mood | Key & Scale | Tempo & Grid | Swing | Progression (2 bars/chord, 4/4) | Celesta / Clav MIDI | Decay / Reverb | Pad (Wave, Cutoff, Level) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Classic** | Black-key pentatonic (unquantized) | Immediate | — | None | Full bank | Sample natural / 0 | Disabled |
| **Nocturne** *(default)* | F# major pentatonic | 66 BPM, 8ths | 12% | `F#add9 → D#m7 → Bmaj9 → C#7sus4` | 61–94 / 42–75 | 3.2 s / 0.32 | Sawtooth, 950 Hz, 0.11 |
| **Rain** | D# minor pentatonic | 84 BPM, 16ths | 6% | `D#m9 → Bmaj7 → F#add9 → C#sus2` | 58–90 / 39–73 | 2.4 s / 0.42 | Triangle, 700 Hz, 0.085 |
| **Aurora** | D Lydian | 56 BPM, 8ths | 0% | `Dmaj7#11 → E/D → Bm9 → Aadd9` | 62–93 / 43–74 | 4.2 s / 0.50 | Triangle, 1300 Hz, 0.10 |

### Musical Mapping of Edits & Signals

| Event / Signal | Condition | Musical Behavior |
| --- | --- | --- |
| **Addition / Removal** | `changeSize > 0` / `<= 0` | Celesta (bell) vs. Clavinet (pluck). Larger `|changeSize|` → lower pitch and louder velocity (`0.55 + 0.35 * clamp(log10(size+1)/4)`). |
| **Bot edit** | `edit.isBot` | Velocity × `0.6`, routed through `1800 Hz` low-pass `botFilter`. |
| **Minor / Zero-byte edit** | `edit.isMinor` / `size === 0` | Velocity × `0.85` / × `0.7`. |
| **New article** | `edit.isNew` | Rising 3-note celesta arpeggio through current chord tones (`flourish()`). |
| **Large human edit** | `|changeSize| ≥ 2000` & `!isBot` | Deep sine swell (`bloom()`) on chord root (MIDI 33–44) + octave harmonic, rate-limited to once per 2 beats. |
| **New user** | `kind === 'newuser'` (after 20 s startup delay) | Pitch-matched string swell on the next beat + pad filter bloom. |
| **Revert** | `isRevertEdit(edit)` | First `1.3 s` of sample buffer is reversed (cached in a `WeakMap` with 50 ms tail fade-in), placed `REVERT_LEAD = 0.75 s` ahead so the backwards swell peaks and cuts cleanly on the beat (`1.25×` gain). |
| **Revert risk** | `!isBot && risk >= 0.6` (and not a revert) | Appoggiatura: plays `midi + 1` (semitone above) at `0.75×` gain for `min(step/2, 0.14 s)`, then resolves to `midi`. |
| **Newcomer** | `!isBot && editor.editCount <= 50` | High celesta glint ≥ 1 octave above `midi`, delayed `+30 ms`, panned `+0.15`, extra `+0.2` reverb send. |
| **Topic area** | Top outlink topic (`AREA_VOICES`) | **STEM**: `+0.12` register, `-0.06` reverb, bright high-shelf (+4 dB @ 3.5 kHz). **History & Society**: `-0.08` register, `+0.02` reverb, warm LPF (2.4 kHz). **Geography**: `1.7×` stereo spread, `+0.06` reverb. **Culture**: `+0.10` reverb. |

---

## Data Pipeline, Signal Enrichment & Wire Protocol

### Wikimedia EventStreams

The app consumes up to four streams from `https://stream.wikimedia.org/v2/stream/`, joined by `<wiki>:<rev_id>`:

| Stream | Mode | Extracted Data | Typical Arrival Latency |
| --- | --- | --- | --- |
| `mediawiki.recentchange` | Direct & Relay | Core edit/new/newuser events (`title`, `namespace`, `length`, `revision`, `user`, `bot`, `minor`, `comment`, `timestamp`) | `0 s` (baseline) |
| `mediawiki.revision-tags-change` | Direct (extras on) | Revert tags (`mw-undo`, `mw-rollback`, `mw-manual-revert`) and `performer.user_edit_count` (~23 KB/s vs ~62 KB/s for `page_change`) | ~0.25 s (sometimes arrives before `recentchange`) |
| `mediawiki.page_change.v1` | Relay | Authoritative `revision.revert` (`method`, `is_exact`, or explicit `null` for non-reverts) and `performer` (`edit_count`, `is_temp`, `is_bot`, `registration_dt`) | ~0.25 s |
| `mediawiki.page_revert_risk_prediction_change.v1` | Direct (extras on) & Relay | Language-agnostic ML revert-risk probability (`0.000`–`1.000`) | ~0.3–1.2 s |
| `mediawiki.page_outlink_topic_prediction_change.v1` | Direct (extras on) & Relay | Top 3 article topics with probability ≥ `0.5` (e.g., `Culture.Media.Music`, `STEM.Physics`) | ~0.9 s |

Canary monitoring events (`meta.domain === 'canary'`) are dropped at ingestion.

### Multi-Stream Merger & Backlog Protection

- **`Merger` (`src/data/merger.js`)**: Holds each incoming edit in `pending` for `holdMs` (**1,500 ms**). Enrichments that arrive before their edit are buffered in `early` for up to `10 s`; enrichments arriving during the hold are merged in place; enrichments arriving within `15 s` after emission update the emitted record and trigger `'update'` events so the canvas circle updates live. On a 90-second real recording (en, de, fr, es, ja, it), a 1.5 s hold captures revert risk for **99%** and topics for **89%** of article edits.
- **`DelayTracker` (`src/data/pipeline.js`)**: Tracks the minimum observed `(now - eventTime)` over a 60-second sliding window as a clock-skew-independent baseline. Any live event lagging more than `STALE_MS` (**30,000 ms**) behind that baseline is dropped as reconnect backlog.
- **Normalization (`src/data/normalize.js`)**:
  - Detects logged-out editors across **Temporary Accounts** (`/^~\d{4}-\d+-\d+$/`), IPv4, and IPv6.
  - Captures genuine self sign-ups (`type === 'log' && log_type === 'newusers' && log_action === 'create'`), matching by `wiki` database name because sign-ups arrive with `server_name: 'auth.wikimedia.org'`.
  - Extracts Unicode hashtags (`/(?:^|\s)[#＃]([\p{L}\p{N}_]+)/gu`) from edit summaries.
  - Falls back to edit-summary regex revert detection (`looksLikeRevert`) only when authoritative revert data is absent.

### Compact Relay Wire Protocol (`src/data/wire.js`)

To minimize listener bandwidth, the relay omits URLs (rebuilt client-side from `wiki`, `title`, `revId`, `oldRevId`, `user`) and encodes each message in ~150–250 bytes:

```jsonc
// Edit / New article / New user
{
  "k": "e",             // "e" (edit) | "n" (new) | "u" (newuser) | "x" (late update)
  "w": "enwiki",        // wiki database ID
  "r": 1388176527,      // new revision ID
  "o": 1388176100,      // old revision ID
  "t": "Ada Lovelace",  // article title
  "ns": 0,              // namespace
  "s": 412,             // changeSize in bytes
  "u": "~2026-10421-08",// username
  "f": 2,               // bitfield: 1 = bot, 2 = minor, 4 = summary looks like revert
  "ts": 1795651200,     // unix timestamp (seconds)
  "h": ["1lib1ref"],    // optional hashtags
  "rv": "undo",         // optional: "" (authoritative non-revert) or "undo"|"rollback"|"manual"
  "rx": 1,              // optional: 1 if exact revert
  "rk": 0.742,          // optional: revert risk (0..1)
  "tp": ["STEM.Computing"], // optional: top topics
  "ec": 12,             // optional: editor edit count
  "tmp": 1              // optional: 1 if temporary account
}
```

#### Measured Bandwidth (November 2026)

| Mode | Bandwidth per Listener | Hourly Data |
| --- | --- | --- |
| Direct, edits only (`recentchange`) | ~53 KB/s | ~190 MB/hr |
| Direct, with extra data (4 streams) | ~120–130 KB/s | ~450 MB/hr |
| **Via relay (English Wikipedia, with extra data)** | **~0.6 KB/s** | **~2 MB/hr** |

---

## Visual Renderer & UI

### Canvas Rendering (`src/visual/renderer.js`)

- **Timing sync**: `audioTimeToPerf(time)` in `src/main.js` converts each note's scheduled `AudioContext` timestamp to `performance.now()`, adding `ctx.outputLatency || ctx.baseLatency`, so circles appear on the exact frame their note reaches the speakers.
- **Deterministic placement**: `positionFor(edit)` hashes `${langCode}:${title}` with FNV-1a (`hashString`) to seed `mulberry32`, producing stable `(x, y)` coordinates and stereo pan `((x / width) * 2 - 1) * 0.6`.
- **Lifecycle**: Circles live for `60 s` with cubic ease-in-out opacity decay (`LIFE_MS = 60_000`). Initial ripples last `2.5 s`; titles hold for `1 s` and fade over `2 s` (re-triggered on hover). Click any circle to open its Wikipedia diff, or click a new-user banner to open their User Talk page.
- **Background protection**: If `items.length > 3000` while a tab is hidden, stale items are pruned on insert. Toggling **Hide graphics for background listening** pauses `requestAnimationFrame` and clears active items.

### Visual Signal Key (`src/data/signals.js` & `src/ui/signals.js`)

| Element | Visual Representation |
| --- | --- |
| Registered / Logged-out / Bot | White (`rgba(255,255,255,0.5)`), Green (`rgba(46,204,113,0.5)`), Purple (`rgba(155,89,182,0.5)`) fill |
| Revert | Ring **closes inward** over the `0.75 s` backwards swell, plus an anticlockwise arrow inside the circle |
| Revert risk (≥ 0.6, human) | Dashed red halo (`#ff6b5e`) |
| Newcomer (≤ 50 edits, human) | 3 outward-drifting 4-point glints (`#fff6c8`) + lasting star on the circle rim |
| Topic area outline | Culture `#e7a24a` · Geography `#4fbf8a` · History & society `#d9739b` · Science & tech `#5aa9f0` |

### URL Parameters & Settings Persistence

- **Query parameters**:
  - `?source=live|direct|sim|replay` — force a specific feed source.
  - `?relay=https://your-relay.example` or `?relay=off` — override the build's relay URL at runtime.
  - `?debug` — include non-article namespaces (`ns !== 0`, direct feed only).
- **URL hash** (compatible with original Hatnote links): `#en,de,wikidata,notitles,nowelcomes`.
- **`localStorage`**: Sound & signal preferences (`l2w.sound.v1`) and feed mode/extras (`l2w.feed.v1`).

---

## Relay Service & Deployment

`relay/` is a standalone Node.js 22+ HTTP server with **zero npm dependencies**. It uses a custom streaming SSE parser (`relay/sse.mjs`) over native `fetch`, resumes upstream streams with `Last-Event-ID`, backs off exponentially (`1 s` → `30 s`), aborts and reconnects if upstream goes silent for `60 s`, sends `: ping` heartbeats every `20 s`, and disconnects slow consumers whose write buffer exceeds `1 MB`.

### HTTP Endpoints

| Endpoint | Description |
| --- | --- |
| `GET /feed?langs=en,de` | SSE stream of compact wire messages filtered to valid language codes. Emits an initial `event: hello` with protocol version and active languages. Returns `400` (no valid langs), `414` (query > 400 chars), `429` (per-IP limit), or `503` (global listener cap). |
| `GET /health` | JSON telemetry (`ok`, `uptimeSec`, `listeners`, `listenersByLanguage`, `addresses`, `upstream`, `merger`, `messagesSent`, `memoryMb`). Returns `200` when Wikimedia is connected and active, `503` otherwise. |
| `GET /live` | Plain-text `ok` liveness probe (used by Fly.io health checks so a Wikimedia outage does not restart the container). |

### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8080` | HTTP listen port |
| `ALLOWED_ORIGINS` | `*` | Comma-separated CORS origins (e.g., `https://your-site.netlify.app`) |
| `CONTACT` | Repo URL | Included in the upstream `User-Agent` per Wikimedia's policy |
| `HOLD_MS` | `1500` | Merger hold duration (ms) for enrichment signals |
| `STREAMS` | `recentchange,page_change,risk,topics` | Comma-separated upstream EventStreams |
| `MAX_LISTENERS` | `2000` | Maximum concurrent SSE clients |
| `MAX_PER_IP` | `8` | Maximum concurrent clients per IP (`Fly-Client-IP` trusted only when `FLY_APP_NAME` is set) |

### Running via Docker

Build from the repository root so the image includes `src/data/` and `src/util/`:

```sh
docker build -f relay/Dockerfile -t l2w-relay .
docker run -p 8080:8080 \
  -e ALLOWED_ORIGINS=https://your-site.netlify.app \
  -e CONTACT=https://github.com/alaric-visi/listen-to-wikipedia \
  l2w-relay
```

### Deploying the Relay on Fly.io

`fly.toml` configures a single always-on `shared-cpu-1x` (256 MB) machine in London (`lhr`) with `auto_stop_machines = "off"` so the upstream Wikimedia connection stays open. The default relay configured in `src/config.js` is `https://listen-to-wikipedia-relay.fly.dev`.

```sh
# First-time setup (--ha=false keeps it to one machine / one upstream connection)
fly launch --copy-config --name listen-to-wikipedia-relay --region lhr --ha=false --yes

# Day-to-day operations
fly deploy                                              # deploy changes (use --depot=false if layer push hangs)
fly logs                                                # follow logs (prints a JSON stats line every 10 min)
fly status                                              # machine status
curl https://listen-to-wikipedia-relay.fly.dev/health   # upstream & listener telemetry
```

Once the frontend has a final URL, tighten `ALLOWED_ORIGINS` in `fly.toml` and redeploy.

### Deploying the Frontend on Netlify

Connect the repository to Netlify. `netlify.toml` sets `npm run build`, publish directory `dist`, and Node 22.
- Set `VITE_RELAY_URL` in Netlify environment variables to point to a custom relay, or `off` to always connect directly to Wikimedia.
- At build time, the `netlifyHeaders` Vite plugin (`vite.config.js`) writes `dist/_headers` with strict security headers (`X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, and a `Content-Security-Policy` whose `connect-src` automatically whitelists `'self'`, `https://stream.wikimedia.org`, and the resolved relay origin) plus immutable asset caching.

---

## Recording, Replay & Offline Simulation

- **Recording format (`src/data/recording.js`)**: Gzip-compressed NDJSON (`.ndjson.gz` via `CompressionStream`, falling back to plain `.ndjson`), capped at 250,000 lines. Line 1 is a JSON header (`format: "listen-to-wikipedia-recording"`, `version: 1`, `source: "direct" | "relay"`, `langs`, `streams`, `durationMs`); subsequent lines are `{"t": ms, "e": rawEvent}` or `{"t": ms, "w": wireMessage}`.
- **Bundled sample**: `public/recordings/wiki-sample.ndjson.gz` contains 90 seconds of real edits from six Wikipedias (`en`, `de`, `fr`, `es`, `ja`, `it`), replayed through the exact same `FeedPipeline` as live data (`?source=replay`).
- **Offline simulator (`src/data/simulator.js`)**: Open `?source=sim` (and tick **Extra data** in Settings → Feed for simulated reverts, revert risk, newcomer edit counts, and article topics) to run completely offline with drifting Poisson edit rates and log-normal edit sizes.

---

## Local Development & Testing

Requires **Node.js ≥ 20** (Node 22 recommended).

```sh
npm install
npm run dev          # start Vite dev server at http://localhost:5173
npm run relay        # start local relay at http://localhost:8080 (use with ?relay=http://localhost:8080)
npm test             # run Vitest unit & integration test suite
npm run build        # production build into dist/ (also generates dist/_headers)
npm run preview      # preview the production build locally
```

### Test Suite (`tests/`)

| File | Coverage |
| --- | --- |
| `tests/normalize.test.js` | Event normalization, temporary accounts, IPv4/IPv6, `auth.wikimedia.org` sign-ups, hashtags |
| `tests/signals.test.js` | Revert, risk, newcomer, and topic-area classification predicates |
| `tests/data-layer.test.js` | Enrichment parsers, `Merger` hold/early/late behavior, `DelayTracker`, wire protocol, recordings |
| `tests/engine.test.js` | Web Audio conductor, beat-grid quantization, voice-leading, moods, and signal gestures (with `fake-audio.js`) |
| `tests/ui.test.js` | URL hash settings parsing/serialization, RC log formatting, EPM calculation |
| `tests/relay.test.js` | Relay HTTP endpoints, SSE fan-out, language filtering, CORS, per-IP limits, health/live probes |
| `tests/relay-live.test.js` | End-to-end replay of recorded live fixtures through the relay |

---

## License & Credits

- **Original Work**: Based on [Listen to Wikipedia](https://github.com/hatnote/listen-to-wikipedia) by **Hatnote** (Stephen LaPorte and Mahmoud Hashemi), inspired by Maximillian Laumeister's [BitListen](https://www.bitlisten.com/) ([Listen to Bitcoin](https://github.com/MaxLaumeister/Listen-To-Bitcoin)).
- **Audio Samples**: Original celesta, clavinet, and string swell recordings were prepared by the original authors using [SoX](http://sox.sourceforge.net/).
- **License**: Distributed under the **BSD 3-Clause License**, retaining the original Hatnote BSD 3-Clause copyright notice and Maximillian Laumeister's MIT notice for portions derived from Listen to Bitcoin. See [`LICENSE`](LICENSE) (and [`public/LICENSE.txt`](public/LICENSE.txt), served at `/LICENSE.txt` on the deployed site—keep both files identical).
- **Non-Endorsement**: Per clause 3 of the BSD 3-Clause License, the names of Hatnote and the original contributors are not used to endorse or promote this fork, and they have not endorsed this version.
