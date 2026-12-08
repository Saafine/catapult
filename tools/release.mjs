#!/usr/bin/env node
// Freeze the current game and santa dog as pinned releases that a host page can embed by hash:
//   builds/<build>/index.html        the single-file game build (tools/build.mjs)
//   builds/santa-dog/<hash>.js       santa-dog/santa-dog.js, named by its own content hash
// Neither is ever changed or deleted afterwards. Prints each URL with the hash the host checks:
//   game: SHA-256 (hex). The host loads it into a sandboxed iframe (srcdoc) with <base href> at the site root, so
//         the music comes from the live assets/music/ folder and is not copied per release (audio can't run code).
//   dog:  Subresource Integrity (sha384-<base64>) for <script integrity="..." crossorigin="anonymous">.
//   node tools/release.mjs
// Commit builds/ and push; GitHub Pages then serves them next to the live game.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGES_URL = 'https://saafine.github.io/catapult/';
const digest = (algo, buf, enc) => crypto.createHash(algo).update(buf).digest(enc);

// write rel once; an existing release must be byte-identical
function freeze(rel, content) {
  const dest = path.join(ROOT, rel);
  if (fs.existsSync(dest)) {
    if (!fs.readFileSync(dest).equals(content)) throw new Error(rel + ' exists with different content; releases never change');
    console.log('already released: ' + rel);
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content);
    console.log('released ' + rel);
  }
  console.log('  url: ' + PAGES_URL + rel);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'catapult-release-'));
try {
  execFileSync(process.execPath, [path.join(ROOT, 'tools/build.mjs'), '--out=' + tmp], { stdio: 'inherit' });
  const html = fs.readFileSync(path.join(tmp, 'index.html'));
  const build = /<meta name="build" content="([0-9a-f]+)">/.exec(html.toString('utf8'))[1];
  freeze('builds/' + build + '/index.html', html);
  console.log('  sha256: ' + digest('sha256', html, 'hex'));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

const dog = fs.readFileSync(path.join(ROOT, 'santa-dog/santa-dog.js'));
freeze('builds/santa-dog/' + digest('sha256', dog, 'hex').slice(0, 8) + '.js', dog);
console.log('  integrity: sha384-' + digest('sha384', dog, 'base64'));
