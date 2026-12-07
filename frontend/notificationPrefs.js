// Per-user choice of which notifications to receive. Pure module shared by the
// server (push + inbox filtering) and the app (badges, toasts, settings screen).
// Four kinds. All on by default except rentCharge, which is off until the user turns it on:
// - tasks:     task reminders, assigned/completed tasks
// - approvals: licenses/approvals about to expire
// - rentCharge: a rent payment about to be charged (the day before its due date)
// - rentEnd:    a rent agreement / cheque series about to end
// - rentOverdue: a rent payment whose due date passed without being marked cleared
export const PREF_KEYS = ['tasks', 'approvals', 'rentCharge', 'rentEnd', 'rentOverdue'];
export const PREF_LABELS = {
  tasks: { title: 'משימות', hint: 'תזכורות מועד, משימה חדשה שהוקצתה אליי ומשימה שהקציתי והושלמה' },
  approvals: { title: 'אישורים שעומדים לפוג', hint: 'אישורים שמתקרב מועד פקיעתם (30 ימים, 7 ימים והיום עצמו)' },
  rentCharge: { title: 'תשלום שכירות שעומד לרדת', hint: 'תשלום שכירות שעומד להיגבות, ביום שלפני מועד התשלום' },
  rentEnd: { title: 'הסכם שכירות שעומד להסתיים', hint: 'סיום הסכם השכירות, או סיום הצ׳קים שהופקדו מראש (30 ימים, 7 ימים והיום עצמו)' },
  rentOverdue: { title: 'תשלום שכירות באיחור', hint: 'צ׳ק או תשלום שמועדו עבר ולא סומן כנפרע' },
};

// Defaults: everything on except rentCharge (rent payment about to be charged), which each user turns on himself.
export const PREF_DEFAULTS = { tasks: true, approvals: true, rentCharge: false, rentEnd: true, rentOverdue: true };
export const normalizePrefs = (raw) => {
  const out = {};
  for (const key of PREF_KEYS) out[key] = typeof raw?.[key] === 'boolean' ? raw[key] : PREF_DEFAULTS[key];
  return out;
};

// Which preference governs an alert / notification item. Unknown kinds are never hidden.
export const prefKeyForItem = (item) => {
  const kind = item?.kind;
  if (kind === 'License') return 'approvals';
  if (kind === 'Rent') { if (item?.rentTrigger === 'overdue_unpaid') return 'rentOverdue'; return ['month_before_series_end', 'week_before_series_end', 'series_end_day', 'month_before_lease_end', 'week_before_lease_end', 'lease_end_day'].includes(item?.rentTrigger) ? 'rentEnd' : 'rentCharge'; }
  if (['Task', 'TaskReminder', 'TaskAssigned', 'TaskDone'].includes(kind)) return 'tasks';
  return null;
};
export const allowsItem = (prefs, item) => {
  const key = prefKeyForItem(item);
  return key ? normalizePrefs(prefs)[key] : true;
};
export const filterByPrefs = (prefs, items) => (items || []).filter((item) => allowsItem(prefs, item));

// Validates a settings update: only booleans for known keys; at least the keys
// sent. Returns { ok, value } or { ok: false }.
export const parsePrefsUpdate = (body) => {
  const value = {};
  for (const key of PREF_KEYS) {
    if (body?.[key] === undefined) continue;
    if (typeof body[key] !== 'boolean') return { ok: false };
    value[key] = body[key];
  }
  return Object.keys(value).length ? { ok: true, value } : { ok: false };
};
