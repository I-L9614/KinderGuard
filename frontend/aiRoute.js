// Decides, with plain rules and no model call, which assistant flow a free-text request belongs to.
// The result only chooses the endpoint the page calls. It never executes anything: every change still
// comes back as a proposal card that needs the user's approval (and password where required).
export const AI_MODE_LABEL = { tasks: 'משימות', reports: 'דוחות', rent: 'תשלומי שכירות', misc: 'תשלומים שונים', agreements: 'הסכמי שכירות', branches: 'סניפים', groups: 'תשלום מרוכז', notifications: 'התראות', licenses: 'אישורים', authorities: 'רשויות', team: 'צוות' };
export const AI_ADMIN_MODES = ['rent', 'misc', 'agreements', 'branches', 'groups', 'notifications', 'licenses', 'authorities', 'team'];

const CHANGE = /(חליפ|חליף|החלפ|שנה|שני\s|שנו|תשנ|עדכ|סגור|סגירת|מחק|הוסיפ|תוסיף|פתח|פתיחת|צור|תצור|קבע|סמן|תסמן|בטל|העבר|הסר|תסיר|תן\s*הרשאה|אפשר\s*ל|אגד|ארכב|שייך|תעלה|העלה|תוריד|הוריד|דחה|תדחה|תתקן|תקן|הגדר|תגדיר|שלח\s*ל)/;
const READ = /(תראה|הראה|הצג|תציג|תן לי|תביא|כמה|אילו|איזה|איזו|מי |מתי|רשימ|דוח|יש לי|אילו|מה המצב|מה הסטטוס|תספור|ספור|תייצא|תוציא|הוצא|תפיק|הפק|הפיק)/;
const APPROVE = /^\s*(מאושר|מאשר|אשר|אישור|כן|בטח|אוקיי|אוקי|ok|okay|yes|תבצע|בצע|תאשר|אשרתי|מסכים|סבבה|יאללה)[\s.!]*$/i;

// [mode, weight, pattern]: how strongly a phrase points at a flow. Rent amount wording beats the word "authority",
// because a rent request usually names the authority the daycare belongs to.
const ENTITY = [
  ['agreements', 3, /(סכום|דמי|עלות)\s*(ה)?שכירות|שכירות\s*(ה)?חודשית|הסכם|הסכמי|תדירות|סדרת\s*(ה)?(צ'?קים|שיקים)|אמצעי\s*תשלום|שכירות.*(ל|מ)[\s-]*[\d,]{3,}|[\d,]{3,}.*שכירות/],
  ['agreements', 2, /(סכום|מחיר)/],
  ['misc', 5, /(תשלום(ים)?\s*(ה)?שונ(ה|ים)|ספק(ים)?\s*קבוע(ים)?|ספק\s*חדש)/],
  ['rent', 3, /(תשלום(ים)?\s*(של\s*)?(ה)?שכירות|נפרע|נפרעו|נמסר|נמסרו|ביטול\s*סימון|כשולם|כנפרע|כנמסר|שולם)/],
  ['rent', 1, /(צ'?ק|שיק|שכירות)/],
  ['groups', 4, /(תשלום\s*מרוכז|איגוד\s*תשלומים|לאגד|תאגד)/],
  ['tasks', 4, /משימ(ה|ות|ת)/],
  ['notifications', 4, /התרא(ה|ות)/],
  ['licenses', 3, /(אישור(ים)?|רישיון|רישיונות|סוג\s*אישור|תעודה)/],
  ['team', 3, /(משתמש(ים|ת)?|הרשאה|הרשאות|צוות|סיסמה)/],
  ['authorities', 3, /(הוסף|תוסיף|מחק|תמחק|פתח|למחוק|להוסיף)\s*(את\s*)?(ה)?(רשות|גוף\s*(ה)?(משלם|תשלום))/],
  ['authorities', 1, /(רשות|גוף\s*(משלם|תשלום)|מועצה)/],
  ['branches', 3, /(כתובת|טלפון|מנהל(ת)?\s*(הסניף|המעון)|שם\s*(ה)?(סניף|מעון)|מספר\s*ילדים|סניף\s*חדש|מעון\s*חדש|פתח\s*(סניף|מעון)|תפתח\s*(סניף|מעון))/],
  ['branches', 1, /(סניף|מעון)/],
];
// A list asked for in order to choose from it ("give me the list of approval types so I can choose"): shown as choice buttons, any topic.
const CHOOSE = /(לבחור|שאבחר|לבחירה|אבחר|שאוכל לבחור|בחירה|לבחור ממנה|לבחור מתוכה|לבחור מתוכן|שאני אבחר)/;
const CHOICE_TOPICS = [
  ['license_types', /(סוג(י)?\s*(ה)?(אישור|רישיון)|אישורים|רישיונות|תעודות)/],
  ['branches', /(סניפים|מעונות|הסניפים|המעונות)/],
  ['authorities', /(רשויות|גופים\s*משלמים|גוף\s*משלם|מועצות)/],
  ['suppliers', /(ספקים)/],
  ['users', /(משתמשים|צוות)/],
  ['tasks', /(משימות)/],
  ['agreements', /(הסכמי שכירות|הסכמים)/],
  ['reports', /(דוחות)/],
];
export const AI_CHOICE_ADMIN = ['authorities', 'suppliers', 'users', 'agreements'];
const REPORT_ENTITY = /(ספק|תשלומים שונים|אישור|רישיון|משימ|משתמש|צוות|סניף|מעון|שכירות|תשלום|התרא|יומן|פג\s*תוקף|פוג|תוקף|חסר)/;

export const routeAiPrompt = (text, { admin = false } = {}) => {
  const t = String(text || '').trim();
  if (!t) return { kind: 'chat' };
  if (APPROVE.test(t)) return { kind: 'approval-word' };
  if (/למה.*לא.*(קיבלתי|הגיע|קיבלנו).*התרא/.test(t)) return { kind: 'explain', text: 'אפשר לבדוק את ההתראות הפתוחות בדוח, אבל הוא לא מוכיח שהודעה נשלחה או הוצגה בטלפון. להגדרות ההתראות פתחו הגדרות › ההתראות שלי.' };
  if (/(איפה|איך|היכן).*(הגדר|משנ|משנים|ברירת מחדל).*התרא/.test(t)) return { kind: 'explain', text: 'את העדפות ההתראות משנים במסך הגדרות, תחת ״ההתראות שלי״. כדי לשנות שם משהו, פתחו את המסך; הצ׳אט לא משנה את ההעדפות.' };
  if (CHANGE.test(t) && /(?:צ[׳'״"]?ק|שיק)/.test(t) && /ספק/.test(t) && !/שכירות|תשלומים?\s+שונ/.test(t)) return { kind: 'mode', mode: 'misc' };
  if (CHOOSE.test(t)) { const hit = CHOICE_TOPICS.find(([, re]) => re.test(t)); if (hit) return { kind: 'choices', list: hit[0] }; }
  const change = CHANGE.test(t); const read = READ.test(t);
  const score = {};
  for (const [mode, w, re] of ENTITY) if (re.test(t)) score[mode] = (score[mode] || 0) + w;
  if (change) {
    const ranked = Object.entries(score).sort((a, b) => b[1] - a[1]);
    if (!ranked.length) return { kind: 'chat' };
    const [top, second] = ranked;
    if (top[1] < 3) return { kind: 'unclear', candidates: ranked.map(([m]) => m).slice(0, 3) };
    if (second && second[1] >= top[1]) return { kind: 'unclear', candidates: ranked.map(([m]) => m).slice(0, 3) };
    if (AI_ADMIN_MODES.includes(top[0]) && !admin) return { kind: 'admin-only', mode: top[0] };
    return { kind: 'mode', mode: top[0] };
  }
  if (read && REPORT_ENTITY.test(t)) return { kind: 'mode', mode: 'reports' };
  return { kind: 'chat' };
};

export const reportFileName = (parts, now = new Date()) => {
  const p2 = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}_${p2(now.getHours())}${p2(now.getMinutes())}`;
  const body = parts.map((x) => String(x || '').replace(/<[^>]*>/g, ' ').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean).join(' - ').slice(0, 110).trim();
  return `KinderGuard - ${body || 'דוח'} - ${stamp}`;
};
