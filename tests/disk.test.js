import { test, expect, describe, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DiskStorage } from '../src/storage/disk.js';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
let dir, storage;

beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'psw-')); storage = new DiskStorage(dir); await storage.init(); });
afterEach(async () => rm(dir, { recursive: true, force: true }));

describe('DiskStorage slideshow settings', () => {
  test('defaults, partial update persists, invalid patch rejected', async () => {
    expect(await storage.getSettings()).toEqual({ intervalSeconds: 6, perPage: 1, showQr: false, autoApprove: false });
    expect(await storage.setSettings({ perPage: 9 })).toEqual({ intervalSeconds: 6, perPage: 9, showQr: false, autoApprove: false });
    expect(await storage.getSettings()).toEqual({ intervalSeconds: 6, perPage: 9, showQr: false, autoApprove: false });
    expect(await storage.setSettings({ intervalSeconds: 99 })).toBeNull();
    expect((await storage.getSettings()).intervalSeconds).toBe(6);
  });
});

describe('DiskStorage.replace (rotate)', () => {
  test('replaces bytes in place, keeps id and status', async () => {
    const rec = await storage.put({ bytes: JPEG, mime: 'image/jpeg' });
    const rotated = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 42, 42]);
    expect((await storage.replace(rec.id, { bytes: rotated, mime: 'image/jpeg' })).status).toBe('pending');
    expect(typeof (await storage.get(rec.id)).record.decidedAt).toBe('string'); // cache-bust stamp
    expect([...(await storage.get(rec.id)).bytes]).toEqual([...rotated]);
    expect(await storage.replace('nope-nope', { bytes: rotated, mime: 'image/jpeg' })).toBeNull();
  });
});

describe('DiskStorage', () => {
  test('put lands in pending, list is newest-first', async () => {
    const a = await storage.put({ bytes: JPEG, mime: 'image/jpeg' });
    const b = await storage.put({ bytes: JPEG, mime: 'image/jpeg' });
    expect(a.status).toBe('pending');
    const pending = await storage.list({ status: 'pending' });
    expect(pending.map((r) => r.id)).toContain(b.id);
    expect(pending[0].id).toBe(b.id);
  });

  test('approve moves file and get returns bytes; hide then rejected flow', async () => {
    const rec = await storage.put({ bytes: JPEG, mime: 'image/jpeg' });
    expect((await storage.approve(rec.id)).status).toBe('approved');
    const found = await storage.get(rec.id);
    expect(found.record.status).toBe('approved');
    expect([...found.bytes]).toEqual([...JPEG]);
    expect((await storage.hide(rec.id)).status).toBe('hidden');
    expect((await storage.reject(rec.id)).status).toBe('rejected');
  });

  test('unknown / path-like ids are null, not crashes', async () => {
    expect(await storage.approve('../secret')).toBeNull();
    expect(await storage.get('nope-nope')).toBeNull();
  });

  test('syncApproved + deleteApproved mirror cloud state', async () => {
    await storage.syncApproved({ id: 'abc123-0123456789abcdef', bytes: JPEG, mime: 'image/jpeg', uploadedAt: '2026-01-01T00:00:00.000Z' });
    expect((await storage.list({ status: 'approved' })).length).toBe(1);
    expect(await storage.deleteApproved('abc123-0123456789abcdef')).toBe(true);
    expect((await storage.list({ status: 'approved' })).length).toBe(0);
  });
});
