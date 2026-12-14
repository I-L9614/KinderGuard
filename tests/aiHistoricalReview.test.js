import { describe, it, expect } from 'vitest';
import { historicalKind, reviewHistorical } from '../src/ai/historicalReview.js';
const checkHead = ['ספק', 'סכום', 'מספר שיק', 'מזהה פנקס', 'סטטוס', 'תאריך יעד', 'תאריך מסירה'];
const check = (rows, records = [], suppliers = []) => reviewHistorical({ kind: 'checks', grid: [checkHead, ...rows], records, suppliers });
const old = { supplierName: 'ספק א', amount: 100, checkNumber: '101', checkAccount: 'A', status: 'Handed', dueDate: '2026-01-01' };
const rentHead = ['סניף', 'גוף משלם', 'סכום', 'תאריך יעד', 'כיוון תשלום', 'אמצעי תשלום', 'סטטוס', 'תאריך פירעון'];
const r = ['גן עינב', 'מועצה', '1200', '2026-01-01', 'נכנס', 'העברה', 'נפרע', '2026-01-06'];
const p = { branchName: 'גן עינב', authorityName: 'מועצה', amount: 1200, dueDate: '2026-01-01', direction: 'incoming', method: 'transfer', status: 'Pending' };
const rent = (rows, records = []) => reviewHistorical({ kind: 'rent_history', grid: [rentHead, ...rows], records });
describe('local historical comparisons', () => {
  it('recognizes distinct report types, does not route generic financial tables', () => {
    expect(historicalKind([checkHead])).toBe('checks'); expect(historicalKind([rentHead])).toBe('rent_history');
    expect(historicalKind([['ספק', 'סכום']])).toBeNull();
  });
  it('splits verified identity, proposed additions, and unverified look-alikes without writes', () => {
    const result = check([['ספק א','100','0101','A','נמסר','2026-01-01'], ['ספק ב','200','102','B','נמסר','2026-01-01','2026-01-02'], ['ספק א','100','101','','נמסר','2026-01-01']], [old], [{ name: 'ספק ב' }]);
    expect(result.readOnly).toBe(true);
    expect(result.already.map((x) => x.row)).toEqual([2]);
    expect(result.proposed.map((x) => x.row)).toEqual([3]);
    expect(result.review.map((x) => x.row)).toEqual([4]);
  });
  it('conflicts, changed details, missing status, and repeated identity do not silently pass', () => {
    const same = ['ספק א','100','101','A','נמסר','2026-01-01'];
    expect(check([same, same], [old]).review).toHaveLength(2);
    expect(check([[...same.slice(0, 4), '', '2026-01-01']], [old]).review).toHaveLength(1);
    expect(check([['ספק א','101','101','A','נמסר','2026-01-01']], [old]).review).toHaveLength(1);
    expect(check([['ספק א','100','101','B','נמסר','2026-01-01']], [old]).already).toHaveLength(0);
  });
  it('offers a link to an exact single pending obligation, never an already-recorded check', () => {
    const row = ['ספק א', '100', '101', 'A', 'נמסר', '2026-01-01', '2026-01-02'];
    const legacy = { ...old, status: 'Pending', checkNumber: '', checkAccount: '' };
    expect(check([row], [legacy]).proposed[0].message).toContain('לשייך');
    expect(check([row], [legacy, { ...legacy }]).review).toHaveLength(1);
    expect(check([row], [{ ...legacy, status: 'Handed' }]).already).toHaveLength(0);
  });
  it('rent matches scheduled obligation with explicit direction, not a bank transaction', () => {
    expect(rent([r], [p]).proposed).toHaveLength(1);
    expect(rent([r.slice(0, -1)], [p]).review).toHaveLength(1);
    expect(rent([r], [{ ...p, status: 'Cleared', clearedAt: new Date('2026-01-05T22:00:00Z') }]).already[0].message).toContain('אין אימות');
    expect(rent([r], [{ ...p, groupId: 'group' }]).review).toHaveLength(1);
    expect(rent([r], [{ ...p, direction: 'outgoing' }]).review).toHaveLength(1);
    expect(rent([r], [p, { ...p }]).review).toHaveLength(1);
    expect(rent([r]).review).toHaveLength(1);
  });
});
