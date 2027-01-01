import { test, expect, describe, beforeAll, afterAll } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { DiskStorage } from '../src/storage/disk.js';
import { syncOnce } from '../src/sync.js';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 5, 4, 3]);
let remoteDir, localDir, server;

beforeAll(async () => {
  remoteDir = await mkdtemp(path.join(tmpdir(), 'psw-remote-'));
  localDir = await mkdtemp(path.join(tmpdir(), 'psw-local-'));
  const remote = new DiskStorage(remoteDir); await remote.init();
  const app = createApp({
    getConfig: () => ({ mode: 'cloud', eventName: 'Sync Test', adminPassword: 'syncpw', eventToken: 'tok' }),
    getStorage: () => remote,
  });
  server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: app.fetch });
  // Seed one approved and one pending photo on the "cloud".
  const approved = await remote.put({ bytes: JPEG, mime: 'image/jpeg' });
  await remote.approve(approved.id);
  await remote.put({ bytes: JPEG, mime: 'image/jpeg' });
  globalThis.__remoteId = approved.id;
});
afterAll(async () => { server.stop(); await rm(remoteDir, { recursive: true, force: true }); await rm(localDir, { recursive: true, force: true }); });

test('sync downloads approved only; second sync removes hidden ones', async () => {
  const local = new DiskStorage(localDir); await local.init();
  const base = `http://127.0.0.1:${server.port}`;
  const first = await syncOnce({ workerUrl: base, adminPassword: 'syncpw', storage: local, log: () => {} });
  expect(first).toEqual({ approvedUpstream: 1, downloaded: 1, removed: 0 });
  expect((await local.list({ status: 'approved' })).map((r) => r.id)).toEqual([globalThis.__remoteId]);

  // Hide it upstream, sync again: the local copy must disappear.
  const remote = new DiskStorage(remoteDir);
  await remote.hide(globalThis.__remoteId);
  const second = await syncOnce({ workerUrl: base, adminPassword: 'syncpw', storage: local, log: () => {} });
  expect(second.removed).toBe(1);
  expect(await local.list({ status: 'approved' })).toEqual([]);

  // Wrong password is an error, not silent success.
  await expect(syncOnce({ workerUrl: base, adminPassword: 'wrong', storage: local, log: () => {} })).rejects.toThrow('HTTP 401');

  // Slideshow settings edited upstream sync down to the laptop.
  await remote.setSettings({ intervalSeconds: 3, perPage: 4 });
  await syncOnce({ workerUrl: base, adminPassword: 'syncpw', storage: local, log: () => {} });
  expect(await local.getSettings()).toEqual({ intervalSeconds: 3, perPage: 4, showQr: false, autoApprove: false });
});
