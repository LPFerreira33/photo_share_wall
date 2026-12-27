// Cloud -> laptop sync. Every interval, download newly approved photos into
// the local disk storage and delete local copies that are no longer approved
// (hidden / rejected upstream). A failed round is logged and retried next
// interval; the slideshow keeps cycling what is already on disk.
export async function syncOnce({ workerUrl, adminPassword, storage, fetchImpl = fetch, log = console.log }) {
  const base = workerUrl.replace(/\/+$/, '');
  const headers = { 'X-Admin-Password': adminPassword };
  const timeout = (ms = 15000) => AbortSignal.timeout(ms);

  const listRes = await fetch(`${base}/sync/list`, { headers, signal: timeout() });
  if (!listRes.ok) throw new Error(`Sync list failed: HTTP ${listRes.status}`);
  const remote = await listRes.json();
  const remoteApproved = new Map(remote.filter((r) => r.status === 'approved').map((r) => [r.id, r]));

  const localApproved = await storage.list({ status: 'approved' });
  const localById = new Map(localApproved.map((r) => [r.id, r]));

  let downloaded = 0;
  for (const record of remoteApproved.values()) {
    const local = localById.get(record.id);
    if (local && local.size === record.size && local.mime === record.mime) continue;
    const res = await fetch(`${base}/sync/photo/${record.id}`, { headers, signal: timeout() });
    if (!res.ok) { log(`[sync] skip ${record.id}: download HTTP ${res.status}`); continue; }
    const bytes = new Uint8Array(await res.arrayBuffer());
    await storage.syncApproved({ id: record.id, bytes, mime: record.mime, uploadedAt: record.uploadedAt });
    downloaded++;
  }

  let removed = 0;
  for (const record of localApproved) {
    if (!remoteApproved.has(record.id)) {
      if (await storage.deleteApproved(record.id)) removed++;
    }
  }

  // Slideshow settings edited via the cloud admin page apply locally too.
  try {
    const settingsRes = await fetch(`${base}/sync/settings`, { headers, signal: timeout() });
    if (settingsRes.ok && typeof storage.setSettings === 'function') {
      const remoteSettings = await settingsRes.json();
      if (JSON.stringify(remoteSettings) !== JSON.stringify(await storage.getSettings())) {
        await storage.setSettings(remoteSettings);
        log(`[sync] slideshow settings updated: ${JSON.stringify(remoteSettings)}`);
      }
    }
  } catch (err) {
    log(`[sync] settings fetch failed (keeping local): ${err.message}`);
  }

  log(`[sync] ${remoteApproved.size} approved upstream, ${downloaded} downloaded, ${removed} removed locally.`);
  return { approvedUpstream: remoteApproved.size, downloaded, removed };
}

export function startSync({ intervalMs = 5000, ...options }) {
  let running = false;
  const tick = async () => {
    if (running) return; // never overlap rounds
    running = true;
    try { await syncOnce(options); }
    catch (err) { options.log?.(`[sync] failed, retrying in ${intervalMs} ms: ${err.message}`); }
    finally { running = false; }
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  return { stop: () => clearInterval(timer) };
}
