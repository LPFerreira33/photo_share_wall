import { test, expect, describe } from 'bun:test';
import { R2Storage } from '../src/storage/r2.js';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9]);

/** Minimal in-memory R2 bucket: get/put/delete/list only (as in Workers). */
class FakeBucket {
  constructor() { this.objects = new Map(); }
  async get(key) {
    const value = this.objects.get(key);
    if (!value) return null;
    return { text: async () => new TextDecoder().decode(value.bytes), arrayBuffer: async () => value.bytes.buffer.slice(value.bytes.byteOffset, value.bytes.byteOffset + value.bytes.byteLength) };
  }
  async put(key, value) {
    const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value);
    this.objects.set(key, { bytes });
  }
  async delete(key) { this.objects.delete(key); }
  async list({ prefix = '' } = {}) {
    const keys = [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
    return { objects: keys.map((key) => ({ key })), truncated: false };
  }
}

test('R2Storage slideshow settings round-trip in the bucket', async () => {
  const storage = new R2Storage(new FakeBucket());
  expect(await storage.getSettings()).toEqual({ intervalSeconds: 6, perPage: 1, showQr: false, autoApprove: false });
  expect(await storage.setSettings({ intervalSeconds: 12 })).toEqual({ intervalSeconds: 12, perPage: 1, showQr: false, autoApprove: false });
  expect(await storage.getSettings()).toEqual({ intervalSeconds: 12, perPage: 1, showQr: false, autoApprove: false });
  expect(await storage.setSettings({ perPage: 99 })).toBeNull();
});

describe('R2Storage concurrency (the one-image bug)', () => {
  test('concurrent uploads all survive in the list', async () => {
    const storage = new R2Storage(new FakeBucket());
    const records = await Promise.all(Array.from({ length: 6 }, () => storage.put({ bytes: JPEG, mime: 'image/jpeg' })));
    expect(new Set(records.map((r) => r.id)).size).toBe(6);
    expect((await storage.list({ status: 'pending' })).length).toBe(6);
  });
  test('concurrent approvals all survive', async () => {
    const storage = new R2Storage(new FakeBucket());
    const records = await Promise.all(Array.from({ length: 4 }, () => storage.put({ bytes: JPEG, mime: 'image/jpeg' })));
    await Promise.all(records.map((r) => storage.approve(r.id)));
    expect((await storage.list({ status: 'approved' })).length).toBe(4);
  });
  test('legacy index.json photos still list and migrate on approve', async () => {
    const bucket = new FakeBucket();
    await bucket.put('pending/abc123-0123456789abcdef.jpg', JPEG);
    await bucket.put('index.json', JSON.stringify({
      'abc123-0123456789abcdef': { id: 'abc123-0123456789abcdef', status: 'pending', filename: 'abc123-0123456789abcdef.jpg', mime: 'image/jpeg', size: JPEG.length, uploadedAt: '2026-01-01T00:00:00.000Z', decidedAt: null },
    }));
    const storage = new R2Storage(bucket);
    expect((await storage.list({ status: 'pending' })).length).toBe(1);
    expect((await storage.approve('abc123-0123456789abcdef')).status).toBe('approved');
    expect((await storage.list({ status: 'approved' })).length).toBe(1);
  });
});

test('R2Storage.replace stores new bytes under the same id/status', async () => {
  const storage = new R2Storage(new FakeBucket());
  const rec = await storage.put({ bytes: JPEG, mime: 'image/jpeg' });
  const rotated = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 99]);
  expect((await storage.replace(rec.id, { bytes: rotated, mime: 'image/jpeg' })).status).toBe('pending');
  expect(typeof (await storage.get(rec.id)).record.decidedAt).toBe('string'); // cache-bust stamp
  expect([...(await storage.get(rec.id)).bytes]).toEqual([...rotated]);
});

describe('R2Storage (fake bucket)', () => {
  test('put -> pending, approve moves object, hide, get returns bytes', async () => {
    const storage = new R2Storage(new FakeBucket());
    const rec = await storage.put({ bytes: JPEG, mime: 'image/jpeg' });
    expect(rec.status).toBe('pending');
    expect((await storage.approve(rec.id)).status).toBe('approved');
    const found = await storage.get(rec.id);
    expect([...found.bytes]).toEqual([...JPEG]);
    expect((await storage.list({ status: 'approved' })).length).toBe(1);
    expect((await storage.hide(rec.id)).status).toBe('hidden');
    expect(await storage.get('../evil')).toBeNull();
  });
  test('reject moves and remove deletes', async () => {
    const storage = new R2Storage(new FakeBucket());
    const rec = await storage.put({ bytes: JPEG, mime: 'image/jpeg' });
    expect((await storage.reject(rec.id)).status).toBe('rejected');
    expect(await storage.remove(rec.id)).toBe(true);
    expect(await storage.get(rec.id)).toBeNull();
  });
});
