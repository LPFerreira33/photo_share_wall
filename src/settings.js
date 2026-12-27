// Settings persistence for the .exe programs (local + cloud).
// Settings live in settings.json beside the executable, with photos in data/,
// so a restart resumes without asking again. Env vars override saved settings
// (handy for tests and headless runs).
import { promises as fs } from 'node:fs';
import path from 'node:path';

export function resolveAppDir(env = process.env) {
  if (env.PHOTO_WALL_DIR) return path.resolve(env.PHOTO_WALL_DIR);
  // Compiled .exe: process.execPath is the exe itself (not bun/node).
  if (process.execPath && /\.exe$/i.test(process.execPath) && !/(^|[\\/])(bun|node)(\.exe)?$/i.test(process.execPath)) {
    return path.dirname(process.execPath);
  }
  return process.cwd();
}

export function settingsPath(appDir) {
  return path.join(appDir, 'settings.json');
}

export async function loadSettings(appDir) {
  try {
    return JSON.parse(await fs.readFile(settingsPath(appDir), 'utf8'));
  } catch {
    return null;
  }
}

export async function saveSettings(appDir, settings) {
  await fs.mkdir(appDir, { recursive: true });
  const file = settingsPath(appDir);
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(settings, null, 2), 'utf8');
  await fs.rename(tmp, file); // atomic replace
  return settings;
}

/** Env overrides win over saved settings; blank env values are ignored. */
export function withEnvOverrides(settings, env = process.env, mapping) {
  const merged = { ...(settings ?? {}) };
  for (const [settingKey, envKey, coerce] of mapping) {
    const raw = env[envKey];
    if (raw !== undefined && raw !== '') merged[settingKey] = coerce ? coerce(raw) : raw;
  }
  return merged;
}
