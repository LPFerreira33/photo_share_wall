import { test, expect, describe } from 'bun:test';
import { normalizeWorkerUrl } from '../src/cloud.js';

describe('normalizeWorkerUrl', () => {
  test('bare subdomain expands to the Worker URL (the reported failure)', () => {
    expect(normalizeWorkerUrl('lpferreira33')).toBe('https://photo-share-wall.lpferreira33.workers.dev');
    expect(normalizeWorkerUrl('  lpferreira33  ')).toBe('https://photo-share-wall.lpferreira33.workers.dev');
  });
  test('account subdomain without worker name expands', () => {
    expect(normalizeWorkerUrl('lpferreira33.workers.dev')).toBe('https://photo-share-wall.lpferreira33.workers.dev');
  });
  test('full URL passes through, scheme added when missing, trailing slash dropped', () => {
    expect(normalizeWorkerUrl('https://photo-share-wall.lpferreira33.workers.dev/'))
      .toBe('https://photo-share-wall.lpferreira33.workers.dev');
    expect(normalizeWorkerUrl('photo-share-wall.lpferreira33.workers.dev'))
      .toBe('https://photo-share-wall.lpferreira33.workers.dev');
  });
  test('local dev URLs are left alone', () => {
    expect(normalizeWorkerUrl('http://127.0.0.1:8788')).toBe('http://127.0.0.1:8788');
    expect(normalizeWorkerUrl('localhost:3000')).toBe('https://localhost:3000');
  });
  test('empty / garbage is null', () => {
    expect(normalizeWorkerUrl('')).toBeNull();
    expect(normalizeWorkerUrl('   ')).toBeNull();
    expect(normalizeWorkerUrl(null)).toBeNull();
    expect(normalizeWorkerUrl('ftp://example.com')).toBeNull();
  });
});
