// Live phrasing matrix for the AI report picker: runs plain-Hebrew requests against the REAL model
// (read-only; nothing in the system is touched) and scores whether the chosen report matches the intent.
// Usage: ANTHROPIC_API_KEY_FILE=/path node scripts/aiPhrasingTest.mjs [--models haiku,sonnet] [--only new]
import { readFileSync } from 'fs';
import { reportSystem, parseReportChoice } from '../src/ai/reportReads.js';
import { freeReportSystem, parseFreeSpec } from '../src/ai/freeReport.js';
import { withHistory, userWords } from '../src/ai/withHistory.js';

// The pre-fix picker prompt (no date, no aggregation descriptions, no history note), for before/after evidence.
const OLD_SYSTEM = (() => {
  const s = reportSystem();
  return s
    .replace(/ התאריך היום: [^.]+\. החודש הנוכחי: [^.]+\. השנה הנוכחית: [^.]+\./, '')
    .replace(/, כולל סכום כולל משולב ופירוט סכומים לפי סניף: rent_month/, ': rent_month')
    .replace(/\. זה הנתיב גם לבקשות[^.]+\./, '')
    .replace(/סכומי שכירות מצטברים לפי סניף לתקופה ארוכה יותר[^.]+\. למשל[^.]+\. /, '')
    .replace(/ התראות שהגיעו לאחרונה או שפתוחות: notifications_open\./, '')
    .replace(/ אם יש שיחה קודמת[^`]+\.`/, '`')
    .replace('rent_totals, ', '');
})();

const ADMIN = { role: 'Admin' };
const DEC_HIST = [
  { role: 'user', text: 'מה הסכום הכולל לחודש דצמבר של כל המעונות יחד?' },
  { role: 'assistant', text: 'סה״כ: ₪495,628' },
];

// Each case: the phrasing, optional conversation history, and the acceptable outcome(s).
// expect: { report } and optionally monthOffset/yearOffset, or { report: null } for non-reports.
const CASES = [
  // His real scenario (the failure in the recording)
  { name: 'follow-up total+breakdown (his case)', prompt: 'עכשיו תוציא לי את הדוח עם הסכום הזה והפירוט לפי מעון', history: DEC_HIST, expect: { report: 'rent_month', monthOffset: 1 } },
  { name: 'total all daycares december', prompt: 'מה הסכום הכולל לחודש דצמבר של כל המעונות יחד?', expect: { report: 'rent_month', monthOffset: 1 } },
  // Month totals, varied phrasings
  { name: 'this month overall+per daycare', prompt: 'כמה שכירות יורד החודש, גם בסך הכל וגם לכל מעון בנפרד', expect: { report: 'rent_month', monthOffset: 0 } },
  { name: 'next month combined', prompt: 'מה הסכום שיירד לנו בחודש הבא מכל הסניפים ביחד?', expect: { report: 'rent_month', monthOffset: 1 } },
  { name: 'last month per daycare', prompt: 'תן לי פירוט שכירות לפי מעון לחודש שעבר', expect: { report: 'rent_month', monthOffset: -1 } },
  { name: 'how much october', prompt: 'כמה שילמנו על שכירות באוקטובר?', expect: { report: 'rent_month', monthOffset: -1 } },
  // Year totals
  { name: 'year per daycare (his case)', prompt: 'כמה שכירות תרד השנה, לכל מעון?', expect: { report: 'rent_totals', yearOffset: 0 } },
  { name: 'yearly total+per daycare (his case 2)', prompt: 'כמה שכר דירה יוצא לי השנה מכל המעונות? תראה גם סך הכל וגם כמה לכל מעון', expect: { report: 'rent_totals', yearOffset: 0 } },
  { name: 'last year totals', prompt: 'מה היה סך השכירות בשנה שעברה לפי סניף?', expect: { report: 'rent_totals', yearOffset: -1 } },
  // Handled / unhandled
  { name: 'unhandled rent (his case)', prompt: 'כמה שכירות לא טופלה?', expect: { report: 'rent_month', monthOffset: 0 }, alt: [{ report: 'rent_overdue' }] },
  { name: 'overdue total', prompt: 'כמה כסף באיחור סך הכל, ומאילו מעונות?', expect: { report: 'rent_overdue' } },
  { name: 'handled this month (his case)', prompt: 'כמה שכירות כבר טופלה החודש?', expect: { report: 'rent_month', monthOffset: 0 } },
  // Non-rent controls
  { name: 'expiring licenses', prompt: 'אילו אישורים פגים החודש?', expect: { report: 'licenses_expiring' } },
  { name: 'recent notifications (his case)', prompt: 'אילו התראות הגיעו לאחרונה?', expect: { report: 'notifications_open' } },
  { name: 'overdue tasks', prompt: 'אילו משימות שלי באיחור?', expect: { report: 'tasks_overdue' } },
  { name: 'not a report', prompt: 'מה מזג האוויר מחר?', expect: { report: null } },
];

// Free-form cases: the production flow is picker FIRST, and only a picker miss builds a validated plan.
// expectFree fields are checked loosely (entity always; from/to only where the Hebrew fixes the dates).
const FREE_CASES = [
  { name: 'free range mar-may', prompt: 'כמה שילמנו על שכירות ממרץ עד סוף מאי?', expectFree: { entity: 'rent_payments', from: '2026-03-01', to: '2026-05-31' } },
  { name: 'range grouped by authority', prompt: 'תן לי סך שכירות לפי רשות, מינואר עד יוני השנה', expectFree: { entity: 'rent_payments', groupBy: 'authority', from: '2026-01-01', to: '2026-06-30' } },
  { name: 'missing BOTH types (his case)', prompt: 'אילו מעונות חסרים להם גם בודק חשמל 5 שנתי וגם חשמלאי מוסמך שנתי?', expectFree: { entity: 'licenses_missing', intersect: true, typesInclude: ['בודק חשמל 5 שנתי', 'חשמלאי מוסמך שנתי'] } },
  { name: 'vague rent -> clarify', prompt: 'דוח שכירות', expectClarify: true },
  { name: 'handed not cleared, any range', prompt: "כמה צ'קים נמסרו ועוד לא נפרעו?", expectFree: { entity: 'rent_payments', status: 'Handed' }, pickerAlt: [{ report: 'rent_month', monthOffset: 0 }, { report: 'rent_overdue' }] },
  { name: 'per-month breakdown 2025', prompt: 'סכום שכירות לפי חודש לשנת 2025', expectFree: { entity: 'rent_payments', groupBy: 'month', from: '2025-01-01', to: '2025-12-31' } },
  { name: 'follow-up re-group', prompt: 'ועכשיו אותו דבר מפורט לפי חודש', history: [{ role: 'user', text: 'כמה שילמנו ממרץ עד מאי?' }, { role: 'assistant', text: '12 תשלומים · סכום כולל ₪98,000' }], expectFree: { entity: 'rent_payments', groupBy: 'month', from: '2026-03-01', to: '2026-05-31' } },
  { name: 'single missing type stays ready', prompt: 'אילו סניפים חסרים להם תברואן שנתי?', expectReady: { report: 'licenses_missing' } },
];

const MODELS = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5' };
const args = process.argv.slice(2);
const selModels = (args[args.indexOf('--models') + 1] || 'haiku,sonnet').split(',').filter((m) => MODELS[m]);
const configs = [];
for (const m of selModels) configs.push({ label: `new-${m}`, model: MODELS[m], system: () => reportSystem(), hist: true });
if (!args.includes('--only-new')) configs.push({ label: 'old-haiku', model: MODELS.haiku, system: () => OLD_SYSTEM, hist: false });

const key = readFileSync(process.env.ANTHROPIC_API_KEY_FILE, 'utf8').trim();
const ask = async (model, system, prompt) => {
  const t0 = Date.now();
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2026-10-21' },
    body: JSON.stringify({ model, max_tokens: 800, output_config: { effort: 'low' }, system, messages: [{ role: 'user', content: prompt }] }),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error(`${model} HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  return { text, ms: Date.now() - t0, usage: data.usage || {} };
};

const ok = (choice, c) => {
  if (!choice) return false;
  const alts = [c.expect, ...(c.alt || [])];
  return alts.some((e) => choice.report === e.report
    && (e.monthOffset === undefined || choice.monthOffset === e.monthOffset)
    && (e.yearOffset === undefined || choice.yearOffset === e.yearOffset));
};

const money = (u, model) => {
  const p = model === MODELS.haiku ? { i: 0.10, o: 0.50 } : { i: 2, o: 10 };
  return ((u.input_tokens || 0) * p.i + (u.output_tokens || 0) * p.o) / 1e6;
};

console.log(`cases=${CASES.length} configs=${configs.map((c) => c.label).join(', ')}\n`);
const totals = {};
for (const cfg of configs) {
  let pass = 0; let cost = 0; let msSum = 0;
  console.log(`=== ${cfg.label} ===`);
  for (const c of CASES) {
    const prompt = cfg.hist ? withHistory(c.history, c.prompt) : c.prompt;
    let row;
    try {
      const r = await ask(cfg.model, cfg.system(), prompt);
      const choice = parseReportChoice(r.text, ADMIN); // prompt arg omitted: scoring the raw pick, not the trace guard
      const good = c.expect.report === null ? !choice || choice.report === null : ok(choice, c);
      pass += good ? 1 : 0; cost += money(r.usage, cfg.model); msSum += r.ms;
      row = `${good ? 'PASS' : 'FAIL'} ${c.name} -> ${choice ? `${choice.report}${choice.monthOffset !== undefined ? ` m${choice.monthOffset}` : ''}${choice.yearOffset !== undefined ? ` y${choice.yearOffset}` : ''}` : 'null'} (${r.ms}ms)`;
    } catch (e) { row = `ERR  ${c.name} -> ${e.message}`; }
    console.log(row);
  }
  totals[cfg.label] = { pass, cost, avgMs: Math.round(msSum / CASES.length) };
  console.log('');
}
console.log('=== summary ===');
for (const [k, v] of Object.entries(totals)) console.log(`${k}: ${v.pass}/${CASES.length} correct, ~$${v.cost.toFixed(4)} total, ~$${(v.cost / CASES.length).toFixed(5)}/request, avg ${v.avgMs}ms`);

// Free-form matrix: picker first (production order); a miss falls through to the plan builder.
const freeOk = (plan, e) => plan?.spec && plan.spec.entity === e.entity
  && (e.groupBy === undefined || plan.spec.groupBy === e.groupBy)
  && (e.status === undefined || plan.spec.status === e.status)
  && (e.intersect === undefined || plan.spec.intersect === e.intersect)
  && (e.from === undefined || plan.spec.from === e.from)
  && (e.to === undefined || plan.spec.to === e.to)
  && ((e.typesInclude || []).every((t) => (plan.spec.types || []).includes(t)));
console.log('\n=== free-form flow (per config, picker then plan) ===');
for (const cfg of configs.filter((c) => c.label.startsWith('new-'))) {
  let pass = 0; let cost = 0; let msSum = 0;
  console.log(`--- ${cfg.label} ---`);
  for (const c of FREE_CASES) {
    const trace = userWords(c.history, c.prompt);
    let row;
    try {
      const r1 = await ask(cfg.model, reportSystem(), withHistory(c.history, c.prompt));
      cost += money(r1.usage, cfg.model); msSum += r1.ms;
      const choice = parseReportChoice(r1.text, ADMIN);
      if (c.expectReady) {
        const good = !!choice && choice.report === c.expectReady.report;
        pass += good ? 1 : 0;
        row = `${good ? 'PASS' : 'FAIL'} ${c.name} -> ready ${choice ? choice.report : 'null'}`;
      } else if (choice && !(c.pickerAlt || []).some((e) => choice.report === e.report)) {
        row = `FAIL ${c.name} -> stayed on ready path: ${choice.report}`;
      } else if (choice) {
        pass += 1; row = `PASS ${c.name} -> ready ${choice.report} (accepted alternative)`;
      } else {
        const r2 = await ask(cfg.model, freeReportSystem(), withHistory(c.history, c.prompt));
        cost += money(r2.usage, cfg.model); msSum += r2.ms;
        const plan = parseFreeSpec(r2.text, ADMIN, trace);
        const good = c.expectClarify ? !!plan?.clarify : freeOk(plan, c.expectFree);
        pass += good ? 1 : 0;
        row = `${good ? 'PASS' : 'FAIL'} ${c.name} -> ${plan?.clarify ? `clarify: ${plan.clarify.slice(0, 40)}` : plan?.spec ? JSON.stringify(plan.spec).slice(0, 120) : plan?.untraced ? 'untraced' : 'null'}`;
      }
    } catch (e) { row = `ERR  ${c.name} -> ${e.message}`; }
    console.log(row);
  }
  console.log(`${cfg.label} free-form: ${pass}/${FREE_CASES.length} correct, ~$${cost.toFixed(4)} total, avg ${Math.round(msSum / FREE_CASES.length)}ms per case\n`);
}
