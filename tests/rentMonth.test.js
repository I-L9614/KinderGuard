import { describe, it, expect } from 'vitest';
import fs from 'fs';
import { ymOf, shiftYm, monthBounds, monthLimits, paymentGroup } from '../frontend/rentMonth.js';

describe('rent month view helpers', () => {
  it('the page copy is identical to the server copy', () => {
    expect(fs.readFileSync('frontend/rentMonth.js', 'utf8')).toBe(fs.readFileSync('src/utils/rentMonth.js', 'utf8'));
  });
  it('month arithmetic, bounds and limits (3 back, 24 forward)', () => {
    expect(shiftYm('2026-11', 1)).toBe('2026-12'); expect(shiftYm('2026-12', 1)).toBe('2027-01'); expect(shiftYm('2026-01', -1)).toBe('2025-12');
    const b = monthBounds('2026-02'); expect(b.from.toISOString().slice(0, 10)).toBe('2026-02-01'); expect(b.to.toISOString().slice(0, 10)).toBe('2026-03-01');
    expect(monthLimits(new Date(Date.UTC(2026, 10, 29)))).toEqual({ cur: '2026-11', min: '2026-08', max: '2028-11' });
    expect(ymOf(new Date(Date.UTC(2026, 10, 30)))).toBe('2026-11');
  });
  it('groups: open and past due is not handled, open and later is upcoming, cleared is done', () => {
    const today = new Date(Date.UTC(2026, 10, 29)); const d = (day) => new Date(Date.UTC(2026, 10, day));
    expect(paymentGroup({ status: 'Pending', dueDate: d(28) }, today)).toBe('unhandled');
    expect(paymentGroup({ status: 'Handed', dueDate: d(1) }, today)).toBe('unhandled');
    expect(paymentGroup({ status: 'Pending', dueDate: d(29) }, today)).toBe('upcoming');
    expect(paymentGroup({ status: 'Handed', dueDate: d(30) }, today)).toBe('upcoming');
    expect(paymentGroup({ status: 'Cleared', dueDate: d(1) }, today)).toBe('done');
  });
});
