#!/usr/bin/env node
// Upload the current game and santa dog to an S3 bucket as pinned releases, served publicly at assetsUrl:
//   santa/catapult/<build>/index.html     the single-file game build (tools/build.mjs)
//   santa/catapult/<build>/assets/...     its music, next to it, so the release is self-contained
//   santa/santa-dog/<hash>.html           santa-dog/frame.html with santa-dog.js inlined, named by its own content hash
// A release is never changed: an existing key must hold the same bytes, or the script stops.
// --promote=<build> makes an uploaded build the live game: copies it to santa/index.html (+ its assets)
// with no-cache, the one URL players open and bookmark. Open tabs pick it up through DL.Update, which re-fetches
// the page's own URL. Promoting an older build rolls back.
// Prints the game URL (a host page sends the whole tab there) and the dog frame URL (a host page embeds it
// in a sandboxed iframe, see the frame notes in santa-dog.js).
// Where to upload is local, not in the repo: copy release.local.example.json to release.local.json (gitignored).
//   node tools/release.mjs [--dry-run] [--promote=<build>]     uses the AWS CLI with the default credentials (AWS_PROFILE to pick one)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_FILE = path.join(ROOT, 'release.local.json');
if (!fs.existsSync(CONFIG_FILE)) throw new Error('missing release.local.json: copy release.local.example.json and fill it in');
const { bucket: BUCKET, assetsUrl: ASSETS_URL } = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
if (!BUCKET || !/^https:\/\/.+\/$/.test(ASSETS_URL || '')) throw new Error('release.local.json needs "bucket" and "assetsUrl" (https, ending in /)');
const DRY_RUN = process.argv.includes('--dry-run');
// --promote=<build> or --promote <build> (npm run promote <build>)
const promoteAt = process.argv.findIndex((a) => a === '--promote' || a.startsWith('--promote='));
const PROMOTE = promoteAt < 0 ? '' : process.argv[promoteAt].slice('--promote='.length) || process.argv[promoteAt + 1] || '-';
const CACHE_CONTROL = 'public, max-age=31536000, immutable';
const LIVE_CACHE_CONTROL = 'no-cache';
const GAME_PREFIX = 'santa/catapult/';
const LIVE_PREFIX = 'santa/';
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.ogg': 'audio/ogg',
  '.md': 'text/markdown; charset=utf-8',
};
const digest = (algo, buf, enc) => crypto.createHash(algo).update(buf).digest(enc);
const aws = (args, opts = {}) => execFileSync('aws', args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });

function exists(key) {
  try {
    aws(['s3api', 'head-object', '--bucket', BUCKET, '--key', key]);
    return true;
  } catch (e) {
    if (/Not Found|404/.test(String(e.stderr))) return false;
    throw new Error('head-object ' + key + ' failed: ' + e.stderr);
  }
}

function upload(key, file) {
  const content = fs.readFileSync(file);
  if (exists(key)) {
    const live = aws(['s3', 'cp', 's3://' + BUCKET + '/' + key, '-'], { maxBuffer: 64 * 1024 * 1024 });
    if (!live.equals(content)) throw new Error(key + ' exists with different content; releases never change');
    console.log('already released: ' + key);
    return;
  }
  const type = CONTENT_TYPES[path.extname(file)];
  if (!type) throw new Error('no content type for ' + file);
  if (DRY_RUN) {
    console.log('would upload ' + key + ' (' + type + ', ' + content.length + ' bytes)');
    return;
  }
  aws(['s3api', 'put-object', '--bucket', BUCKET, '--key', key, '--body', file, '--content-type', type, '--cache-control', CACHE_CONTROL]);
  console.log('uploaded ' + key);
}

// the page goes last, so it never points at assets that are not there yet
const isPage = (file) => (path.basename(file) === 'index.html' ? 1 : 0);
const pageLast = (a, b) => isPage(a) - isPage(b);

function promote(build) {
  if (!/^[0-9a-f]{8}$/.test(build)) throw new Error('--promote needs an 8-character build id');
  const from = GAME_PREFIX + build + '/';
  const listed = aws(['s3api', 'list-objects-v2', '--bucket', BUCKET, '--prefix', from, '--query', 'Contents[].Key', '--output', 'json']);
  const keys = JSON.parse(listed.toString()) || [];
  if (!keys.includes(from + 'index.html')) throw new Error('no release ' + build + ': upload it first');
  for (const key of keys.sort(pageLast)) {
    const to = LIVE_PREFIX + key.slice(from.length);
    const type = CONTENT_TYPES[path.extname(key)];
    if (!type) throw new Error('no content type for ' + key);
    if (DRY_RUN) {
      console.log('would copy ' + key + ' -> ' + to);
      continue;
    }
    aws(['s3api', 'copy-object', '--bucket', BUCKET, '--copy-source', BUCKET + '/' + key, '--key', to,
      '--metadata-directive', 'REPLACE', '--content-type', type, '--cache-control', LIVE_CACHE_CONTROL]);
    console.log('copied ' + key + ' -> ' + to);
  }
  console.log('live: ' + ASSETS_URL + LIVE_PREFIX + 'index.html (build ' + build + ')');
}

if (PROMOTE) {
  promote(PROMOTE);
  process.exit(0);
}

function filesUnder(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : [full];
  });
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'catapult-release-'));
try {
  execFileSync(process.execPath, [path.join(ROOT, 'tools/build.mjs'), '--out=' + tmp], { stdio: 'inherit' });
  const html = fs.readFileSync(path.join(tmp, 'index.html'), 'utf8');
  const build = /<meta name="build" content="([0-9a-f]+)">/.exec(html)[1];
  const prefix = GAME_PREFIX + build + '/';
  const files = filesUnder(tmp).sort(pageLast);
  for (const file of files) upload(prefix + path.relative(tmp, file).split(path.sep).join('/'), file);
  console.log('game: ' + ASSETS_URL + prefix + 'index.html   (make it live: npm run promote ' + build + ')');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

const dogTag = '<script src="santa-dog.js"';
const frameTemplate = fs.readFileSync(path.join(ROOT, 'santa-dog/frame.html'), 'utf8');
if (frameTemplate.split(dogTag).length !== 2) throw new Error('santa-dog/frame.html: expected one ' + dogTag + ' tag');
// inline code must not close its own tag early
const dogCode = fs.readFileSync(path.join(ROOT, 'santa-dog/santa-dog.js'), 'utf8').replace(/<\/(script)/gi, '<\\/$1');
const frame = frameTemplate.replace(/<script src="santa-dog\.js"([^>]*)><\/script>/, (m, attrs) => '<script' + attrs + '>\n' + dogCode + '\n</script>');
const frameTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'santa-dog-release-'));
try {
  const frameFile = path.join(frameTmp, 'frame.html');
  fs.writeFileSync(frameFile, frame);
  const frameKey = 'santa/santa-dog/' + digest('sha256', frame, 'hex').slice(0, 8) + '.html';
  upload(frameKey, frameFile);
  console.log('dog:  ' + ASSETS_URL + frameKey);
} finally {
  fs.rmSync(frameTmp, { recursive: true, force: true });
}
