// Shared helpers: image sniffing, ids, hashing, cookies. No Node-only imports,
// so this runs in Bun, Node and Cloudflare Workers alike.

export const MAX_FILE_BYTES = 8 * 1024 * 1024; // 8 MB per plan

// Slideshow settings shared by the admin page and the slideshow (stored in
// the storage backend so cloud-admin changes can sync to the laptop).
export const DEFAULT_SLIDESHOW_SETTINGS = { intervalSeconds: 6, perPage: 1, showQr: false, autoApprove: false };
export const SLIDESHOW_INTERVAL_RANGE = { min: 2, max: 30 };
export const SLIDESHOW_PER_PAGE_RANGE = { min: 1, max: 12 };

/** Validate a partial settings patch; returns a sanitized patch or null. */
export function sanitizeSlideshowSettings(patch) {
  if (!patch || typeof patch !== 'object') return null;
  const out = {};
  if ('intervalSeconds' in patch) {
    const v = Number(patch.intervalSeconds);
    if (!Number.isInteger(v) || v < SLIDESHOW_INTERVAL_RANGE.min || v > SLIDESHOW_INTERVAL_RANGE.max) return null;
    out.intervalSeconds = v;
  }
  if ('perPage' in patch) {
    const v = Number(patch.perPage);
    if (!Number.isInteger(v) || v < SLIDESHOW_PER_PAGE_RANGE.min || v > SLIDESHOW_PER_PAGE_RANGE.max) return null;
    out.perPage = v;
  }
  if ('showQr' in patch) {
    if (typeof patch.showQr !== 'boolean') return null;
    out.showQr = patch.showQr;
  }
  if ('autoApprove' in patch) {
    if (typeof patch.autoApprove !== 'boolean') return null;
    out.autoApprove = patch.autoApprove;
  }
  return out;
}

const JPEG_MAGIC = [0xff, 0xd8, 0xff];
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Detect JPEG/PNG by file content (magic bytes), never by extension or MIME claim. */
export function detectImageType(bytes) {
  if (!bytes || bytes.length < 4) return null;
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const startsWith = (magic) => magic.every((b, i) => view[i] === b);
  if (startsWith(JPEG_MAGIC)) return { mime: 'image/jpeg', ext: 'jpg' };
  if (startsWith(PNG_MAGIC)) return { mime: 'image/png', ext: 'png' };
  return null;
}

export function extForMime(mime) {
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/png') return 'png';
  return null;
}

/** Server-generated id: never taken from the guest. */
export function generateId() {
  const rand = Array.from(crypto.getRandomValues(new Uint8Array(8)))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${Date.now().toString(36)}-${rand}`;
}

/** Ids we generated ourselves. Reject anything else before touching the filesystem. */
export function isValidId(id) {
  return typeof id === 'string' && /^[a-z0-9]+-[0-9a-f]{16}$/.test(id);
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Stateless admin session: recomputed from the password, so no session store is needed in Workers. */
export async function adminSessionToken(adminPassword) {
  return sha256Hex(`photo-share-wall:admin:${adminPassword}`);
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

export function adminCookie(token, maxAgeSeconds = 12 * 60 * 60) {
  return `psw_admin=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`;
}

export function clearedAdminCookie() {
  return 'psw_admin=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0';
}
