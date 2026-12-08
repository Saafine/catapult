#!/usr/bin/env node
// Freeze the current game as a pinned release that a host page can embed by hash:
//   builds/<build>/index.html   the single-file build (tools/build.mjs), never changed or deleted afterwards
// Prints the URL and the SHA-256 the host checks before running it. The host loads the file into a sandboxed
// iframe (srcdoc) with <base href> at the site root, so the music comes from the live assets/music/ folder and is
// not copied per release (audio can't run code, so it doesn't need pinning).
//   node tools/release.mjs
// Commit builds/<build>/ and push; GitHub Pages then serves it next to the live game.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGES_URL = 'https://saafine.github.io/catapult/';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'catapult-release-'));
try {
  execFileSync(process.execPath, [path.join(ROOT, 'tools/build.mjs'), '--out=' + tmp], { stdio: 'inherit' });
  const html = fs.readFileSync(path.join(tmp, 'index.html'));
  const build = /<meta name="build" content="([0-9a-f]+)">/.exec(html.toString('utf8'))[1];
  const rel = 'builds/' + build + '/index.html';
  const dest = path.join(ROOT, rel);
  if (fs.existsSync(dest)) {
    if (!fs.readFileSync(dest).equals(html)) throw new Error(rel + ' exists with different content; releases never change');
    console.log('already released: ' + rel);
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, html);
    console.log('released ' + rel);
  }
  console.log('url:    ' + PAGES_URL + rel);
  console.log('sha256: ' + crypto.createHash('sha256').update(html).digest('hex'));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
