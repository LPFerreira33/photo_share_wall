// One-time cloud setup (run on a computer with internet + wrangler):
//   npm run cloud:setup
// Signs in, creates the R2 bucket, sets the ADMIN_PASSWORD / EVENT_TOKEN
// secrets, then deploys the Worker. Requires no manual wrangler knowledge.
// Non-interactive: set ADMIN_PASSWORD / EVENT_TOKEN env vars to skip prompts.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { ask, askPassword } from '../src/prompt.js';

function run(args) {
  const result = spawnSync('wrangler', args, { stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.status !== 0) {
    console.error(`\nwrangler ${args.join(' ')} failed (exit ${result.status}).`);
    process.exit(result.status ?? 1);
  }
}

async function main() {
  const probe = spawnSync('wrangler', ['--version'], { stdio: 'ignore', shell: process.platform === 'win32' });
  if (probe.status !== 0) {
    console.error('wrangler is not installed. Install it first with:  npm install -g wrangler');
    console.error('(or `npm install` in this project, then run `npx wrangler login`). Local mode does not need it.');
    process.exit(1);
  }

  console.log('1/4 Signing in to Cloudflare…');
  run(['login']);

  console.log('\n2/4 Creating R2 bucket "photo-share-wall" (safe to re-run)…');
  const created = spawnSync('wrangler', ['r2', 'bucket', 'create', 'photo-share-wall'], { stdio: 'inherit', shell: process.platform === 'win32' });
  if (created.status !== 0) console.log('(Bucket may already exist — continuing.)');

  const adminPassword = process.env.ADMIN_PASSWORD || (await askPassword('Admin password for the approval page'));
  if (!adminPassword) { console.error('An admin password is required.'); process.exit(1); }
  const eventToken = process.env.EVENT_TOKEN || (await ask('Event token (blank = generate one)', { defaultValue: '' })) || randomBytes(8).toString('hex');

  console.log('\n3/4 Setting secrets…');
  const pwdRes = spawnSync('wrangler', ['secret', 'put', 'ADMIN_PASSWORD'], { input: `${adminPassword}\n`, stdio: ['pipe', 'inherit', 'inherit'], shell: process.platform === 'win32' });
  if (pwdRes.status !== 0) process.exit(pwdRes.status ?? 1);
  const tokenRes = spawnSync('wrangler', ['secret', 'put', 'EVENT_TOKEN'], { input: `${eventToken}\n`, stdio: ['pipe', 'inherit', 'inherit'], shell: process.platform === 'win32' });
  if (tokenRes.status !== 0) process.exit(tokenRes.status ?? 1);

  console.log('\n4/4 Deploying the Worker…');
  run(['deploy']);

  console.log('\nCloud setup done. Give the cloud .exe:');
  console.log(`  Worker address: see the "Deployed" URL above`);
  console.log(`  Event token:    ${eventToken}`);
}

if (import.meta.main) main().catch((err) => { console.error(err); process.exit(1); });
