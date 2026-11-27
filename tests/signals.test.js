import { describe, expect, it } from 'vitest';
import {
  AREAS, areaOf, defaultSignals, isNewcomer, isRevertEdit, isRisky, SIGNALS,
} from '../src/data/signals.js';

describe('edit signals', () => {
  it('classifies reverts, risk and newcomers', () => {
    expect(isRevertEdit({ revert: { method: 'undo' } })).toBe(true);
    expect(isRevertEdit({ revert: null, isRevert: false })).toBe(false);
    expect(isRisky({ risk: 0.6 })).toBe(true);
    expect(isRisky({ risk: 0.59 })).toBe(false);
    expect(isRisky({ risk: 0.9, isBot: true })).toBe(false);
    expect(isRisky({ risk: null })).toBe(false);
    expect(isNewcomer({ editor: { editCount: 50 } })).toBe(true);
    expect(isNewcomer({ editor: { editCount: 51 } })).toBe(false);
    expect(isNewcomer({ editor: null })).toBe(false);
  });

  it('takes the area of the most likely topic', () => {
    expect(areaOf({ topics: ['STEM.Physics', 'Culture.Media.Films'] })).toBe('STEM');
    expect(areaOf({ topics: ['Culture.Biography.Biography*'] })).toBe('Culture');
    expect(areaOf({ topics: [] })).toBeNull();
    expect(areaOf({ topics: ['Unknown.Thing'] })).toBeNull();
    expect(AREAS).toHaveLength(4);
  });

  it('turns every signal on by default', () => {
    expect(Object.keys(defaultSignals())).toEqual(SIGNALS.map((s) => s.id));
    expect(Object.values(defaultSignals()).every(Boolean)).toBe(true);
  });
});
