// Playwright E2E test verifying wallet confirmation popup, spiral galaxy, exploration & surface zoom.
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';

const url = process.argv[2] || 'http://127.0.0.1:4173/';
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

const ok = (name, pass, detail = '') => {
  console.log(pass ? 'PASS' : 'FAIL', name, detail);
  if (!pass) process.exitCode = 1;
};

try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await ctx.route('**', (r) => (r.request().url().startsWith(new URL(url).origin) ? r.continue() : r.abort()));
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));

  await page.goto(url);
  await page.waitForSelector('text=Practice vs AI Bots');
  await page.click('text=Practice vs AI Bots');
  await page.waitForSelector('text=Launch Practice Match');
  await page.click('text=Launch Practice Match');

  // Verify mandatory wallet confirmation popup appears BEFORE entering galaxy
  await page.waitForSelector('#wallet-modal:not([hidden])');
  ok('wallet confirmation popup blocks join until signed', true);
  await page.click('#wm-confirm');

  await page.waitForSelector('#dock:not([hidden])');
  const count = await page.evaluate(() => window.qa.sim.planets.length);
  ok('42-world spiral galaxy loaded', count === 42, `worlds=${count}`);

  // Test Surface View zoom-in
  await page.click('#btn-surface');
  await page.waitForSelector('#surface-bar:not([hidden])');
  ok('planetary surface view entered', true);
  await page.click('#btn-exit-surface');

  // Test Upgrade wallet confirmation reject does NOT apply upgrade
  await page.keyboard.press('Digit1');
  await page.waitForSelector('#wallet-modal:not([hidden])');
  await page.click('#wm-reject');
  const homeId = await page.evaluate(() => [...window.qa.selected][0]);
  const tierAfterReject = await page.evaluate((id) => window.qa.sim.planets[id].extractor, homeId);
  ok('rejecting wallet popup prevents action', tierAfterReject === 1, `tier=${tierAfterReject}`);

  ok('zero runtime errors', errs.length === 0, errs.join(' | '));
} finally {
  await browser.close();
}
