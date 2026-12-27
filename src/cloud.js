// Cloud mode entry (photo_share_wall_cloud.exe).
// Guests upload to the Cloudflare Worker + R2 (mobile data, one QR scan).
// This program only: checks the Worker's health, syncs approved photos into
// data/approved beside the exe every 5 seconds, and serves the slideshow
// locally from that folder — so the projector survives an internet drop.
import { spawn } from 'node:child_process';
import { createApp } from './app.js';
import { DiskStorage } from './storage/disk.js';
import { startSync } from './sync.js';
import { resolveAppDir, loadSettings, saveSettings, withEnvOverrides } from './settings.js';
import { ask, askPassword } from './prompt.js';

const NO_BROWSER = process.env.PHOTO_WALL_NO_BROWSER === '1';

/**
 * Accept the full Worker URL, or shorthand people actually type:
 *   "lpferreira33"                  -> https://photo-share-wall.lpferreira33.workers.dev
 *   "lpferreira33.workers.dev"      -> https://photo-share-wall.lpferreira33.workers.dev
 *   "photo-share-wall.lpferreira33.workers.dev" (no scheme) -> https://...
 * Returns null when the value cannot be a Worker URL (e.g. empty/garbage).
 */
export function normalizeWorkerUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let text = raw.trim().replace(/\/+$/, '');
  if (!text) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) && !/^https?:\/\//i.test(text)) return null;
  if (!/^https?:\/\//i.test(text)) text = `https://${text}`;
  let url;
  try { url = new URL(text); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  const host = url.hostname;
  const isLocal = host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.endsWith('.local');
  if (!isLocal) {
    if (!host.includes('.')) {
      url.hostname = `photo-share-wall.${host}.workers.dev`;
    } else if (host.endsWith('.workers.dev') && host.split('.').length === 3) {
      // Account subdomain only (e.g. lpferreira33.workers.dev): add the worker name.
      url.hostname = `photo-share-wall.${host}`;
    }
  }
  url.pathname = url.pathname.replace(/\/+$/, '');
  return url.toString().replace(/\/+$/, '');
}

function openBrowser(url) {
  if (NO_BROWSER) return;
  spawn('start', ['', url], { detached: true, stdio: 'ignore', shell: true }).unref();
}

async function checkHealth(workerUrl, attempts = 3) {
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(`${workerUrl.replace(/\/+$/, '')}/health`, { signal: AbortSignal.timeout(8000) });
      if (res.ok) { const body = await res.json().catch(() => ({})); return body.ok === true || res.status === 200; }
      console.log(`  Health check: HTTP ${res.status} (attempt ${i}/${attempts})`);
    } catch (err) {
      console.log(`  Health check failed: ${err.message} (attempt ${i}/${attempts})`);
    }
    if (i < attempts) await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

export async function main() {
  const appDir = resolveAppDir();
  const envMapping = [
    ['workerUrl', 'WORKER_URL'],
    ['adminPassword', 'ADMIN_PASSWORD'],
    ['eventToken', 'EVENT_TOKEN'],
    ['localPort', 'LOCAL_PORT', Number],
  ];
  let settings = withEnvOverrides(await loadSettings(appDir), process.env, envMapping);
  // Normalize a saved/typed shorthand ("lpferreira33") to the full Worker URL,
  // and re-ask if the stored value is not a usable URL at all.
  const normalizedSaved = normalizeWorkerUrl(settings.workerUrl);
  if (settings.workerUrl && !normalizedSaved) settings.workerUrl = '';
  else if (normalizedSaved && normalizedSaved !== settings.workerUrl) {
    settings.workerUrl = normalizedSaved;
    await saveSettings(appDir, settings);
  }
  if (!settings.workerUrl || !settings.adminPassword) {
    console.log('\nFirst run — connect this laptop to the cloud photo wall.\n');
    let workerUrl = null;
    while (!workerUrl) {
      const answer = await ask('Cloudflare Worker address (full URL or just your subdomain, e.g. lpferreira33)', { defaultValue: settings.workerUrl ?? '' });
      workerUrl = normalizeWorkerUrl(answer);
      if (!workerUrl) console.log('That does not look like a Worker address. Try the full https://…workers.dev URL, or just your subdomain.');
    }
    settings = {
      ...settings,
      workerUrl,
      adminPassword: settings.adminPassword || (await askPassword('Admin password')),
      eventToken: settings.eventToken ?? (await ask('Event token (from cloud:setup; leave blank to run the slideshow without it)', { defaultValue: '' })),
      localPort: settings.localPort || (Number(await ask('Local slideshow port', { defaultValue: '3001' })) || 3001),
      syncIntervalMs: settings.syncIntervalMs || 5000,
    };
    await saveSettings(appDir, settings);
    console.log('\nSettings saved to settings.json (beside this program).\n');
  }
  const { workerUrl, adminPassword, eventToken, localPort = 3001, syncIntervalMs = 5000 } = settings;
  if (!workerUrl) {
    console.error('No Worker address configured. Run `npm run cloud:setup` first, or use the local .exe instead.');
    process.exit(1);
  }

  console.log(`Checking ${workerUrl}/health …`);
  if (!(await checkHealth(workerUrl))) {
    console.error('\nWorker unreachable. It may not be deployed yet — run `npm run cloud:setup` on a computer with wrangler installed.');
    console.error('The local .exe is the fallback, but printed QR codes will not match the cloud address.');
    process.exit(1);
  }
  console.log('Worker reachable.');

  const storage = new DiskStorage(appDir);
  await storage.init();

  const sync = startSync({ workerUrl, adminPassword, storage, intervalMs: syncIntervalMs });
  process.on('SIGINT', () => { sync.stop(); process.exit(0); });

  // Local slideshow-only server bound to this machine: it serves the synced
  // approved folder, never accepts uploads (those go to the Worker).
  const app = createApp({
    getConfig: () => ({
      mode: 'cloud-local',
      eventName: 'Photo Share Wall',
      adminPassword,
      eventToken: eventToken ?? '',
      slideshowOpen: !eventToken, // no token configured: slideshow is local-only anyway
      uploadUrl: eventToken ? `${workerUrl}/?token=${eventToken}` : '', // QR points at the Worker, not localhost
    }),
    getStorage: () => storage,
  });
  try {
    Bun.serve({ port: localPort, hostname: '127.0.0.1', fetch: app.fetch });
  } catch (err) {
    if (err?.code === 'EADDRINUSE' || /EADDRINUSE|already in use/i.test(err.message ?? '')) {
      console.error(`\nPort ${localPort} is already in use. Close the other program using it, or change localPort in settings.json and retry.`);
      process.exit(1);
    }
    throw err;
  }
  console.log(`\nSyncing approved photos every ${syncIntervalMs / 1000}s from ${workerUrl}`);
  console.log(`Slideshow (local): http://localhost:${localPort}/slideshow${eventToken ? '?token=' + eventToken : ''}`);
  console.log(`Approval (cloud):  ${workerUrl}/admin`);
  openBrowser(`http://localhost:${localPort}/slideshow${eventToken ? '?token=' + eventToken : ''}`);
  openBrowser(`${workerUrl}/admin`);
}

if (import.meta.main) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
