// What an edit "means", beyond its size: shared by the audio engine, the
// renderer and the legend so they always agree.

import { topicParts } from './enrich.js';

export const RISK_THRESHOLD = 0.6;
export const NEWCOMER_MAX_EDITS = 50;

/** The four top-level areas of the outlink topic model, in legend order. */
export const AREAS = [
  { id: 'Culture', label: 'Culture', color: '#e7a24a' },
  { id: 'Geography', label: 'Geography', color: '#4fbf8a' },
  { id: 'History_and_Society', label: 'History & society', color: '#d9739b' },
  { id: 'STEM', label: 'Science & tech', color: '#5aa9f0' },
];

const AREA_IDS = new Set(AREAS.map((a) => a.id));

export const SIGNALS = [
  { id: 'reverts', label: 'Reverts', hint: 'played backwards' },
  { id: 'risk', label: 'Revert risk', hint: 'a clashing note that resolves' },
  { id: 'topics', label: 'Topics', hint: 'register and tone colour' },
  { id: 'newcomers', label: 'Newcomers', hint: 'a high sparkle' },
];

export function defaultSignals() {
  return Object.fromEntries(SIGNALS.map((s) => [s.id, true]));
}

export function isRevertEdit(edit) {
  return Boolean(edit && (edit.revert || edit.isRevert));
}

export function isRisky(edit) {
  return Boolean(edit && !edit.isBot && typeof edit.risk === 'number' && edit.risk >= RISK_THRESHOLD);
}

export function isNewcomer(edit) {
  const ec = edit && edit.editor && edit.editor.editCount;
  return Boolean(edit && !edit.isBot && typeof ec === 'number' && ec <= NEWCOMER_MAX_EDITS);
}

/** The top topic's area (topics come sorted by probability), or null. */
export function areaOf(edit) {
  if (!edit || !edit.topics || !edit.topics.length) return null;
  const { area } = topicParts(edit.topics[0]);
  return AREA_IDS.has(area) ? area : null;
}

export function areaInfo(id) {
  return AREAS.find((a) => a.id === id) || null;
}
