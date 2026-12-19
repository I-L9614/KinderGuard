import express from 'express';
import mongoose from 'mongoose';
import { matchesDeclaredType } from '../utils/uploadTypes.js';
import { readHistoricalPdf } from './historicalPdf.js';
import { historicalScope } from '../../frontend/historicalScope.js';
import { requireStepUp } from '../utils/stepUp.js';
import { israelMidnightInstant, israelToday, israelParts } from '../utils/israelTime.js';
import HistoricalBatch from '../models/HistoricalBatch.js';
import { HISTORICAL_READ_ONLY_MESSAGE, historicalReadOnly, historicalWritesReady } from './historicalReadiness.js';
import { matchesCheckIndex, matchesSupplierIndex } from './historicalIndexPlan.js';
import { protect, authorizeRoles } from '../middleware/authMiddleware.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { getAdminId } from '../utils/access.js';
import { normName } from '../utils/normName.js';
import { requireAiAccess } from './aiAccess.js';
import { fileUpload, readTextFile, splitLine } from './branchFile.js';
import { readXlsxFirstSheet } from '../utils/xlsxReader.js';
import { readDocxFirstTable } from '../utils/docxReader.js';
import MiscPayment from '../models/MiscPayment.js';
import Supplier from '../models/Supplier.js';
import RentPayment from '../models/RentPayment.js';
import RentAgreement from '../models/RentAgreement.js';
import RentReminder from '../models/RentReminder.js';

const HEADS = {
  supplier: ['ספק', 'שם הספק', 'נמען', 'לכבוד', 'supplier', 'payee'],
  amount: ['סכום', 'סכום השיק', 'סכום תשלום', 'amount'],
  due: ['תאריך יעד', 'מועד תשלום מתוכנן', 'מועד פירעון', 'due date'],
  handed: ['תאריך מסירה', 'תאריך הפקדה', 'handover date'],
  cleared: ['תאריך פירעון', 'תאריך שנפרע', 'clearance date'],
  unspecifiedDate: ['תאריך', 'תאריך השיק', 'date'],
  number: ['מספר שיק', 'מס שיק', 'מספר צק', 'check number', 'check'],
  book: ['מזהה חשבון מנפיק', 'חשבון מנפיק', 'מזהה פנקס', 'מספר פנקס', 'issuing account', 'checkbook id'],
  branch: ['סניף', 'מעון', 'שם הסניף', 'branch'],
  payer: ['גוף משלם', 'רשות', 'גוף תשלום', 'payer', 'authority'],
  method: ['אמצעי תשלום', 'method'],
  status: ['סטטוס', 'מצב תשלום', 'status'],
  direction: ['כיוון תשלום', 'direction'],
};
const HEAD_KEYS = new Map(Object.entries(HEADS).flatMap(([k, v]) => v.map((h) => [normName(h), k])));
const keyFor = (s) => HEAD_KEYS.get(normName(s));
export const historicalKind = (grid) => {
  const keys = new Set((grid?.[0] || []).map(keyFor));
  const checks = keys.has('supplier') && keys.has('number') && keys.has('amount');
  const rent = keys.has('branch') && keys.has('payer') && keys.has('due') && keys.has('amount');
  return checks === rent ? null : checks ? 'checks' : 'rent_history';
};
const checkKey = (book, number) => JSON.stringify([idPart(book), checkNumber(number)]);
const clean = (s) => String(s ?? '').trim();
const idPart = (s) => clean(s).normalize('NFKC').toUpperCase();
const validBook = (s) => /^[\p{L}\p{N}][\p{L}\p{N} /_.:-]{0,79}$/u.test(idPart(s));
const checkNumber = (s) => idPart(s).replace(/^0+(?=\d)/, '');
const exact = (a, b) => Boolean(normName(a)) && normName(a) === normName(b);
const amounts = (s) => /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(s) ? Math.round(Number(s.replaceAll(',', '')) * 100) : null;
const israelDay = (v) => { if (!v) return ''; const { year, month, day } = israelParts(new Date(v)); return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`; };
const snapshot = (p) => Object.fromEntries(['status', 'method', 'amount', 'dueDate', 'paidAt', 'clearedAt', 'groupId', 'checkNumber', 'checkAccount', 'agreementId', 'supplierName', 'branchName', 'authorityName', 'updatedAt'].map((k) => [k, p[k] ?? null]));
const cents = (v) => Math.round(Number(v) * 100);
const iso = (v) => {
  if (v instanceof Date) return Number.isNaN(+v) ? '' : v.toISOString().slice(0, 10);
  const d = clean(v); const m = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(d);
  const date = m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : d;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
  const parsed = new Date(date + 'T00:00:00Z');
  return Number.isNaN(+parsed) || parsed.toISOString().slice(0, 10) !== date ? '' : date;
};
const lookup = (map, s) => Object.hasOwn(map, normName(s)) ? map[normName(s)] : undefined;
const state = (s) => lookup({ pending: 'Pending', 'ממתין': 'Pending', handed: 'Handed', 'נמסר': 'Handed', 'הופקד': 'Handed', cleared: 'Cleared', 'נפרע': 'Cleared' }, s);
const method = (s) => lookup({ cheque: 'cheque', check: 'cheque', 'שיק': 'cheque', 'צק': 'cheque', transfer: 'transfer', 'העברה בנקאית': 'transfer', 'העברה': 'transfer' }, s);
const direction = (s) => lookup({ incoming: 'incoming', 'נכנס': 'incoming', outgoing: 'outgoing', 'יוצא': 'outgoing' }, s);
const MAX_CONFIRM_ROWS = 40;
const MAX_CHECK_ROWS = 1000;
const STATUS = { Pending: 'ממתין', Handed: 'נמסר', Cleared: 'נפרע' };

// Historical evidence never mutates a payment. The two domains share only a review layout.
export const reviewHistorical = ({ kind, grid, records, suppliers = [], problems = [], source = [], writes = null, today = israelToday().toISOString().slice(0, 10) }) => {
  const out = { kind, already: [], proposed: [], review: [], supplierProposals: [], problems: [...problems], readOnly: true };
  const keys = (grid[0] || []).map(keyFor);
  if (new Set(keys.filter(Boolean)).size !== keys.filter(Boolean).length) { out.problems.push('יש כותרות כפולות. תקנו אותן והעלו שוב.'); return out; }
  if (historicalKind(grid) !== kind) { out.problems.push('כותרות הקובץ אינן מספיקות לזיהוי ודאי של סוג הדוח.'); return out; }
  const count = grid.length - 1;
  const limit = kind === 'checks' ? MAX_CHECK_ROWS : MAX_CONFIRM_ROWS;
  if (count > limit) {
    if (kind === 'checks') { out.problems.push(`הדוח מכיל ${count} שורות, מעל מגבלת ${limit}. לא בוצעה בדיקה חלקית ולא הוכנה שמירה.`); return out; }
    out.problems.push(`נבדקו ${limit} השורות הראשונות בלבד מתוך ${count}. העלו את היתר בנפרד.`);
  }
  if (!count) out.problems.push('הטבלה אינה מכילה שורות נתונים.');
  const rs = grid.slice(1, limit+1).map((cells, i) => {
    const row = {}; keys.forEach((k, j) => { if (k) row[k] = clean(cells[j]); });
    const id = kind === 'checks' && row.book && row.number ? JSON.stringify([idPart(row.book), checkNumber(row.number)]) : kind === 'rent_history' && row.branch && row.payer && iso(row.due) && direction(row.direction) ? JSON.stringify([normName(row.branch), normName(row.payer), iso(row.due), direction(row.direction)]) : '';
    return { row, n: i + 2, id, cells };
  });
  const repeats = new Map(); for (const { id } of rs) if (id) repeats.set(id, (repeats.get(id) || 0) + 1);
  for (const { row: r, n, id, cells } of rs) {
    const loc = source[n - 2];
    if (!loc?.unreadable && !cells.some((s) => clean(s))) continue;
    const item = { row: n, title: (kind === 'checks' ? r.supplier : [r.branch, r.payer].filter(Boolean).join(' · ')).slice(0, 145), amount: amounts(r.amount), dueDate: iso(r.due), reference: kind === 'checks' && r.number ? r.number.slice(0, 40) : '' };
    if (loc) Object.assign(item, { page: loc.page, sourceLine: loc.line, issueDate: iso(loc.issueDate), ...(loc.subtotalGroup ? { subtotalGroup: loc.subtotalGroup } : {}) });
    const add = (bucket, message) => out[bucket].push({ ...item, message });
    if (loc?.unreadable) { add('review', 'שורה שלא ניתן לקרוא בבטחה. בדקו מול עמוד המקור.'); continue; }
    if (Object.values(r).some((s) => /^[=+@-]/.test(s) || s.length > 160) || cells.slice(keys.length).some((s) => clean(s))) { add('review', 'ערך או מבנה שורה לא תקין.'); continue; }
    if (r.due && !item.dueDate) { add('review', 'מועד היעד אינו תקין.'); continue; }
    if (!item.title || !item.amount || item.amount > 1_000_000_000) { add('review', 'חסר שם או שהסכום אינו תקין.'); continue; }
    if (repeats.get(id) > 1) { add('review', 'מזהה זהה מופיע בכמה שורות בקובץ. בדקו מול המקור.'); continue; }
    const next = state(r.status);
    const howForDate = kind === 'checks' ? 'cheque' : method(r.method);
    const handed = iso(r.handed); const cleared = iso(r.cleared);
    if (handed) item.handed = handed; if (cleared) item.cleared = cleared;
    const auditDatesMissing = (howForDate === 'cheque' && ['Handed', 'Cleared'].includes(next) && !handed) || (next === 'Cleared' && !cleared);
    const datesConflict = Boolean((r.handed && (!handed || handed > today || howForDate !== 'cheque' || next === 'Pending')) || (r.cleared && (!cleared || cleared > today || next !== 'Cleared')) || (handed && cleared && handed > cleared));
    const datesMatch = (p) => (!handed || israelDay(p.paidAt) === handed) && (!cleared || israelDay(p.clearedAt) === cleared);
    const addWrite = (type, p, fields = {}) => {
      if (!writes) return;
      writes.push({ row: n, type, paymentId: p?._id ? String(p._id) : '', expected: p ? snapshot(p) : null, next, handed, cleared, ...fields, ...(loc?.subtotalGroup ? { verifySubtotal: true } : {}) });
    };
    if (datesConflict) { add('review', 'תאריך המסירה או הפירעון אינו תקין או סותר את מצב התשלום.'); continue; }
    if (kind === 'checks') {
      if (r.book && !cells.numeric?.has(keys.indexOf('book'))) item.book = r.book;
      if (!r.number) { add('review', 'חסר מספר שיק. אי אפשר לזהות אותו.'); continue; }
      if (!r.book || cells.numeric?.has(keys.indexOf('book'))) { add('review', 'הצעה מותנית: בדיקת שיוך או רישום לאחר שתבחרו חשבון או פנקס מנפיק. אין שמירה בשלב זה.'); out.review.at(-1).needsBook = !r.book && !cells.numeric?.has(keys.indexOf('book')); continue; }
      if (r.number.length > 40 || !validBook(r.book) || !/^[A-Z0-9-]+$/.test(checkNumber(r.number))) { add('review', 'פרטי הזיהוי של השיק אינם תקינים.'); continue; }
      const matches = records.filter((p) => p.checkNumber && p.checkAccount && checkNumber(p.checkNumber) === checkNumber(r.number) && idPart(p.checkAccount) === idPart(r.book));
      const similar = records.filter((p) => exact(p.supplierName, r.supplier) && cents(p.amount) === item.amount && (!p.checkNumber || !p.checkAccount));
      if (matches.length > 1) { add('review', 'אותו מזהה נמצא בכמה תשלומים.'); continue; }
      if (matches.length) {
        const p = matches[0];
        if (!exact(p.supplierName, r.supplier) || cents(p.amount) !== item.amount || (item.dueDate && item.dueDate !== iso(p.dueDate)) || p.status === 'Cancelled') { add('review', 'פרטי השיק שונים מהרישום הקיים או שהרישום בוטל.'); continue; }
        if (next && next === p.status && datesMatch(p)) { add('already', `זהות השיק והמצב תואמים (${STATUS[p.status]}).`); continue; }
        if (auditDatesMissing) { add('review', 'חסר תאריך מסירה או פירעון מפורש עבור השינוי.'); continue; }
        if (p.status === 'Handed' && handed && israelDay(p.paidAt) !== handed) { add('review', 'תאריך המסירה בדוח אינו תואם את הרישום הקיים.'); continue; }
        if (next && ((p.status === 'Pending' && next === 'Handed') || (p.status === 'Handed' && next === 'Cleared'))) { add('proposed', `לעדכן את הרישום הקיים: מ${STATUS[p.status]} ל${STATUS[next]}.`); addWrite('check_update', p); continue; }
        add('review', 'זהות השיק תואמת, אבל מצב השיק חסר או סותר את הרישום.'); continue;
      }
      if (similar.length) {
        const p = similar.length === 1 ? similar[0] : null;
        // A pending record may represent the obligation, never an already-recorded
        // physical check. Only a single clean obligation with the exact due day can
        // be shown to the user for explicit linkage and handover.
        if (p && p.status === 'Pending' && !p.checkNumber && !p.checkAccount && item.dueDate && item.dueDate === iso(p.dueDate) && next === 'Handed' && !auditDatesMissing) {
          add('proposed', 'לשייך לתשלום הממתין התואם ולסמן את השיק כנמסר. המספר והמקור יישמרו רק באישור.');
          addWrite('check_link', p, { checkNumber: r.number, checkAccount: r.book, checkKey: checkKey(r.book, r.number) });
        } else add('review', 'יש תשלום דומה, אך זהות השיק אינה מאומתת.');
        continue;
      }
      if (!item.dueDate || !next || auditDatesMissing) { add('review', 'חסרים מועד מתוכנן או מצב מפורש. תאריך כללי אינו תאריך יעד.'); continue; }
      const supplierHits = suppliers.filter((s) => exact(s.name, r.supplier));
      if (supplierHits.some((s) => s.archived)) { add('review', 'ספק תואם נמצא בארכיון. אין ליצור ספק נוסף באותו שם.'); continue; }
      if (supplierHits.length > 1) { add('review', 'יש כמה ספקים בשם דומה.'); continue; }
      if (!supplierHits.length) {
        if (r.supplier.length > 80) { add('review', 'שם הספק ארוך מדי. בדקו את השם לפני יצירה.'); continue; }
        add('supplierProposals', 'ליצור ספק קבוע ולרשום את השיק בשמירה אחת. מחייב אישור נפרד ואינו נכלל בשמירה קבוצתית.');
        addWrite('check_create_supplier', null, { checkNumber: r.number, checkAccount: r.book, checkKey: checkKey(r.book, r.number), amount: item.amount / 100, dueDate: item.dueDate, supplierName: r.supplier });
        continue;
      }
      add('proposed', 'לרשום שיק חדש לספק קיים.');
      addWrite('check_create', null, { checkNumber: r.number, checkAccount: r.book, checkKey: checkKey(r.book, r.number), amount: item.amount / 100, dueDate: item.dueDate, supplierId: String(supplierHits[0]._id), supplierName: supplierHits[0].name });
    } else {
      const way = direction(r.direction); const how = method(r.method);
      if (!r.branch || !r.payer || !item.dueDate || !way || !how || !next) { add('review', 'נדרשים סניף, גוף משלם, מועד מתוכנן, כיוון, אמצעי תשלום ומצב מפורש.'); continue; }
      if (how !== 'cheque' && next === 'Handed') { add('review', 'מצב נמסר אינו תקין להעברה בנקאית.'); continue; }
      const hits = records.filter((p) => exact(p.branchName, r.branch) && exact(p.authorityName, r.payer) && iso(p.dueDate) === item.dueDate && p.direction === way);
      if (hits.length !== 1) { add('review', hits.length ? 'יותר מתשלום מתוכנן אחד תואם.' : 'לא נמצא תשלום מתוכנן תואם. אי אפשר ליצור שורת שכירות בלי לאמת הסכם ולוח תשלומים.'); continue; }
      const p = hits[0];
      if (p.groupId) { add('review', 'שייך לתשלום מרוכז. יש לבדוק את הקבוצה כולה.'); continue; }
      if (cents(p.amount) !== item.amount || p.method !== how || p.status === 'Cancelled') { add('review', 'הסכום, אמצעי התשלום או המצב אינם תואמים לרישום.'); continue; }
      if (p.status === next && datesMatch(p)) { add('already', `רשומת לוח השכירות תואמת (${STATUS[next]}). אין אימות של פעולת הבנק עצמה.`); continue; }
      if (auditDatesMissing) { add('review', 'חסר תאריך מסירה או פירעון מפורש עבור השינוי.'); continue; }
      if (p.status === 'Handed' && handed && israelDay(p.paidAt) !== handed) { add('review', 'תאריך המסירה בדוח אינו תואם את הרישום הקיים.'); continue; }
      if ((p.status === 'Pending' && ['Handed', 'Cleared'].includes(next)) || (p.status === 'Handed' && next === 'Cleared')) { add('proposed', `לבדוק עדכון מצב: מ${STATUS[p.status]} ל${STATUS[next]}.`); addWrite('rent_update', p, { direction: way }); continue; }
      add('review', 'מצב הדוח מוקדם או שונה מהמצב הקיים. לא משנים אותו אוטומטית.');
    }
  }
  return out;
};

const checkIndexReady = async () => {
  try { return (await MiscPayment.collection.indexes()).some(matchesCheckIndex); } catch { return false; }
};
const supplierIndexReady = async () => {
  try { return (await Supplier.collection.indexes()).some(matchesSupplierIndex); } catch { return false; }
};
const saveHistorical = async (e, batch, user) => {
  const adminId = batch.adminId;
  const paidAt = e.handed ? israelMidnightInstant(e.handed) : e.cleared ? israelMidnightInstant(e.cleared) : null;
  const clearedAt = e.cleared ? israelMidnightInstant(e.cleared) : null;
  const audit = { batchId: String(batch._id), row: e.row, approvedBy: String(user._id), approvedAt: new Date(), beforeStatus: e.expected?.status ?? null, reportHandoverDate: e.handed, reportClearanceDate: e.cleared, ...(e.verifySubtotal ? { subtotalExceptionVerified: true } : {}) };
  if (['check_create', 'check_create_supplier'].includes(e.type)) {
    if (!(await checkIndexReady())) return false;
    const checkCreate = async (session = null) => {
      const query = (q) => session ? q.session(session) : q;
      const possible = await query(MiscPayment.find({ adminId, method: 'cheque', $or: [{ checkKey: e.checkKey }, { checkKey: null }] })).select('checkKey supplierName amount checkNumber checkAccount').limit(4001).lean();
      if (possible.length > 4000 || possible.some((p) => p.checkKey === e.checkKey || (p.checkNumber && p.checkAccount && checkKey(p.checkAccount, p.checkNumber) === e.checkKey) || ((!p.checkNumber || !p.checkAccount) && exact(p.supplierName, e.supplierName) && cents(p.amount) === cents(e.amount)))) return false;
      let supplierId = e.supplierId;
      if (e.type === 'check_create_supplier') {
        const nameKey = normName(e.supplierName);
        if (!session || !nameKey || (await Supplier.exists({ adminId, nameKey }).session(session))) return false;
        const [supplier] = await Supplier.create([{ adminId, name: e.supplierName, nameKey }], { session });
        supplierId = supplier._id;
      } else if (!(await Supplier.exists({ adminId, _id: supplierId, name: e.supplierName, archived: { $ne: true } }))) return false;
      await MiscPayment.create([{ adminId, supplierId, supplierName: e.supplierName, method: 'cheque', amount: e.amount, dueDate: new Date(`${e.dueDate}T00:00:00.000Z`), status: e.next, paidAt, clearedAt, checkNumber: e.checkNumber, checkAccount: e.checkAccount, checkKey: e.checkKey, historicalImport: audit }], { ...(session ? { session } : {}) });
      return true;
    };
    if (e.type === 'check_create') return checkCreate();
    if (!(await supplierIndexReady())) return false;
    const session = await mongoose.startSession();
    try { return await session.withTransaction(() => checkCreate(session)); }
    catch (err) { if (err.code === 20 || err.code === 303) return false; throw err; }
    finally { await session.endSession(); }
  }
  if (!['check_link', 'check_update', 'rent_update'].includes(e.type) || !e.expected || !e.paymentId) return false;
  if (e.type === 'rent_update' && !(await RentAgreement.exists({ _id: e.expected.agreementId, adminId, direction: e.direction, status: { $in: ['Active', 'Closed'] } }))) return false;
  if (e.type === 'check_link') {
    if (!(await checkIndexReady())) return false;
    const candidates = await MiscPayment.find({ adminId, method: 'cheque', _id: { $ne: e.paymentId }, $or: [{ checkKey: e.checkKey }, { checkKey: null }] }).select('checkKey supplierName amount checkNumber checkAccount').limit(4001).lean();
    if (candidates.length > 4000 || candidates.some((p) => p.checkKey === e.checkKey || (p.checkAccount && p.checkNumber && checkKey(p.checkAccount, p.checkNumber) === e.checkKey) || ((!p.checkAccount || !p.checkNumber) && exact(p.supplierName, e.expected.supplierName) && cents(p.amount) === cents(e.expected.amount)))) return false;
  }
  const model = e.type === 'rent_update' ? RentPayment : MiscPayment;
  const fields = e.type !== 'rent_update' ? ['supplierName', 'checkNumber', 'checkAccount'] : ['agreementId', 'groupId', 'authorityName', 'branchName'];
  const version = Object.fromEntries([...fields, 'status', 'method', 'amount', 'dueDate', 'paidAt', 'clearedAt', 'updatedAt'].map((k) => [k, e.expected[k]]));
  const r = await model.updateOne({ _id: e.paymentId, adminId, ...version }, { $set: { status: e.next, paidAt, clearedAt, historicalImport: audit, ...(e.type === 'check_link' ? { checkNumber: e.checkNumber, checkAccount: e.checkAccount, checkKey: e.checkKey } : {}) } });
  if (r.modifiedCount !== 1) return false;
  // Match ordinary clearance semantics, but only for this exact payment.
  // A transient reminder error must not cause a retry of the payment write;
  // the regular maintenance pass also reconciles already-cleared payments.
  if (e.type === 'rent_update' && e.next === 'Cleared') {
    await RentReminder.updateMany({ adminId, rentPaymentId: e.paymentId, status: { $in: ['Open', 'In_Progress'] } }, { $set: { status: 'Resolved', resolvedAt: new Date(), resolvedBy: user._id } }).catch(() => {});
  }
  return true;
};

export const createHistoricalReviewRouter = () => {
  const router = express.Router();
  router.post('/history/preview', asyncHandler(protect), authorizeRoles('Admin'), requireAiAccess, fileUpload.single('file'), asyncHandler(async (req, res) => {
    const f = req.file; if (!f?.buffer?.length) return res.status(400).json({ message: 'צרפו טבלת Excel, Word או CSV.' });
    let parsed;
    try {
      if (/\.pdf$/i.test(f.originalname) && matchesDeclaredType(f.buffer, f.mimetype)) {
        parsed = await readHistoricalPdf(f.buffer, historicalKind);
        if (!parsed) return res.status(422).json({ message: 'לא נמצאה טבלה דיגיטלית שאפשר לקרוא בבטחה. העלו Excel או CSV. דבר לא נשלח החוצה.' });
      } else if (/\.xlsx$/i.test(f.originalname)) parsed = readXlsxFirstSheet(f.buffer);
      else if (/\.docx$/i.test(f.originalname)) parsed = readDocxFirstTable(f.buffer);
      else {
        const text = readTextFile(f); if (text === null) return res.status(415).json({ message: 'תצוגת דוחות היסטוריים זו תומכת בטבלאות בלבד. הקובץ לא נשלח החוצה.' });
        const lines = text.replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/);
        const sep = [',', ';', '\t'].sort((a, b) => splitLine(lines[0], b).length - splitLine(lines[0], a).length)[0];
        if (lines.some((line) => (line.match(/"/g) || []).length % 2)) return res.status(422).json({ message: 'יש שורה עם מרכאות לא מאוזנות או שדה מרובה שורות. תקנו את הטבלה והעלו שוב.' });
        parsed = { rows: lines.map((line) => splitLine(line, sep)) };
      }
    } catch { return res.status(400).json({ message: 'לא ניתן לקרוא את הטבלה. נסו CSV עם כותרות ברורות.' }); }
    const kind = historicalKind(parsed.rows);
    if (!kind) return res.status(422).json({ message: 'אין כותרות מספיקות כדי להבדיל בין דוח שיקים ודוח שכירות. לא שויך דבר.' });
    const adminId = getAdminId(req.user);
    const maxRecords = 4000;
    let records; let suppliers = []; let books = [];
    if (kind === 'checks') {
      [records, suppliers] = await Promise.all([
        MiscPayment.find({ adminId, method: 'cheque' }).select('supplierName amount dueDate status checkNumber checkAccount method paidAt clearedAt updatedAt').limit(maxRecords + 1).lean(),
        Supplier.find({ adminId }).select('name archived').limit(maxRecords + 1).lean(),
      ]);
    } else {
      records = await RentPayment.find({ adminId }).select('agreementId branchName authorityName dueDate method amount status groupId paidAt clearedAt updatedAt').limit(maxRecords + 1).lean();
      if (records.length > maxRecords) return res.status(422).json({ message: 'לא ניתן לבדוק את כל הרשומות בחשבון בבטחה. לא שויך דבר.' });
      const ids = [...new Set(records.map((p) => String(p.agreementId)))];
      const agreements = await RentAgreement.find({ adminId, status: { $in: ['Active', 'Closed'] }, _id: { $in: ids } }).select('direction').lean();
      const byId = new Map(agreements.map((a) => [String(a._id), a.direction]));
      records.forEach((p) => { p.direction = byId.get(String(p.agreementId)); });
    }
    if (records.length > maxRecords || suppliers.length > maxRecords) return res.status(422).json({ message: 'לא ניתן לבדוק את כל הרשומות בחשבון בבטחה. לא שויך דבר.' });
    const bookCol = (parsed.rows[0] || []).findIndex((h) => keyFor(h) === 'book');
    if (kind === 'checks') {
      books = [...new Set(records.map((p) => p.checkAccount).filter((b) => b && validBook(b)))].sort((a, b) => a.localeCompare(b));
      if (req.body.issuingBook) {
        const chosen = books.find((b) => b === req.body.issuingBook);
        if (!chosen) return res.status(400).json({ message: 'בחרו חשבון או פנקס מהרשימה.' });
        const col = bookCol === -1 ? parsed.rows[0].length : bookCol;
        if (bookCol === -1) parsed.rows[0][col] = 'מזהה פנקס';
        for (const row of parsed.rows.slice(1)) if (!clean(row[col]) && row.some((v) => clean(v))) row[col] = chosen;
      }
    }
    const evidenceError = () => res.status(400).json({ message: 'פרטי האימות אינם תואמים לשורות בדוח או למקורות הקיימים.' });
    if (req.body.rowEvidence) {
      if (!parsed.chequeExport) return evidenceError();
      let input;
      try { input = JSON.parse(req.body.rowEvidence); } catch { return evidenceError(); }
      if (!Array.isArray(input) || input.length > MAX_CHECK_ROWS || new Set(input.map(x=>x?.row)).size !== input.length) return evidenceError();
      const col = (key, label) => { const n=parsed.rows[0].findIndex(h=>keyFor(h)===key); return n>=0?n:parsed.rows[0].push(label)-1; };
      const payee=col('supplier','ספק'), book=col('book','מזהה פנקס'), handover=col('handed','תאריך מסירה'), status=col('status','סטטוס');
      for(const item of input) {
        const r=parsed.rows[item?.row-1];
        if (!Number.isInteger(item?.row) || item.row<2 || !r || parsed.source[item.row-2]?.unreadable || Object.keys(item).some(k=>!['row','book','payee','handed'].includes(k))) return evidenceError();
        if (item.book !== undefined) { if (typeof item.book!=='string'||!books.includes(item.book)|| (r[book] && r[book]!==item.book)) return evidenceError(); r[book]=item.book; }
        if (item.payee !== undefined) { if (r[payee]||typeof item.payee!=='string'||!clean(item.payee)||item.payee.length>80) return evidenceError();r[payee]=clean(item.payee); }
        if (item.handed !== undefined) { if (r[handover]||r[status]||typeof item.handed!=='string'||!iso(item.handed)||iso(item.handed)>israelToday().toISOString().slice(0,10)) return evidenceError();r[handover]=iso(item.handed);r[status]='נמסר'; }
      }
    }
    const writes = [];
    const result = reviewHistorical({ kind, grid: parsed.rows, records, suppliers, problems: parsed.problems || [], source: parsed.source, writes });
    if (parsed.coverage) result.coverage = { ...parsed.coverage, reviewed: result.already.length + result.proposed.length + result.review.length + result.supplierProposals.length };
    if (parsed.subtotalWarning) result.subtotalWarning = parsed.subtotalWarning;
    if (parsed.chequeExport) result.exportNotice = 'זהו דוח שיקים מונפקים. תאריך השיק ותאריך היעד אינם הוכחה למסירה או לפירעון. אין בדוח תאריכי מסירה מאומתים.';
    if (parsed.chequeExport) {
      const bcol=parsed.rows[0].findIndex(h=>keyFor(h)==='book');
      const hcol=parsed.rows[0].findIndex(h=>keyFor(h)==='handed');
      for(const r of result.review) if(!parsed.source[r.row-2]?.unreadable) { const line=parsed.rows[r.row-1]; r.evidenceNeeded={payee:!r.title,book:!clean(line?.[bcol]),handed:!clean(line?.[hcol])}; }
    }
    result.books = books;
    result.selectedBook = typeof req.body.issuingBook === 'string' ? req.body.issuingBook : '';
    const ready = await historicalWritesReady();
    if (!ready) result.writeUnavailable = HISTORICAL_READ_ONLY_MESSAGE;
    if (ready && !result.problems.length) {
      const available = writes.filter((e) => e.type !== 'check_create_supplier');
      const makeBatch = async (entries) => HistoricalBatch.create({ userId: req.user._id, adminId, entries, expiresAt: new Date(Date.now() + 30 * 60 * 1000) });
      if (available.length && result.proposed.length === available.length) {
        if (available.length <= MAX_CONFIRM_ROWS) { result.batchId = String((await makeBatch(available))._id); result.batchRows = available.map(e=>e.row); }
        else {
          result.confirmationGroups = [];
          for (let i=0; i<available.length; i+=MAX_CONFIRM_ROWS) {
            const entries=available.slice(i,i+MAX_CONFIRM_ROWS);
            result.confirmationGroups.push({ batchId: String((await makeBatch(entries))._id), rows: entries.map(e=>e.row) });
          }
        }
        result.canConfirm = true;
      }
      for (const item of result.supplierProposals) {
        const e = writes.find((action) => action.type === 'check_create_supplier' && action.row === item.row);
        if (e) item.batchId = String((await makeBatch([e]))._id);
      }
    }
    return res.json(result);
  }));
  router.post('/history/:id/confirm', asyncHandler(protect), authorizeRoles('Admin'), requireAiAccess, asyncHandler(async (req, res, next) => {
    if (!(await historicalWritesReady())) return historicalReadOnly(res);
    if (!/^[a-f\d]{24}$/i.test(req.params.id)) return res.status(404).json({ message: 'הבדיקה לא נמצאה.' });
    req.batchFilter = { _id: req.params.id, userId: req.user._id, adminId: getAdminId(req.user), expiresAt: { $gt: new Date() } };
    const batch = await HistoricalBatch.findOne(req.batchFilter).lean();
    if (!batch) return res.status(404).json({ message: 'הבדיקה לא נמצאה או שפג תוקפה.' });
    if (batch.status === 'done') return res.json({ result: batch.result, duplicate: true });
    if (batch.status !== 'pending') return res.status(409).json({ message: 'השמירה כבר התחילה. אין לאשר שוב; בדקו מול הרשומות לפני העלאה חוזרת.' });
    const rows = req.body?.rows;
    if (!Array.isArray(rows) || !rows.length || rows.length > MAX_CONFIRM_ROWS || new Set(rows).size !== rows.length || rows.some((n) => !batch.entries.some((e) => e.row === n))) return res.status(400).json({ message: 'אפשר לבחור רק שורות ברורות מתוך התצוגה.' });
    const verified = req.body?.verifiedSubtotalRows ?? [];
    const required = batch.entries.filter(e=>e.verifySubtotal && rows.includes(e.row)).map(e=>e.row);
    if (!Array.isArray(verified) || verified.length !== required.length || new Set(verified).size !== required.length || verified.some(r=>!required.includes(r))) return res.status(400).json({ message: 'אמתו מול המקור את הפרטים של כל שיק שבקבוצה עם פער.' });
    req.selectedRows = rows; req.stagedRows = batch.entries.map(e=>e.row); req.verifiedSubtotalRows = verified;
    return next();
  }), requireStepUp('ai:history', (req) => historicalScope(req.params.id, req.selectedRows, req.stagedRows, req.verifiedSubtotalRows)), asyncHandler(async (req, res) => {
    if (!(await historicalWritesReady())) return historicalReadOnly(res);
    const batch = await HistoricalBatch.findOneAndUpdate({ ...req.batchFilter, status: 'pending' }, { $set: { status: 'running' } }, { returnDocument: 'after' });
    if (!batch) return res.status(409).json({ message: 'הבדיקה השתנתה או שהשמירה כבר התחילה. אין לאשר שוב.' });
    const result = [];
    for (const entry of batch.entries.filter((e) => req.selectedRows.includes(e.row))) {
      try { const saved = (await historicalWritesReady()) && await saveHistorical(entry, batch, req.user); result.push({ row: entry.row, saved, message: saved ? 'נשמר' : 'הרישום השתנה, כבר קיים או שלא ניתן לאמת את ההגנות. לא נשמר.' }); }
      catch (e) { result.push({ row: entry.row, saved: false, uncertain: e.code !== 11000, message: e.code === 11000 ? 'השיק או הספק כבר רשומים. לא נשמר שינוי נוסף.' : 'לא ניתן לאמת את תוצאת השמירה. בדקו מול הרשומות לפני ניסיון נוסף.' }); }
    }
    await HistoricalBatch.updateOne({ _id: batch._id, status: 'running' }, { $set: { status: 'done', result } });
    return res.json({ result });
  }));
  return router;
};
