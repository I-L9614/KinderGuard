import { describe, it, expect } from 'vitest';
import { urlBase64ToUint8Array, androidShellInfo, shellUpdateAvailable, pushSyncPlan, clearTopicsForPage } from '../frontend/pushClient.js';

describe('urlBase64ToUint8Array', () => {
  it('decodes a base64url VAPID key into bytes', () => {
    const bytes = urlBase64ToUint8Array('AQIDBAU');
    expect(Array.from(bytes)).toEqual([1, 2, 3, 4, 5]);
  });
  it('handles url-safe characters and missing padding', () => {
    const bytes = urlBase64ToUint8Array('-_-_');
    expect(Array.from(bytes)).toEqual([251, 255, 191]);
  });
});

describe('androidShellInfo', () => {
  it('reads the shell version from the TWA start URL', () => {
    expect(androidShellInfo('?shell=android&shellv=3')).toEqual({ shell: 'android', version: 3 });
    expect(androidShellInfo('?shell=android')).toEqual({ shell: 'android', version: 0 });
  });
  it('returns null outside the Android shell', () => {
    expect(androidShellInfo('?page=alerts')).toBeNull();
    expect(androidShellInfo('')).toBeNull();
  });
});

describe('shellUpdateAvailable', () => {
  it('flags only a strictly newer shell', () => {
    expect(shellUpdateAvailable(1, 2)).toBe(true);
    expect(shellUpdateAvailable(2, 2)).toBe(false);
    expect(shellUpdateAvailable(3, 2)).toBe(false);
    expect(shellUpdateAvailable(0, Number('x'))).toBe(false);
  });
});

describe('clearTopicsForPage', () => {
  it('clears the alert topics when the alerts screen opens', () => {
    expect(clearTopicsForPage('alerts')).toEqual(['licenses', 'rent', 'alerts']);
  });
  it('clears task notifications when the tasks screen opens', () => {
    expect(clearTopicsForPage('tasks')).toEqual(['tasks']);
  });
  it('clears nothing on unrelated screens', () => {
    expect(clearTopicsForPage('branches')).toEqual([]);
    expect(clearTopicsForPage('settings')).toEqual([]);
  });
});

describe('pushSyncPlan', () => {
  const base = { supported: true, permission: 'granted', serverEnabled: true, hasExisting: false };
  it('syncs when permission is granted', () => {
    expect(pushSyncPlan(base)).toBe('sync');
  });
  it('prompts when the user was never asked and no subscription exists', () => {
    expect(pushSyncPlan({ ...base, permission: 'default' })).toBe('prompt');
  });
  it('syncs an existing subscription even when the shell reads permission as default (TWA)', () => {
    expect(pushSyncPlan({ ...base, permission: 'default', hasExisting: true })).toBe('sync');
  });
  it('respects a real denial even with a leftover subscription', () => {
    expect(pushSyncPlan({ ...base, permission: 'denied', hasExisting: true })).toBe('denied');
  });
  it('reports unsupported and disabled states', () => {
    expect(pushSyncPlan({ ...base, supported: false })).toBe('unsupported');
    expect(pushSyncPlan({ ...base, serverEnabled: false })).toBe('disabled');
  });
});
