// Playwright GPU E2E verification for Stellar Conquest (runs via `pnpm e2e`).
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';

const url = process.argv[2] || 'http://127.0.0.1:4173/';
const outDir = process.argv[3] || '';

const systemChrome = [
  process.env.CHROME,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].find((p) => p && existsSync(p));

const browser = await chromium.launch({
  executablePath: systemChrome || undefined,
  args: ['--use-angle=gl', '--enable-gpu', '--ignore-gpu-blocklist'],
});

const errs = [];
const ok = (name, pass, detail = '') => {
  console.log(pass ? 'PASS' : 'FAIL', name, detail);
  if (!pass) process.exitCode = 1;
};

try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  // Keep E2E offline & deterministic so CI/sandbox never hangs on external RPC
  await ctx.route('**', (route) => {
    const reqUrl = route.request().url();
    if (reqUrl.startsWith(new URL(url).origin)) return route.continue();
    return route.abort();
  });

  const page = await ctx.newPage();
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errs.push(m.text().slice(0, 260));
  });

  await page.goto(url);
  await page.waitForSelector('text=Launch Conquest');
  if (outDir) await page.screenshot({ path: `${outDir}/1-title.png` });

  // Open Wallet modal from title screen & verify it renders cleanly
  await page.click('text=Stellar Wallet & Contract');
  await page.waitForSelector('text=Instant Testnet Session Key');
  await page.click('text=Back');

  // Launch match
  await page.click('text=Launch Conquest');
  await page.waitForSelector('#dock:not([hidden])');
  await page.waitForTimeout(500);
  if (outDir) await page.screenshot({ path: `${outDir}/2-galaxy-start.png` });

  // Verify initial homeworld selection & resources
  const initState = await page.evaluate(() => ({
    ledger: window.qa.sim.ledger,
    selected: [...window.qa.selected],
    planets: window.qa.sim.planets.length,
  }));
  ok('galaxy initialized', initState.planets === 18 && initState.selected.length === 1, JSON.stringify(initState));

  // Upgrade Extractor via keyboard hotkey [1]
  await page.keyboard.press('Digit1');
  await page.waitForTimeout(150);
  const extLvl = await page.evaluate(() => window.qa.sim.planets[10].extractor);
  ok('upgrade extractor via key', extLvl === 2, `tier=${extLvl}`);

  // Dispatch fleet using armed Target Mode + real click on projected neighbor planet #3
  await page.click('#btn-target');
  const p3Screen = await page.evaluate(() => {
    const p = window.qa.sim.planets[3].def;
    return window.qa.view.project(p.x, p.y, p.z);
  });
  await page.mouse.move(p3Screen.x, p3Screen.y);
  await page.waitForTimeout(200);
  if (outDir) await page.screenshot({ path: `${outDir}/3-route-preview.png` });
  await page.mouse.click(p3Screen.x, p3Screen.y);
  await page.waitForTimeout(300);

  const fleetCount = await page.evaluate(() => window.qa.sim.fleets.length);
  ok('dispatch fleet by point-and-click', fleetCount >= 1, `fleets=${fleetCount}`);

  // Advance smooth sub-ledger time & confirm fleet moves in real time
  const pos0 = await page.evaluate(() => {
    const f = window.qa.sim.fleets[0];
    return window.qa.view.fleetScreenPos(window.qa.sim, f);
  });
  await page.waitForTimeout(1200);
  const pos1 = await page.evaluate(() => {
    const f = window.qa.sim.fleets[0];
    return f ? window.qa.view.fleetScreenPos(window.qa.sim, f) : null;
  });
  ok(
    'fleet moves smoothly in real time',
    Boolean(pos1) && Math.hypot(pos1.x - pos0.x, pos1.y - pos0.y) > 4,
    pos1 ? `dx=${(pos1.x - pos0.x).toFixed(1)}` : 'arrived',
  );
  if (outDir) await page.screenshot({ path: `${outDir}/4-fleet-in-flight.png` });

  // Pause & resume via Escape
  await page.keyboard.press('Escape');
  await page.waitForSelector('text=Command Paused');
  await page.click('text=Resume Command');
  ok('pause and resume', true);

  ok('zero page/console errors', errs.length === 0, errs.join(' | '));
} finally {
  await browser.close();
}
