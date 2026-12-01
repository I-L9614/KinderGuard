import express from 'express';
import { body } from 'express-validator';
import { protect, authorizeRoles } from '../middleware/authMiddleware.js';
import { handleValidation } from '../middleware/validationMiddleware.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import Branch from '../models/Branch.js';
import { ownedTasksFilter } from '../utils/taskScope.js';
import License from '../models/License.js';
import LicenseType from '../models/LicenseType.js';
import { rentSummary, periodAmount } from '../controllers/rentController.js';
import AiAudit from '../models/AiAudit.js';
import mongoose from 'mongoose';
import AiUserUsage from '../models/AiUserUsage.js';
import Task from '../models/Task.js';
import User from '../models/User.js';
import RentPayment from '../models/RentPayment.js';
import Authority from '../models/Authority.js';
import { loadNotificationItems } from './notificationActions.js';
import RentAgreement from '../models/RentAgreement.js';
import MiscPayment from '../models/MiscPayment.js';
import { getAdminId } from '../utils/access.js';
import logger from '../utils/logger.js';
import { requireAiAccess } from './aiAccess.js';
import { normName } from '../utils/normName.js';
import { israelToday } from '../utils/israelTime.js';
import { roundShekel, shekel } from '../utils/money.js';
import { withHistory, userWords } from './withHistory.js';
import { freeReportSystem, parseFreeSpec, runFreeReport } from './freeReport.js';
import { monthLimits, shiftYm, monthBounds, paymentGroup, GROUP_LABEL, GROUP_ORDER, MONTHS_BACK, MONTHS_FORWARD } from '../utils/rentMonth.js';

// Read-only reports. The model only CHOOSES a report from this allowlist (and a day count); it never
// sees the data and never writes a query. The server runs a fixed query scoped to what the caller may see.
export const REPORTS = {
  licenses_expiring: { title: 'אישורים שתוקפם עומד לפוג', adminOnly: false },
  licenses_expired: { title: 'אישורים שפג תוקפם', adminOnly: false },
  licenses_all: { title: 'כל האישורים הנוכחיים בסניפים שלכם (כולל כאלה שתוקפם פג)', adminOnly: false },
  licenses_history: { title: 'היסטוריית אישורים שהוחלפו', adminOnly: false },
  licenses_chain: { title: 'שרשרת האישורים של סוג אישור בסניף (הנוכחי והקודמים לפי הקישור ביניהם)', adminOnly: false },
  licenses_no_file: { title: 'אישורים ללא קובץ מצורף', adminOnly: false },
  licenses_missing: { title: 'סניפים שחסר להם אישור מסוג מסוים (או שפג תוקפו)', adminOnly: false },
  tasks_overdue: { title: 'משימות באיחור שפתחתם', adminOnly: false },
  branches_overview: { title: 'הסניפים שלכם', adminOnly: false },
  my_profile: { title: 'הפרטים של המשתמש שלכם', adminOnly: false },
  ai_audit: { title: 'פעולות שהעוזר ביצע בחשבון (30 הימים האחרונים)', adminOnly: true },
  ai_usage: { title: 'ניסיונות פנייה למודל דרך נתיבי העוזר, לפי משתמש (30 הימים האחרונים, תצוגה משוערת)', adminOnly: true },
  team_overview: { title: 'צוות המשתמשים בחשבון', adminOnly: true },
  notifications_open: { title: 'התראות פתוחות ובטיפול', adminOnly: false },
  authorities_overview: { title: 'גופי התשלום והסכמים פעילים', adminOnly: true },
  rent_month: { title: 'תשלומי שכירות לפי חודש', adminOnly: true },
  rent_totals: { title: 'סכומי שכירות מצטברים לפי סניף לשנה, כולל סכום כולל', adminOnly: true },
  rent_overdue: { title: 'תשלומי שכירות שעבר מועדם ולא סומנו', adminOnly: true },
  rent_agreements: { title: 'הסכמי שכירות פעילים', adminOnly: true },
  rent_payments: { title: 'תשלומי שכירות של הסכם (לפי סניף, ואפשר גם גוף תשלום וסטטוס)', adminOnly: true },
  rent_active_totals: { title: 'סכומי שכירות של הסכמים פעילים לפי גוף תשלום', adminOnly: true },
  misc_open: { title: 'תשלומים שונים פתוחים (ממתינים וצ׳קים שנמסרו ולא נפרעו)', adminOnly: true },
  misc_overdue: { title: 'תשלומים שונים שעבר מועדם ולא נפרעו', adminOnly: true },
  misc_by_supplier: { title: 'תשלומים שונים לפי ספק: פתוח ושולם', adminOnly: true },
  rent_paid_summary: { title: 'סיכום תשלומי שכירות של השנה (לפי מועד תשלום)', adminOnly: true },
};
const reportSystem = () => { const t = israelToday(); const curMonth = new Intl.DateTimeFormat('he-IL', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(t); const curYear = t.getUTCFullYear(); return `אתה בוחר דוח קריאה בלבד במערכת KinderGuard. התאריך היום: ${day(t)}. החודש הנוכחי: ${curMonth} (monthOffset 0). השנה הנוכחית: ${curYear} (yearOffset 0). אם המשתמש מבקש כמה מבטים על אישורים באותה בקשה (למשל "איפה חסר, איפה קיים ומה עומד לפוג"), החזר {"multi": [עד 4 אובייקטים, כל אחד בצורה שמתוארת בהמשך, רק מדוחות licenses_*]} ובכל אובייקט את אותם סוג וסניף כפי שנכתבו. אחרת החזר JSON בלבד: {"report": אחד מ-${Object.keys(REPORTS).join(', ')}, "days": מספר ימים 1-365 (רק ל-licenses_expiring, ברירת מחדל 60), "branch": "שם סניף כפי שנכתב בבקשה" (אופציונלי, רק לדוחות licenses_*), "type": "שם סוג אישור כפי שנכתב בבקשה" (אופציונלי, רק לדוחות licenses_*), "name": "טקסט שמופיע בשם הסניף, כפי שנכתב בבקשה, כשמבקשים כמה סניפים בשם דומה" (אופציונלי, רק לדוחות licenses_*), בדוח rent_agreements אפשר: "authority": "שם גוף משלם כפי שנכתב", "branch": "שם סניף כפי שנכתב", "direction": "incoming|outgoing" (כל אחד רק אם המשתמש ביקש במפורש). ובדוח team_overview אפשר: "role": "Admin|Manager", "ai": true|false, "branch": "שם סניף כפי שנכתב", "name": "חלק משם כפי שנכתב" (כל אחד רק אם המשתמש ביקש במפורש). ובדוח branches_overview אפשר גם: "status": "Active|Pending_License|Suspended", "noPayer": true (סניפים בלי גוף משלם), "payer": "שם גוף משלם כפי שנכתב", "name": "חלק משם סניף כפי שנכתב" (כל אחד רק אם המשתמש ביקש במפורש)}. אישורים שתוקפם פג בקרוב ("פגים החודש", "פגים השבוע", "עומדים לפוג", "בתוקף עד..."): licenses_expiring עם days מתאים (30 לחודש, 7 לשבוע). "כבר פגו" או "פג תוקפם": licenses_expired. רשימת אישורים שהוחלפו לסוג מסוים בסניף מסוים: licenses_history עם branch ו-type. רשימת סניפים שחסר להם אישור מסוג מסוים (שאין להם אותו בכלל, או שפג תוקפו): licenses_missing עם type כפי שנכתב (חובה). שרשרת מלאה של אישור מסוים (הנוכחי וכל הקודמים לפי הקישור ביניהם) לסוג בסניף: licenses_chain עם branch ו-type שניהם כפי שנכתבו. תשלומי שכירות בודדים של סניף: rent_payments עם branch (חובה, כפי שנכתב), ואפשר authority ו-pstatus (Pending|Handed|Cleared|Cancelled) רק אם נכתבו במפורש. תשלומי שכירות של חודש מסוים בכל הסניפים (מה שיירד, מה שטופל ומה שלא), כולל סכום כולל משולב ופירוט סכומים לפי סניף: rent_month עם "monthOffset" מספר שלם (0 החודש הנוכחי, 1 הבא, -1 הקודם; עד 3 חודשים אחורה). זה הנתיב גם לבקשות כמו "כמה יורד החודש", "סכום כולל לחודש X", "סה״כ וגם פירוט לפי מעון לחודש", "כמה שכירות לא טופלה החודש" או "כמה טופל". סכומי שכירות מצטברים לפי סניף לתקופה ארוכה יותר, כולל סכום כולל לכל הסניפים יחד: rent_totals עם "yearOffset" מספר שלם לשנה קלנדרית (0 השנה הנוכחית, -1 שעברה; עד 3 שנים אחורה ושנה אחת קדימה), למשל "כמה שכירות תרד השנה לכל מעון" או "סה״כ שנתי ופירוט לפי סניף". התראות שהגיעו לאחרונה או שפתוחות: notifications_open. בקשה עם טווח תאריכים חופשי (כמה חודשים רצופים, "מ...עד...", רבעון) ובקשת חסרים עם כמה סוגי אישורים יחד ("גם... וגם...") אינן מתאימות לאף דוח מוכן: החזר {"report": null}. שאלה על תשלומים במצב פירעון מסוים כנושא השאלה ("צ'קים שנמסרו ולא נפרעו", "תשלומים שנפרעו בתקופה", "כמה ממתינים לפירעון") אינה מתאימה לאף דוח מוכן: החזר {"report": null}. אם הבקשה לא מתאימה לאף דוח החזר {"report": null}. אין לך גישה לנתונים. אם יש שיחה קודמת, ההודעה הנוכחית היא ההמשך שלה: פתור הפניות כמו "הסכום הזה" או "הדוח על זה" לפי ההקשר, ובחר את הדוח שהיה נבחר אילו הבקשה נכתבה כמשפט אחד מלא. תשלומים שונים לספקים (לא שכירות): פתוחים, כלומר ממתינים או צ׳קים שנמסרו ולא נפרעו: misc_open. כאלה שעבר מועדם: misc_overdue. סיכום פתוח ושולם לפי ספק: misc_by_supplier.`; };

export { reportSystem };
const USAGE_NOTE = 'תצוגה משוערת בלבד: נספרות רק פניות שעברו דרך נתיבי העוזר בשרת (כולל קריאת מסמכי אישור), לא חיוב ולא מגבלה, ייתכנו רישומים חסרים. המגבלה היחידה שנאכפת היא התקציב הכללי של המערכת.';
const AUDIT_LABELS = { misc_create_payment: 'רישום תשלום שונה', misc_mark_handed: 'סימון תשלום שונה כנמסר', misc_mark_cleared: 'סימון תשלום שונה כנפרע', misc_revert_payment: 'ביטול סימון תשלום שונה', misc_cancel_payment: 'ביטול רישום תשלום שונה', upload_agreement_document: 'העלאת מסמך להסכם', create_license: 'יצירת אישור מקובץ', license_fill_save: 'שמירת אישור שמולא בעזרת העוזר', create_task: 'יצירת משימה', update_task: 'עדכון משימה', close_task: 'סגירת משימה', delete_task: 'מחיקת משימה', create_branch: 'יצירת סניף', update_branch: 'עדכון סניף', delete_branch: 'מחיקת סניף', create_user: 'יצירת משתמש', rent_mark_handed: 'סימון תשלום כנמסר', rent_mark_cleared: 'סימון תשלום כנפרע', rent_edit_payment: 'עריכת תשלום', rent_revert_payment: 'החזרת סטטוס תשלום', create_agreement: 'יצירת הסכם', update_agreement: 'עדכון הסכם', close_agreement: 'סגירת הסכם', delete_agreement_document: 'מחיקת מסמך הסכם', create_authority: 'יצירת רשות', delete_authority: 'מחיקת רשות', create_license_type: 'יצירת סוג אישור', deactivate_license_type: 'השבתת סוג אישור', archive_license: 'העברת אישור לארכיון', delete_license_file: 'מחיקת קובץ אישור', create_payment_group: 'יצירת קבוצת תשלומים', group_mark_handed: 'סימון קבוצה כנמסרה', group_mark_cleared: 'סימון קבוצה כנפרעה', cancel_payment_group: 'ביטול קבוצת תשלומים', revert_payment_group: 'החזרת סטטוס קבוצה', set_notification_status: 'שינוי סטטוס התראה' };
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);

export const parseReportChoice = (raw, user, prompt) => {
  let o; try { o = JSON.parse(String(raw).replace(/^```(?:json)?\s*|\s*```$/g, '').trim()); } catch { return null; }
  const def = o && REPORTS[o.report]; if (!def) return null;
  if (def.adminOnly && user.role !== 'Admin') return null;
  const days = Math.min(365, Math.max(1, Math.floor(Number(o.days)) || 60));
  const choice = { report: o.report, days };
  if (o.report === 'rent_month') { const n = Number(o.monthOffset); choice.monthOffset = Number.isInteger(n) ? n : 0; }
  if (o.report === 'rent_totals') { const n = Number(o.yearOffset); choice.yearOffset = Number.isInteger(n) ? n : 0; }
  // Optional filters apply to license reports only. A name must be written in the user's own request: a filter the
  // model invented is never applied, and the user is told so instead of getting a silently broader report.
  if (String(o.report).startsWith('licenses_')) {
    const text = normName(prompt || '');
    for (const k of ['branch', 'type', 'name']) {
      if (typeof o[k] !== 'string' || !o[k].trim()) continue;
      const v = o[k].trim().slice(0, 80);
      if (prompt !== undefined && !text.includes(normName(v))) choice.untraced = true; else choice[k] = v;
    }
  }
  if (o.report === 'rent_agreements') {
    const raw = String(prompt || ''); const text = normName(raw); const has = prompt !== undefined;
    if (o.direction !== undefined && o.direction !== null && o.direction !== '') { const w = { incoming: /נכנס|משלמת לנו|משלמים לנו|מקבלים/, outgoing: /יוצא|אנחנו משלמים|אנו משלמים|אני משלם/ }[o.direction]; if (w && (!has || w.test(raw))) choice.direction = o.direction; else choice.untraced = true; }
    for (const k of ['authority', 'branch']) {
      if (typeof o[k] !== 'string' || !o[k].trim()) continue;
      const v = o[k].trim().slice(0, 80);
      if (has && !text.includes(normName(v))) choice.untraced = true; else choice[k] = v;
    }
  }
  if (o.report === 'rent_payments') {
    const raw = String(prompt || ''); const text = normName(raw); const has = prompt !== undefined;
    for (const k of ['authority', 'branch']) {
      if (typeof o[k] !== 'string' || !o[k].trim()) continue;
      const v = o[k].trim().slice(0, 80);
      if (has && !text.includes(normName(v))) choice.untraced = true; else choice[k] = v;
    }
    if (o.pstatus !== undefined && o.pstatus !== null && o.pstatus !== '') { const w = { Pending: /ממתינ|עתידי|טרם/, Handed: /הופקד|נמסר|הוגש/, Cleared: /שולמ|נפרע|נפרעו|סולק/, Cancelled: /בוטל|מבוטל/ }[o.pstatus]; if (w && (!has || w.test(raw))) choice.pstatus = o.pstatus; else choice.untraced = true; }
  }
  if (o.report === 'team_overview') {
    const raw = String(prompt || ''); const text = normName(raw); const has = prompt !== undefined;
    if (o.role !== undefined && o.role !== null && o.role !== '') { const w = { Admin: /מנהל(ים|י)?\s*(ה)?חשבון|אדמינ|אדמין|admin/i, Manager: /מנהל(ים|י)?\s*(ה)?סני[ףפ]|manager/i }[o.role]; if (w && (!has || w.test(raw))) choice.role = o.role; else choice.untraced = true; }
    if (o.ai === true || o.ai === false) { if (!has || /(עוזר\s*)?AI|ai/i.test(raw)) choice.ai = o.ai; else choice.untraced = true; }
    for (const k of ['branch', 'name']) {
      if (typeof o[k] !== 'string' || !o[k].trim()) continue;
      const v = o[k].trim().slice(0, 80);
      if (has && !text.includes(normName(v))) choice.untraced = true; else choice[k] = v;
    }
  }
  if (o.report === 'branches_overview') {
    const text = normName(prompt || ''); const raw = String(prompt || '');
    const STATUS_WORDS = { Active: /פעיל/, Pending_License: /ממתינ|רישיון|רשיון/, Suspended: /מושע|הושע|השעי/ };
    if (o.status !== undefined && o.status !== null && o.status !== '') { if (STATUS_WORDS[o.status] && (prompt === undefined || STATUS_WORDS[o.status].test(raw))) choice.status = o.status; else choice.untraced = true; }
    if (o.noPayer === true) { if (prompt === undefined || /(ללא|בלי|אין)[^.\n]{0,25}(גוף\s*(ה)?משלם|גוף\s*(ה)?תשלום|רשות)/.test(raw)) choice.noPayer = true; else choice.untraced = true; }
    for (const k of ['payer', 'name']) {
      if (typeof o[k] !== 'string' || !o[k].trim()) continue;
      const v = o[k].trim().slice(0, 80);
      if (prompt !== undefined && !text.includes(normName(v))) choice.untraced = true; else choice[k] = v;
    }
    if (choice.noPayer && choice.payer) { delete choice.noPayer; choice.untraced = true; }
  }
  return choice;
};
const ambiguous = (message, options, field) => Object.assign(new Error(message), { reportMessage: message, ...(options ? { options, field } : {}) });
const bigrams = (t) => { const x = normName(t).replace(/ /g, ''); const m = new Map(); for (let i = 0; i < x.length - 1; i++) m.set(x.slice(i, i + 2), (m.get(x.slice(i, i + 2)) || 0) + 1); return { m, n: Math.max(0, x.length - 1) }; };
const dice = (a, b) => { const A = bigrams(a); const B = bigrams(b); if (!A.n || !B.n) return 0; let hit = 0; for (const [k, v] of A.m) hit += Math.min(v, B.m.get(k) || 0); return (2 * hit) / (A.n + B.n); };
const PLURAL = { branch: 'סניפים', type: 'סוגי אישורים', authority: 'גופי תשלום', payer: 'גופי תשלום' };
const SINGULAR = { branch: 'סניף', type: 'סוג אישור', authority: 'גוף תשלום', payer: 'גוף משלם' };
const askWhich = (field, names, lead) => ambiguous(`${lead}\n${names.map((n) => '• ' + n).join('\n')}\nכתבו את השם, או "כולם" לכל אלה.`, names, field);
// Resolve a typed name to exact rows: an exact normalized match wins; otherwise exactly one containing match. Several candidates, or a name that
// matches nothing but looks like a few real ones, become a question to the user (options + the field they belong to), never a guess.
const resolveNamed = (rows, text, label, field) => {
  const n = normName(text); const exact = rows.filter((r) => normName(r.name) === n);
  if (exact.length) return exact;
  const part = rows.filter((r) => normName(r.name).includes(n) || n.includes(normName(r.name)));
  const names = [...new Set(part.map((r) => r.name))];
  if (names.length === 1) return part;
  if (names.length) throw askWhich(field, names.slice(0, 12), `למה הכוונה? יש כמה ${PLURAL[field] || label} בשם דומה:`);
  const close = [...new Set(rows.map((r) => r.name))].map((nm) => ({ nm, d: dice(nm, text) })).filter((x) => x.d >= 0.5).sort((a, b) => b.d - a.d).slice(0, 6).map((x) => x.nm);
  if (close.length) throw askWhich(field, close, `לא מצאתי ${SINGULAR[field] || label} בשם "${text}". אולי הכוונה לאחד מאלה:`);
  throw ambiguous(`לא נמצא ${label} בשם "${text}" בין אלה שמותר לכם לראות.`);
};

export const runReport = async (user, { report, days, branch: branchText, type: typeText, status: statusFilter, noPayer, payer: payerText, name: nameText, types: typeList, branches: branchList, role: roleFilter, monthOffset, yearOffset, ai: aiFilter, direction: dirFilter, authority: authText, pstatus: payStatus }, meta = {}) => {
  const adminId = getAdminId(user); const now = new Date();
  const branchFilter = { kind: { $ne: 'property' }, ...(user.role === 'Admin' ? { adminId } : { adminId, _id: { $in: user.accessibleBranches || [] } }) };
  const branches = await Branch.find(branchFilter).select('name').lean(); let ids = branches.map((b) => b._id); const nameOf = new Map(branches.map((b) => [String(b._id), b.name]));
  let typeFilter = {};
  if (String(report).startsWith('licenses_')) {
    if (Array.isArray(branchList) && branchList.length) { const want = new Set(branchList.map((n) => normName(n))); const hit = branches.filter((b) => want.has(normName(b.name))); if (!hit.length) throw ambiguous('לא נמצאו הסניפים שנבחרו.'); ids = hit.map((b) => b._id); }
    else if (branchText) ids = resolveNamed(branches, branchText, 'סניף', 'branch').map((b) => b._id);
    // Free-text name: every visible branch whose name CONTAINS the text (several allowed, unlike branch which must be one). Nothing found is a refusal.
    if (nameText) { const n = normName(nameText); const hit = branches.filter((b) => normName(b.name).includes(n)); if (!hit.length) throw ambiguous(`לא נמצא סניף ששמו מכיל "${nameText}" בין אלה שמותר לכם לראות.`); const keep = new Set(hit.map((b) => String(b._id))); ids = ids.filter((i) => keep.has(String(i))); }
    if (Array.isArray(typeList) && typeList.length) { const all = await LicenseType.find({ adminId }).select('name').lean(); const hit = typeList.flatMap((n) => { const x = all.filter((t) => normName(t.name) === normName(n)); if (!x.length) throw ambiguous(`לא נמצא סוג אישור בשם "${n}".`); return x; }); typeFilter = { licenseTypeId: { $in: hit.map((t) => t._id) } }; }
    else if (typeText) { const all = await LicenseType.find({ adminId }).select('name').lean(); typeFilter = { licenseTypeId: { $in: resolveNamed(all, typeText, 'סוג אישור', 'type').map((t) => t._id) } }; }
  }
  if (report === 'ai_usage') {
    // Best-effort view, not billing: counts requests that reached the model client (including ones the global cap refused); failed writes are skipped.
    const since = new Date(now.getTime() - 30 * 86400000).toISOString().slice(0, 10);
    const users = await User.find({ $or: [{ _id: adminId }, { adminId }] }).select('name').lean(); const un = new Map(users.map((x) => [String(x._id), x.name]));
    const agg = await AiUserUsage.aggregate([{ $match: { adminId: new mongoose.Types.ObjectId(String(adminId)), day: { $gte: since } } }, { $group: { _id: '$userId', attempts: { $sum: '$attempts' } } }  , { $sort: { attempts: -1 } }]);
    meta.total = agg.length;
    const rows = agg.slice(0, 50).map((x) => ({ user: un.get(String(x._id)) || 'משתמש שנמחק', attempts: x.attempts }));
    return rows;
  }
  if (report === 'ai_audit') {
    const since = new Date(now.getTime() - 30 * 86400000);
    const users = await User.find({ $or: [{ _id: adminId }, { adminId }] }).select('name').lean(); const un = new Map(users.map((x) => [String(x._id), x.name]));
    const rows = await AiAudit.find({ adminId, at: { $gte: since } }).sort({ at: -1 }).limit(50).lean();
    return rows.map((x) => ({ when: new Date(x.at).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem' }), user: un.get(String(x.userId)) || '', action: AUDIT_LABELS[x.type] || x.type, target: x.label, outcome: x.outcome === 'done' ? 'בוצע' : 'נדחה בביצוע' }));
  }
  if (report === 'my_profile') {
    // The caller's own record only (name, own email, role, AI flag, own branches). Never a password, token or another user.
    const me = await User.findById(user._id).select('name email role aiEnabled accessibleBranches').lean(); if (!me) return [];
    const mine = me.role === 'Admin' ? 'כל הסניפים' : (me.accessibleBranches || []).map((id) => nameOf.get(String(id))).filter(Boolean).join(', ') || 'אין סניפים משויכים';
    return [{ name: me.name, email: me.email, role: me.role === 'Admin' ? 'מנהל חשבון' : 'מנהל סניף', ai: me.aiEnabled ? 'עוזר AI פעיל' : 'עוזר AI כבוי', branches: mine }];
  }
  if (report === 'team_overview') {
    const allBranches = await Branch.find({ adminId }).select('name').lean(); const bn = new Map(allBranches.map((b) => [String(b._id), b.name]));
    const tq = { $or: [{ _id: adminId }, { adminId }] };
    if (roleFilter) tq.role = roleFilter;
    if (aiFilter === true) tq.aiEnabled = true; if (aiFilter === false) tq.aiEnabled = { $ne: true };
    if (nameText) tq.name = { $regex: nameText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    if (branchText) { const hit = resolveNamed(allBranches, branchText, 'סניף', 'branch'); const hs = hit.map((b) => b._id); tq.$and = [{ $or: [{ role: 'Admin' }, { accessibleBranches: { $in: hs } }] }]; }
    meta.total = await User.countDocuments(tq);
    const users = await User.find(tq).sort({ name: 1 }).limit(meta.limit || 50).select('name role aiEnabled accessibleBranches').lean();
    return users.map((x) => ({ name: x.name, role: x.role === 'Admin' ? 'מנהל חשבון' : 'מנהל סניף', ai: x.aiEnabled ? 'עוזר AI פעיל' : '', branches: x.role === 'Admin' ? 'כל הסניפים' : (x.accessibleBranches || []).map((id) => bn.get(String(id))).filter(Boolean).join(', ') }));
  }
  if (report === 'notifications_open') {
    const items = (await loadNotificationItems(user, 100)).filter((i) => ['Open', 'In_Progress'].includes(i.status)).slice(0, 50);
    return items.map((i) => ({ branch: i.branchName, alert: i.subject, status: i.status === 'Open' ? 'פתוחה' : 'בטיפול' }));
  }
  if (report === 'authorities_overview') {
    const au = await Authority.find({ adminId }).sort({ name: 1 }).limit(100).select('name type').lean();
    const cnt = await RentAgreement.aggregate([{ $match: { adminId, status: 'Active' } }, { $group: { _id: '$authorityId', n: { $sum: 1 } } }]); const cm = new Map(cnt.map((c) => [String(c._id), c.n]));
    return au.map((x) => ({ authority: x.name, type: x.type === 'private' ? 'בעל נכס פרטי' : 'רשות', activeAgreements: `${cm.get(String(x._id)) || 0} הסכמים פעילים` }));
  }
  if (report === 'branches_overview') {
    // Branch list with optional filters (status, payer, no payer, name text). Details come from the caller's own visible branches;
    // the payer name is shown to Admins only, and a payer filter is Admin-only (managers never learn payer data).
    const filtering = statusFilter || noPayer || payerText || nameText;
    if (!filtering && user.role !== 'Admin') return branches.map((b) => ({ branch: b.name }));
    if ((noPayer || payerText) && user.role !== 'Admin') throw ambiguous('סינון לפי גוף משלם זמין למנהל החשבון בלבד.');
    let rows = await Branch.find({ _id: { $in: ids } }).select('name status managerName phone address maxChildren authorityId').sort({ name: 1 }).lean();
    const auths = user.role === 'Admin' ? await Authority.find({ adminId }).select('name').lean() : []; const an = new Map(auths.map((x) => [String(x._id), x.name]));
    if (statusFilter) rows = rows.filter((b) => (b.status || 'Active') === statusFilter);
    if (noPayer) rows = rows.filter((b) => !b.authorityId);
    if (payerText) { const hit = resolveNamed(auths, payerText, 'גוף משלם', 'payer'); const set = new Set(hit.map((x) => String(x._id))); rows = rows.filter((b) => b.authorityId && set.has(String(b.authorityId))); }
    if (nameText) { const n = normName(nameText); rows = rows.filter((b) => normName(b.name).includes(n)); }
    meta.total = rows.length; const label = { Active: 'פעיל', Pending_License: 'ממתין לרישיון', Suspended: 'מושעה' };
    return rows.slice(0, 100).map((b) => ({ branch: b.name, ...(filtering || user.role === 'Admin' ? { status: label[b.status || 'Active'] || b.status, ...(user.role === 'Admin' ? { payer: b.authorityId ? (an.get(String(b.authorityId)) || '') : 'ללא' } : {}), manager: b.managerName || '', phone: b.phone || '', address: b.address || '', ...(b.maxChildren != null ? { children: `ילדים: ${b.maxChildren}` } : {}) } : {}) }));
  }
  if (report === 'tasks_overdue') {
    const t = await Task.find({ adminId, ...ownedTasksFilter(user._id), status: { $ne: 'Done' }, dueDate: { $lt: now } }).sort({ dueDate: 1 }).limit(50).select('title dueDate branchId').lean();
    return t.map((x) => ({ title: x.title, dueDate: day(x.dueDate), branch: nameOf.get(String(x.branchId)) || '' }));
  }
  if (report === 'rent_active_totals') {
    // Reuses the exact computation behind GET /rent/summary (frequency-normalised monthly and yearly figures of ACTIVE agreements).
    let payload; const res = { status() { return res; }, json(v) { payload = v; return res; } };
    await rentSummary({ user }, res);
    const money = shekel; const name = new Map((payload?.authorities || []).map((a) => [String(a._id), a.name]));
    const n = {}; for (const a of payload?.agreements || []) if (a.status === 'Active') { const k = String(a.authorityId?._id || a.authorityId); n[k] = (n[k] || 0) + 1; }
    return Object.entries(payload?.totals || {}).slice(0, 50).map(([k, t]) => ({ authority: name.get(k) || '', summary: `חודשי: ${money(t.monthly)} · שנתי: ${money(t.annual)} · הסכמים פעילים: ${n[k] || 0}` }));
  }
  if (report === 'rent_paid_summary') {
    // Same definition as GET /rent/reports/paid in due-date mode for the current Israeli calendar year, all authorities:
    // cleared = money that actually moved; outstanding = scheduled or handed (a cheque handed over has not cleared).
    const year = Number(new Intl.DateTimeFormat('en', { timeZone: 'Asia/Jerusalem', year: 'numeric' }).format(now));
    const rows = await RentPayment.aggregate([{ $match: { adminId, status: { $ne: 'Cancelled' }, dueDate: { $gte: new Date(Date.UTC(year, 0, 1)), $lte: new Date(Date.UTC(year, 11, 31, 23, 59, 59, 999)) } } }, { $group: { _id: '$authorityName', cleared: { $sum: { $cond: [{ $eq: ['$status', 'Cleared'] }, '$amount', 0] } }, outstanding: { $sum: { $cond: [{ $eq: ['$status', 'Cleared'] }, 0, '$amount'] } }, n: { $sum: 1 } } }, { $sort: { _id: 1 } }, { $limit: 50 }]);
    const money = shekel;
    return rows.map((r) => ({ authority: r._id || '', summary: `שולם בפועל: ${money(r.cleared)} · פתוח: ${money(r.outstanding)} · תשלומים: ${r.n}` }));
  }
  if (report === 'rent_agreements') {
    // One row per ACTIVE agreement (Admin only), scheduled-payment amount as the controller computes it. Optional filters: payer, branch, direction.
    const q = { adminId, status: 'Active' };
    const [allB, allA] = await Promise.all([Branch.find({ adminId }).select('name').lean(), Authority.find({ adminId }).select('name').lean()]);
    if (branchText) q.branchId = { $in: resolveNamed(allB, branchText, 'סניף', 'branch').map((b) => b._id) };
    if (authText) q.authorityId = { $in: resolveNamed(allA, authText, 'גוף משלם', 'authority').map((a) => a._id) };
    if (dirFilter) q.direction = dirFilter === 'outgoing' ? { $in: ['outgoing', null] } : 'incoming';
    meta.total = await RentAgreement.countDocuments(q);
    const list = await RentAgreement.find(q).sort({ updatedAt: -1 }).limit(50).lean();
    const bn = new Map(allB.map((b) => [String(b._id), b.name])); const an = new Map(allA.map((x) => [String(x._id), x.name]));
    const FQ = { monthly: 'חודשי', quarterly: 'רבעוני', annual: 'שנתי', custom: 'מותאם' }; const money = (x) => (x == null ? 'לא הוגדר' : shekel(x));
    return list.map((x) => ({ branch: bn.get(String(x.branchId)) || '', authority: an.get(String(x.authorityId)) || '', direction: x.direction === 'incoming' ? 'הרשות משלמת לכם' : 'אתם משלמים', frequency: FQ[x.frequency] || '', amount: `לתשלום: ${money(periodAmount(x))}`, method: x.paymentMethod === 'cheque' ? 'צ׳ק' : x.paymentMethod === 'transfer' ? 'העברה' : '', firstDue: x.firstDueDate ? 'פרעון ראשון ' + day(x.firstDueDate).replace(/-/g, '\u2011') : '', ...(x.chequeSeries?.seriesEndDate ? { series: `סדרת צ׳קים עד ${day(x.chequeSeries.seriesEndDate).replace(/-/g, '\u2011')}` } : {}) }));
  }
  if (report === 'rent_payments') {
    // Individual scheduled payments of ONE branch (written in the request), optionally one payer and one status written in the request. Read only.
    if (!branchText) throw ambiguous('כדי להציג תשלומי שכירות כתבו את שם הסניף.');
    const [allB, allA] = await Promise.all([Branch.find({ adminId }).select('name').lean(), Authority.find({ adminId }).select('name').lean()]);
    const hit = resolveNamed(allB, branchText, 'סניף', 'branch'); if (hit.length !== 1) throw ambiguous('כתבו את שם הסניף המלא כדי להציג את התשלומים.');
    const q = { adminId, branchId: hit[0]._id, ...(payStatus ? { status: payStatus } : {}) };
    if (authText) { const au = resolveNamed(allA, authText, 'גוף תשלום', 'authority'); if (au.length !== 1) throw ambiguous('כתבו את שם גוף התשלום המלא.'); q.authorityId = au[0]._id; }
    meta.total = await RentPayment.countDocuments(q);
    const sumQ = await RentPayment.aggregate([{ $match: q }, { $group: { _id: null, n: { $sum: 1 }, total: { $sum: '$amount' } } }]);
    meta.summary = { total: roundShekel(sumQ[0]?.total || 0) };
    const ps = await RentPayment.find(q).sort({ dueDate: 1 }).limit(60).select('authorityName dueDate amount method status groupId').lean();
    const SL = { Pending: 'ממתין', Handed: 'הופקד', Cleared: 'שולם', Cancelled: 'בוטל' };
    return ps.map((x) => ({ authority: x.authorityName, dueDate: day(x.dueDate), amount: roundShekel(x.amount), method: x.method === 'cheque' ? 'צ׳ק' : 'העברה', status: SL[x.status] || x.status, ...(x.groupId ? { grouped: 'חלק מתשלום מרוכז' } : {}) }));
  }
  if (report === 'rent_month') {
    // All branches, one calendar month (Israel time). Past months only back to MONTHS_BACK; not-handled payments (open, due date passed) come first.
    const off = Number.isInteger(monthOffset) ? monthOffset : 0; const today = israelToday(); const lim = monthLimits(today); const ym = shiftYm(lim.cur, off);
    if (ym < lim.min) throw ambiguous(`הדוח מציג תשלומי שכירות עד ${MONTHS_BACK} חודשים אחורה בלבד.`);
    if (ym > lim.max) throw ambiguous(`הדוח מציג תשלומי שכירות עד ${MONTHS_FORWARD} חודשים קדימה בלבד.`);
    const { from, to } = monthBounds(ym);
    const q = { adminId, status: { $ne: 'Cancelled' }, dueDate: { $gte: from, $lt: to } };
    const ps = await RentPayment.find(q).select('branchName authorityName dueDate amount method status').lean();
    const rows = ps.map((x) => ({ g: paymentGroup(x, today), x })).sort((a, b) => GROUP_ORDER[a.g] - GROUP_ORDER[b.g] || new Date(a.x.dueDate) - new Date(b.x.dueDate));
    const n = (g) => rows.filter((r) => r.g === g).length;
    meta.total = rows.length; meta.note = `חודש ${new Intl.DateTimeFormat('he-IL', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(from)} · לא טופלו: ${n('unhandled')} · ממתינים: ${n('upcoming')} · טופלו: ${n('done')}`;
    // Combined total + per-branch breakdown over the WHOLE month (not the display window). Each row amount is
    // rounded to whole shekels, and the breakdown sums the same rounded values, so what is shown always adds up.
    const byB = new Map(); for (const { x } of rows) { const k = x.branchName || ''; const cur = byB.get(k) || { name: k, count: 0, total: 0 }; cur.count += 1; cur.total += roundShekel(x.amount); byB.set(k, cur); }
    const groups = [...byB.values()].sort((a, b) => a.name.localeCompare(b.name, 'he'));
    meta.summary = { total: groups.reduce((s, g) => s + g.total, 0), groups };
    return rows.slice(0, meta.limit || 100).map(({ g, x }) => ({ state: GROUP_LABEL[g], branch: x.branchName, authority: x.authorityName, dueDate: day(x.dueDate), amount: roundShekel(x.amount), method: x.method === 'cheque' ? 'צ׳ק' : 'העברה' }));
  }
  if (report === 'rent_totals') {
    // One calendar year (Israel time), all branches: one row per branch with its total and payment count, plus a
    // combined total in the summary. Row totals sum the same rounded amounts the payment list would show.
    const yOff = Number.isInteger(yearOffset) ? yearOffset : 0;
    if (yOff < -3 || yOff > 1) throw ambiguous('דוח הסכומים מציג עד 3 שנים אחורה ושנה אחת קדימה בלבד.');
    const y = israelToday().getUTCFullYear() + yOff; const from = new Date(Date.UTC(y, 0, 1)); const to = new Date(Date.UTC(y + 1, 0, 1));
    const q = { adminId, status: { $ne: 'Cancelled' }, dueDate: { $gte: from, $lt: to } };
    const ps = await RentPayment.find(q).select('branchName amount').lean();
    const byB = new Map(); for (const x of ps) { const k = x.branchName || ''; const cur = byB.get(k) || { name: k, count: 0, total: 0 }; cur.count += 1; cur.total += roundShekel(x.amount); byB.set(k, cur); }
    const groups = [...byB.values()].sort((a, b) => a.name.localeCompare(b.name, 'he'));
    meta.total = ps.length; meta.note = `שנת ${y}`;
    meta.summary = { total: groups.reduce((s, g) => s + g.total, 0), groups };
    return groups.map((g) => ({ branch: g.name, payments: `${g.count} תשלומים`, amount: g.total }));
  }
  if (report === 'misc_open' || report === 'misc_overdue') {
    const q = { adminId, status: report === 'misc_open' ? { $in: ['Pending', 'Handed'] } : { $in: ['Pending', 'Handed'] }, ...(report === 'misc_overdue' ? { dueDate: { $lt: now } } : {}) };
    const agg = await MiscPayment.aggregate([{ $match: q }, { $group: { _id: '$supplierName', n: { $sum: 1 }, total: { $sum: '$amount' } } }]);
    const groups = agg.map((g) => ({ name: g._id || 'ללא ספק', count: g.n, total: roundShekel(g.total) })).sort((a, b) => a.name.localeCompare(b.name, 'he'));
    meta.summary = { total: groups.reduce((sum, g) => sum + g.total, 0), groups };
    meta.total = agg.reduce((sum, g) => sum + g.n, 0);
    const p = await MiscPayment.find(q).sort({ dueDate: 1 }).limit(50).select('supplierName dueDate amount method status description').lean();
    const SL = { Pending: 'ממתין', Handed: 'צ׳ק נמסר, טרם נפרע' };
    return p.map((x) => ({ supplier: x.supplierName || 'ללא ספק', dueDate: day(x.dueDate), amount: roundShekel(x.amount), method: x.method === 'cheque' ? 'צ׳ק' : 'העברה', status: SL[x.status] || x.status, ...(x.description ? { for: x.description } : {}) }));
  }
  if (report === 'misc_by_supplier') {
    const agg = await MiscPayment.aggregate([{ $match: { adminId, status: { $ne: 'Cancelled' } } }, { $group: { _id: '$supplierName', open: { $sum: { $cond: [{ $in: ['$status', ['Pending', 'Handed']] }, '$amount', 0] } }, paid: { $sum: { $cond: [{ $eq: ['$status', 'Cleared'] }, '$amount', 0] } }, n: { $sum: 1 } } }]);
    const rows = agg.map((r) => ({ name: r._id || 'ללא ספק', open: roundShekel(r.open), paid: roundShekel(r.paid), n: r.n })).sort((a, b) => a.name.localeCompare(b.name, 'he'));
    meta.total = rows.length;
    return rows.slice(0, 50).map((r) => ({ supplier: r.name, summary: `פתוח: ${shekel(r.open)} · שולם: ${shekel(r.paid)} · תשלומים: ${r.n}` }));
  }
  if (report === 'rent_overdue') {
    const oq = { adminId, status: 'Pending', dueDate: { $lt: now } };
    const agg = await RentPayment.aggregate([{ $match: oq }, { $group: { _id: '$branchName', n: { $sum: 1 }, total: { $sum: '$amount' } } }]);
    const ogroups = agg.map((g) => ({ name: g._id || '', count: g.n, total: roundShekel(g.total) })).sort((a, b) => a.name.localeCompare(b.name, 'he'));
    meta.summary = { total: ogroups.reduce((s, g) => s + g.total, 0), groups: ogroups };
    const p = await RentPayment.find(oq).sort({ dueDate: 1 }).limit(50).select('branchName authorityName dueDate amount').lean();
    return p.map((x) => ({ branch: x.branchName, authority: x.authorityName, dueDate: day(x.dueDate), amount: roundShekel(x.amount) }));
  }
  if (report === 'licenses_chain') {
    // One branch and one type, both written in the request. Follows replacedBy backwards from the current license; rows that are not linked
    // into that chain are listed separately and labelled, never merged into it. Scope is the caller's own branches (ids).
    if (!branchText || !typeText) throw ambiguous('כדי להציג שרשרת אישורים כתבו גם את שם הסניף וגם את סוג האישור.');
    if (ids.length !== 1 || !typeFilter.licenseTypeId || typeFilter.licenseTypeId.$in.length !== 1) throw ambiguous('השרשרת מוצגת לסניף אחד ולסוג אישור אחד. כתבו את השמות המלאים.');
    const cq = { branchId: ids[0], ...typeFilter }; const total = await License.countDocuments(cq); meta.total = total; // real count, taken before the load window
    const sel = 'expiryDate issueDate fileUrl lifecycle replacedBy';
    const all = await License.find(cq).sort({ expiryDate: -1 }).limit(60).select(sel).lean();
    if (total > all.length && !all.some((l) => l.lifecycle === 'Active')) { const act = await License.findOne({ ...cq, lifecycle: 'Active' }).select(sel).lean(); if (act) all.unshift(act); }
    const incomplete = total > all.length; // the window can cut the history: never imply the last loaded row is the origin
    const byNext = new Map(); for (const l of all) if (l.replacedBy) byNext.set(String(l.replacedBy), [...(byNext.get(String(l.replacedBy)) || []), l]);
    const cur = all.find((l) => l.lifecycle === 'Active'); const chain = []; const used = new Set();
    for (let node = cur; node && !used.has(String(node._id)) && chain.length < 60;) { used.add(String(node._id)); chain.push(node); const preds = byNext.get(String(node._id)) || []; node = preds.length === 1 ? preds[0] : (preds.length > 1 ? (chain.ambiguous = true, null) : null); }
    const rest = all.filter((l) => !used.has(String(l._id)));
    const row = (l, label) => ({ position: label, issued: l.issueDate ? 'הונפק ' + day(l.issueDate).replace(/-/g, '\u2011') : '', expiryDate: 'עד ' + day(l.expiryDate).replace(/-/g, '\u2011'), file: l.fileUrl ? 'יש קובץ' : 'אין קובץ' });
    const out = chain.map((l, i) => row(l, i === 0 ? 'נוכחי' : `קודם ${i}`)).concat(rest.map((l) => row(l, incomplete ? 'לא מקושר לשרשרת בין הרשומות שנטענו' : 'לא מקושר לשרשרת')));
    if (incomplete) out.push({ position: `ההיסטוריה לא הוצגה במלואה: נטענו ${all.length} מתוך ${total} רשומות, ולכן השרשרת עשויה להיות ארוכה יותר ואין לראות באחרון שמוצג את המקור`, issued: '', expiryDate: '', file: '' });
    if (!cur && out.length) out.unshift({ position: 'אין אישור נוכחי פעיל', issued: '', expiryDate: '', file: '' });
    if (chain.ambiguous) out.push({ position: 'השרשרת מתפצלת: יותר מאישור קודם אחד מצביע על אותו אישור, ולכן לא נמשכה הלאה', issued: '', expiryDate: '', file: '' });
    return out;
  }
  if (report === 'licenses_missing') {
    // Same rule as the Reports page, by license type: the branches the type applies to (a type tied to one branch applies to that
    // branch only; otherwise every daycare in scope) with no current license of it ("חסר - לא קיים") or only an expired one
    // ("פג תוקף"; expired counts as needing action, never as present). Scope = the caller's own visible branches (ids).
    if (!typeText && !(Array.isArray(typeList) && typeList.length)) throw ambiguous('כדי להציג סניפים שחסר להם אישור כתבו את סוג האישור (למשל: בודק חשמל 5 שנתי).');
    const allTypes = await LicenseType.find({ adminId }).select('name branchId').lean();
    let tys;
    if (Array.isArray(typeList) && typeList.length) tys = typeList.flatMap((n) => { const x = allTypes.filter((t) => normName(t.name) === normName(n)); if (!x.length) throw ambiguous(`לא נמצא סוג אישור בשם "${n}".`); return x; });
    else { tys = resolveNamed(allTypes, typeText, 'סוג אישור', 'type'); if (new Set(tys.map((t) => t.name)).size !== 1) throw ambiguous('כתבו את שם סוג האישור המדויק.'); }
    const out = []; let applicable = 0;
    for (const ty of tys) {
      const inScope = ty.branchId ? ids.filter((i) => String(i) === String(ty.branchId)) : ids; applicable += inScope.length;
      const lic = await License.find({ branchId: { $in: inScope }, licenseTypeId: ty._id, lifecycle: 'Active' }).select('branchId expiryDate status').lean();
      const has = new Map(lic.map((l) => [String(l.branchId), l]));
      for (const bid of inScope) {
        const l = has.get(String(bid));
        if (!l) out.push({ branch: nameOf.get(String(bid)) || '', type: ty.name, status: 'חסר - לא קיים' });
        else if (l.status === 'Expired' || new Date(l.expiryDate) < now) out.push({ branch: nameOf.get(String(bid)) || '', type: ty.name, status: 'פג תוקף', expiryDate: 'עד ' + day(l.expiryDate).replace(/-/g, '\u2011') });
      }
    }
    out.sort((a, b) => (a.type !== b.type ? a.type.localeCompare(b.type, 'he') : a.status === b.status ? a.branch.localeCompare(b.branch, 'he') : (a.status === 'חסר - לא קיים' ? -1 : 1)));
    meta.total = out.length; meta.applicable = applicable;
    return out.slice(0, meta.limit || 100);
  }
  if (report === 'licenses_all' || report === 'licenses_history' || report === 'licenses_no_file') {
    // Same branch scope as the other license reports (a Manager sees only assigned branches). Replaced rows are history.
    const q = report === 'licenses_history' ? { branchId: { $in: ids }, lifecycle: 'Replaced', ...typeFilter } : { branchId: { $in: ids }, lifecycle: 'Active', ...typeFilter, ...(report === 'licenses_no_file' ? { $or: [{ fileUrl: '' }, { fileUrl: null }, { fileUrl: { $exists: false } }] } : {}) };
    meta.total = await License.countDocuments(q);
    const lic = await License.find(q).sort(report === 'licenses_history' ? { updatedAt: -1 } : { expiryDate: 1 }).limit(meta.limit || 50).select('branchId licenseTypeId expiryDate issueDate fileUrl').lean();
    const types = await LicenseType.find({ _id: { $in: lic.map((l) => l.licenseTypeId) } }).select('name').lean(); const tn = new Map(types.map((x) => [String(x._id), x.name]));
    return lic.map((l) => ({ branch: nameOf.get(String(l.branchId)) || '', type: tn.get(String(l.licenseTypeId)) || '', issued: l.issueDate ? 'הונפק ' + day(l.issueDate).replace(/-/g, '\u2011') : '', expiryDate: (report === 'licenses_history' ? 'עד ' : 'בתוקף עד ') + day(l.expiryDate).replace(/-/g, '\u2011'), ...(report === 'licenses_history' ? {} : { file: l.fileUrl ? 'יש קובץ' : 'אין קובץ', ...(l.fileUrl ? { fileLicenseId: String(l._id) } : {}) }) }));
  }
  const dateFilter = report === 'licenses_expired' ? { $lt: now } : { $gte: now, $lte: new Date(now.getTime() + days * 86400000) };
  const qx = { branchId: { $in: ids }, lifecycle: 'Active', expiryDate: dateFilter, ...typeFilter }; meta.total = await License.countDocuments(qx);
  const lic = await License.find(qx).sort({ expiryDate: 1 }).limit(meta.limit || 50).select('branchId licenseTypeId expiryDate').lean();
  const types = await LicenseType.find({ _id: { $in: lic.map((l) => l.licenseTypeId) } }).select('name').lean(); const tn = new Map(types.map((x) => [String(x._id), x.name]));
  return lic.map((l) => ({ branch: nameOf.get(String(l.branchId)) || '', type: tn.get(String(l.licenseTypeId)) || '', expiryDate: day(l.expiryDate) }));
};

const EXPORT_CAP = 500;
const LICENSE_LISTS = ['licenses_missing', 'licenses_all', 'licenses_history', 'licenses_no_file', 'licenses_expiring', 'licenses_expired'];
const ALL_WORDS = /^(כולם|כולן|את כולם|את כולן|הכל|הכול|כל הסוגים|את כל הסוגים|כל הסניפים|את כל הסניפים|כל אלה|את כל אלה|כולם בבקשה)$/;
const CLARIFY_STR = ['branch', 'type', 'name', 'authority', 'payer', 'pstatus', 'direction', 'status', 'role'];
const CLARIFY_FIELDS = ['branch', 'type', 'authority', 'payer'];
// "All of them" only where the report can take a list: license reports for types and branches.
const allowsAll = (report, field) => String(report).startsWith('licenses_') && report !== 'licenses_chain' && (field === 'type' || field === 'branch');
// The user's answer to "which one did you mean?": read without the model (one exact option, or all of them). Returns null when the message is
// not an answer (it is then a fresh request), or { error } when it is an answer the report cannot take (the question stays open).
const pickClarified = (cl, prompt, user) => {
  if (!cl || typeof cl !== 'object' || !cl.base || typeof cl.base.report !== 'string' || !REPORTS[cl.base.report] || (REPORTS[cl.base.report].adminOnly && user.role !== 'Admin')) return null;
  if (!CLARIFY_FIELDS.includes(cl.field) || !Array.isArray(cl.options) || !cl.options.length || cl.options.length > 30 || !cl.options.every((o) => typeof o === 'string')) return null;
  const base = { report: cl.base.report };
  for (const k of CLARIFY_STR) if (k !== cl.field && typeof cl.base[k] === 'string') base[k] = cl.base[k].slice(0, 80);
  if (Number.isInteger(cl.base.days)) base.days = cl.base.days;
  const reply = normName(String(prompt || '').replace(/[.!?,]+$/g, ''));
  if (!reply) return null;
  if (ALL_WORDS.test(reply)) return allowsAll(base.report, cl.field) ? { ...base, [cl.field === 'type' ? 'types' : 'branches']: cl.options } : { error: `בדוח הזה אפשר לבחור רק אחד מהם. מי מהם?\n${cl.options.map((n) => '• ' + n).join('\n')}` };
  const hit = cl.options.filter((o) => normName(o) === reply); const part = hit.length ? hit : cl.options.filter((o) => normName(o).includes(reply) || reply.includes(normName(o)));
  return part.length === 1 ? { ...base, [cl.field]: part[0] } : null;
};
const MULTI_MAX = 4;
// Several license views in one request ("where missing, where exists, what is about to expire"): each part goes through the same
// validation as a single report (names traced to the user's words, scoping inside runReport), nothing new is readable. Read-only.
export const parseMultiChoice = (raw, user, prompt) => {
  let o; try { o = JSON.parse(String(raw).replace(/^```(?:json)?\s*|\s*```$/g, '').trim()); } catch { return null; }
  if (!o || !Array.isArray(o.multi)) return null;
  const parts = o.multi.slice(0, MULTI_MAX).map((x) => parseReportChoice(JSON.stringify(x), user, prompt));
  if (parts.length < 2 || parts.some((c) => !c || !LICENSE_LISTS.includes(c.report))) return null;
  if (parts.some((c) => c.untraced)) return { untraced: true };
  return { parts };
};
export const createReportReadsRouter = ({ client }) => {
  const router = express.Router();
  // Server-side export of the whole filtered team list (Admin only, no model call, no emails). Capped and the cap is stated.
  router.post('/reports/export-team', asyncHandler(protect), authorizeRoles('Admin'), requireAiAccess, [body('role').optional().isIn(['Admin', 'Manager']), body('ai').optional().isBoolean({ strict: true }), body('branch').optional().isString().trim().isLength({ max: 80 }), body('name').optional().isString().trim().isLength({ max: 80 }), handleValidation], asyncHandler(async (req, res) => {
    const meta = { limit: EXPORT_CAP };
    try {
      const rows = await runReport(req.user, { report: 'team_overview', role: req.body.role, ai: req.body.ai, branch: req.body.branch, name: req.body.name }, meta);
      res.json({ rows, count: rows.length, total: meta.total, capped: meta.total > rows.length, cap: EXPORT_CAP });
    } catch (e) { if (e.reportMessage) return res.status(422).json({ message: e.reportMessage }); res.status(e.statusCode || 500).json({ message: e.statusCode ? e.message : 'הייצוא נכשל' }); }
  }));
  // Server-side export of a filtered license list beyond the 50 shown rows. Same scope as the on-screen report (a Manager only sees assigned
  // branches, enforced inside runReport), no model call, capped with the cap stated. Branch and type must resolve to exactly one name.
  router.post('/reports/export-licenses', asyncHandler(protect), requireAiAccess, [body('report').isIn(LICENSE_LISTS), body('days').optional().isInt({ min: 1, max: 365 }), body('branch').optional().isString().trim().isLength({ max: 80 }), body('type').optional().isString().trim().isLength({ max: 80 }), body('types').optional().isArray({ max: 30 }), body('branches').optional().isArray({ max: 30 }), body('branches.*').optional().isString().trim().isLength({ max: 80 }), body('types.*').optional().isString().trim().isLength({ max: 80 }), body('name').optional().isString().trim().isLength({ max: 80 }), handleValidation], asyncHandler(async (req, res) => {
    const meta = { limit: EXPORT_CAP };
    try {
      const rows = await runReport(req.user, { types: req.body.types, branches: req.body.branches, report: req.body.report, days: req.body.days ? Number(req.body.days) : 60, branch: req.body.branch, type: req.body.type, name: req.body.name }, meta);
      res.json({ rows, count: rows.length, total: meta.total, capped: meta.total > rows.length, cap: EXPORT_CAP });
    } catch (e) { if (e.reportMessage) return res.status(422).json({ message: e.reportMessage }); res.status(e.statusCode || 500).json({ message: e.statusCode ? e.message : 'הייצוא נכשל' }); }
  }));
  router.post('/reports/ask', asyncHandler(protect), requireAiAccess, [body('prompt').isString().trim().isLength({ min: 1, max: 1000 }), body('clarify').optional().isObject(), body('history').optional().isArray({ max: 16 }), body('history.*.role').optional().isIn(['user', 'assistant']), body('history.*.text').optional().isString().isLength({ max: 1500 }), handleValidation], asyncHandler(async (req, res) => {
    try {
      // Answer to an earlier "which type did you mean?": read without the model (exact option, or all of them), else treat as a fresh request.
      const picked = pickClarified(req.body.clarify, req.body.prompt, req.user);
      if (picked?.error) return res.json({ report: null, rows: [], message: picked.error, clarify: req.body.clarify, costUsd: 0 });
      let text; let costUsd = 0; let truncated = false;
      // The picker sees the conversation (bounded, text only) so follow-ups like "עכשיו תוציא את הדוח עם הסכום הזה"
      // resolve against what was asked and shown. Filters still must appear in the USER's own words, current or earlier.
      if (!picked) ({ text, costUsd, truncated } = await client.ask({ system: reportSystem(), prompt: withHistory(req.body.history, req.body.prompt), maxOutput: 500 }));
      const multi = picked || truncated ? null : parseMultiChoice(text, req.user, userWords(req.body.history, req.body.prompt));
      if (multi?.untraced) return res.json({ report: null, rows: [], message: 'אחד מתנאי הסינון (סניף או סוג אישור) לא הופיע במפורש בבקשה, ולכן לא הצגתי דוח. כתבו את התנאי במפורש כפי שהוא במערכת.', costUsd });
      if (multi?.parts) {
        const sections = []; const rows = [];
        for (const c of multi.parts) {
          const meta = {}; let r;
          try { r = await runReport(req.user, c, meta); } catch (e) { if (e.reportMessage) return res.json({ report: null, rows: [], message: e.reportMessage, costUsd }); throw e; }
          const title = REPORTS[c.report].title + (c.report === 'licenses_expiring' ? ` (${c.days} ימים)` : '');
          sections.push({ report: c.report, title, count: r.length }); for (const x of r) rows.push({ section: title, ...x });
        }
        logger.info(`ai.report.multi user=${req.user._id} parts=${multi.parts.map((c) => c.report).join(',')} rows=${rows.length} costUsd=${costUsd}`);
        return res.json({ report: 'multi', title: 'דוח משולב: ' + sections.map((x) => x.title).join(' | '), rows, count: rows.length, sections, note: sections.map((x) => `${x.title}: ${x.count}`).join(' · '), costUsd });
      }
      const choice = picked || (truncated ? null : parseReportChoice(text, req.user, userWords(req.body.history, req.body.prompt)));
      if (!choice) {
        // No ready report matches: the model writes a free-form plan, the server validates and runs it.
        const f = await client.ask({ system: freeReportSystem(), prompt: withHistory(req.body.history, req.body.prompt), maxOutput: 800 });
        costUsd += f.costUsd || 0;
        const plan = f.truncated ? null : parseFreeSpec(f.text, req.user, userWords(req.body.history, req.body.prompt));
        if (plan?.untraced) return res.json({ report: null, rows: [], message: 'אחד מתנאי הסינון לא הופיע במפורש בבקשה, ולכן לא הצגתי דוח. כתבו את התנאי במפורש כפי שהוא במערכת.', costUsd });
        if (plan?.clarify) return res.json({ report: null, rows: [], message: plan.clarify, costUsd });
        if (plan?.spec) {
          try {
            const fr = await runFreeReport(req.user, plan.spec, { runReport });
            logger.info(`ai.report.free user=${req.user._id} entity=${plan.spec.entity} rows=${fr.rows.length} costUsd=${costUsd}`);
            return res.json({ report: 'free', title: fr.title, rows: fr.rows, count: fr.rows.length, ...(fr.summary ? { summary: fr.summary } : {}), ...(fr.note ? { note: fr.note } : {}), ...(fr.filters?.length ? { filters: fr.filters } : {}), costUsd });
          } catch (e) { if (e.reportMessage) return res.json({ report: null, rows: [], message: e.reportMessage, costUsd }); throw e; }
        }
        return res.json({ report: null, rows: [], message: 'לא מצאתי דוח מתאים לבקשה. אפשר לבקש: אישורים שעומדים לפוג או שפג תוקפם, משימות באיחור, רשימת סניפים' + (req.user.role === 'Admin' ? ', שכירות באיחור.' : '.'), costUsd });
      }
      if (choice.untraced) return res.json({ report: null, rows: [], message: 'אחד מתנאי הסינון (סניף, סוג אישור, גוף משלם, סטטוס תשלום, תפקיד, עוזר AI או שם) לא הופיע במפורש בבקשה, ולכן לא הצגתי דוח. כתבו את התנאי במפורש כפי שהוא במערכת.', costUsd });
      const meta = {}; let rows;
      try { rows = await runReport(req.user, choice, meta); } catch (e) { if (e.reportMessage) return res.json({ report: null, rows: [], message: e.reportMessage, costUsd, ...(e.options ? { clarify: { field: e.field, base: { report: choice.report, ...Object.fromEntries(CLARIFY_STR.filter((k) => k !== e.field && typeof choice[k] === 'string').map((k) => [k, choice[k]])), ...(choice.days ? { days: choice.days } : {}) }, options: e.options.slice(0, 30) } } : {}) }); throw e; }
      logger.info(`ai.report user=${req.user._id} report=${choice.report} rows=${rows.length} costUsd=${costUsd}`);
      res.json({ report: choice.report, title: REPORTS[choice.report].title, ...(meta.summary ? { summary: meta.summary } : {}), days: choice.report === 'licenses_expiring' ? choice.days : undefined, rows, count: rows.length, ...(meta.total !== undefined ? { total: meta.total } : {}), ...(choice.report === 'rent_agreements' ? { filters: [choice.authority && `גוף משלם: ${choice.authority}`, choice.branch && `סניף: ${choice.branch}`, choice.direction && `כיוון: ${choice.direction === 'incoming' ? 'הרשות משלמת לכם' : 'אתם משלמים'}`].filter(Boolean) } : {}), ...(choice.report === 'ai_usage' ? { note: USAGE_NOTE } : {}), ...(choice.report === 'rent_month' || choice.report === 'rent_totals' ? { note: meta.note } : {}), ...(LICENSE_LISTS.includes(choice.report) ? { exportParams: { report: choice.report, ...(choice.report === 'licenses_expiring' ? { days: choice.days } : {}), ...(choice.branch ? { branch: choice.branch } : {}), ...(choice.type ? { type: choice.type } : {}), ...(choice.types ? { types: choice.types } : {}), ...(choice.branches ? { branches: choice.branches } : {}), ...(choice.name ? { name: choice.name } : {}) } } : {}), ...(LICENSE_LISTS.includes(choice.report) ? { filters: [choice.branch && `סניף: ${choice.branch}`, choice.type && `סוג אישור: ${choice.type}`, choice.types && `סוגי אישור: ${choice.types.join(', ')}`, choice.branches && `סניפים: ${choice.branches.join(', ')}`, choice.name && `שם סניף מכיל: ${choice.name}`].filter(Boolean) } : {}), ...(choice.report === 'team_overview' ? { exportParams: { ...(choice.role ? { role: choice.role } : {}), ...(choice.ai === true || choice.ai === false ? { ai: choice.ai } : {}), ...(choice.branch ? { branch: choice.branch } : {}), ...(choice.name ? { name: choice.name } : {}) } } : {}), ...(choice.report === 'team_overview' ? { filters: [choice.role && `תפקיד: ${choice.role === 'Admin' ? 'מנהל חשבון' : 'מנהל סניף'}`, choice.ai === true && 'עם עוזר AI', choice.ai === false && 'בלי עוזר AI', choice.branch && `סניף: ${choice.branch}`, choice.name && `שם מכיל: ${choice.name}`].filter(Boolean) } : {}), ...(choice.report === 'branches_overview' ? { filters: [choice.status && `סטטוס: ${{ Active: 'פעיל', Pending_License: 'ממתין לרישיון', Suspended: 'מושעה' }[choice.status]}`, choice.noPayer && 'ללא גוף משלם', choice.payer && `גוף משלם: ${choice.payer}`, choice.name && `שם מכיל: ${choice.name}`].filter(Boolean) } : {}), ...(choice.branch ? { branchFilter: choice.branch } : {}), ...(choice.type ? { typeFilter: choice.type } : {}), costUsd });
    } catch (e) { res.status(e.statusCode || 500).json({ message: e.statusCode ? e.message : 'AI request failed' }); }
  }));
  return router;
};
