// Extra signals about an edit, carried by streams other than
// recentchange. Each parser turns a raw event into
//   { key: 'enwiki:1388176527', revert?, risk?, topics?, editor? }
// or null. `key` is "<wiki database>:<revision id>", the same key the
// normaliser gives the edit itself, so the merger can join them.
//
// Measured on the live feed (Nov 2026), these arrive shortly after the
// recentchange event: tags ~0.25 s (90% < 0.7 s), revert risk ~0.3-1.2 s,
// topics ~0.9 s.

export const STREAMS = {
  recentchange: 'mediawiki.recentchange',
  tags: 'mediawiki.revision-tags-change',
  pageChange: 'mediawiki.page_change.v1',
  risk: 'mediawiki.page_revert_risk_prediction_change.v1',
  topics: 'mediawiki.page_outlink_topic_prediction_change.v1',
};

// MediaWiki marks the *reverting* edit with one of these tags.
const REVERT_TAGS = {
  'mw-undo': 'undo',
  'mw-rollback': 'rollback',
  'mw-manual-revert': 'manual',
};

const TOPIC_THRESHOLD = 0.5;

const key = (wiki, rev) => (wiki && rev ? `${wiki}:${rev}` : null);

function editorFrom({ editCount, isTemp, isBot, registeredAt }) {
  const editor = {};
  if (typeof editCount === 'number') editor.editCount = editCount;
  if (typeof isTemp === 'boolean') editor.isTemp = isTemp;
  if (typeof isBot === 'boolean') editor.isBot = isBot;
  if (registeredAt) editor.registeredAt = registeredAt;
  return Object.keys(editor).length ? editor : undefined;
}

export function parseTagsChange(raw) {
  const k = key(raw.database, raw.rev_id);
  if (!k) return null;
  const out = { key: k };
  const tags = Array.isArray(raw.tags) ? raw.tags : [];
  for (const tag of tags) {
    if (REVERT_TAGS[tag]) {
      out.revert = { method: REVERT_TAGS[tag] };
      break;
    }
  }
  const p = raw.performer || {};
  const editor = editorFrom({
    editCount: p.user_edit_count,
    isBot: p.user_is_bot,
    registeredAt: p.user_registration_dt,
  });
  if (editor) out.editor = editor;
  return out;
}

export function parsePageChange(raw) {
  if (raw.page_change_kind !== 'edit' && raw.page_change_kind !== 'create') return null;
  const rev = raw.revision || {};
  const k = key(raw.wiki_id, rev.rev_id);
  if (!k) return null;
  const out = { key: k };
  if (rev.revert && rev.revert.method) {
    out.revert = { method: rev.revert.method, exact: Boolean(rev.revert.is_exact) };
  } else {
    out.revert = null; // page_change is authoritative: not a revert
  }
  const p = raw.performer || {};
  const editor = editorFrom({
    editCount: p.edit_count,
    isTemp: p.is_temp,
    isBot: p.is_bot,
    registeredAt: p.registration_dt,
  });
  if (editor) out.editor = editor;
  return out;
}

export function parseRevertRisk(raw) {
  const k = key(raw.wiki_id, raw.revision?.rev_id);
  const p = raw.predicted_classification?.probabilities?.true;
  if (!k || typeof p !== 'number') return null;
  return { key: k, risk: Math.round(p * 1000) / 1000 };
}

export function parseTopics(raw) {
  const k = key(raw.wiki_id, raw.revision?.rev_id);
  const probs = raw.predicted_classification?.probabilities;
  if (!k || !probs) return null;
  const topics = Object.entries(probs)
    .filter(([, p]) => p >= TOPIC_THRESHOLD)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([label]) => label);
  return { key: k, topics };
}

const PARSERS = {
  [STREAMS.tags]: parseTagsChange,
  [STREAMS.pageChange]: parsePageChange,
  [STREAMS.risk]: parseRevertRisk,
  [STREAMS.topics]: parseTopics,
};

/** Parse any enrichment event by its stream name; null if not one. */
export function parseEnrichment(raw) {
  const parser = PARSERS[raw?.meta?.stream];
  return parser ? parser(raw) : null;
}

/** "Culture.Media.Music" -> { area: "Culture", topic: "Music" } */
export function topicParts(label) {
  const parts = label.replace(/\*$/, '').split('.');
  return { area: parts[0], topic: parts[parts.length - 1].replace(/_/g, ' ') };
}
