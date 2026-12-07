// Cache-busting stamps for index.html (GitHub Pages serves everything with max-age=600, and a normal reload
// only revalidates the page itself, not its scripts).
//   node tools/stamp.mjs           rewrite index.html: every local <script src> / <link href> gets ?v=<content hash>,
//                                  and <meta name="build"> gets a hash of all of them (read by DL.Update in core.js)
//   node tools/stamp.mjs --staged  same, but hash the files as staged in git (the pre-commit hook uses this)
//   node tools/stamp.mjs --check   exit 1 if index.html's stamps don't match the files on disk
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INDEX = path.join(ROOT, 'index.html');
const args = process.argv.slice(2);
const staged = args.includes('--staged'), check = args.includes('--check');

const hash = (buf) => crypto.createHash('sha1').update(buf).digest('hex').slice(0, 8);
function read(rel) {
  if (staged) {
    try { return execFileSync('git', ['show', ':' + rel], { cwd: ROOT, maxBuffer: 64 << 20 }); } catch (e) { /* not tracked yet */ }
  }
  return fs.readFileSync(path.join(ROOT, rel));
}

export function stamp(html, readFile = read) {
  const parts = [];
  const out = html.replace(/(<(?:script|link)\b[^>]*?\b(?:src|href)=")([^"?#:]+\.(?:js|css))(?:\?v=[0-9a-f]*)?(")/g, (m, a, rel, b) => {
    const h = hash(readFile(rel));
    parts.push(rel + ':' + h);
    return a + rel + '?v=' + h + b;
  });
  const build = hash(parts.join('\n'));
  const meta = '<meta name="build" content="' + build + '">';
  const withMeta = /<meta name="build" content="[^"]*">/.test(out) ? out.replace(/<meta name="build" content="[^"]*">/, meta) : out.replace(/(<meta charset[^>]*>)/, '$1\n' + meta);
  return { html: withMeta, build, files: parts.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const html = fs.readFileSync(INDEX, 'utf8');
  const r = stamp(html);
  if (check) {
    if (r.html !== html) { console.error('index.html stamps are stale: run node tools/stamp.mjs'); process.exit(1); }
    console.log('index.html stamps OK (build ' + r.build + ', ' + r.files + ' files)');
  } else if (r.html !== html) {
    fs.writeFileSync(INDEX, r.html);
    console.log('index.html stamped (build ' + r.build + ', ' + r.files + ' files)');
  }
}
