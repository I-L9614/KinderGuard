import { describe, it, expect } from 'vitest';
import { suggestBranch, suggestBranches } from '../src/ai/branchMatch.js';

const B = [
  { _id: 'b1', name: 'מעון יער יתיר', address: 'יער יתיר 4, לוד' },
  { _id: 'b2', name: 'מעון הדקל', address: 'הדקל 12, רמלה' },
];
describe('suggestBranch', () => {
  it('matches the daycare by the street read from the document', () => {
    expect(suggestBranch('אנאל, יער יתיר 4, לוד', B)).toEqual({ id: 'b1', name: 'מעון יער יתיר', by: 'address' });
  });
  it('matches by address when the branch name differs', () => {
    const r = suggestBranch('אנאל, רחוב הדקל 12 רמלה', [{ _id: 'x', name: 'מעון שמש', address: 'הדקל 12, רמלה' }]);
    expect(r).toEqual({ id: 'x', name: 'מעון שמש', by: 'address' });
  });
  it('suggests nothing when two branches match or none', () => {
    expect(suggestBranch('יער יתיר', [{ _id: 'b3', name: 'גן יער יתיר' }, { _id: 'b4', name: 'מעון יער יתיר' }])).toBeNull();
    expect(suggestBranch('אנאל לוד', B)).toBeNull();
    expect(suggestBranch('', B)).toBeNull();
    expect(suggestBranch('מעון', [{ _id: 'q', name: 'מעון' }])).toBeNull();
  });
  it('lists every candidate instead of picking, and street beats the chain name', () => {
    const two = [{ _id: 'a', name: 'מעון א', address: 'השקמה 3, חולון' }, { _id: 'b', name: 'מעון ב', address: 'השקמה 9, בת ים' }];
    expect(suggestBranches('אנאל השקמה 3', two).map((x) => x.id)).toEqual(['a', 'b']);
    expect(suggestBranch('אנאל השקמה 3', two)).toBeNull();
    expect(suggestBranches('אנאל שמש', [{ _id: 'c', name: 'אנאל מעון שמש', address: 'השקמה 3' }]).map((x) => x.by)).toEqual(['name']);
  });
  it('does not match a partial word', () => {
    expect(suggestBranch('הדקלים 5', [{ _id: 'b2', name: 'מעון הדקל' }])).toBeNull();
  });
});
