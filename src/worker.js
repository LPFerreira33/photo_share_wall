// Cloudflare Worker entry. Guests + approval use this; photos live in R2.
// Secrets (set by `npm run cloud:setup`): ADMIN_PASSWORD, EVENT_TOKEN.
// Vars (wrangler.toml): EVENT_NAME. Binding: PHOTOS (R2 bucket).
import { createApp } from './app.js';
import { R2Storage } from './storage/r2.js';

const app = createApp({
  getConfig: (c) => ({
    mode: 'cloud',
    eventName: c.env.EVENT_NAME || 'Photo Share Wall',
    adminPassword: c.env.ADMIN_PASSWORD || '',
    eventToken: c.env.EVENT_TOKEN || '',
  }),
  getStorage: (c) => {
    if (!c.env.PHOTOS) throw new Error('Missing PHOTOS R2 bucket binding (see wrangler.toml / cloud:setup).');
    return new R2Storage(c.env.PHOTOS);
  },
});

export default {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
};
