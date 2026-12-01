import { chromium } from 'playwright';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errs = []; page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href);
await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title');
await page.evaluate(() => { DL.debug.skipTo('flight', { t: 0.4 }); DL.debug.autopilot(true); });
for (const [w, h] of [[800, 600], [1920, 1080], [390, 844], [2560, 1080], [1280, 720]]) {
  await page.setViewportSize({ width: w, height: h }); await sleep(700);
  await page.screenshot({ path: path.join(ROOT, 'tools/shots/qa-resize-' + w + 'x' + h + '.png') });
}
// long autopilot session: heap + object/particle growth
const m0 = await page.evaluate(() => performance.memory ? performance.memory.usedJSHeapSize : 0);
for (let i = 0; i < 6; i++) {
  await page.evaluate(() => { if (DL.Game.state !== 'flight') DL.debug.skipTo('flight', { t: 0.3, dog: DL.Dogs.list[Math.floor(Math.random() * 5)].id }); DL.debug.autopilot(true); DL.debug.setTimeScale(4); });
  await sleep(5000);
}
const st = await page.evaluate(() => ({ heap: performance.memory ? performance.memory.usedJSHeapSize : 0, fx: DL.FX.stats(), objs: DL.Game.world.objects.length, log: DL.debug.eventLog.length, render: DL.Game.renderErrors || 0, fps: DL.Loop.fps }));
console.log('heap MB', (m0 / 1e6).toFixed(1), '->', (st.heap / 1e6).toFixed(1), JSON.stringify(st));
console.log('errors', errs);
await browser.close();
