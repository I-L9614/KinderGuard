// @vitest-environment jsdom
// Choice buttons: a request to choose from a list shows the real list as buttons; picking sends the names.
import { describe, it, expect, vi } from 'vitest';

let reportReply; let me; let askImpl; let saved = []; let calls = []; let tasks = []; let netFail = false; let hintsSeen = []; let classifyReply = { kind: null, reason: '' }; let failNext = false; let nextError = '';
const stub = (url, options) => {
  const p = String(url).split('?')[0];
  if (p === '/api/auth/refresh') return { token: `h.${btoa(JSON.stringify({ id: me?._id })).replace(/=+$/, '')}.s` };
  if (p === '/api/users/me') return me;
  if (p === '/api/licenses' && options?.method === 'POST') { saved.push(options); return {}; }
  if (p === '/api/branches') return [{ _id: 'b1', name: 'גן א', address: '' }];
  if (p === '/api/license-types') return [{ _id: 't1', name: 'אישור בטיחות', branchId: null, active: true }, { _id: 't2', name: 'כיבוי אש שנתי', branchId: null, active: true }];
  if (['/api/licenses', '/api/notifications', '/api/users'].includes(p)) return [];
  if (p === '/api/auth/step-up') { calls.push(['STEPUP', p, options.body]); return { stepUpToken: 'tok1', expiresIn: 300 }; }
  if (p.startsWith('/api/ai/proposals/')) { calls.push(['CONFIRM', p, options.body, options.headers]); return { status: 'done' }; }
  if (p === '/api/ai/licenses/file-propose') return { summary: 'נמצא 1', actions: [{ type: 'create_license', domain: 'license', sensitive: true, proposalId: 'pl1', branchName: 'גן שקד', typeName: 'אישור בטיחות', issueDate: '2026-01-01', expiryDate: '2027-01-01' }], rejected: ['שורה 3: x'] };
  if (p === '/api/ai/files/preflight') { calls.push(['PREFLIGHT', p, options.body.get('consentExternal'), options.body.get('mode')]); return { advisory: true, summary: 'שלוש שורות', flags: [{ row: 3, issue: 'טלפון חשוד' }], questions: [{ rows: [2, 4], question: 'האם גן ורד בשורות 2 ו-4 הוא אותו מעון?', compare: { rows: [2, 4], cols: [{ col: 0, header: 'שם', a: 'גן ורד', b: 'גן ורד', conflict: false }, { col: 1, header: 'טלפון', a: '03-1', b: '03-2', conflict: true }, { col: 2, header: 'כתובת', a: '', b: 'הרצל 1', conflict: false }] } }], fileSha256: 'abc', rowsSent: 4, totalRows: 4, minimisation: ['עמודות רגישות (סיסמה) לא נשלחו'], note: 'המלצה בלבד.' }; }
  if (p === '/api/ai/team/file-propose') { calls.push(['TEAMFILE', p, options.body.get('skipRows'), options.body.get('rowMerges'), options.body.get('preflightSha'), options.body.get('rowLinks')]); return { summary: 'נמצאו 0 משתמשים', actions: [], rejected: [], fileReview: options.body.get('rowMerges') ? { merged: [{ keep: 2, drop: 4, cols: [{ header: 'טלפון', value: '03-2', source: 'chosen', row: 4 }] }], omitted: [3], links: [] } : null }; }
  if (p === '/api/ai/files/classify') { hintsSeen.push(options.body.get('hint')); return classifyReply; }
  if (p === '/api/ai/license-extract') hintsSeen.push('extract:' + options.body.get('hint'));
  if (p === '/api/ai/license-extract') return { licenseType: 'כיבוי אש שנתי', issueDate: '2026-07-31', issueDateOrigin: 'inspection', expiryDate: '2027-07-31', expiryFromType: true, documentBranch: 'גן א', note: '', unclear: [], proposalId: 'px', suggestedBranches: [] };
  if (p === '/api/ai/tasks/file-propose' && netFail) { netFail = false; throw new Error('net'); }
  if (p === '/api/ai/tasks/file-propose') return { summary: 'נמצאו 0 משימות', actions: [], rejected: [] };
  if (p === '/api/ai/tasks/propose') return askImpl(options);
  if (p === '/api/ai/agreements/propose') { calls.push(['PROPOSE', p]); return askImpl(options); }
  if (p === '/api/ai/team/propose') { calls.push(['PROPOSE', p]); return askImpl(options); }
  if (p === '/api/ai/branches/propose') { calls.push(['PROPOSE', p]); return askImpl(options); }
  if (p === '/api/auth/step-up') { calls.push(['STEPUP', p, options.body]); return { stepUpToken: 'tok1', expiresIn: 300 }; }
  if (p === '/api/ai/reports/ask') { calls.push(['REPORT', p]); return reportReply; }
  if (p.startsWith('/api/ai/proposals/')) { calls.push(['CONFIRM', p, options.body, options.headers]); if (failNext) { failNext = false; const e = new Error('שמירה נכשלה'); e.status = 500; throw e; } if (nextError) { const e = new Error(nextError); e.status = 409; nextError = ''; throw e; } return { status: 'done' }; }
  if (p === '/api/ai/agreements/document/propose') { calls.push(['DOCPROPOSE', p]); return { proposalId: 'pd1', fileName: 'חוזה גן הדוגמה.pdf', size: 20480, candidates: [{ id: 'a1', branchName: 'גן הדוגמה', authorityName: 'עירייה', suggested: true, sameName: true }, { id: 'a2', branchName: 'גן אחר', authorityName: 'מועצה', suggested: false, sameName: false }] }; }
  if (p.startsWith('/api/ai/agreements/document/')) { calls.push(['DOCCONFIRM', p, options.body.get('agreementId')]); return { status: 'done' }; }
  if (p.startsWith('/api/tasks/') && options?.method === 'PATCH') { calls.push(['PATCH', p, options.body]); return {}; }
  if (p === '/api/tasks') return tasks;
  if (p === '/api/ai/choices') return { title: 'סוגי אישורים', items: ['אישור בטיחות', 'כיבוי אש שנתי'], total: 2, capped: false };
  if (p === '/api/ai/ask') { calls.push(['ASK', options.body]); return { reply: 'ok' }; }
  throw new Error('unstubbed endpoint: ' + p);
};
global.DataTransfer = class { constructor() { const a = []; this.items = { add: (f) => a.push(f) }; this.files = a; } };
const flush = () => new Promise((r) => setTimeout(r, 50));
const boot = async (user) => {
  me = user; vi.resetModules();
  document.body.innerHTML = '<div class="app-shell"><header class="topbar"><div class="brand"><div class="brand-mark"></div><div><h1>KinderGuard</h1><p></p></div></div><div id="update-slot"></div><div id="header-actions"></div></header><main id="app" class="content"></main><footer class="footer"></footer></div>';
  Element.prototype.scrollIntoView = vi.fn(); window.scrollTo = vi.fn();
  global.fetch = vi.fn(async (url, options = {}) => {
    try { const d = stub(url, options); return { ok: true, status: 200, json: async () => d, text: async () => JSON.stringify(d) }; }
    catch (e) { if (e.status) { return { ok: false, status: e.status, text: async () => JSON.stringify({ message: e.message }) }; } throw e; }
  });
  window.electronAPI = { getUpdateState: async () => ({ status: 'idle' }), checkForUpdates: async () => ({}), downloadUpdate: async () => ({}), installUpdate: async () => ({}), reportUpdateGuard: () => {}, onUpdateStatus: () => {}, onNotificationRefresh: () => {}, onLog: () => {}, notify: vi.fn(async () => true), checkLicensesNow: async () => ({}), onOpenAlert: () => {} };
  localStorage.clear(); sessionStorage.clear();
  await import('../frontend/main.js'); await flush();
};





const open = async () => {
  calls = [];
  await boot({ _id: 'u1', name: 'א', role: 'Admin', aiEnabled: true });
  document.querySelector('[data-page="ai"]').click(); await flush();
  const f = document.getElementById('aiForm'); f.elements.prompt.value = 'תן לי את רשימת סוגי האישורים כדי שאבחר'; f.dispatchEvent(new Event('submit', { cancelable: true })); await flush();
};
describe('choice buttons', () => {
  it('renders the real list as buttons and sends the picked names', async () => {
    await open();
    const btns = [...document.querySelectorAll('.ai-pick')];
    expect(btns.map((b) => b.textContent.trim())).toEqual(['אישור בטיחות', 'כיבוי אש שנתי']);
    btns[1].click(); await flush();
    document.querySelector('[data-aichoicego]').click(); await flush();
    const ask = calls.find((c) => c[0] === 'ASK');
    expect(JSON.stringify(ask)).toContain('כיבוי אש שנתי');
    expect(JSON.stringify(ask)).toContain('בחרתי');
  });
  it('select all sends the all-text', async () => {
    await open();
    document.querySelector('[data-aichoiceall]').click(); await flush();
    document.querySelector('[data-aichoicego]').click(); await flush();
    expect(JSON.stringify(calls.find((c) => c[0] === 'ASK'))).toContain('בחרתי את כל');
  });
});
