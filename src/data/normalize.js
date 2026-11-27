// Turns raw Wikimedia EventStreams `recentchange` events into simple Edit
// records. Everything downstream (sound, visuals, log) only sees Edit
// records, so the data source can change without touching them.
//
// Edit shape:
//   { id, key, wiki, revId, oldRevId,
//     kind: 'edit' | 'new' | 'newuser', lang, langCode, title, ns,
//     changeSize (number | null), url, user, userUrl, userTalkUrl,
//     isBot, isAnon, isMinor, isNew, isRevert, comment, hashtags, time,
//     // filled in later by the merger, when those streams are on:
//     revert (undefined = unknown | null = no | { method, exact? }),
//     risk (null | 0..1), topics (string[]), editor (null | { editCount, isTemp, registeredAt }) }

import { languageForEvent } from './languages.js';

// Temporary accounts (live on English Wikipedia since Nov 2025) replace
// IP addresses for logged-out editors: ~YYYY-NNNNN-NN.
const TEMP_ACCOUNT_RE = /^~\d{4}-\d+-\d+$/;
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6_RE = /^[0-9a-f:]+$/i;

export function isAnonymousUser(user) {
  if (!user) return false;
  if (TEMP_ACCOUNT_RE.test(user)) return true;
  if (IPV4_RE.test(user)) return true;
  // IPv6: hex groups and colons, at least two colons.
  return IPV6_RE.test(user) && (user.match(/:/g) || []).length >= 2;
}

const HASHTAG_RE = /(?:^|\s)[#＃]([\p{L}\p{N}_]+)/gu;

export function parseHashtags(comment) {
  if (!comment) return [];
  const tags = [];
  for (const m of comment.matchAll(HASHTAG_RE)) tags.push(m[1].toLowerCase());
  return tags;
}

// A keyword guess from the edit summary, used only until (or unless)
// revert data from the tags or page_change streams says otherwise.
const REVERT_RE = /\b(revert|reverted|reverting|rv|rvv|undo|undid|rollback)\b/i;

export function looksLikeRevert(comment) {
  return Boolean(comment) && REVERT_RE.test(comment);
}

function encodeTitle(title) {
  return encodeURIComponent(title.replace(/ /g, '_')).replace(/%3A/gi, ':').replace(/%2F/gi, '/');
}

/**
 * Build an Edit record from plain fields. Shared by the recentchange
 * normaliser and the relay's compact wire format.
 */
export function buildEdit(lang, f) {
  const server = `https://${lang.server}`;
  const user = f.user || '';
  const userPath = encodeTitle(user);
  const userTalkUrl = `${server}/w/index.php?title=User_talk:${userPath}&action=edit&section=new`;
  let url = userTalkUrl;
  if (f.kind !== 'newuser') {
    if (f.revId && f.oldRevId) url = `${server}/w/index.php?diff=${f.revId}&oldid=${f.oldRevId}`;
    else if (f.revId) url = `${server}/w/index.php?oldid=${f.revId}`;
    else url = `${server}/wiki/${encodeTitle(f.title || '')}`;
  }
  const comment = f.comment || '';
  return {
    id: f.id || `${lang.wiki}-${f.revId || user}-${f.time}`,
    key: f.revId ? `${lang.wiki}:${f.revId}` : null,
    wiki: lang.wiki,
    revId: f.revId || null,
    oldRevId: f.oldRevId || null,
    kind: f.kind,
    lang,
    langCode: lang.code,
    title: f.title || '',
    ns: f.ns ?? 0,
    changeSize: typeof f.changeSize === 'number' ? f.changeSize : null,
    url,
    user,
    userUrl: `${server}/wiki/User:${userPath}`,
    userTalkUrl,
    isBot: Boolean(f.isBot),
    isAnon: isAnonymousUser(user),
    isMinor: Boolean(f.isMinor),
    isNew: f.kind === 'new',
    isRevert: f.revert ? true : f.revert === null ? false : (f.summaryRevert ?? looksLikeRevert(comment)),
    comment,
    hashtags: f.hashtags || parseHashtags(comment),
    time: f.time || Date.now(),
    revert: f.revert,
    risk: typeof f.risk === 'number' ? f.risk : null,
    topics: f.topics || [],
    editor: f.editor || null,
  };
}

/**
 * @param {object} raw  A parsed EventStreams recentchange event.
 * @returns {object|null}  An Edit record, or null if the event is not
 *   something the app plays (categorisation, most log entries, other wikis).
 */
export function normalizeEvent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const lang = languageForEvent(raw);
  if (!lang) return null;
  const time = typeof raw.timestamp === 'number' ? raw.timestamp * 1000 : Date.now();
  const id = raw.meta?.id;

  if (raw.type === 'log') {
    // Only genuine self sign-ups. 'autocreate' fires whenever an existing
    // global account first visits a wiki; 'byemail'/'create2' are accounts
    // made by someone else.
    if (raw.log_type === 'newusers' && raw.log_action === 'create') {
      return buildEdit(lang, { id, kind: 'newuser', user: raw.user, ns: -1, time, isBot: raw.bot });
    }
    return null;
  }
  if (raw.type !== 'edit' && raw.type !== 'new') return null;

  const length = raw.length || {};
  let changeSize = null;
  if (typeof length.new === 'number' && typeof length.old === 'number') {
    changeSize = length.new - length.old;
  } else if (typeof length.new === 'number' && raw.type === 'new') {
    changeSize = length.new;
  }
  const rev = raw.revision || {};
  return buildEdit(lang, {
    id,
    kind: raw.type === 'new' ? 'new' : 'edit',
    title: typeof raw.title === 'string' ? raw.title : '',
    ns: typeof raw.namespace === 'number' ? raw.namespace : 0,
    changeSize,
    revId: rev.new || null,
    oldRevId: rev.old || null,
    user: typeof raw.user === 'string' ? raw.user : '',
    isBot: raw.bot,
    isMinor: raw.minor,
    comment: typeof raw.comment === 'string' ? raw.comment : '',
    time,
  });
}

