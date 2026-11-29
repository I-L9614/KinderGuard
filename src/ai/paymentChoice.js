// "Which one?" for payment actions. When the request does not tell similar payments (or grouped payments) apart,
// the proposal carries the candidates and the user picks one on the card before anything can run.
const digits = (s) => String(s || '').replace(/[,\s]/g, '');
const KEYWORDS = /הקרוב|הבא|הראשון|האחרון|הקודם|הישן|הכי|כולם|כל ה|שניהם/;

// True when the request itself points at this payment: its amount, its due date, or a word like "the next one".
export const promptPointsAt = (prompt, { amount, dueDate }) => {
  const p = String(prompt || '');
  const compact = digits(p);
  if (amount !== undefined && amount !== null && compact.includes(String(Math.round(Number(amount))))) return true;
  const d = new Date(dueDate); if (Number.isNaN(d.getTime())) return KEYWORDS.test(p);
  const day = d.getUTCDate(); const mon = d.getUTCMonth() + 1; const yr = d.getUTCFullYear();
  const iso = d.toISOString().slice(0, 10);
  if (p.includes(iso)) return true;
  if (new RegExp(`(^|\\D)0?${day}[./-]0?${mon}([./-]|\\D|$)`).test(p)) return true;
  const monthName = new Intl.DateTimeFormat('he-IL', { month: 'long', timeZone: 'UTC' }).format(d);
  if (p.includes(monthName) && new RegExp(`(^|\\D)0?${day}(\\D|$)`).test(p.replace(new RegExp(monthName, 'g'), ' '))) return true;
  void yr;
  return KEYWORDS.test(p);
};

export const MAX_CANDIDATES = 8;
