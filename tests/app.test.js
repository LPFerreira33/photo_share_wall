import { test, expect, describe, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { DiskStorage } from '../src/storage/disk.js';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(32).fill(7)]);
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
let dir, app;

const upload = (bytes, { token = 'test-token', name = 'photo.jpg', type = 'image/jpeg' } = {}) => {
  const fd = new FormData();
  fd.append('photo', new File([bytes], name, { type }));
  return app.request(`/upload?token=${token}`, { method: 'POST', body: fd });
};

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'psw-app-'));
  const storage = new DiskStorage(dir);
  await storage.init();
  app = createApp({
    getConfig: () => ({ mode: 'local', eventName: 'Test Wedding', adminPassword: 'pw123', eventToken: 'test-token', uploadUrl: 'http://192.168.1.227:3000/?token=test-token' }),
    getStorage: () => storage,
  });
});
afterEach(async () => rm(dir, { recursive: true, force: true }));

describe('health & guest pages', () => {
  test('GET /health is open', async () => {
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    expect((await res.json()).mode).toBe('local');
  });
  test('GET / needs event token, serves event name with it', async () => {
    expect((await app.request('/')).status).toBe(403);
    const res = await app.request('/?token=test-token');
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Test Wedding');
  });
});

describe('POST /upload safeguards', () => {
  test('wrong token -> 403, no token -> 403', async () => {
    expect((await upload(JPEG, { token: 'wrong' })).status).toBe(403);
    expect((await upload(JPEG, { token: '' })).status).toBe(403);
  });
  test('GIF content rejected even when named .jpg', async () => {
    const res = await upload(GIF, { name: 'photo.jpg', type: 'image/jpeg' });
    expect(res.status).toBe(415);
  });
  test('over 8 MB -> 413', async () => {
    const big = new Uint8Array(8 * 1024 * 1024 + 1);
    big.set(JPEG);
    expect((await upload(big)).status).toBe(413);
  });
  test('valid JPEG lands in pending with server-generated id', async () => {
    const res = await upload(JPEG);
    expect(res.status).toBe(201);
    const { id } = await res.json();
    expect(id).not.toBe('photo.jpg');
    const admin = { headers: { 'X-Admin-Password': 'pw123' } };
    const pending = await (await app.request('/admin/list?status=pending', admin)).json();
    expect(pending.map((r) => r.id)).toContain(id);
  });
});

describe('slideshow settings', () => {
  const admin = { headers: { 'X-Admin-Password': 'pw123' } };
  test('defaults, admin save, slideshow reads back the same values', async () => {
    expect(await (await app.request('/admin/settings', admin)).json()).toEqual({ intervalSeconds: 6, perPage: 1, showQr: false, autoApprove: false });
    const saved = await app.request('/admin/settings', {
      method: 'POST', headers: { ...admin.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ intervalSeconds: 3, perPage: 4 }),
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ intervalSeconds: 3, perPage: 4, showQr: false, autoApprove: false });
    expect(await (await app.request('/slideshow/settings?token=test-token')).json()).toEqual({ intervalSeconds: 3, perPage: 4, showQr: false, autoApprove: false });
    const qrOff = await app.request('/admin/settings', {
      method: 'POST', headers: { ...admin.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ showQr: false }),
    });
    expect(await qrOff.json()).toEqual({ intervalSeconds: 3, perPage: 4, showQr: false, autoApprove: false });
  });
  test('out-of-range / wrong types -> 400; unauthenticated -> 401/403', async () => {
    for (const body of [{ intervalSeconds: 1 }, { intervalSeconds: 31 }, { perPage: 0 }, { perPage: 13 }, { perPage: 'many' }, { showQr: 'yes' }, {}]) {
      const res = await app.request('/admin/settings', {
        method: 'POST', headers: { ...admin.headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      expect(res.status).toBe(400);
    }
    expect((await app.request('/admin/settings')).status).toBe(401);
    expect((await app.request('/slideshow/settings')).status).toBe(403);
  });
});

describe('bulk approve + auto-approve', () => {
  const admin = { headers: { 'X-Admin-Password': 'pw123' } };
  const postJson = (url, body, headers = {}) =>
    app.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

  test('bulk approves several photos at once, dedupes, reports unknown ids', async () => {
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push((await (await upload(JPEG)).json()).id);
    const res = await postJson('/admin/bulk', { ids: [...ids, ids[0], 'nope-nope'] }, admin.headers);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.approved.sort()).toEqual([...ids].sort());
    expect(body.failed).toEqual(['nope-nope']);
    expect((await (await app.request('/feed', admin)).json()).length).toBe(3);
  });

  test('bulk validates input and requires admin', async () => {
    expect((await postJson('/admin/bulk', { ids: [] }, admin.headers)).status).toBe(400);
    expect((await postJson('/admin/bulk', { ids: 'x' }, admin.headers)).status).toBe(400);
    expect((await postJson('/admin/bulk', { ids: ['a'] })).status).toBe(401);
  });

  test('auto-approve lands uploads straight in approved', async () => {
    await postJson('/admin/settings', { autoApprove: true }, admin.headers);
    const up = await upload(JPEG);
    expect((await up.json()).status).toBe('approved');
    expect((await (await app.request('/admin/list?status=pending', admin)).json()).length).toBe(0);
    await postJson('/admin/settings', { autoApprove: false }, admin.headers);
    expect((await (await upload(JPEG)).json()).status).toBe('pending');
  });
});

describe('admin flow', () => {
  const admin = { headers: { 'X-Admin-Password': 'pw123' } };
  test('approve via header, then /feed and /photo with event token', async () => {
    const { id } = await (await upload(JPEG)).json();
    expect((await app.request(`/admin/${id}/approve`, { method: 'POST', ...admin })).status).toBe(200);
    expect((await (await app.request('/feed', admin)).json()).map((r) => r.id)).toContain(id);
    const photo = await app.request(`/photo/${id}?token=test-token`);
    expect(photo.status).toBe(200);
    expect(photo.headers.get('content-type')).toBe('image/jpeg');
  });
  test('pending photo is not visible with event token, only admin', async () => {
    const { id } = await (await upload(JPEG)).json();
    expect((await app.request(`/photo/${id}?token=test-token`)).status).toBe(404);
    expect((await app.request(`/photo/${id}`, admin)).status).toBe(200);
  });
  test('rotate replaces the stored bytes but keeps the photo pending', async () => {
    const { id } = await (await upload(JPEG)).json();
    const rotated = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 11, 22, 33]);
    const fd = new FormData(); fd.append('photo', new File([rotated], 'rot.jpg', { type: 'image/jpeg' }));
    const res = await app.request(`/admin/${id}/rotate`, { method: 'POST', body: fd, ...admin });
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe('pending');
    const photo = await app.request(`/photo/${id}`, admin);
    expect([...new Uint8Array(await photo.arrayBuffer())]).toEqual([...rotated]);
    expect((await app.request(`/admin/${id}/rotate`, { method: 'POST', body: fd })).status).toBe(401);
  });

  test('rotate after approval keeps the photo approved with new bytes', async () => {
    const { id } = await (await upload(JPEG)).json();
    await app.request(`/admin/${id}/approve`, { method: 'POST', ...admin });
    const rotated = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 77, 88]);
    const fd = new FormData(); fd.append('photo', new File([rotated], 'rot.jpg', { type: 'image/jpeg' }));
    const res = await app.request(`/admin/${id}/rotate`, { method: 'POST', body: fd, ...admin });
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe('approved');
    expect((await (await app.request('/feed', admin)).json()).map((r) => r.id)).toContain(id);
    const photo = await app.request(`/photo/${id}`, admin);
    expect([...new Uint8Array(await photo.arrayBuffer())]).toEqual([...rotated]);
  });

  test('bad action / unknown id -> 400 / 404; unauthenticated -> 401', async () => {
    const { id } = await (await upload(JPEG)).json();
    expect((await app.request(`/admin/${id}/bogus`, { method: 'POST', ...admin })).status).toBe(400);
    expect((await app.request(`/admin/${id}/approve`, { method: 'POST' })).status).toBe(401);
  });
  test('login sets cookie that authorises /admin', async () => {
    const fd = new FormData(); fd.append('password', 'pw123');
    const res = await app.request('/admin/login', { method: 'POST', body: fd });
    expect(res.status).toBe(303);
    const cookie = res.headers.get('set-cookie').split(';')[0];
    const page = await app.request('/admin', { headers: { Cookie: cookie } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('Approval');
  });
  test('slideshow QR uses the guest (LAN) upload URL, not localhost', async () => {
    const res = await app.request('/slideshow?token=test-token');
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('http://192.168.1.227:3000/?token=test-token');
    expect(body).not.toContain('location.origin');
  });

  test('slideshow feed + QR need event token; QR is SVG', async () => {
    expect((await app.request('/slideshow/feed')).status).toBe(403);
    expect((await app.request('/slideshow/feed?token=test-token')).status).toBe(200);
    const qr = await app.request('/qr?target=' + encodeURIComponent('http://192.168.1.5:3000/?token=test-token') + '&token=test-token');
    expect(qr.status).toBe(200);
    expect(qr.headers.get('content-type')).toContain('image/svg+xml');
  });
});
