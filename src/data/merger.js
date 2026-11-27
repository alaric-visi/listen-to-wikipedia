// Joins edits with the extra signals that arrive a moment later on other
// streams (revert, revert risk, topics, editor experience).
//
// Each edit is held for `holdMs`, collecting whatever arrives, then
// emitted. Signals that arrive before their edit are kept briefly and
// applied when it shows up. Signals that arrive after an edit was emitted
// are passed on as updates. Pure logic with an injectable clock, so it
// runs the same in the browser, in the relay and in tests.

export function applyEnrichment(edit, enr) {
  const patch = {};
  if ('revert' in enr) {
    // A revert tag or revert details mean "yes". page_change also says
    // "no" (null), which only counts if nothing has said "yes".
    if (enr.revert) patch.revert = enr.revert;
    else if (edit.revert === undefined) patch.revert = null;
  }
  if (typeof enr.risk === 'number') patch.risk = enr.risk;
  if (Array.isArray(enr.topics)) patch.topics = enr.topics;
  if (enr.editor) patch.editor = { ...(edit.editor || {}), ...enr.editor };
  Object.assign(edit, patch);
  // Real revert data overrides the keyword guess from the edit summary.
  if ('revert' in patch) edit.isRevert = Boolean(patch.revert);
  return patch;
}

export class Merger {
  /**
   * @param {object} opts
   * @param {(edit) => void} opts.onEmit
   * @param {(edit, patch) => void} [opts.onUpdate]  signal arrived after emit
   * @param {number} [opts.holdMs]     how long to wait for signals
   * @param {number} [opts.earlyMs]    how long to keep signals that beat their edit
   * @param {number} [opts.lateMs]     how long emitted edits accept updates
   * @param {() => number} [opts.now]
   */
  constructor({ onEmit, onUpdate = () => {}, holdMs = 1500, earlyMs = 10_000, lateMs = 15_000, now = () => Date.now() }) {
    this.onEmit = onEmit;
    this.onUpdate = onUpdate;
    this.holdMs = holdMs;
    this.earlyMs = earlyMs;
    this.lateMs = lateMs;
    this.now = now;
    this.pending = new Map(); // key -> { edit, due }
    this.early = new Map(); // key -> { list: [enr], at }
    this.recent = new Map(); // key -> { edit, at }
    this.stats = { held: 0, early: 0, onTime: 0, late: 0, orphan: 0 };
  }

  addEdit(edit) {
    const k = edit.key;
    if (!k || this.holdMs <= 0) {
      this.onEmit(edit);
      return;
    }
    const waiting = this.early.get(k);
    if (waiting) {
      for (const enr of waiting.list) applyEnrichment(edit, enr);
      this.early.delete(k);
    }
    this.stats.held += 1;
    this.pending.set(k, { edit, due: this.now() + this.holdMs });
  }

  addEnrichment(enr) {
    if (!enr?.key) return;
    const p = this.pending.get(enr.key);
    if (p) {
      applyEnrichment(p.edit, enr);
      this.stats.onTime += 1;
      return;
    }
    const r = this.recent.get(enr.key);
    if (r) {
      const patch = applyEnrichment(r.edit, enr);
      this.stats.late += 1;
      if (Object.keys(patch).length) this.onUpdate(r.edit, patch);
      return;
    }
    const e = this.early.get(enr.key);
    if (e) e.list.push(enr);
    else this.early.set(enr.key, { list: [enr], at: this.now() });
    this.stats.early += 1;
  }

  /** Emit edits whose hold has expired and forget stale entries. */
  flush() {
    const now = this.now();
    for (const [k, p] of this.pending) {
      if (p.due > now) break; // insertion order == due order
      this.pending.delete(k);
      this.recent.set(k, { edit: p.edit, at: now });
      this.onEmit(p.edit);
    }
    for (const [k, r] of this.recent) {
      if (now - r.at <= this.lateMs) break;
      this.recent.delete(k);
    }
    for (const [k, e] of this.early) {
      if (now - e.at <= this.earlyMs) break;
      this.early.delete(k);
      this.stats.orphan += 1;
    }
  }

  /** Emit everything now (e.g. when switching sources). */
  drain() {
    for (const [k, p] of this.pending) {
      this.pending.delete(k);
      this.onEmit(p.edit);
    }
  }
}
