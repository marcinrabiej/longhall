#!/usr/bin/env node
// Builds the signed release APK and its metadata for the hub:
//   mobile/dist/longhall.apk
//   mobile/dist/longhall-apk.json = { version, versionCode, sha256, size, minSdk, signerSha256 }
// Usage: npm --prefix mobile run build:release [-- --skip-web] [-- --version=X.Y.Z]
// Signing: properties file from LONGHALL_ANDROID_SIGNING, default ~/.config/longhall/android/signing.properties.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const mobile = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(mobile, '..');
const args = process.argv.slice(2);
const fail = message => { console.error(`build:release: ${message}`); process.exit(1); };

const version = args.find(a => a.startsWith('--version='))?.slice('--version='.length)
  || process.env.LONGHALL_VERSION
  || JSON.parse(readFileSync(join(root, 'web/package.json'), 'utf8')).version;
const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(version || '');
if (!match) fail(`version must be X.Y.Z, got "${version}"`);
const versionCode = Number(match[1]) * 1000000 + Number(match[2]) * 1000 + Number(match[3]);

const signing = process.env.LONGHALL_ANDROID_SIGNING || join(homedir(), '.config/longhall/android/signing.properties');
if (!existsSync(signing)) fail(`release signing file not found: ${signing}. Refusing to build an unsigned release.`);
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(homedir(), 'Library/Android/sdk');
const buildTools = join(sdk, 'build-tools', '36.0.0');
for (const tool of ['apksigner', 'aapt2']) if (!existsSync(join(buildTools, tool))) fail(`${tool} not found in ${buildTools} (install Android Build Tools 36.0.0).`);

const run = (cmd, argv, cwd) => execFileSync(cmd, argv, { cwd, stdio: 'inherit', env: process.env });
if (!args.includes('--skip-web')) run('npm', ['--prefix', join(root, 'web'), 'run', 'build'], mobile);
run('npx', ['cap', 'sync', 'android'], mobile);
run('./gradlew', [':app:assembleRelease', `-PlonghallVersion=${version}`], join(mobile, 'android'));

const apk = join(mobile, 'android/app/build/outputs/apk/release/app-release.apk');
if (!existsSync(apk)) fail(`expected APK missing: ${apk}`);
const certs = execFileSync(join(buildTools, 'apksigner'), ['verify', '--print-certs', apk], { encoding: 'utf8' });
const signers = [...certs.matchAll(/^Signer #(\d+) certificate SHA-256 digest: ([0-9a-f]{64})$/gm)];
if (signers.length !== 1) fail(`expected exactly one signer, found ${signers.length}`);
const signerSha256 = signers[0][2];
const badging = execFileSync(join(buildTools, 'aapt2'), ['dump', 'badging', apk], { encoding: 'utf8' });
const pkg = /^package: name='([^']+)' versionCode='(\d+)' versionName='([^']*)'/m.exec(badging);
const minSdk = Number(/^(?:minSdkVersion|sdkVersion):'(\d+)'/m.exec(badging)?.[1]);
if (!pkg || pkg[1] !== 'org.longhall.app' || Number(pkg[2]) !== versionCode || pkg[3] !== version) fail(`APK identity mismatch: ${pkg ? pkg.slice(1).join(' ') : 'no package line'}`);
if (/^application-debuggable/m.test(badging)) fail('release APK is debuggable');
if (!minSdk) fail('could not read minSdk from the APK');

const bytes = readFileSync(apk);
const meta = { version, versionCode, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, minSdk, signerSha256 };
const dist = join(mobile, 'dist');
mkdirSync(dist, { recursive: true });
copyFileSync(apk, join(dist, 'longhall.apk'));
writeFileSync(join(dist, 'longhall-apk.json'), `${JSON.stringify(meta, null, 2)}\n`);
console.log(`build:release: ${join(dist, 'longhall.apk')}`);
console.log(JSON.stringify(meta));
