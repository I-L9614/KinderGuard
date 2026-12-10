// @vitest-environment jsdom
// Side drawer navigation: boots the REAL frontend/main.js in jsdom with a
// stubbed transport and checks the drawer's open/close paths, the alerts red
// dot, and navigation from a drawer item.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const branch = { _id: 'b1', name: 'גן הדוגמה', address: 'רחוב הבדיקה 1' };
const type = { _id: 't1', name: 'רישיון בדיקה' };
const alertItem = { _id: 'n1', kind: 'License', status: 'Open', branchId: branch, licenseId: { licenseTypeId: type, expiryDate: '2026-12-20' }, triggerDays: 30 };

const makeApiStub = (notifications) => (url) => {
  const p = url.split('?')[0];
  if (p === '/api/auth/refresh') return { token: `h.${btoa(JSON.stringify({ id: 'u1' })).replace(/=+$/, '')}.s` };
  if (p === '/api/users/me') return { _id: 'u1', name: 'בודק', role: 'Admin' };
  if (p === '/api/branches') return [branch];
  if (p === '/api/licenses') return [];
  if (p === '/api/notifications') return notifications;
  if (p === '/api/tasks') return [];
  if (p === '/api/license-types') return [type];
  if (p === '/api/users') return [];
  throw new Error('unstubbed endpoint: ' + p);
};

const flush = () => new Promise((r) => setTimeout(r, 50));

const boot = async (notifications = []) => {
  vi.resetModules();
  document.body.innerHTML = `
    <div class="app-shell">
      <header class="topbar">
        <div class="brand"><div class="brand-mark"></div><div><h1>KinderGuard</h1><p></p></div></div>
        <div id="update-slot"></div>
        <div id="header-actions"></div>
      </header>
      <main id="app" class="content"></main>
      <footer class="footer"></footer>
    </div>`;
  Element.prototype.scrollIntoView = () => {};
  window.scrollTo = vi.fn();
  const stub = makeApiStub(notifications);
  global.fetch = vi.fn(async (url) => ({
    ok: true,
    status: 200,
    json: async () => stub(String(url)),
    text: async () => JSON.stringify(stub(String(url))),
  }));
  window.electronAPI = {
    getUpdateState: async () => ({ status: 'idle' }),
    onUpdateStatus: () => {},
    reportUpdateGuard: () => {},
    onNotificationRefresh: () => {},
    onLog: () => {},
    notify: vi.fn(async () => true),
    onOpenAlert: () => {},
  };
  localStorage.clear();
  sessionStorage.clear();
  await import('../frontend/main.js');
  await flush();
};

const drawer = () => document.getElementById('nav-drawer');
const backdrop = () => document.getElementById('nav-drawer-backdrop');
const drawerBtn = () => document.getElementById('drawerBtn');
const isOpen = () => drawer()?.classList.contains('open') === true && backdrop()?.classList.contains('open') === true;

describe('side drawer navigation', () => {
  beforeEach(async () => { await boot([alertItem]); });

  it('renders the drawer button with a red dot when alerts are open, drawer closed by default', () => {
    expect(drawerBtn()).not.toBeNull();
    expect(drawerBtn().querySelector('.drawer-dot')).not.toBeNull();
    expect(drawer()).not.toBeNull();
    expect(isOpen()).toBe(false);
    expect(drawerBtn().getAttribute('aria-expanded')).toBe('false');
  });

  it('opens with the button and closes with the X', async () => {
    drawerBtn().click();
    expect(isOpen()).toBe(true);
    expect(drawerBtn().getAttribute('aria-expanded')).toBe('true');
    document.getElementById('drawerClose').click();
    expect(isOpen()).toBe(false);
  });

  it('closes on a click outside (backdrop)', () => {
    drawerBtn().click();
    expect(isOpen()).toBe(true);
    backdrop().click();
    expect(isOpen()).toBe(false);
  });

  it('navigates from a drawer item and closes the drawer', async () => {
    drawerBtn().click();
    drawer().querySelector('[data-page="alerts"]').click();
    await flush();
    expect(isOpen()).toBe(false);
    expect(document.querySelector('.welcome-row h2')?.textContent).toContain('התראות');
  });

  it('shows no red dot when there are no open alerts', async () => {
    await boot([]);
    expect(drawerBtn().querySelector('.drawer-dot')).toBeNull();
  });
});
