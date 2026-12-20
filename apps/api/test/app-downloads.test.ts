import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Client, ctx } from './helpers.js';

/*
 * The Android app as a download on the website: the newest published APK, with its size and SHA-256 in the public
 * information, served whole or in parts, and nothing else from the folder.
 */

const OLDER = '20261220T100000Z';
const NEWER = '20261220T120000Z';

/** What the publish step leaves on the server: one folder per APK. The bytes stand in for an APK. */
function publish(folder: string, bytes: Buffer, version?: string): string {
  const dir = join(ctx().downloadsDir, 'android', folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'app.apk'), bytes);
  if (version) writeFileSync(join(dir, 'release.json'), JSON.stringify({ version }));
  return createHash('sha256').update(bytes).digest('hex');
}

const fromSite = (path: string, init?: RequestInit) => fetch(new URL(path, ctx().api), init);

describe('Android app download', () => {
  const older = randomBytes(150_000);
  const newer = randomBytes(210_000);

  it('offers nothing while no APK is published', async () => {
    expect((await new Client().get('/app-downloads/android')).status).toBe(404);
    expect((await new Client().get('/public/info')).body.androidApp).toBeNull();
    expect((await fetch(`${ctx().api}/app-downloads/android/latest`, { redirect: 'manual' })).status).toBe(404);
  });

  it('offers the newest published APK, with its size and SHA-256', async () => {
    publish(OLDER, older, '1.0.0');
    const sha256 = publish(NEWER, newer);
    // Still being copied, and a folder with no APK in it: neither is offered.
    mkdirSync(join(ctx().downloadsDir, 'android', `.incoming-20261220T130000Z`), { recursive: true });
    writeFileSync(join(ctx().downloadsDir, 'android', `.incoming-20261220T130000Z`, 'app.apk'), randomBytes(10));
    mkdirSync(join(ctx().downloadsDir, 'android', '20261220T140000Z'), { recursive: true });

    const offered = await new Client().get('/app-downloads/android');
    expect(offered.status).toBe(200);
    expect(offered.body).toEqual({
      version: null,
      sizeBytes: newer.length,
      sha256,
      publishedAt: '2026-12-20T12:00:00.000Z',
      url: `/api/v1/app-downloads/android/${NEWER}/app.apk`,
    });
    expect((await new Client().get('/public/info')).body.androidApp).toEqual(offered.body);
  });

  it('serves the file as an APK to download, whole or in parts', async () => {
    const whole = await fromSite(`/api/v1/app-downloads/android/${NEWER}/app.apk`);
    expect(whole.status).toBe(200);
    expect(whole.headers.get('content-type')).toBe('application/vnd.android.package-archive');
    expect(whole.headers.get('content-disposition')).toMatch(/^attachment; filename="[A-Za-z0-9-]+\.apk"$/);
    expect(whole.headers.get('cache-control')).toContain('immutable');
    expect(Buffer.from(await whole.arrayBuffer()).equals(newer)).toBe(true);

    // A phone on a weak connection picks up where it stopped.
    const part = await fromSite(`/api/v1/app-downloads/android/${NEWER}/app.apk`, {
      headers: { range: 'bytes=1000-1999' },
    });
    expect(part.status).toBe(206);
    expect(Buffer.from(await part.arrayBuffer()).equals(newer.subarray(1000, 2000))).toBe(true);

    // An older APK keeps its address, and its file name carries the version it was published with.
    const earlier = await fromSite(`/api/v1/app-downloads/android/${OLDER}/app.apk`);
    expect(earlier.status).toBe(200);
    expect(earlier.headers.get('content-disposition')).toMatch(/-1\.0\.0\.apk"$/);
    expect(Buffer.from(await earlier.arrayBuffer()).equals(older)).toBe(true);
  });

  it('sends the browser to the newest APK from one short address', async () => {
    const res = await fetch(`${ctx().api}/app-downloads/android/latest`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`/api/v1/app-downloads/android/${NEWER}/app.apk`);
  });

  it('serves nothing else from the folder', async () => {
    for (const path of [
      `/api/v1/app-downloads/android/${OLDER}/release.json`,
      `/api/v1/app-downloads/android/${NEWER}/APP.apk`,
      '/api/v1/app-downloads/android/.incoming-20261220T130000Z/app.apk',
      '/api/v1/app-downloads/android/20261220T140000Z/app.apk',
      '/api/v1/app-downloads/android/..%2F..%2F..%2Fetc/app.apk',
      '/api/v1/app-downloads/android/2026/app.apk',
      '/api/v1/app-downloads/ios/latest',
    ]) {
      expect((await fromSite(path)).status, path).toBe(404);
    }
  });

  it('describes a replaced file by its new content', async () => {
    const replacement = randomBytes(90_000);
    const sha256 = publish(NEWER, replacement);
    const offered = await new Client().get('/app-downloads/android');
    expect(offered.body).toMatchObject({ sizeBytes: replacement.length, sha256 });
  });
});
