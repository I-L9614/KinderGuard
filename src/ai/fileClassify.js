import express from 'express';
import { protect } from '../middleware/authMiddleware.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { matchesDeclaredType } from '../utils/uploadTypes.js';
import { readXlsxFirstSheet } from '../utils/xlsxReader.js';
import { readDocxFirstTable } from '../utils/docxReader.js';
import { requireAiAccess } from './aiAccess.js';
import { readHistoricalPdf } from './historicalPdf.js';
import { historicalKind } from './historicalReview.js';
import { fileUpload, readTextFile, splitLine } from './branchFile.js';

// Read locally. Unidentified documents may contain payment data.
export const KINDS = ['single', 'agreements', 'licenses', 'tasks', 'team', 'branches', 'checks', 'rent_history'];
const ADMIN_ONLY = new Set(['agreements', 'licenses', 'team', 'branches', 'checks', 'rent_history']);

const HEADS = {
  branches: ['שם מעון', 'שם הסניף', 'שם הגן', 'מנהלת', 'מנהל', 'כתובת', 'טלפון', 'מקסימום ילדים', 'תפוסה'],
  team: ['אימייל', 'דואל', 'דוא"ל', 'תפקיד', 'סניפים', 'מייל', 'email'],
  tasks: ['משימה', 'כותרת', 'תאריך יעד', 'הערות', 'תיאור'],
  licenses: ['סוג אישור', 'סוג', 'תאריך הנפקה', 'תאריך תפוגה', 'תאריך פקיעה', 'תחילת תוקף', 'אישור'],
};
const norm = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/["'״׳]/g, '').replace(/\s+/g, ' ').trim();

export const classifyGrid = (grid) => {
  const head = (Array.isArray(grid) && Array.isArray(grid[0]) ? grid[0] : []).map(norm).filter(Boolean);
  if (!head.length) return null;
  const score = {};
  for (const [k, words] of Object.entries(HEADS)) score[k] = new Set(words.map(norm).filter((w) => head.some((h) => h === w || h.includes(w)))).size;
  // Licenses and branches share "סניף"/"שם": require the topic's own distinguishing headers.
  const ranked = Object.entries(score).sort((a, b) => b[1] - a[1]);
  const [best, second] = ranked;
  if (best[1] >= 2 && best[1] > second[1]) return { kind: best[0], reason: `כותרות העמודות: ${head.slice(0, 6).join(', ')}` };
  return null;
};

export const createFileClassifyRouter = () => {
  const router = express.Router();
  router.post('/files/classify', asyncHandler(protect), requireAiAccess, fileUpload.single('file'), asyncHandler(async (req, res) => {
    const f = req.file; if (!f || !f.buffer?.length) return res.status(400).json({ message: 'צרפו קובץ.' });
    const name = f.originalname || ''; const admin = req.user.role === 'Admin';
    const allowed = (k) => KINDS.includes(k) && (admin || !ADMIN_ONLY.has(k));
    const out = (kind, reason, source, extra = {}) => res.json({ kind: kind && allowed(kind) ? kind : null, reason: reason || '', source, ...extra });
    if (/\.(xlsx|docx|csv|tsv|txt)$/i.test(name)) {
      let grid = null;
      try {
        if (/\.xlsx$/i.test(name)) grid = readXlsxFirstSheet(f.buffer).rows;
        else if (/\.docx$/i.test(name)) grid = readDocxFirstTable(f.buffer).rows;
        else { const text = readTextFile(f); if (text !== null) { const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim()); const d = [',', ';', '\t'].map((x) => [x, lines[0] ? lines[0].split(x).length : 0]).sort((a, b) => b[1] - a[1])[0][0]; grid = lines.slice(0, 3).map((l) => splitLine(l, d)); } }
      } catch { grid = null; }
      const history = historicalKind(grid);
      if (history) return out(history, '', 'headers');
      const c = classifyGrid(grid);
      return out(c?.kind || null, c?.reason, 'headers');
    }
    if (!/\.(pdf|jpe?g|png|webp)$/i.test(name) || !matchesDeclaredType(f.buffer, f.mimetype)) return out(null, '', 'unsupported');
    if (f.mimetype === 'application/pdf' && admin) {
      const parsed = await readHistoricalPdf(f.buffer, historicalKind);
      if (parsed) return out(historicalKind(parsed.rows), '', 'local-pdf');
    }
    return out(null, 'PDF או תמונה לא נשלחו לשירות חיצוני. בחרו שימוש לקובץ.', 'topic-required');
  }));
  return router;
};
