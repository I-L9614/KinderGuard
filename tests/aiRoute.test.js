import { describe, it, expect } from 'vitest';
import { routeAiPrompt } from '../frontend/aiRoute.js';

// 36 Hebrew sentences: the first is the user's real request from the live site (2026-11-28); the rest are
// written to look like his daily requests. The rules were tuned against this set, so it checks regressions, not unseen accuracy.
const CASES = [
 ['תחליף את הסכום של השכירות במעון מרכז שפירא תחת רשות מ.א שפיר מ 2000 ל 20,000', 'agreements'],
 ['תעדכן את סכום השכירות של מעון הדס ל-8500', 'agreements'],
 ['שנה את תדירות התשלום של ההסכם במעון אורן לרבעוני', 'agreements'],
 ['תשנה את אמצעי התשלום בהסכם של מעון השקד להעברה', 'agreements'],
 ['תעלה את דמי השכירות של מעון הברוש ל 12000', 'agreements'],
 ['תסמן את התשלום של מעון הדס כנפרע', 'rent'],
 ['סמן את הצ\'ק של מעון אורן כנמסר', 'rent'],
 ['תבטל סימון של תשלום שכירות שסימנתי בטעות כשולם', 'rent'],
 ['תסגור את משימת התשלום לספק', 'tasks'],
 ['תוסיף משימה לבדוק את האישורים של סניף הדס', 'tasks'],
 ['פתח משימה חדשה להתקשר לרשות', 'tasks'],
 ['תסמן את ההתראה על אישור כבוי כטופלה', 'notifications'],
 ['תדחה את ההתראה הזו', 'notifications'],
 ['תוסיף סוג אישור חדש בשם אישור כיבוי אש שנתי', 'licenses'],
 ['תארכב את האישור הישן של מעון הדס', 'licenses'],
 ['תמחק את הקובץ המצורף לאישור הבריאות של סניף אורן', 'licenses'],
 ['תוסיף משתמש חדש בשם רינה כהן לסניף הדס', 'team'],
 ['תן הרשאה למשתמשת מיכל לעוזר AI', 'team'],
 ['תשנה את הטלפון של מעון השקד ל-0501234567', 'branches'],
 ['עדכן את כתובת הסניף של הברוש', 'branches'],
 ['תפתח סניף חדש בשם מעון הנרקיס', 'branches'],
 ['תשנה את שם המעון מדס לדסה', 'branches'],
 ['תוסיף רשות חדשה בשם מועצה אזורית גזר', 'authorities'],
 ['תמחק את הגוף המשלם עיריית לוד', 'authorities'],
 ['תאגד את התשלומים של רשות שפיר לתשלום מרוכז אחד', 'groups'],
 ['תראה לי אילו אישורים פגו', 'reports'],
 ['כמה משימות פתוחות יש לי', 'reports'],
 ['הצג את האישורים שחסרים בסניף הדס', 'reports'],
 ['תן לי רשימה של משתמשי הצוות', 'reports'],
 ['מתי פג התוקף של רישיון העסק של מעון אורן', 'reports'],
 ['נסחו לי הודעה קצרה למנהלת סניף על אישור שפג תוקפו', 'chat'],
 ['הסבירו לי במילים פשוטות איך מחדשים רישיון עסק', 'chat'],
 ['שלום מה שלומך', 'chat'],
 ['מאושר', 'approval-word'],
 ['כן', 'approval-word'],
 ['תשנה משהו', 'chat'],
];

describe('automatic routing of assistant requests', () => {
  it.each(CASES)('%s -> %s', (text, want) => {
    const r = routeAiPrompt(text, { admin: true });
    expect(r.kind === 'mode' ? r.mode : r.kind).toBe(want);
  });
  it('the Shapira rent request leads to the agreements flow', () => {
    expect(routeAiPrompt(CASES[0][0], { admin: true })).toEqual({ kind: 'mode', mode: 'agreements' });
  });
  it('a non-admin asking for an admin flow gets a refusal, not a route', () => {
    expect(routeAiPrompt(CASES[0][0], { admin: false })).toEqual({ kind: 'admin-only', mode: 'agreements' });
  });
  it('non-admins can still reach tasks and reports', () => {
    expect(routeAiPrompt('תסגור את משימת התשלום לספק', { admin: false })).toEqual({ kind: 'mode', mode: 'tasks' });
    expect(routeAiPrompt('תראה לי אילו אישורים פגו', { admin: false })).toEqual({ kind: 'mode', mode: 'reports' });
  });
  it('an ambiguous request is marked unclear with candidates, never guessed into a changing flow', () => {
    const r = routeAiPrompt('תעדכן את האישור של המשתמש', { admin: true });
    expect(['unclear', 'chat']).toContain(r.kind);
  });
});

describe('read verbs for producing a report (0.3.27)', () => {
  it('routes "תוציא/תפיק/הפק ... דוח/רשימה" to the reports flow', async () => {
    const { routeAiPrompt } = await import('../frontend/aiRoute.js');
    for (const t of ['תוציא לי סניפים שחסר להם אישור 5 שנתי', 'תפיק דוח סניפים שחסר להם אישור 5 שנתי', 'הפק רשימת סניפים בלי אישור 5 שנתי']) expect(routeAiPrompt(t, { admin: true })).toEqual({ kind: 'mode', mode: 'reports' });
  });
});
