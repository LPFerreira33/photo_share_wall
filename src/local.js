// Local mode entry (photo_share_wall_local.exe).
// No Cloudflare, no internet needed: settings are prompted on first run and
// saved beside the exe; photos go to data/ beside it; the server listens on
// 0.0.0.0 so phones on the event Wi-Fi can reach it.
import QRCode from 'qrcode';
import { spawn } from 'node:child_process';
import { createApp } from './app.js';
import { DiskStorage } from './storage/disk.js';
import { lanAddresses } from './lan.js';
import { resolveAppDir, loadSettings, saveSettings, withEnvOverrides } from './settings.js';
import { ask, askPasswordConfirmed } from './prompt.js';
import { generateId } from './util.js';

const NO_BROWSER = process.env.PHOTO_WALL_NO_BROWSER === '1';

function openBrowser(url) {
  if (NO_BROWSER) return;
  // Windows `start` opens the default browser detached.
  spawn('start', ['', url], { detached: true, stdio: 'ignore', shell: true }).unref();
}

export async function main() {
  const appDir = resolveAppDir();
  const envMapping = [
    ['eventName', 'EVENT_NAME'],
    ['adminPassword', 'ADMIN_PASSWORD'],
    ['eventToken', 'EVENT_TOKEN'],
    ['port', 'PORT', Number],
  ];
  let settings = withEnvOverrides(await loadSettings(appDir), process.env, envMapping);
  if (!settings.eventName || !settings.adminPassword) {
    console.log('\nFirst run — let\'s set up the local photo wall.\n');
    settings = {
      eventName: await ask('Event name', { defaultValue: settings.eventName || 'Photo Share Wall' }),
      adminPassword: settings.adminPassword || (await askPasswordConfirmed('Admin password')),
      port: settings.port || (Number(await ask('Port', { defaultValue: '3000' })) || 3000),
      eventToken: settings.eventToken || generateId(),
    };
    await saveSettings(appDir, settings);
    console.log('\nSettings saved to settings.json (beside this program). Photos will go in the data folder beside it.\n');
  }
  const { eventName, adminPassword, eventToken, port = 3000 } = settings;

  const storage = new DiskStorage(appDir);
  await storage.init();

  const uploadUrl = (host) => `http://${host}:${port}/?token=${eventToken}`;
  const addresses = lanAddresses(); // guest-reachable only (no Docker/WSL bridges)

  const app = createApp({
    // The slideshow may be opened on localhost, but its QR code must point
    // at the LAN address guests can reach.
    getConfig: () => ({ mode: 'local', eventName, adminPassword, eventToken, uploadUrl: addresses[0] ? uploadUrl(addresses[0]) : '' }),
    getStorage: () => storage,
  });
  if (!addresses.length) {
    console.log('No LAN address found — guests on other devices cannot reach this laptop. Check Wi-Fi / adapter settings.');
  }
  console.log(`\n${eventName} — local photo wall`);
  console.log(`Admin:      http://localhost:${port}/admin`);
  console.log(`Slideshow:  http://localhost:${port}/slideshow?token=${eventToken}`);
  for (const addr of addresses) {
    console.log(`\nGuests (Wi-Fi): ${uploadUrl(addr)}`);
    console.log(await QRCode.toString(uploadUrl(addr), { small: true, errorCorrectionLevel: 'M' }));
  }
  console.log(`\nQR code for the approval page (operator only):`);
  console.log(await QRCode.toString(`http://localhost:${port}/admin`, { small: true }));

  try {
    Bun.serve({ port, hostname: '0.0.0.0', fetch: app.fetch });
  } catch (err) {
    if (err?.code === 'EADDRINUSE' || /EADDRINUSE|already in use/i.test(err.message ?? '')) {
      console.error(`\nPort ${port} is already in use. Close the other program using it, or change the port in settings.json and retry.`);
      process.exit(1);
    }
    throw err;
  }
  console.log(`\nListening on 0.0.0.0:${port} (health: http://localhost:${port}/health)\n`);
  openBrowser(`http://localhost:${port}/admin`);
  if (addresses.length) openBrowser(`http://localhost:${port}/slideshow?token=${eventToken}`);
}

if (import.meta.main) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
