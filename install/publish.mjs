#!/usr/bin/env node
// Publishes a release at https://longhall.ai (0.26.0): the prebuilt bundle (install/bundle.mjs) and latest.json -
// the file installers read first - uploaded LAST, so an installer never sees a version whose archive is not there
// yet. Then latest.json is invalidated in CloudFront. The bootstrap scripts /install.sh and /install.ps1 are part of
// the website (copies of install/get.sh and install/get.ps1, deployed with the site): update them there. Nothing is uploaded without --yes (the release owner's decision); without it the plan is printed.
//
//   node install/publish.mjs --out DIR [--no-build]          # build and show what would be uploaded
//   node install/publish.mjs --out DIR --no-build --yes      # upload
//
// Where to (private, never in this repository): environment or an env file (--env FILE, default
// ~/.config/longhall/publish.env) with LONGHALL_PUBLISH_BUCKET, LONGHALL_PUBLISH_DISTRIBUTION and optionally
// AWS_PROFILE / AWS_REGION. Uses the AWS CLI. The website's own deployment keeps releases/ (excluded from its
// sync --delete).
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { buildBundle } from './bundle.mjs';
import { parseLatest, sha256 } from './release.mjs';

const IMMUTABLE = 'public,max-age=31536000,immutable';
const REVALIDATE = 'public,max-age=0,must-revalidate';

/** KEY=value lines (comments and blanks ignored; quotes around the value removed). */
export function readEnvFile(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

/** The uploads in order (latest.json last) and the paths to invalidate. */
export function publishPlan(dir, latest) {
  const l = parseLatest(latest);
  const uploads = [
    { from: join(dir, l.file), key: `releases/${l.file}`, type: 'application/gzip', cache: IMMUTABLE },
    { from: join(dir, l.file + '.sha256'), key: `releases/${l.file}.sha256`, type: 'text/plain', cache: IMMUTABLE },
    { from: join(dir, 'latest.json'), key: 'releases/latest.json', type: 'application/json', cache: REVALIDATE },
  ];
  return { version: l.version, sha256: l.sha256, uploads, invalidate: ['/releases/latest.json'] };
}

function aws(args, env) {
  const r = spawnSync('aws', args, { encoding: 'utf8', env, timeout: 600_000 });
  if (r.status !== 0) throw new Error(`aws ${args.slice(0, 2).join(' ')} failed: ${(r.stderr || r.error?.message || '').trim().split('\n').pop()}`);
  return r.stdout.trim();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values: o } = parseArgs({ options: { out: { type: 'string' }, 'no-build': { type: 'boolean' }, yes: { type: 'boolean' }, env: { type: 'string' }, help: { type: 'boolean' } } });
  if (o.help || !o.out) { console.error('usage: node install/publish.mjs --out DIR [--no-build] [--env FILE] [--yes]'); process.exit(o.help ? 0 : 2); }
  try {
    const out = resolve(o.out);
    if (!o['no-build'] || !existsSync(join(out, 'latest.json'))) buildBundle({ out, build: !o['no-build'] });
    const latest = JSON.parse(readFileSync(join(out, 'latest.json'), 'utf8'));
    const plan = publishPlan(out, latest);
    for (const u of plan.uploads) if (!existsSync(u.from)) throw new Error(`Missing ${u.from}`);
    const archive = readFileSync(plan.uploads[0].from);
    if (sha256(archive) !== plan.sha256) throw new Error('The archive does not match latest.json; build again');
    const envFile = o.env || join(homedir(), '.config/longhall/publish.env');
    const env = { ...process.env, ...(existsSync(envFile) ? readEnvFile(readFileSync(envFile, 'utf8')) : {}) };
    const bucket = env.LONGHALL_PUBLISH_BUCKET, dist = env.LONGHALL_PUBLISH_DISTRIBUTION;
    console.error(`Longhall ${plan.version} (sha256 ${plan.sha256})`);
    for (const u of plan.uploads) console.error(`  ${u.key}  <-  ${u.from}`);
    console.error(`  invalidate: ${plan.invalidate.join(' ')}`);
    if (!bucket || !dist) throw new Error(`Set LONGHALL_PUBLISH_BUCKET and LONGHALL_PUBLISH_DISTRIBUTION (environment or ${envFile})`);
    if (!o.yes) { console.error(`\nNothing uploaded. Add --yes to publish to s3://${bucket} (CloudFront ${dist}).`); process.exit(0); }
    for (const u of plan.uploads) aws(['s3', 'cp', u.from, `s3://${bucket}/${u.key}`, '--content-type', u.type, '--cache-control', u.cache, '--only-show-errors'], env);
    const id = aws(['cloudfront', 'create-invalidation', '--distribution-id', dist, '--paths', ...plan.invalidate, '--query', 'Invalidation.Id', '--output', 'text'], env);
    console.error(`Published Longhall ${plan.version}; CloudFront invalidation ${id}.`);
  } catch (e) { console.error(`publish: ${e.message}`); process.exit(1); }
}
