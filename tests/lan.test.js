import { test, expect, describe } from 'bun:test';
import { isGuestReachable, sortGuestAddresses } from '../src/lan.js';

describe('isGuestReachable', () => {
  test('home LAN addresses pass', () => {
    expect(isGuestReachable('192.168.1.227')).toBe(true);
    expect(isGuestReachable('10.0.0.5')).toBe(true);
  });
  test('Docker/WSL 172.16/12 bridges are filtered out', () => {
    expect(isGuestReachable('172.17.224.1')).toBe(false);
    expect(isGuestReachable('172.22.112.1')).toBe(false);
    expect(isGuestReachable('172.16.0.1')).toBe(false);
    expect(isGuestReachable('172.31.255.254')).toBe(false);
    expect(isGuestReachable('172.32.0.1')).toBe(true); // just outside /12
  });
  test('link-local and CGNAT are filtered out; junk is rejected', () => {
    expect(isGuestReachable('169.254.1.2')).toBe(false);
    expect(isGuestReachable('100.64.0.1')).toBe(false);
    expect(isGuestReachable('999.1.1.1')).toBe(false);
    expect(isGuestReachable('not-an-ip')).toBe(false);
  });
});

test('sortGuestAddresses prefers 192.168, then 10.x, drops the rest', () => {
  expect(sortGuestAddresses(['172.17.224.1', '10.0.0.5', '192.168.1.227', '172.22.112.1']))
    .toEqual(['192.168.1.227', '10.0.0.5']);
});
