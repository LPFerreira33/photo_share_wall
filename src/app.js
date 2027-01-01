// Shared routes for both modes. Storage and config come from callbacks so the
// local/cloud entries inject DiskStorage + static config, while the Worker
// injects R2Storage + env-derived config per request.
//   getConfig(c)  -> { mode, eventName, adminPassword, eventToken, slideshowOpen? }
//   getStorage(c) -> storage implementing put/list/get/approve/reject/hide/remove
import { Hono } from 'hono';
import QRCode from 'qrcode';
import {
  MAX_FILE_BYTES, detectImageType, isValidId, constantTimeEqual,
  parseCookies, adminCookie, clearedAdminCookie, adminSessionToken,
  sanitizeSlideshowSettings,
} from './util.js';
import uploadHtml from '../public/upload.html' with { type: 'text' };
import adminHtml from '../public/admin.html' with { type: 'text' };
import loginHtml from '../public/login.html' with { type: 'text' };
import slideshowHtml from '../public/slideshow.html' with { type: 'text' };

const html = (template, { eventName = '', token = '', error = '', uploadUrl = '' } = {}) =>
  template.replaceAll('{{EVENT_NAME}}', eventName).replaceAll('{{TOKEN}}', token)
    .replaceAll('{{ERROR}}', error).replaceAll('{{UPLOAD_URL}}', uploadUrl);

export function createApp({ getConfig, getStorage }) {
  const app = new Hono();

  const config = (c) => getConfig(c);
  const storage = (c) => getStorage(c);

  const hasEventToken = (c) => {
    const cfg = config(c);
    if (cfg.slideshowOpen) return true; // cloud .exe local slideshow server: no token known
    const provided = c.req.query('token') || c.req.header('X-Event-Token') || '';
    return Boolean(cfg.eventToken) && constantTimeEqual(provided, cfg.eventToken);
  };
  const isAdmin = async (c) => {
    const cfg = config(c);
    if (!cfg.adminPassword) return false;
    const byHeader = c.req.header('X-Admin-Password') || '';
    if (byHeader && constantTimeEqual(byHeader, cfg.adminPassword)) return true;
    const cookie = parseCookies(c.req.header('Cookie') || '').psw_admin || '';
    return Boolean(cookie) && constantTimeEqual(cookie, await adminSessionToken(cfg.adminPassword));
  };
  const requireEvent = async (c) => (await hasEventToken(c) ? null : c.json({ error: 'Invalid or missing event link.' }, 403));
  const requireAdmin = async (c) => (await isAdmin(c) ? null : c.json({ error: 'Admin sign-in required.' }, 401));

  app.onError((err, c) => {
    console.error('[photo_share_wall]', err);
    return c.json({ error: 'Internal server error.' }, 500);
  });
  app.notFound((c) => c.json({ error: 'Not found.' }, 404));

  app.get('/health', (c) => c.json({ ok: true, mode: config(c).mode ?? 'unknown', time: new Date().toISOString() }));

  // --- Guest upload page ---------------------------------------------------
  app.get('/', async (c) => {
    const denied = await requireEvent(c);
    if (denied) return c.html('<!doctype html><title>Invalid link</title><h1>Invalid or missing event link.</h1><p>Please scan the QR code at the event again.</p>', 403);
    return c.html(html(uploadHtml, { eventName: config(c).eventName, token: config(c).eventToken }));
  });

  app.post('/upload', async (c) => {
    const denied = await requireEvent(c);
    if (denied) return denied;
    const body = await c.req.parseBody().catch(() => ({}));
    const file = body.photo;
    if (!(file instanceof File)) return c.json({ error: 'No photo received.' }, 400);
    if (file.size > MAX_FILE_BYTES) return c.json({ error: 'Photo is over 8 MB. Please choose a smaller one.' }, 413);
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength === 0) return c.json({ error: 'Empty file.' }, 400);
    const detected = detectImageType(bytes); // content check, not extension/MIME claim
    if (!detected) return c.json({ error: 'Only JPEG and PNG photos are accepted.' }, 415);
    let record = await storage(c).put({ bytes, mime: detected.mime, originalName: file.name });
    if ((await storage(c).getSettings()).autoApprove) {
      const approved = await storage(c).approve(record.id);
      if (approved) record = approved;
    }
    return c.json({ ok: true, id: record.id, status: record.status }, 201);
  });

  // --- Admin ----------------------------------------------------------------
  app.get('/admin', async (c) => {
    if (await isAdmin(c)) return c.html(html(adminHtml, { eventName: config(c).eventName }));
    return c.html(html(loginHtml, { eventName: config(c).eventName }), 401);
  });

  app.post('/admin/login', async (c) => {
    const body = await c.req.parseBody().catch(() => ({}));
    const cfg = config(c);
    const ok = Boolean(cfg.adminPassword) && constantTimeEqual(String(body.password ?? ''), cfg.adminPassword);
    if (!ok) {
      return c.html(html(loginHtml, { eventName: cfg.eventName, error: '<p class="error">Wrong password.</p>' }), 401);
    }
    c.header('Set-Cookie', adminCookie(await adminSessionToken(cfg.adminPassword)));
    return c.redirect('/admin', 303);
  });

  app.post('/admin/logout', (c) => {
    c.header('Set-Cookie', clearedAdminCookie());
    return c.redirect('/admin', 303);
  });

  app.get('/admin/list', async (c) => {
    const denied = await requireAdmin(c);
    if (denied) return denied;
    const status = c.req.query('status');
    if (status && !['pending', 'approved', 'rejected', 'hidden'].includes(status)) {
      return c.json({ error: 'Unknown status.' }, 400);
    }
    return c.json(await storage(c).list(status ? { status } : {}));
  });

  // Rotate a photo 90°: the admin page rotates with a canvas and posts the
  // new bytes here (no image decoder is available in a Worker). The record
  // keeps its id and status; only the file contents change.
  // Registered before /admin/:id/:action so "rotate" is not treated as an action.
  app.post('/admin/:id/rotate', async (c) => {
    const denied = await requireAdmin(c);
    if (denied) return denied;
    const { id } = c.req.param();
    if (!isValidId(id)) return c.json({ error: 'Invalid photo id.' }, 400);
    const body = await c.req.parseBody().catch(() => ({}));
    const file = body.photo;
    if (!(file instanceof File)) return c.json({ error: 'No photo received.' }, 400);
    if (file.size > MAX_FILE_BYTES) return c.json({ error: 'Photo is over 8 MB.' }, 413);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const detected = detectImageType(bytes);
    if (!detected) return c.json({ error: 'Only JPEG and PNG photos are accepted.' }, 415);
    const record = await storage(c).replace(id, { bytes, mime: detected.mime });
    if (!record) return c.json({ error: 'Photo not found.' }, 404);
    return c.json({ ok: true, id: record.id, status: record.status, mime: record.mime });
  });

  // Approve many photos at once from the admin page's selection.
  app.post('/admin/bulk', async (c) => {
    const denied = await requireAdmin(c);
    if (denied) return denied;
    const body = await c.req.json().catch(() => null);
    const ids = body?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 200) {
      return c.json({ error: 'ids must be a non-empty array of at most 200 photo ids.' }, 400);
    }
    const approved = [], failed = [];
    for (const id of [...new Set(ids)]) {
      if (!isValidId(id)) { failed.push(id); continue; }
      const record = await storage(c).approve(id);
      (record ? approved : failed).push(id);
    }
    return c.json({ ok: true, approved, failed });
  });

  app.post('/admin/:id/:action', async (c) => {
    const denied = await requireAdmin(c);
    if (denied) return denied;
    const { id, action } = c.req.param();
    if (!isValidId(id)) return c.json({ error: 'Invalid photo id.' }, 400);
    const actions = { approve: 'approve', reject: 'reject', hide: 'hide' };
    if (!actions[action]) return c.json({ error: 'Unknown action.' }, 400);
    const record = await storage(c)[actions[action]](id);
    if (!record) return c.json({ error: 'Photo not found.' }, 404);
    return c.json({ ok: true, id: record.id, status: record.status });
  });

  app.get('/feed', async (c) => {
    const denied = await requireAdmin(c);
    if (denied) return denied;
    return c.json(await storage(c).list({ status: 'approved' }));
  });

  // Slideshow settings (speed + photos per page), edited on the admin page.
  app.get('/admin/settings', async (c) => {
    const denied = await requireAdmin(c);
    if (denied) return denied;
    return c.json(await storage(c).getSettings());
  });

  app.post('/admin/settings', async (c) => {
    const denied = await requireAdmin(c);
    if (denied) return denied;
    const patch = sanitizeSlideshowSettings(await c.req.json().catch(() => null));
    if (patch === null || !Object.keys(patch).length) {
      return c.json({ error: 'intervalSeconds must be 2-30 and perPage 1-12.' }, 400);
    }
    const updated = await storage(c).setSettings(patch);
    if (!updated) return c.json({ error: 'Could not save settings.' }, 400);
    return c.json(updated);
  });

  // --- Slideshow ------------------------------------------------------------
  // The slideshow is a display, not a secret: event-token gated like the
  // upload page. On the cloud .exe's local server (slideshowOpen) it is served
  // from the synced disk folder with no token at all.
  app.get('/slideshow', async (c) => {
    const denied = await requireEvent(c);
    if (denied) return denied;
    // Prefer the server-configured guest URL (LAN address / Worker URL) over
    // the request origin, which is often localhost on the projector laptop.
    const cfg = config(c);
    const uploadUrl = cfg.uploadUrl || new URL('/', c.req.url).toString();
    return c.html(html(slideshowHtml, { eventName: cfg.eventName, token: cfg.eventToken, uploadUrl }));
  });

  app.get('/slideshow/feed', async (c) => {
    const denied = await requireEvent(c);
    if (denied) return denied;
    return c.json(await storage(c).list({ status: 'approved' }));
  });

  app.get('/slideshow/settings', async (c) => {
    const denied = await requireEvent(c);
    if (denied) return denied;
    return c.json(await storage(c).getSettings());
  });

  // --- Images ---------------------------------------------------------------
  // Admins see any status; event-token holders (slideshow) see approved only.
  app.get('/photo/:id', async (c) => {
    const { id } = c.req.param();
    if (!isValidId(id)) return c.json({ error: 'Invalid photo id.' }, 400);
    const admin = await isAdmin(c);
    if (!admin && !(await hasEventToken(c))) return c.json({ error: 'Sign-in or event link required.' }, 401);
    const found = await storage(c).get(id);
    if (!found) return c.json({ error: 'Photo not found.' }, 404);
    if (!admin && found.record.status !== 'approved') return c.json({ error: 'Photo not found.' }, 404);
    return new Response(found.bytes, {
      headers: {
        'Content-Type': found.record.mime,
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  // --- QR code (generated locally: local mode has no internet) --------------
  app.get('/qr', async (c) => {
    if (!(await isAdmin(c)) && !(await hasEventToken(c))) {
      return c.json({ error: 'Sign-in or event link required.' }, 401);
    }
    const target = c.req.query('target') || '';
    let url;
    try { url = new URL(target); } catch { return c.json({ error: 'Missing or invalid target URL.' }, 400); }
    if (!['http:', 'https:'].includes(url.protocol)) return c.json({ error: 'Target must be an http(s) URL.' }, 400);
    const svg = await QRCode.toString(target, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    return new Response(svg, { headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'private, max-age=3600' } });
  });

  // --- Sync endpoints (cloud .exe polls these with the admin password header)
  app.get('/sync/list', async (c) => {
    const denied = await requireAdmin(c);
    if (denied) return denied;
    return c.json(await storage(c).list());
  });

  app.get('/sync/settings', async (c) => {
    const denied = await requireAdmin(c);
    if (denied) return denied;
    return c.json(await storage(c).getSettings());
  });

  app.get('/sync/photo/:id', async (c) => {
    const denied = await requireAdmin(c);
    if (denied) return denied;
    const found = await storage(c).get(c.req.param('id'));
    if (!found || found.record.status !== 'approved') return c.json({ error: 'Photo not found.' }, 404);
    return new Response(found.bytes, { headers: { 'Content-Type': found.record.mime, 'Cache-Control': 'no-store' } });
  });

  return app;
}
