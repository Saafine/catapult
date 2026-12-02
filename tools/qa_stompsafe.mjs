// QA: is a SPACE stomp the game allows near a hole really safe? (sweep dogs x speed x offset x hole width)
// allowedSplat = stomps SPACE allowed whose (input-free) bounce later came down in the hole: slow, short bounces next to wide holes; the HOP! cue shows on that bounce so a player can flap out.
import { chromium } from 'playwright';
const b = await chromium.launch({ channel: 'chrome' });
const page = await b.newPage();
await page.goto(new URL('../index.html', import.meta.url).href);
await page.waitForFunction(() => window.DL && DL.Game && DL.Game.state === 'title' && DL.debug);
const r = await page.evaluate(() => {
  const D = DL.debug, G = DL.Game, out = [];
  let allowedSplat = 0, allowed = 0, blocked = 0;
  for (const dog of DL.Dogs.list.map((d) => d.id)) for (const vx of [150, 250, 400, 700, 1100]) for (const off of [-400, -250, -150, -80, -40, 0, 60, 150, 300]) for (const w of [170, 240, 500]) {
    D.startRun({ dog, seed: 5, power: 0.86, jumpQuality: 'perfect' });
    D.fastForward(6, () => G.state === 'flight');
    D.teleport({ x: 200000, y: 280, vx, vy: -400 }); D.clearObjects(); D.setPlayer({ stamina: 100, stomping: false, flapCd: 0, chain: 0 });
    // stomp touchdown from y 280 at STOMP_VY ~ 0.16 s
    const t = 280 / 1700, xs = 200000 + vx * t;
    D.spawn('hole', xs - off + w / 2, 0, { w }); // off<0: stomp touchdown |off| u before the hole's near edge; off>=0: inside it
    G.step(DL.CFG.STEP);
    DL.Input.press('action'); G.step(DL.CFG.STEP);
    const st = G.world.player.stomping;
    if (st) allowed++; else blocked++;
    // run until 2nd ground contact or 4 s
    D.fastForward(5, () => G.state !== 'flight' || G.world.player.onGround);
    const splat = G.state !== 'flight' && G.world.result && G.world.result.ending === 'splat';
    if (st && splat) { allowedSplat++; out.push({ dog, vx, off, w }); }
  }
  return { allowed, blocked, allowedSplat, out: out.slice(0, 20) };
});
console.log(JSON.stringify(r));
await b.close();
