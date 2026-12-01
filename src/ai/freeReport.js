import mongoose from 'mongoose';
import Branch from '../models/Branch.js';
import Authority from '../models/Authority.js';
import RentPayment from '../models/RentPayment.js';
import MiscPayment from '../models/MiscPayment.js';
import Supplier from '../models/Supplier.js';
import { getAdminId } from '../utils/access.js';
import { normName } from '../utils/normName.js';
import { roundShekel, shekel } from '../utils/money.js';
import { israelToday } from '../utils/israelTime.js';

// runReport (the ready-report reader) is injected by the caller to keep the import one-directional.

// Free-form read-only reports: when no ready report matches the request, the model writes a structured
// "report plan" (entity + filters + grouping + metric). The server validates every piece against the
// allowlists below and runs it with the same scoping as the ready reports. The model never sees the
// database and never writes a query: unknown entities, fields, operators or values are refused, names
// are resolved to IDs server-side, and every name/status must appear in the USER's own words (current
// or earlier in the conversation) exactly like the ready-report picker. Fails closed: anything
// unbuildable becomes a clear message, never a silently broader report.

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (v) => typeof v === 'string' && ISO.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
const clip = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
const PSTATUS_WORDS = { Pending: /ממתינ|עתידי|טרם/, Handed: /הופקד|נמסר|הוגש/, Cleared: /שולמ|נפרע|נפרעו|סולק/, Cancelled: /בוטל|מבוטל/ };
const STATUS_HE = { Pending: 'ממתין', Handed: 'נמסר', Cleared: 'נפרע', Cancelled: 'בוטל' };

export const FREE_ENTITIES = {
  rent_payments: {
    adminOnly: true,
    label: 'תשלומי שכירות בטווח תאריכים חופשי',
    groupBy: ['branch', 'authority', 'month', 'status'],
    metrics: ['list', 'sum', 'count'],
  },
  misc_payments: {
    adminOnly: true,
    label: 'תשלומים שונים לספקים בטווח תאריכים חופשי',
    groupBy: ['supplier', 'month', 'status', 'method', 'branch'],
    metrics: ['list', 'sum', 'count'],
  },
  licenses_missing: {
    adminOnly: false,
    label: 'סניפים שחסרים להם כמה סוגי אישורים בבקשה אחת',
    metrics: ['list'],
  },
};

export const freeReportSystem = () => { const t = israelToday(); return `אתה בונה תוכנית דוח קריאה בלבד במערכת KinderGuard, כשאין דוח מוכן שמתאים לבקשה. החזר JSON בלבד, בלי טקסט נוסף. אין לך גישה לנתונים.
התאריך היום: ${t.toISOString().slice(0, 10)}. "השנה" = ${t.getUTCFullYear()}, "החודש" = החודש הקלנדרי הנוכחי. חודש בלי שנה = ההופעה האחרונה של אותו חודש.
מבנה כללי: {"entity": אחת מ-${Object.keys(FREE_ENTITIES).join(', ')}, "title": "כותרת קצרה בעברית", ...שדות לפי הישות}. אם משהו חסר או לא ברור (איזה סניף, אילו תאריכים, איזה סוג אישור) החזר {"clarify": "שאלת הבהרה קצרה בעברית"}. אם הבקשה לא מתאימה לאף ישות החזר {"entity": null}.
ישות rent_payments - תשלומי שכירות בטווח חופשי: {"from": "YYYY-MM-DD", "to": "YYYY-MM-DD" (כולל; כשיש תנאי אחר כמו סטטוס או סניף אפשר לדלג על התאריכים והשרת יכסה הכול), "branch": "שם סניף כפי שנכתב בבקשה" (אופציונלי), "authority": "שם גוף משלם כפי שנכתב" (אופציונלי), "status": Pending|Handed|Cleared|Cancelled (רק אם נכתב במפורש: ממתין/נמסר/נפרע/בוטל), "groupBy": branch|authority|month|status (אופציונלי - פירוט לפי), "metric": list|sum|count (list=רשימת תשלומים, sum=סכומים, count=כמה תשלומים; ברירת מחדל: sum כשיש groupBy, אחרת list)}. המר תאריכים בעברית ל-ISO: "ממרץ עד מאי 2026" = from 2026-03-01 to 2026-05-31. "כל 2025" = 2025-01-01 עד 2025-12-31.
ישות misc_payments - תשלומים שונים לספקים (לא שכירות; צ'קים והעברות לספק קבוע או בלי ספק): {"from": "YYYY-MM-DD", "to": "YYYY-MM-DD" (כולל; כשיש תנאי אחר אפשר לדלג), "supplier": "שם ספק כפי שנכתב בבקשה" (אופציונלי), "status": Pending|Handed|Cleared|Cancelled (רק אם נכתב במפורש), "method": cheque|transfer (רק אם נכתב: צ'ק/העברה), "branch": "שם סניף כפי שנכתב בבקשה" (אופציונלי, תשלומים ששויכו לסניף), "groupBy": supplier|month|status|method|branch (אופציונלי), "metric": list|sum|count}.
ישות licenses_missing - סניפים שחסר להם אישור אחד או יותר (אין להם בכלל, או שפג התוקף): {"types": ["שם סוג אישור כפי שנכתב", ...] (חובה, עד 5), "branch": "שם סניף כפי שנכתב" (אופציונלי), "intersect": true רק כשמבקשים מעונות שחסרים להם כל הסוגים יחד (גם וגם)}. דוגמה: "אילו מעונות חסרים להם גם בודק חשמל 5 שנתי וגם חשמלאי מוסמך שנתי" = {"entity":"licenses_missing","types":["בודק חשמל 5 שנתי","חשמלאי מוסמך שנתי"],"intersect":true}.
אם יש שיחה קודמת, ההודעה הנוכחית היא ההמשך שלה: פתור הפניות לפי ההקשר.`; };

// Validates the model's plan. Returns { spec } or { untraced: true } or { clarify } or null.
export const parseFreeSpec = (raw, user, traceText) => {
  let o; try { o = JSON.parse(String(raw).replace(/^```(?:json)?\s*|\s*```$/g, '').trim()); } catch { return null; }
  if (!o || typeof o !== 'object') return null;
  if (typeof o.clarify === 'string' && o.clarify.trim()) return { clarify: clip(o.clarify, 300) };
  const def = o.entity && FREE_ENTITIES[o.entity];
  if (!def) return null;
  if (def.adminOnly && user.role !== 'Admin') return null;
  const text = normName(traceText || '');
  const spec = { entity: o.entity, title: clip(o.title, 80) || def.label };
  const tracedName = (v) => { const s = clip(v, 80); return s && text.includes(normName(s)) ? s : null; };
  if (o.entity === 'rent_payments') {
    const hasOther = !!(o.branch || o.authority || o.status);
    if (!o.from && !o.to && hasOther) { o.from = '2020-01-01'; o.to = israelToday().toISOString().slice(0, 10); }
    if (!validDay(o.from) || !validDay(o.to) || o.from > o.to) return { clarify: 'לאיזה טווח תאריכים? כתבו מאיזה תאריך עד איזה תאריך.' };
    if (o.from < '2020-01-01') return { clarify: 'אפשר להפיק דוח החל מינואר 2020.' };
    spec.from = o.from; spec.to = o.to;
    if (o.branch != null && o.branch !== '') { const v = tracedName(o.branch); if (!v) return { untraced: true }; spec.branch = v; }
    if (o.authority != null && o.authority !== '') { const v = tracedName(o.authority); if (!v) return { untraced: true }; spec.authority = v; }
    if (o.status != null && o.status !== '') {
      const w = PSTATUS_WORDS[o.status];
      if (!w || !w.test(traceText || '')) return { untraced: true };
      spec.status = o.status;
    }
    if (o.groupBy != null && o.groupBy !== '') { if (!FREE_ENTITIES.rent_payments.groupBy.includes(o.groupBy)) return null; spec.groupBy = o.groupBy; }
    spec.metric = FREE_ENTITIES.rent_payments.metrics.includes(o.metric) ? o.metric : (spec.groupBy ? 'sum' : 'list');
    if (spec.groupBy && spec.metric === 'list') spec.metric = 'sum';
    return { spec };
  }
  if (o.entity === 'misc_payments') {
    const hasOther = !!(o.supplier || o.status || o.method || o.branch);
    if (!o.from && !o.to && hasOther) { o.from = '2020-01-01'; o.to = '2100-01-01'; }
    if (!validDay(o.from) || !validDay(o.to) || o.from > o.to) return { clarify: 'לאיזה טווח תאריכים? כתבו מאיזה תאריך עד איזה תאריך.' };
    if (o.from < '2020-01-01') return { clarify: 'אפשר להפיק דוח החל מינואר 2020.' };
    spec.from = o.from; spec.to = o.to;
    if (o.supplier != null && o.supplier !== '') { const v = tracedName(o.supplier); if (!v) return { untraced: true }; spec.supplier = v; }
    if (o.branch != null && o.branch !== '') { const v = tracedName(o.branch); if (!v) return { untraced: true }; spec.branch = v; }
    if (o.status != null && o.status !== '') {
      const w = PSTATUS_WORDS[o.status];
      if (!w || !w.test(traceText || '')) return { untraced: true };
      spec.status = o.status;
    }
    if (o.method != null && o.method !== '') {
      const w = { cheque: /צ'?ק|שיק/, transfer: /העברה|העברות/ }[o.method];
      if (!w || !w.test(traceText || '')) return { untraced: true };
      spec.method = o.method;
    }
    if (o.groupBy != null && o.groupBy !== '') { if (!FREE_ENTITIES.misc_payments.groupBy.includes(o.groupBy)) return null; spec.groupBy = o.groupBy; }
    spec.metric = FREE_ENTITIES.misc_payments.metrics.includes(o.metric) ? o.metric : (spec.groupBy ? 'sum' : 'list');
    if (spec.groupBy && spec.metric === 'list') spec.metric = 'sum';
    return { spec };
  }
  if (o.entity === 'licenses_missing') {
    const types = Array.isArray(o.types) ? o.types.slice(0, 5).map((t) => tracedName(t)) : [];
    if (!types.length || types.some((t) => !t)) return { clarify: 'איזה סוג אישור או סוגים? כתבו את השם כפי שהוא במערכת.' };
    spec.types = [...new Set(types)];
    if (o.branch != null && o.branch !== '') { const v = tracedName(o.branch); if (!v) return { untraced: true }; spec.branch = v; }
    spec.intersect = o.intersect === true && spec.types.length > 1;
    return { spec };
  }
  return null;
};

const GROUP_LABEL = { Pending: 'ממתין', Handed: 'נמסר', Cleared: 'נפרע', Cancelled: 'בוטל' };
const monthKey = (d) => new Date(d).toISOString().slice(0, 7);
const monthLabel = (ym) => new Intl.DateTimeFormat('he-IL', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${ym}-01T00:00:00Z`));

// Runs a validated spec. Returns { title, rows, summary?, note?, filters } ready for the generic card + print view.
// deps.runReport: the ready-report reader (reportReads), used for the licenses_missing semantics.
export const runFreeReport = async (user, spec, { runReport }) => {
  const adminId = getAdminId(user);
  const out = { title: spec.title, filters: [] };
  if (spec.entity === 'licenses_missing') {
    // Reuses the ready-report reader (same missing/expired semantics and branch scoping); types arrive as a list.
    const meta = { limit: 200 };
    let rows = await runReport(user, { report: 'licenses_missing', types: spec.types, branch: spec.branch }, meta);
    out.filters = [`סוגי אישור: ${spec.types.join(', ')}`, ...(spec.branch ? [`סניף: ${spec.branch}`] : [])];
    if (spec.intersect) {
      const want = spec.types.length;
      const byB = new Map();
      for (const r of rows) { const cur = byB.get(r.branch) || new Set(); cur.add(r.type); byB.set(r.branch, cur); }
      rows = [...byB.entries()].filter(([, s]) => s.size === want).map(([branch, s]) => ({ branch, missing: [...s].join(', ') })).sort((a, b) => a.branch.localeCompare(b.branch, 'he'));
      out.note = `מוצגים רק מעונות שחסרים להם כל ${want} סוגי האישורים.`;
    } else if (meta.applicable !== undefined) {
      out.note = `חסר אצל ${rows.length ? new Set(rows.map((r) => r.branch)).size : 0} מתוך ${meta.applicable} סניפים שבהם נדרש האישור.`;
    }
    out.rows = rows;
    return out;
  }
  if (spec.entity === 'misc_payments') {
    const q = { adminId, dueDate: { $gte: new Date(`${spec.from}T00:00:00Z`), $lte: new Date(`${spec.to}T23:59:59Z`) } };
    if (spec.status === 'Open') q.status = { $in: ['Pending', 'Handed'] }; else if (spec.status) q.status = spec.status; else q.status = { $ne: 'Cancelled' };
    if (spec.method) q.method = spec.method;
    out.filters.push(spec.to >= '2100-01-01' ? 'כל התאריכים' : `טווח: ${spec.from.split('-').reverse().join('.')} עד ${spec.to.split('-').reverse().join('.')}`);
    if (spec.status) out.filters.push(`סטטוס: ${spec.status === 'Open' ? 'פתוחים (ממתינים או צ׳ק שנמסר)' : STATUS_HE[spec.status]}`);
    if (spec.method) out.filters.push(`אמצעי: ${spec.method === 'cheque' ? 'צ׳ק' : 'העברה'}`);
    if (spec.supplier) {
      const sups = await Supplier.find({ adminId }).select('name').lean();
      const n = normName(spec.supplier); const hit = sups.filter((x) => normName(x.name) === n || normName(x.name).includes(n) || n.includes(normName(x.name)));
      if (!hit.length) return { ...out, rows: [], note: `לא נמצא ספק בשם "${spec.supplier}".` };
      q.supplierId = { $in: hit.map((x) => x._id) }; out.filters.push(`ספק: ${spec.supplier}`);
    }
    if (spec.branch) {
      const bs = await Branch.find({ adminId }).select('name').lean();
      const n = normName(spec.branch); const hit = bs.filter((b) => normName(b.name) === n || normName(b.name).includes(n) || n.includes(normName(b.name)));
      if (!hit.length) return { ...out, rows: [], note: `לא נמצא סניף בשם "${spec.branch}".` };
      q.branchId = { $in: hit.map((b) => b._id) }; out.filters.push(`סניף: ${spec.branch}`);
    }
    const ps = await MiscPayment.find(q).sort({ dueDate: 1 }).select('supplierName branchName dueDate amount method status description').lean();
    const rounded = ps.map((x) => ({ ...x, r: roundShekel(x.amount), sup: x.supplierName || 'ללא ספק', br: x.branchName || 'ללא סניף (ארגוני)' }));
    const summarize = (keyOf, labelOf) => {
      const by = new Map();
      for (const x of rounded) { const k = keyOf(x); const cur = by.get(k) || { name: labelOf(x, k), count: 0, total: 0 }; cur.count += 1; cur.total += x.r; by.set(k, cur); }
      const groups = [...by.values()].sort((a, b) => String(a.name).localeCompare(String(b.name), 'he'));
      return { total: groups.reduce((s, g) => s + g.total, 0), groups };
    };
    if ((spec.metric === 'count' || spec.metric === 'sum') && !spec.groupBy) {
      const s = summarize(() => '', () => '');
      out.rows = [{ summary: `${ps.length} תשלומים · סכום כולל ${shekel(s.total)}` }];
      return out;
    }
    if (spec.groupBy) {
      const keyOf = { supplier: (x) => x.sup, branch: (x) => x.br, month: (x) => monthKey(x.dueDate), status: (x) => x.status, method: (x) => x.method }[spec.groupBy];
      const labelOf = { supplier: (x) => x.sup, branch: (x) => x.br, month: (x, k) => monthLabel(k), status: (x) => GROUP_LABEL[x.status] || x.status, method: (x) => (x.method === 'cheque' ? 'צ׳קים' : 'העברות') }[spec.groupBy];
      out.summary = summarize(keyOf, labelOf);
      out.rows = out.summary.groups.map((g) => ({ [spec.groupBy]: g.name, payments: `${g.count} תשלומים`, amount: g.total }));
      return out;
    }
    const total = summarize(() => '', () => '').total;
    out.note = `${ps.length} תשלומים בטווח · סכום כולל ${shekel(total)}`;
    out.rows = rounded.slice(0, 200).map((x) => ({ supplier: x.sup, ...(x.branchName ? { branch: x.branchName } : {}), dueDate: new Date(x.dueDate).toISOString().slice(0, 10), amount: x.r, method: x.method === 'cheque' ? 'צ׳ק' : 'העברה', status: STATUS_HE[x.status] || x.status, ...(x.description ? { for: x.description } : {}) }));
    return out;
  }
  if (spec.entity === 'rent_payments') {
    const branchFilter = { kind: { $ne: 'property' }, ...(user.role === 'Admin' ? { adminId } : { adminId, _id: { $in: user.accessibleBranches || [] } }) };
    const q = { adminId, dueDate: { $gte: new Date(`${spec.from}T00:00:00Z`), $lte: new Date(`${spec.to}T23:59:59Z`) } };
    if (spec.status) q.status = spec.status; else q.status = { $ne: 'Cancelled' };
    out.filters.push(`טווח: ${spec.from.split('-').reverse().join('.')} עד ${spec.to.split('-').reverse().join('.')}`);
    if (spec.status) out.filters.push(`סטטוס: ${STATUS_HE[spec.status]}`);
    if (spec.branch) {
      const branches = await Branch.find(branchFilter).select('name').lean();
      const n = normName(spec.branch); const hit = branches.filter((b) => normName(b.name) === n || normName(b.name).includes(n) || n.includes(normName(b.name)));
      if (!hit.length) return { ...out, rows: [], note: `לא נמצא סניף בשם "${spec.branch}".` };
      q.branchId = { $in: hit.map((b) => b._id) }; out.filters.push(`סניף: ${spec.branch}`);
    }
    if (spec.authority) {
      const auths = await Authority.find({ adminId }).select('name').lean();
      const n = normName(spec.authority); const hit = auths.filter((a) => normName(a.name) === n || normName(a.name).includes(n) || n.includes(normName(a.name)));
      if (!hit.length) return { ...out, rows: [], note: `לא נמצא גוף משלם בשם "${spec.authority}".` };
      q.authorityId = { $in: hit.map((a) => a._id) }; out.filters.push(`גוף משלם: ${spec.authority}`);
    }
    const ps = await RentPayment.find(q).sort({ dueDate: 1 }).select('branchName authorityName dueDate amount method status').lean();
    const rounded = ps.map((x) => ({ ...x, r: roundShekel(x.amount) }));
    const summarize = (keyOf, labelOf) => {
      const by = new Map();
      for (const x of rounded) { const k = keyOf(x); const cur = by.get(k) || { name: labelOf(x, k), count: 0, total: 0 }; cur.count += 1; cur.total += x.r; by.set(k, cur); }
      const groups = [...by.values()].sort((a, b) => String(a.name).localeCompare(String(b.name), 'he'));
      return { total: groups.reduce((s, g) => s + g.total, 0), groups };
    };
    if (spec.metric === 'count' && !spec.groupBy) {
      const s = summarize(() => '', () => '');
      out.rows = [{ summary: `${ps.length} תשלומים · סכום כולל ${shekel(s.total)}` }];
      return out;
    }
    if (spec.groupBy === 'month') {
      out.summary = summarize(monthKey, (x, k) => monthLabel(k));
      out.rows = out.summary.groups.map((g) => ({ month: g.name, payments: `${g.count} תשלומים`, amount: g.total }));
      return out;
    }
    if (spec.groupBy) {
      const key = { branch: 'branchName', authority: 'authorityName', status: 'status' }[spec.groupBy];
      out.summary = summarize((x) => x[key] || '', (x) => (spec.groupBy === 'status' ? GROUP_LABEL[x.status] || x.status : x[key] || ''));
      const head = { branch: 'branch', authority: 'authority', status: 'status' }[spec.groupBy];
      out.rows = out.summary.groups.map((g) => ({ [head]: g.name, payments: `${g.count} תשלומים`, amount: g.total }));
      return out;
    }
    if (spec.metric === 'sum') {
      const s = summarize(() => '', () => '');
      out.rows = [{ summary: `${ps.length} תשלומים · סכום כולל ${shekel(s.total)}` }];
      return out;
    }
    // list
    out.summary = summarize(() => '', () => '');
    const total = out.summary.total; delete out.summary;
    out.note = `${ps.length} תשלומים בטווח · סכום כולל ${shekel(total)}`;
    out.rows = rounded.slice(0, 200).map((x) => ({ branch: x.branchName, authority: x.authorityName, dueDate: new Date(x.dueDate).toISOString().slice(0, 10), amount: x.r, method: x.method === 'cheque' ? 'צ׳ק' : 'העברה', status: STATUS_HE[x.status] || x.status }));
    return out;
  }
  return { ...out, rows: [] };
};
