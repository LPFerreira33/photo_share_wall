import { test, expect, describe } from 'bun:test';
import { detectImageType, generateId, isValidId, constantTimeEqual, sanitizeSlideshowSettings } from '../src/util.js';

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38]);

describe('detectImageType (content, not extension)', () => {
  test('JPEG magic', () => expect(detectImageType(jpeg)).toEqual({ mime: 'image/jpeg', ext: 'jpg' }));
  test('PNG magic', () => expect(detectImageType(png)).toEqual({ mime: 'image/png', ext: 'png' }));
  test('GIF rejected', () => expect(detectImageType(gif)).toBeNull());
  test('short/empty rejected', () => { expect(detectImageType(new Uint8Array([]))).toBeNull(); expect(detectImageType(null)).toBeNull(); });
});

describe('ids', () => {
  test('generated ids validate; guest-supplied paths do not', () => {
    expect(isValidId(generateId())).toBe(true);
    expect(isValidId('../../etc/passwd')).toBe(false);
    expect(isValidId('abc')).toBe(false);
  });
});

describe('sanitizeSlideshowSettings', () => {
  test('autoApprove must be a real boolean', () => {
    expect(sanitizeSlideshowSettings({ autoApprove: true })).toEqual({ autoApprove: true });
    expect(sanitizeSlideshowSettings({ autoApprove: 'true' })).toBeNull();
  });
  test('showQr must be a real boolean', () => {
    expect(sanitizeSlideshowSettings({ showQr: false })).toEqual({ showQr: false });
    expect(sanitizeSlideshowSettings({ showQr: 'false' })).toBeNull();
    expect(sanitizeSlideshowSettings({ showQr: 0 })).toBeNull();
  });
});

test('constantTimeEqual', () => {
  expect(constantTimeEqual('secret', 'secret')).toBe(true);
  expect(constantTimeEqual('secret', 'secreX')).toBe(false);
  expect(constantTimeEqual('secret', 'secr')).toBe(false);
});
