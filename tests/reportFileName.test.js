import { describe, it, expect } from 'vitest';
import { reportFileName } from '../frontend/aiRoute.js';
describe('reportFileName', () => {
  it('derives the name from the report content and strips forbidden characters', () => {
    const n = reportFileName(['אישורים שפג תוקפם', 'מעון הדקל', 'a/b:c'], new Date(2026, 11, 3, 11, 49));
    expect(n).toBe('KinderGuard - אישורים שפג תוקפם - מעון הדקל - a b c - 2026-12-03_1149');
  });
  it('falls back when empty', () => { expect(reportFileName([], new Date(2026, 0, 2, 3, 4))).toBe('KinderGuard - דוח - 2026-01-02_0304'); });
});
