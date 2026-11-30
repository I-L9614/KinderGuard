// @vitest-environment jsdom
// Manager-assigned tasks in the UI: the admin gets a recipient picker in the
// task form, the assignee sees an assignment label and can only toggle the
// status, and the manager's nav shows a red dot for unseen completions that
// clears when the tasks tab opens.
import { describe, it, expect, vi } from 'vitest';

let me; let tasks; let users; let calls;
const stub = (url, options) => {
  const p = String(url).split('?')[0];
  if (p === '/api/auth/refresh') return { token: `h.${btoa(JSON.stringify({ id: me?._id })).replace(/=+$/, '')}.s` };
  if (p === '/api/users/me') return me;
  if (p === '/api/tasks/assignable-users') return users;
  if (p === '/api/users') return users;
  if (p === '/api/branches') return [{ _id: 'b1', name: 'גן א', address: '' }];
  if (p === '/api/license-types') return [];
  if (['/api/licenses', '/api/notifications'].includes(p)) return [];
  if (p === '/api/tasks' && options?.method === 'POST') { calls.push(['POST', options.body]); return { _id: 'new1' }; }
  if (p === '/api/tasks/viewed' && options?.method === 'POST') { calls.push(['VIEWED']); return { viewed: true }; }
  if (p.startsWith('/api/tasks/') && options?.method === 'PATCH') { calls.push(['PATCH', p, options.body]); return {}; }
  if (p === '/api/tasks') return tasks;
  throw new Error('unstubbed endpoint: ' + p);
};
const flush = () => new Promise((r) => setTimeout(r, 50));
const boot = async (user) => {
  me = user; calls = []; vi.resetModules();
  document.body.innerHTML = '<div class="app-shell"><header class="topbar"><div class="brand"><div class="brand-mark"></div><div><h1>KinderGuard</h1><p></p></div></div><div id="update-slot"></div><div id="header-actions"></div></header><main id="app" class="content"></main><footer class="footer"></footer></div>';
  Element.prototype.scrollIntoView = vi.fn(); window.scrollTo = vi.fn();
  global.fetch = vi.fn(async (url, options = {}) => {
    try { const d = stub(url, options); return { ok: true, status: 200, json: async () => d, text: async () => JSON.stringify(d) }; }
    catch (e) { if (e.status) { return { ok: false, status: e.status, text: async () => JSON.stringify({ message: e.message }) }; } throw e; }
  });
  window.electronAPI = { getUpdateState: async () => ({ status: 'idle' }), checkForUpdates: async () => ({}), downloadUpdate: async () => ({}), installUpdate: async () => ({}), reportUpdateGuard: () => {}, onUpdateStatus: () => {}, onNotificationRefresh: () => {}, onLog: () => {}, notify: vi.fn(async () => true), checkLicensesNow: async () => ({}), onOpenAlert: () => {} };
  localStorage.clear(); sessionStorage.clear();
  await import('../frontend/main.js'); await flush();
  document.querySelector('[data-page="tasks"]').click(); await flush();
};

const assignedTask = { _id: 't1', title: 'לסדר מחסן', status: 'To_Do', notes: '', editable: false, createdBy: { _id: 'admin1', name: 'רותי' }, assignedTo: { _id: 'mgr1', name: 'דנה' }, branchId: null, dueDate: null };
const doneAssigned = { ...assignedTask, _id: 't2', status: 'Done', completedAt: '2026-11-30T06:00:00Z', editable: true, assignedTo: { _id: 'mgr1', name: 'דנה' } };

describe('assigned tasks UI', () => {
  it('a co-admin sees the account owner and herself in the recipient list', async () => {
    users = [
      { _id: 'admin1', name: 'איתמר לוי', role: 'Admin', isSelf: false },
      { _id: 'co1', name: 'אנאל מעונות יום', role: 'Admin', isSelf: true },
      { _id: 'mgr1', name: 'דנה', role: 'Manager', isSelf: false },
    ];
    tasks = [];
    await boot({ _id: 'co1', name: 'אנאל מעונות יום', role: 'Admin' });
    document.getElementById('newTask').click(); await flush();
    const box = document.getElementById('assignBox');
    expect(box.textContent).toContain('איתמר לוי');
    expect(box.textContent).toContain('אנאל מעונות יום (אני)');
    expect(box.textContent).toContain('דנה');
  });

  it('the admin form offers recipients, and submitting picks assignees or everyone', async () => {
    users = [{ _id: 'mgr1', name: 'דנה' }, { _id: 'mgr2', name: 'נועה' }];
    tasks = [];
    await boot({ _id: 'admin1', name: 'רותי', role: 'Admin' });
    document.getElementById('newTask').click(); await flush();
    const box = document.getElementById('assignBox');
    expect(box.hidden).toBe(false);
    expect(box.textContent).toContain('כל המשתמשים');
    expect(box.textContent).toContain('דנה');
    const form = document.getElementById('taskForm');
    form.elements.title.value = 'משימה מוקצית';
    box.querySelector('[name="assignee"][value="mgr1"]').click();
    form.dispatchEvent(new Event('submit', { cancelable: true })); await flush();
    expect(JSON.parse(calls.find(([k]) => k === 'POST')[1]).assignees).toEqual(['mgr1']);
    // "כל המשתמשים" sends assignAll instead.
    document.getElementById('newTask').click(); await flush();
    const box2 = document.getElementById('assignBox');
    const form2 = document.getElementById('taskForm');
    form2.elements.title.value = 'לכולם';
    box2.querySelector('[name="assignAll"]').click();
    form2.dispatchEvent(new Event('submit', { cancelable: true })); await flush();
    expect(JSON.parse(calls.filter(([k]) => k === 'POST')[1][1]).assignAll).toBe(true);
  });

  it('a manager sees no recipient picker', async () => {
    users = [];
    tasks = [];
    await boot({ _id: 'mgr1', name: 'דנה', role: 'Manager', accessibleBranches: [] });
    document.getElementById('newTask').click(); await flush();
    expect(document.getElementById('assignBox')).toBeNull();
  });

  it('the assignee gets the assignment label and a working status toggle, without edit/delete', async () => {
    users = [];
    tasks = [assignedTask];
    await boot({ _id: 'mgr1', name: 'דנה', role: 'Manager', accessibleBranches: [] });
    const row = document.querySelector('.task-row');
    expect(row.textContent).toContain('הוקצתה על ידי המנהלת');
    const toggle = row.querySelector('[data-task-toggle]');
    expect(toggle).toBeTruthy();
    expect(row.querySelector('[data-task-edit]')).toBeNull();
    expect(row.querySelector('[data-task-delete]')).toBeNull();
    toggle.click(); await flush();
    const patch = calls.find(([k]) => k === 'PATCH');
    expect(patch[1]).toBe('/api/tasks/t1');
    expect(JSON.parse(patch[2])).toEqual({ status: 'Done' });
  });

  it('the manager sees a red dot for an unseen completion, a completion label, and opening the tab clears it', async () => {
    users = [];
    tasks = [doneAssigned];
    await boot({ _id: 'admin1', name: 'רותי', role: 'Admin', lastTasksViewedAt: '2026-11-29T06:00:00Z' });
    // The dot was rendered on first load (before the tab opened and cleared it).
    expect(calls).toContainEqual(['VIEWED']);
    const row = document.querySelector('.task-row');
    expect(row.textContent).toContain('הושלמה על ידי דנה');
    // After the local timestamp update the dot is gone.
    expect(document.querySelector('.nav-dot')).toBeNull();
  });

  it('the dot shows when a completion is newer than the last view', async () => {
    users = [];
    tasks = [doneAssigned];
    // Boot but stay on the branches page: no /viewed call, dot visible.
    me = { _id: 'admin1', name: 'רותי', role: 'Admin', lastTasksViewedAt: '2026-11-29T06:00:00Z' }; calls = []; vi.resetModules();
    document.body.innerHTML = '<div class="app-shell"><header class="topbar"><div class="brand"><div class="brand-mark"></div><div><h1>KinderGuard</h1><p></p></div></div><div id="update-slot"></div><div id="header-actions"></div></header><main id="app" class="content"></main><footer class="footer"></footer></div>';
    Element.prototype.scrollIntoView = vi.fn(); window.scrollTo = vi.fn();
    global.fetch = vi.fn(async (url, options = {}) => {
      try { const d = stub(url, options); return { ok: true, status: 200, json: async () => d, text: async () => JSON.stringify(d) }; }
      catch (e) { if (e.status) { return { ok: false, status: e.status, text: async () => JSON.stringify({ message: e.message }) }; } throw e; }
    });
    window.electronAPI = { getUpdateState: async () => ({ status: 'idle' }), checkForUpdates: async () => ({}), downloadUpdate: async () => ({}), installUpdate: async () => ({}), reportUpdateGuard: () => {}, onUpdateStatus: () => {}, onNotificationRefresh: () => {}, onLog: () => {}, notify: vi.fn(async () => true), checkLicensesNow: async () => ({}), onOpenAlert: () => {} };
    localStorage.clear(); sessionStorage.clear();
    await import('../frontend/main.js'); await flush();
    const dot = document.querySelector('.nav-dot');
    expect(dot).toBeTruthy();
    expect(dot.textContent).toBe('1');
    expect(calls).not.toContainEqual(['VIEWED']);
  });
});
