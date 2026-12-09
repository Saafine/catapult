#!/usr/bin/env node
// Build a deployable copy of the game with as few files as is sensible:
//   dist/index.html                              the whole game: style.css + every script inlined
//   dist/assets/music/valkyries-milman-2022.<hash>.ogg  the background track (3.8 MB: kept as a file, streamed by <audio>)
//   dist/assets/music/CREDITS.<hash>.md                 its CC BY 3.0 credit
// Assets are named by their content hash and the page refers to those names, so a host can cache them forever
// and only index.html needs revalidating.
// Each script stays its own inline <script>, in index.html's order, so the page behaves exactly as the
// multi-file one (separate classic scripts: a throw in one doesn't stop the next, 'use strict' stays per file).
// <meta name="build"> is the hash of the output, so DL.Update's newer-build check keeps working on the built page.
// No dependencies; no minification (the sources stay readable in the browser's dev tools).
//   node tools/build.mjs [--out=dist]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outArg = process.argv.find((a) => a.startsWith('--out='));
const OUT = path.resolve(ROOT, outArg ? outArg.slice(6) : 'dist');
const ASSETS = ['assets/music/valkyries-milman-2022.ogg', 'assets/music/CREDITS.md'];

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
// inline code must not close its own tag early
const safe = (code, tag) => code.replace(new RegExp('</(' + tag + ')', 'gi'), '<\\/$1');

let html = read('index.html');
let scripts = 0, styles = 0;
html = html.replace(/<link rel="stylesheet" href="([^"?]+)(?:\?[^"]*)?">/g, (m, rel) => {
  styles++;
  return '<style>\n' + safe(read(rel), 'style') + '\n</style>';
});
html = html.replace(/<script src="([^"?]+)(?:\?[^"]*)?"><\/script>/g, (m, rel) => {
  scripts++;
  return '<script>/* ' + rel + ' */\n' + safe(read(rel), 'script') + '\n</script>';
});
if (/<script src=|<link rel="stylesheet"/.test(html)) throw new Error('index.html: a script / stylesheet tag was not inlined');
html = html.replace(/\n\s*<!-- Load order matters[^\n]*-->/, '');
const hashedName = (rel) => {
  const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex').slice(0, 8);
  const ext = path.extname(rel);
  return rel.slice(0, -ext.length) + '.' + hash + ext;
};
const assets = ASSETS.map((rel) => ({ rel, out: hashedName(rel) }));
for (const a of assets) html = html.split(a.rel).join(a.out);
if (!html.includes(assets[0].out)) throw new Error('index.html: no reference to ' + assets[0].rel);
const build = crypto.createHash('sha1').update(html.replace(/<meta name="build" content="[0-9a-f]*">/, '')).digest('hex').slice(0, 8);
html = html.replace(/<meta name="build" content="[0-9a-f]*">/, '<meta name="build" content="' + build + '">');

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'index.html'), html);
for (const a of assets) {
  fs.mkdirSync(path.dirname(path.join(OUT, a.out)), { recursive: true });
  fs.copyFileSync(path.join(ROOT, a.rel), path.join(OUT, a.out));
}
const kb = (n) => (n / 1024).toFixed(0) + ' KB';
console.log('built ' + path.relative(ROOT, OUT) + '/ (build ' + build + '): index.html ' + kb(Buffer.byteLength(html)) +
  ' (' + scripts + ' scripts + ' + styles + ' stylesheet inlined), ' + ASSETS.length + ' assets');
