// Month-by-month rent payment view shared by the assistant report (the page has an identical copy in frontend/rentMonth.js,
// kept in sync by tests/rentMonth.test.js). Due dates are stored as UTC-midnight calendar dates.
export const MONTHS_BACK = 3; // what already went down is shown for the last 3 months only
export const MONTHS_FORWARD = 24;
export const ymOf = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
export const shiftYm = (ym, n) => { const [y, m] = ym.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return ymOf(d); };
export const monthBounds = (ym) => { const [y, m] = ym.split('-').map(Number); return { from: new Date(Date.UTC(y, m - 1, 1)), to: new Date(Date.UTC(y, m, 1)) }; };
export const monthLimits = (today) => { const cur = ymOf(today); return { cur, min: shiftYm(cur, -MONTHS_BACK), max: shiftYm(cur, MONTHS_FORWARD) }; };
// unhandled: still open (not marked paid) and its due date has passed. upcoming: open, not yet due. done: cleared.
export const paymentGroup = (p, today) => (p.status === 'Cleared' ? 'done' : (['Pending', 'Handed'].includes(p.status) && new Date(p.dueDate) < today ? 'unhandled' : 'upcoming'));
export const GROUP_LABEL = { unhandled: 'לא טופל', upcoming: 'ממתין', done: 'טופל' };
export const GROUP_ORDER = { unhandled: 0, upcoming: 1, done: 2 };
