import { describe, it, expect } from 'vitest';
import { urlBase64ToUint8Array, androidShellInfo, shellUpdateAvailable } from '../frontend/pushClient.js';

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
