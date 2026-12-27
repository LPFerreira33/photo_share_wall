// Disk storage: one folder per status, one JSON index (data/index.json).
//   data/pending|approved|rejected|hidden/<id>.<ext>
//   data/index.json  { [id]: {id,status,filename,mime,size,uploadedAt,decidedAt} }
// Index writes are serialized through a promise chain and replaced atomically.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { generateId, isValidId, extForMime, DEFAULT_SLIDESHOW_SETTINGS, sanitizeSlideshowSettings } from '../util.js';

const STATUSES = ['pending', 'approved', 'rejected', 'hidden'];

export class DiskStorage {
  constructor(rootDir) {
    this.root = path.join(rootDir, 'data');
    this.indexPath = path.join(this.root, 'index.json');
    this._queue = Promise.resolve();
  }

  async init() {
    for (const status of STATUSES) await fs.mkdir(path.join(this.root, status), { recursive: true });
    try { await fs.access(this.indexPath); } catch { await this._writeIndex({}); }
  }

  // Slideshow settings: data/slideshow-settings.json (separate from the
  // photo index, so changing speed/layout never touches photo state).
  async getSettings() {
    try {
      return { ...DEFAULT_SLIDESHOW_SETTINGS, ...JSON.parse(await fs.readFile(path.join(this.root, 'slideshow-settings.json'), 'utf8')) };
    } catch { return { ...DEFAULT_SLIDESHOW_SETTINGS }; }
  }

  async setSettings(patch) {
    const clean = sanitizeSlideshowSettings(patch);
    if (clean === null) return null;
    return this._serialize(async () => {
      const next = { ...(await this.getSettings()), ...clean };
      const file = path.join(this.root, 'slideshow-settings.json');
      const tmp = `${file}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(next, null, 2), 'utf8');
      await fs.rename(tmp, file);
      return next;
    });
  }

  _serialize(fn) {
    const run = this._queue.then(fn, fn);
    this._queue = run.then(() => undefined, () => undefined);
    return run;
  }

  async _readIndex() {
    try { return JSON.parse(await fs.readFile(this.indexPath, 'utf8')); }
    catch { return {}; }
  }

  async _writeIndex(index) {
    const tmp = `${this.indexPath}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(index, null, 2), 'utf8');
    await fs.rename(tmp, this.indexPath);
  }

  _filePath(record) {
    return path.join(this.root, record.status, record.filename);
  }

  async put({ bytes, mime }) {
    const ext = extForMime(mime);
    if (!ext) throw new Error(`Unsupported MIME type: ${mime}`);
    const id = generateId();
    const record = {
      id, status: 'pending', filename: `${id}.${ext}`, mime,
      size: bytes.byteLength ?? bytes.length, uploadedAt: new Date().toISOString(), decidedAt: null,
    };
    await fs.writeFile(path.join(this.root, 'pending', record.filename), Buffer.from(bytes));
    await this._serialize(async () => {
      const index = await this._readIndex();
      index[id] = record;
      await this._writeIndex(index);
    });
    return record;
  }

  async list({ status } = {}) {
    const index = await this._readIndex();
    return Object.values(index)
      .filter((r) => !status || r.status === status)
      .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt)); // newest first
  }

  async get(id) {
    if (!isValidId(id)) return null;
    const index = await this._readIndex();
    const record = index[id];
    if (!record) return null;
    try {
      const bytes = await fs.readFile(this._filePath(record));
      return { record, bytes };
    } catch {
      return null; // index entry without a file: treat as missing
    }
  }

  async _move(id, toStatus) {
    if (!isValidId(id)) return null;
    return this._serialize(async () => {
      const index = await this._readIndex();
      const record = index[id];
      if (!record || record.status === toStatus) return record ?? null;
      const dest = path.join(this.root, toStatus, record.filename);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.rename(this._filePath(record), dest);
      record.status = toStatus;
      record.decidedAt = new Date().toISOString();
      index[id] = record;
      await this._writeIndex(index);
      return record;
    });
  }

  approve(id) { return this._move(id, 'approved'); }
  reject(id) { return this._move(id, 'rejected'); }
  hide(id) { return this._move(id, 'hidden'); }

  /** Replace a photo's bytes (admin rotate) in place: same id and status. */
  async replace(id, { bytes, mime }) {
    if (!isValidId(id)) return null;
    const ext = extForMime(mime);
    if (!ext) throw new Error(`Unsupported MIME type: ${mime}`);
    return this._serialize(async () => {
      const index = await this._readIndex();
      const record = index[id];
      if (!record) return null;
      const filename = `${id}.${ext}`;
      const dest = path.join(this.root, record.status, filename);
      await fs.writeFile(dest, Buffer.from(bytes));
      if (filename !== record.filename) await fs.rm(path.join(this.root, record.status, record.filename), { force: true });
      record.filename = filename;
      record.mime = mime;
      record.size = bytes.byteLength ?? bytes.length;
      // Content changed: bump decidedAt so clients can cache-bust on it.
      record.decidedAt = new Date().toISOString();
      index[id] = record;
      await this._writeIndex(index);
      return record;
    });
  }

  /** Delete a record entirely (file + index entry). */
  async remove(id) {
    if (!isValidId(id)) return false;
    return this._serialize(async () => {
      const index = await this._readIndex();
      const record = index[id];
      if (!record) return false;
      await fs.rm(this._filePath(record), { force: true });
      delete index[id];
      await this._writeIndex(index);
      return true;
    });
  }

  /** Cloud-sync write: place (or overwrite) a downloaded approved photo. */
  async syncApproved({ id, bytes, mime, uploadedAt }) {
    if (!isValidId(id)) return null;
    const ext = extForMime(mime) ?? 'jpg';
    const record = {
      id, status: 'approved', filename: `${id}.${ext}`, mime,
      size: bytes.byteLength ?? bytes.length,
      uploadedAt: uploadedAt ?? new Date().toISOString(), decidedAt: new Date().toISOString(),
    };
    await fs.writeFile(path.join(this.root, 'approved', record.filename), Buffer.from(bytes));
    await this._serialize(async () => {
      const index = await this._readIndex();
      index[id] = record;
      await this._writeIndex(index);
    });
    return record;
  }

  /** Cloud-sync removal: only delete if the local copy is approved. */
  async deleteApproved(id) {
    if (!isValidId(id)) return false;
    return this._serialize(async () => {
      const index = await this._readIndex();
      const record = index[id];
      if (!record || record.status !== 'approved') return false;
      await fs.rm(this._filePath(record), { force: true });
      delete index[id];
      await this._writeIndex(index);
      return true;
    });
  }
}
