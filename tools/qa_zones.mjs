// QA: visual + behavioural checks for arctic wind / chinook readability, boost lanes and stomp chains.
//   node tools/qa_zones.mjs [--w=1280 --h=720]   screenshots -> tools/shots/zones-*.png
import { chromium } from 'playwright';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(ROOT, 'tools', 'shots');
const args = process.argv.slice(2);
const flag = (n, d) => { const a = args.find((x) => x.startsWith('--' + n + '=')); return a ? +a.slice(n.length + 3) : d; };
const W = flag('w', 1280), H = flag('h', 720);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: W, height: H } });
const errs = [], fails = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', (e) => errs.push(e.message));
const check = (c, m) => { if (!c) { fails.push(m); console.log('  CHECK FAILED: ' + m); } };
await page.goto(pathToFileURL(path.join(ROOT, 'index.html')).href);
await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title' && DL.debug);
const shot = async (n) => { await page.screenshot({ path: path.join(SHOTS, 'zones-' + n + '.png') }); console.log('  shot tools/shots/zones-' + n + '.png'); };
const freeze = () => page.evaluate(() => DL.debug.setTimeScale(0.0001));
const run = () => page.evaluate(() => DL.debug.setTimeScale(1));

// 1. arctic wind approaching at low altitude (normal zoom)
await page.evaluate(() => { const D = DL.debug; D.setSeed(11); D.teleport({ x: 30000, y: 1500, vx: 1500, vy: 0 }); D.clearObjects(); D.spawn('wind', 31700, 1500); D.setPlayer({ stamina: 100 }); });
await sleep(250); await freeze(); await sleep(300); await shot('wind-near'); await run();
// 2. arctic wind seen from far away, zoomed out high up
await page.evaluate(() => { const D = DL.debug; D.teleport({ x: 60000, y: 5200, vx: 3600, vy: 0 }); D.clearObjects(); D.spawn('wind', 62600, 4300); D.setPlayer({ stamina: 100, wings: 10 }); });
await sleep(300); await freeze(); await sleep(300); await shot('wind-far'); await run();
// 3. arctic wind just beyond the right edge -> edge cue
await page.evaluate(() => { const D = DL.debug; D.teleport({ x: 90000, y: 1500, vx: 1500, vy: 0 }); D.clearObjects(); D.spawn('wind', 93400, 1500); D.setPlayer({ stamina: 100 }); });
await sleep(150); await freeze(); await sleep(300); await shot('wind-edge'); await run();
// 4. chinook ahead, low and zoomed out
await page.evaluate(() => { const D = DL.debug; D.teleport({ x: 120000, y: 700, vx: 1500, vy: 0 }); D.clearObjects(); D.spawn('chinook', 121300, 0); D.setPlayer({ stamina: 100 }); });
await sleep(250); await freeze(); await sleep(300); await shot('chinook-near'); await run();
await page.evaluate(() => { const D = DL.debug; D.teleport({ x: 150000, y: 3800, vx: 3600, vy: 0 }); D.clearObjects(); D.spawn('chinook', 152400, 0); D.setPlayer({ stamina: 100, wings: 10 }); });
await sleep(300); await freeze(); await sleep(300); await shot('chinook-far'); await run();
// 5. chinook top reached: the real arch cloud
await page.evaluate(() => { const D = DL.debug; D.teleport({ x: 180000, y: 8700, vx: 1200, vy: 300 }); D.clearObjects(); D.spawn('chinook', 180900, 0); D.setPlayer({ stamina: 100, wings: 10 }); });
await sleep(250); await freeze(); await sleep(300); await shot('chinook-arch'); await run();

// 6. boost lane: real director spawn above the clouds; follow it with flaps and get the rocket
await page.evaluate(() => {
  const D = DL.debug; D.setSeed(5); D.startRun({ dog: 'maple', power: 0.86, jumpQuality: 'perfect' });
  D.fastForward(15, () => DL.Game.state === 'flight');
  D.teleport({ x: 40000, y: 3600, vx: 1900, vy: 300 }); D.clearObjects(true);
  DL.Game.world.objects = DL.Game.world.objects.filter((o) => o.type !== 'rocket' && o.type !== 'storm' && o.type !== 'wind' && o.type !== 'sleigh');
  const L = DL.Game.world.lanes; L.armed = true; L.n = 1; L.nextX = 0;
  window.__lane = [];
  DL.events.on('boostLane', (e) => window.__lane.push(e));
  D.setPlayer({ stamina: 100 });
});
await page.waitForFunction(() => window.__lane.length > 0, null, { timeout: 4000 });
let lane = await page.evaluate(() => window.__lane[0]);
console.log('  lane spawned', JSON.stringify(lane));
await page.waitForFunction(() => { const p = DL.Game.world.player; const L = DL.Game.world.objects.find((o) => o.type === 'lane'); return L && p.x > L.pts[0][0] - 1400; }, null, { timeout: 5000 });
await freeze(); await sleep(300); await shot('lane'); await run();
// follow the lane like a player: flap when sinking below the next lane gift
const t0 = Date.now();
while (Date.now() - t0 < 6000) {
  const s = await page.evaluate(() => {
    const w = DL.Game.world, p = w.player; let t = null;
    for (const o of w.objects) if (o.lane && !o.used && o.x - p.x > 100 && (!t || o.x < t.x)) t = o;
    return { y: p.y, vy: p.vy, vx: p.vx, x: p.x, ty: t ? t.y : null, tx: t ? t.x : null, boost: p.boost ? p.boost.kind : null, hit: w.lanes.hit };
  });
  if (s.hit > 0 || s.ty == null) break;
  const tt = Math.min(0.35, (s.tx - s.x) / Math.max(300, s.vx));
  if (s.y + s.vy * tt < s.ty - 30 && s.vy < 450) await page.keyboard.press('Space');
  await sleep(40);
}
const hit = await page.evaluate(() => ({ hit: DL.Game.world.lanes.hit, boost: DL.Game.world.player.boost && DL.Game.world.player.boost.kind, presents: DL.Game.world.stats.presents }));
console.log('  lane result', JSON.stringify(hit));
check(hit.hit === 1, 'followed the boost lane and got its ' + lane.kind);
await sleep(200); await shot('lane-boost');

// 7. stomp chain: drop from height, keep stomping, check the multiplier grows and the badge shows
await page.evaluate(() => {
  const D = DL.debug; D.teleport({ x: 300000, y: 900, vx: 1600, vy: -200 }); D.clearObjects();
  window.__ch = []; DL.events.on('stompLand', (e) => window.__ch.push([e.chain, +e.mult.toFixed(2), Math.round(DL.Game.world.player.vx)]));
  D.setPlayer({ stamina: 100 });
});
const t1 = Date.now();
let shotChain = false;
while (Date.now() - t1 < 12000) {
  const s = await page.evaluate(() => ({ zone: DL.Game.world.player.inStompZone, chain: DL.Game.world.player.chain || 0, st: DL.Game.state, y: DL.Game.world.player.y }));
  if (s.st !== 'flight') break;
  if (s.zone) await page.keyboard.press('ArrowDown');
  if (s.chain >= 2 && !shotChain && s.y > 120) { await freeze(); await sleep(250); await shot('chain'); await run(); shotChain = true; }
  if (s.chain >= 4 && shotChain) break;
  await sleep(30);
}
const ch = await page.evaluate(() => window.__ch);
console.log('  stomp chain [chain, mult, vx after]:', JSON.stringify(ch));
check(ch.length >= 3 && ch[2][0] === 3 && ch[2][1] > ch[0][1], 'stomp chain builds a multiplier');
check(shotChain, 'chain badge screenshot taken');

console.log(errs.length ? 'ERRORS ' + JSON.stringify(errs) : 'no console errors', '| render errors', await page.evaluate(() => DL.Game.renderErrors || 0));
await browser.close();
if (errs.length || fails.length) process.exit(1);
