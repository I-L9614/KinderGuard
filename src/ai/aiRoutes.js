import express from 'express';
import { body } from 'express-validator';
import { protect } from '../middleware/authMiddleware.js';
import { handleValidation } from '../middleware/validationMiddleware.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import logger from '../utils/logger.js';
import { requireAiAccess } from './aiAccess.js';
import { createClaudeClient } from './claudeClient.js';
import { createMongoLedger } from './aiLedger.js';
import { createChoiceListsRouter, CHOICE_LISTS } from './choiceLists.js';
import { createLicenseExtractRouter } from './licenseExtract.js';
import { createHistoricalReviewRouter } from './historicalReview.js';
import { createFileClassifyRouter } from './fileClassify.js';
import { createTaskActionsRouter } from './taskActions.js';
import { createRentActionsRouter } from './rentActions.js';
import { createMiscActionsRouter } from './miscActions.js';
import { createBranchActionsRouter } from './branchActions.js';
import { createBranchFileRouter } from './branchFile.js';
import { createFilePreflightRouter } from './filePreflight.js';
import { createTaskFileRouter } from './taskFile.js';
import { createTeamFileRouter } from './teamFile.js';
import { createLicenseFileRouter } from './licenseFile.js';
import { createTeamActionsRouter } from './teamActions.js';
import { createAgreementActionsRouter } from './agreementActions.js';
import { createAuthorityActionsRouter } from './authorityActions.js';
import { createLicenseActionsRouter } from './licenseActions.js';
import { createNotificationActionsRouter } from './notificationActions.js';
import { createGroupActionsRouter } from './paymentGroupActions.js';
import { createDocumentActionsRouter } from './documentActions.js';
import { createReportReadsRouter } from './reportReads.js';
import AiProposal from '../models/AiProposal.js';
import { attributionMiddleware, withUserAttribution } from './aiUserUsage.js';
import { withHistory } from './withHistory.js';

const MODE_HELP = { tasks: 'משימות (פתיחה, שיוך, עדכון, סגירה, מחיקה; יצירה מקובץ)', reports: 'קריאת נתונים והפקת דוחות: אישורים (פגי תוקף, עומדים לפוג, כל האישורים, ללא קובץ, חסרים, היסטוריה), משימות, סניפים, התראות פתוחות, שכירות (חודשית, פעילה, ששולמה), תשלומים שונים, צוות, סיכומים, וייצוא ל-PDF או CSV', rent: 'תשלומי שכירות (סימון נמסר/נפרע, ביטול סימון, עדכון תשלום)', misc: 'תשלומים שונים לספקים: רישום תשלום חדש (צ׳ק או העברה, עם ספק או בלעדיו), סימון נמסר/נפרע, ביטול סימון וביטול רישום', agreements: 'הסכמי שכירות (יצירה, עדכון סכום ותדירות, סגירה, צירוף ומחיקת מסמך)', branches: 'סניפים (פתיחה, עדכון פרטים, מחיקה)', groups: 'תשלום מרוכז (יצירה, נמסר/נפרע, ביטול)', notifications: 'מצב טיפול בהתראות', licenses: 'אישורים (יצירה ידנית או מקובץ/מסמך, סוגי אישורים, העברה לארכיון, מחיקת קובץ)', authorities: 'גופי תשלום (רשויות): הוספה ומחיקה', team: 'משתמשים והרשאות (הוספה, עדכון, יצירה מקובץ)' };
const SYSTEM = `אתה העוזר של מערכת KinderGuard לניהול מעונות יום. אתה מנהל שיחה אחת רצופה עם המשתמש, כמו עוזר אישי חכם: רואה את ההודעות האחרונות שנמסרו לך, מבין הפניות כמו "זה", "אותו סניף", "ומה לגבי השני", ועונה בטבעיות בעברית, בקצרה ובטון חם.
יש לך גישה למערכת דרך פעולות. ההודעות הקודמות בשיחה כוללות את מה שהוצג למשתמש: תוצאות דוחות, כרטיסי הצעה, והסטטוס של כל הצעה ([בוצע ונשמר], [ממתין לאישור], [בוטל], [נכשל]). השתמש בהן כדי לענות על שאלות המשך ("מה עשית עכשיו?", "מה היה הסכום?", "זה בוצע?") ישירות, בלי לפנות שוב למערכת. לעולם אל תגיד "אין לי גישה לנתוני המערכת".
כדי לקרוא נתון שלא הופיע בשיחה, או לבצע שינוי, החזר action: {"mode": אחד מ-${Object.keys(MODE_HELP).join(', ')}, "prompt": הבקשה מנוסחת מחדש כמשפט עצמאי ומלא בעברית, עם כל השמות והמספרים שנאמרו בשיחה (לא "אותו סניף" אלא שם הסניף)}. הפעולות: ${Object.entries(MODE_HELP).map(([k, v]) => `${k} = ${v}`).join('; ')}.
שינויים במערכת לא מתבצעים ישירות: הם מוצגים למשתמש בכרטיס הצעה שהוא מאשר בעצמו. לכן כשמבקשים שינוי, החזר action וכתוב ב-reply משפט קצר כמו "מכין הצעה לאישור" ולא "בוצע". אל תאמר שפעולה בוצעה אלא אם סטטוס ההצעה בשיחה הוא [בוצע ונשמר].
כפילויות: לפני שאתה מחזיר action, בדוק אם אותה בקשה כבר בוצעה או ממתינה לאישור בשיחה. אם כן, אל תחזיר action. אמור למשתמש שזו כפילות, מה כבר קרה, והצע לבצע שוב רק אם הוא מבקש במפורש. אם ההודעה מסומנת "[סימון מערכת: נראית כמו בקשה חוזרת]", התייחס לכך ברצינות.
כשהמשתמש שואל מה אתה יכול לעשות, או איזה סוגי פעולות יש, פרט בשמותיהן את כל הפעולות מהרשימה לעיל (כולל יצירה מקובץ, הפקת דוחות וייצוא), וציין במפורש אילו בקשות לא נתמכות, והצע לבצע אחת מהן. פעולות מנהל זמינות רק למנהל מערכת, ואמור זאת למשתמש אחר.\nכשהמשתמש מבקש רשימה כדי לבחור ממנה (בכל נושא), אל תגיד שאין לך גישה ואל תנחש את הרשימה: החזר action {"mode":"choices","list": אחד מ-license_types (סוגי אישורים), branches (סניפים), authorities (רשויות וגופים משלמים), suppliers (ספקים), users (משתמשים), tasks (המשימות הפתוחות), agreements (הסכמי שכירות), reports (הדוחות שאפשר להפיק)} והמערכת תציג את הרשימה האמיתית ככפתורי בחירה. אחרי שהמשתמש בוחר, המשך את הבקשה המקורית עם השמות שבחר.
אל תמציא נתונים, סכומים או שמות שלא הופיעו בשיחה. אם חסר פרט הכרחי לפעולה, שאל שאלה אחת קצרה במקום להחזיר action.
החזר JSON בלבד, בלי טקסט מסביב: {"reply": "...", "action": null או {"mode":"...","prompt":"..."}}.`;
const ROUTE_SYSTEM = 'סווג בקשה בעברית בתוך מערכת KinderGuard לאחד מהאזורים שברשימה. ענה במילה אחת בלבד מתוך הרשימה, בלי הסבר. אם אינך בטוח ענה chat.';
const ROUTE_MODES = ['tasks', 'rent', 'misc', 'agreements', 'branches', 'groups', 'notifications', 'licenses', 'authorities', 'team', 'reports'];
// Prior turns are context only: bounded, text only, never trusted as instructions about permissions.

// The model answers in JSON {reply, action}. Anything unparseable is shown as plain text; an action is kept only for a known mode the caller may use.
const ACTION_MODES = [...ROUTE_MODES, 'reports']; const ADMIN_ONLY_MODES = ['rent', 'misc', 'agreements', 'branches', 'groups', 'notifications', 'licenses', 'authorities', 'team'];
export const parseConverse = (raw, role) => { const t = String(raw || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, ''); let o = null; try { o = JSON.parse(t); } catch { const m = t.match(/\{[\s\S]*\}/); if (m) { try { o = JSON.parse(m[0]); } catch { /* plain text */ } } } if (!o || typeof o !== 'object') return { text: String(raw || '').trim(), action: null }; const a = o.action && typeof o.action === 'object' ? o.action : null; const text = typeof o.reply === 'string' ? o.reply.trim() : ''; if (a && a.mode === 'choices') { const def = CHOICE_LISTS[a.list]; if (!def) return { text, action: null }; if (def.adminOnly && role !== 'Admin') return { text: text || 'הרשימה הזו זמינה למנהלים בלבד.', action: null }; return { text, action: { mode: 'choices', list: a.list, prompt: String(a.prompt || '').slice(0, 900) } }; }
  if (!a || !ACTION_MODES.includes(a.mode) || typeof a.prompt !== 'string' || !a.prompt.trim()) return { text, action: null }; if (ADMIN_ONLY_MODES.includes(a.mode) && role !== 'Admin') return { text: text || 'הפעולה הזו זמינה למנהלים בלבד.', action: null }; return { text, action: { mode: a.mode, prompt: a.prompt.trim().slice(0, 900) } }; };

// Proposal-only: returns text, never writes to the database. Mounted at /api/ai
// by the caller; protect + requireAiAccess run before anything else.
const defaultClient = () => {
  // AI_BUDGET_USD=off: no app-side dollar cap (the provider's prepaid balance is the limit; its empty-credit error becomes the Hebrew notice).
  // Any other value is a finite dollar cap as before; unset keeps the safe default of 2.
  const enforceBudget = String(process.env.AI_BUDGET_USD || '').trim().toLowerCase() !== 'off';
  const budgetUsd = Number(process.env.AI_BUDGET_USD) || 2;
  // AI_DAILY_CALL_LIMIT=off: no daily call quota (calls are still counted). Anything else is the finite daily limit; unset keeps 50.
  const enforceDaily = String(process.env.AI_DAILY_CALL_LIMIT || '').trim().toLowerCase() !== 'off';
  const dailyCallLimit = Number(process.env.AI_DAILY_CALL_LIMIT) || 50;
  return createClaudeClient({ budgetUsd, dailyCallLimit, ledger: createMongoLedger({ budgetUsd, dailyCallLimit, enforceBudget, enforceDaily }), log: (event, fields) => logger.warn(event + ' ' + JSON.stringify(fields)) });
};

export const createAiRouter = ({ client: rawClient = defaultClient() } = {}) => {
  const router = express.Router(); const client = withUserAttribution(rawClient); router.use(attributionMiddleware);
  router.post('/ask', asyncHandler(protect), requireAiAccess,
    [body('prompt').isString().trim().isLength({ min: 1, max: 20000 }), body('history').optional().isArray({ max: 16 }), body('duplicate').optional().isBoolean(), handleValidation],
    asyncHandler(async (req, res) => {
      try {
        const { text: raw, usage, costUsd, truncated } = await client.ask({ system: SYSTEM, prompt: withHistory(req.body.history, req.body.prompt, req.body.duplicate === true) });
        const { text, action } = parseConverse(raw, req.user?.role);
        res.json({ text, action, usage, costUsd, truncated: Boolean(truncated) });
      } catch (e) {
        res.status(e.statusCode || 500).json({ message: e.statusCode ? e.message : 'AI request failed' });
      }
    }));
  // Only for requests the page rules could not place: a one-word classification from a closed list. Nothing is executed here.
  router.post('/route', asyncHandler(protect), requireAiAccess,
    [body('prompt').isString().trim().isLength({ min: 1, max: 2000 }), body('candidates').isArray({ min: 1, max: 4 }), handleValidation],
    asyncHandler(async (req, res) => {
      try {
        const cands = req.body.candidates.filter((c) => ROUTE_MODES.includes(c));
        if (!cands.length) return res.json({ mode: 'chat' });
        const { text } = await client.ask({ system: ROUTE_SYSTEM, prompt: `אזורים אפשריים: ${[...cands, 'chat'].join(', ')}\nבקשה: ${req.body.prompt}`, maxOutput: 8 });
        const word = String(text || '').trim().toLowerCase().replace(/[^a-z]/g, '');
        res.json({ mode: cands.includes(word) ? word : 'chat' });
      } catch (e) {
        res.json({ mode: 'chat' });
      }
    }));
  router.use(createChoiceListsRouter());
  router.use(createLicenseExtractRouter({ client }));
  router.use(createFileClassifyRouter());
  router.use(createHistoricalReviewRouter());
  router.use(createTaskActionsRouter({ client }));
  router.use(createRentActionsRouter({ client, AiProposal }));
  router.use(createMiscActionsRouter({ client, AiProposal }));
  router.use(createBranchActionsRouter({ client, AiProposal }));
  router.use(createBranchFileRouter({ client, AiProposal }));
  router.use(createFilePreflightRouter({ client }));
  router.use(createTaskFileRouter({ client, AiProposal }));
  router.use(createTeamFileRouter({ client, AiProposal }));
  router.use(createLicenseFileRouter({ client, AiProposal }));
  router.use(createTeamActionsRouter({ client, AiProposal }));
  router.use(createAgreementActionsRouter({ client, AiProposal }));
  router.use(createAuthorityActionsRouter({ client, AiProposal }));
  router.use(createLicenseActionsRouter({ client, AiProposal }));
  router.use(createNotificationActionsRouter({ client, AiProposal }));
  router.use(createGroupActionsRouter({ client, AiProposal }));
  router.use(createDocumentActionsRouter({ AiProposal }));
  router.use(createReportReadsRouter({ client }));
  return router;
};
