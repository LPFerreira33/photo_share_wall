// R2 storage for the Cloudflare Worker. Same interface as DiskStorage.
// Layout: <status>/<id>.<ext> for the image, plus one independent
// meta/<id>.json object per photo. There is deliberately NO shared manifest:
// put/approve/reject/hide only write that photo's own meta object, so
// concurrent uploads (the upload page sends 3 at a time) and approvals can
// never overwrite each other's index entry. The old shared index.json is
// still read as a fallback so photos stored before this change stay visible
// (they migrate to meta/<id>.json on their next approve/reject/hide).
import { generateId, isValidId, extForMime, DEFAULT_SLIDESHOW_SETTINGS, sanitizeSlideshowSettings } from '../util.js';

const INDEX_KEY = 'index.json'; // legacy fallback only
const SETTINGS_KEY = 'slideshow-settings.json';
const META_PREFIX = 'meta/';

export class R2Storage {
  constructor(bucket) {
    if (!bucket) throw new Error('R2Storage requires a PHOTOS bucket binding');
    this.bucket = bucket;
  }

  async getSettings() {
    const obj = await this.bucket.get(SETTINGS_KEY);
    if (!obj) return { ...DEFAULT_SLIDESHOW_SETTINGS };
    try { return { ...DEFAULT_SLIDESHOW_SETTINGS, ...JSON.parse(await obj.text()) }; }
    catch { return { ...DEFAULT_SLIDESHOW_SETTINGS }; }
  }

  async setSettings(patch) {
    const clean = sanitizeSlideshowSettings(patch);
    if (clean === null) return null;
    const next = { ...(await this.getSettings()), ...clean };
    await this.bucket.put(SETTINGS_KEY, JSON.stringify(next), { httpMetadata: { contentType: 'application/json' } });
    return next;
  }

  _key(record) { return `${record.status}/${record.filename}`; }
  _metaKey(id) { return `${META_PREFIX}${id}.json`; }

  async _readMeta(id) {
    const obj = await this.bucket.get(this._metaKey(id));
    if (!obj) return null;
    try { return JSON.parse(await obj.text()); } catch { return null; }
  }

  async _writeMeta(record) {
    await this.bucket.put(this._metaKey(record.id), JSON.stringify(record), {
      httpMetadata: { contentType: 'application/json' },
    });
  }

  async _readLegacyIndex() {
    const obj = await this.bucket.get(INDEX_KEY);
    if (!obj) return {};
    try { return JSON.parse(await obj.text()); } catch { return {}; }
  }

  async _findRecord(id) {
    return (await this._readMeta(id)) ?? (await this._readLegacyIndex())[id] ?? null;
  }

  async put({ bytes, mime }) {
    const ext = extForMime(mime);
    if (!ext) throw new Error(`Unsupported MIME type: ${mime}`);
    const id = generateId();
    const record = {
      id, status: 'pending', filename: `${id}.${ext}`, mime,
      size: bytes.byteLength ?? bytes.length, uploadedAt: new Date().toISOString(), decidedAt: null,
    };
    await this.bucket.put(this._key(record), bytes, { httpMetadata: { contentType: mime } });
    await this._writeMeta(record); // only this photo's object: no shared-manifest race
    return record;
  }

  async list({ status } = {}) {
    const byId = new Map();
    let cursor;
    do {
      const page = await this.bucket.list({ prefix: META_PREFIX, ...(cursor ? { cursor } : {}) });
      const metas = await Promise.all((page.objects ?? []).map(async (obj) => {
        const meta = await this.bucket.get(obj.key);
        try { return meta ? JSON.parse(await meta.text()) : null; } catch { return null; }
      }));
      for (const record of metas) if (record?.id) byId.set(record.id, record);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    // Photos stored before per-photo metadata existed live only in index.json.
    for (const record of Object.values(await this._readLegacyIndex())) {
      if (!byId.has(record.id)) byId.set(record.id, record);
    }
    return [...byId.values()]
      .filter((r) => !status || r.status === status)
      .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
  }

  async get(id) {
    if (!isValidId(id)) return null;
    const record = await this._findRecord(id);
    if (!record) return null;
    const obj = await this.bucket.get(this._key(record));
    if (!obj) return null;
    return { record, bytes: new Uint8Array(await obj.arrayBuffer()) };
  }

  async _move(id, toStatus) {
    if (!isValidId(id)) return null;
    const record = await this._findRecord(id);
    if (!record || record.status === toStatus) return record ?? null;
    const obj = await this.bucket.get(this._key(record)); // R2 has no copy: download, re-upload, delete
    if (!obj) return null;
    const updated = { ...record, status: toStatus, decidedAt: new Date().toISOString() };
    await this.bucket.put(this._key(updated), new Uint8Array(await obj.arrayBuffer()), { httpMetadata: { contentType: updated.mime } });
    await this.bucket.delete(this._key(record));
    await this._writeMeta(updated);
    return updated;
  }

  approve(id) { return this._move(id, 'approved'); }
  reject(id) { return this._move(id, 'rejected'); }
  hide(id) { return this._move(id, 'hidden'); }

  /** Replace a photo's bytes (admin rotate) in place: same id and status. */
  async replace(id, { bytes, mime }) {
    if (!isValidId(id)) return null;
    const ext = extForMime(mime);
    if (!ext) throw new Error(`Unsupported MIME type: ${mime}`);
    const record = await this._findRecord(id);
    if (!record) return null;
    const updated = { ...record, filename: `${id}.${ext}`, mime, size: bytes.byteLength ?? bytes.length, decidedAt: new Date().toISOString() };
    await this.bucket.put(this._key(updated), bytes, { httpMetadata: { contentType: mime } });
    if (updated.filename !== record.filename) await this.bucket.delete(this._key(record));
    await this._writeMeta(updated);
    return updated;
  }

  async remove(id) {
    if (!isValidId(id)) return false;
    const record = await this._findRecord(id);
    if (!record) return false;
    await this.bucket.delete(this._key(record));
    await this.bucket.delete(this._metaKey(id));
    return true;
  }
}
