// Find the laptop's LAN addresses so guests on the same router can reach it.
// Only addresses a phone on the event Wi-Fi could actually use are kept:
// Docker/WSL bridges live in 172.16.0.0/12 and link-local 169.254.0.0/16
// are not routable from guest devices, so they are filtered out.
import { networkInterfaces } from 'node:os';

export function lanAddresses() {
  const addresses = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) addresses.push(entry.address);
    }
  }
  return sortGuestAddresses(addresses);
}

export function isGuestReachable(ip) {
  if (typeof ip !== 'string') return false;
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 169 && b === 254) return false; // link-local, never routable
  if (a === 172 && b >= 16 && b <= 31) return false; // 172.16/12: Docker/WSL bridges
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT, not a home LAN
  return true;
}

/** Guest-reachable addresses, best first: 192.168.x, then 10.x, then the rest. */
export function sortGuestAddresses(addresses) {
  const rank = (ip) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : 2);
  return addresses.filter(isGuestReachable).sort((x, y) => rank(x) - rank(y));
}
