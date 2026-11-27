// Compact message format between the relay and the browser.
// An edit is ~150-250 bytes instead of ~1.4 KB for the raw event (plus
// the extra streams), and URLs are rebuilt in the browser.
//
//   edit:   { k: 'e'|'n'|'u', w: 'enwiki', r, o, t, ns, s, u, f, ts,
//             h?, rv?, rx?, rk?, tp?, ec?, tmp? }
//   update: { k: 'x', w, r, rv?, rx?, rk?, tp?, ec?, tmp? }   (late signals)
//
// f is a bit field: 1 bot, 2 minor, 4 the summary looks like a revert.

import { buildEdit } from './normalize.js';
import { LANGUAGES } from './languages.js';

const KIND_TO_CODE = { edit: 'e', new: 'n', newuser: 'u' };
const CODE_TO_KIND = { e: 'edit', n: 'new', u: 'newuser' };
const byWiki = new Map(LANGUAGES.map((l) => [l.wiki, l]));

function signals(src, out) {
  if (src.revert) {
    out.rv = src.revert.method;
    if (src.revert.exact) out.rx = 1;
  } else if (src.revert === null) {
    out.rv = '';
  }
  if (typeof src.risk === 'number') out.rk = src.risk;
  if (src.topics?.length) out.tp = src.topics;
  const ed = src.editor;
  if (ed && typeof ed.editCount === 'number') out.ec = ed.editCount;
  if (ed && ed.isTemp) out.tmp = 1;
  return out;
}

function readSignals(w) {
  const out = {};
  if ('rv' in w) out.revert = w.rv ? { method: w.rv, ...(w.rx ? { exact: true } : {}) } : null;
  if (typeof w.rk === 'number') out.risk = w.rk;
  if (Array.isArray(w.tp)) out.topics = w.tp;
  if (typeof w.ec === 'number' || w.tmp) {
    out.editor = {};
    if (typeof w.ec === 'number') out.editor.editCount = w.ec;
    if (w.tmp) out.editor.isTemp = true;
  }
  return out;
}

export function encodeEdit(edit) {
  const w = {
    k: KIND_TO_CODE[edit.kind],
    w: edit.wiki,
    u: edit.user,
    ts: Math.round(edit.time / 1000),
  };
  if (edit.kind !== 'newuser') {
    Object.assign(w, { r: edit.revId, o: edit.oldRevId, t: edit.title, ns: edit.ns, s: edit.changeSize });
    const guess = edit.revert === undefined && edit.isRevert;
    const f = (edit.isBot ? 1 : 0) | (edit.isMinor ? 2 : 0) | (guess ? 4 : 0);
    if (f) w.f = f;
    if (edit.hashtags.length) w.h = edit.hashtags;
    signals(edit, w);
  }
  return w;
}

export function encodeUpdate(edit, patch) {
  return signals(patch, { k: 'x', w: edit.wiki, r: edit.revId });
}

/** @returns {{ type: 'edit', edit } | { type: 'update', key, patch } | null} */
export function decodeMessage(w) {
  if (!w || typeof w !== 'object') return null;
  const lang = byWiki.get(w.w);
  if (!lang) return null;
  if (w.k === 'x') {
    return { type: 'update', key: `${w.w}:${w.r}`, patch: readSignals(w) };
  }
  const kind = CODE_TO_KIND[w.k];
  if (!kind) return null;
  const sig = readSignals(w);
  const edit = buildEdit(lang, {
    kind,
    user: w.u,
    time: (w.ts || 0) * 1000,
    revId: w.r,
    oldRevId: w.o,
    title: w.t,
    ns: kind === 'newuser' ? -1 : w.ns,
    changeSize: w.s,
    isBot: Boolean(w.f & 1),
    isMinor: Boolean(w.f & 2),
    hashtags: w.h || [],
    summaryRevert: Boolean(w.f & 4),
    revert: sig.revert,
    risk: sig.risk,
    topics: sig.topics,
    editor: sig.editor,
  });
  return { type: 'edit', edit };
}
