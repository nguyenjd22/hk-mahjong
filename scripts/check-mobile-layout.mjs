import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const PORT = 3098;
const CDP_PORT = 9234;
const BASE_URL = `http://localhost:${PORT}`;
const OUT_DIR = process.env.SCREENSHOT_DIR || '/tmp/hk-mahjong-screenshots';
fs.mkdirSync(OUT_DIR, { recursive: true });

async function waitForUrl(url, timeoutMs = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function launchBrowser() {
  // Try native Playwright Chromium first; fall back to WSL -> Windows Chrome via CDP
  try {
    const browser = await chromium.launch();
    return { browser, cleanup: async () => browser.close() };
  } catch {
    const winChrome = '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe';
    if (!fs.existsSync(winChrome)) throw new Error('No Chromium/Chrome binary available');

    const chromeProc = spawn(
      winChrome,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        `--remote-debugging-port=${CDP_PORT}`,
        '--user-data-dir=C:\\Users\\jdngu\\AppData\\Local\\Temp\\pw-mahjong-cdp',
      ],
      { stdio: 'ignore' }
    );

    await waitForUrl(`http://127.0.0.1:${CDP_PORT}/json/version`);
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`);
    return {
      browser,
      cleanup: async () => {
        await browser.close().catch(() => {});
        chromeProc.kill();
      },
    };
  }
}

async function auditViewport(page, name, width, height, minDiscardHeight) {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(250);

  const screenshotPath = path.join(OUT_DIR, `${name}.png`);
  await page.screenshot({ path: screenshotPath });

  const report = await page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const docScrollW = document.documentElement.scrollWidth;
    const docScrollH = document.documentElement.scrollHeight;

    const rectOf = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        top: Math.round(r.top),
        bottom: Math.round(r.bottom),
        left: Math.round(r.left),
        right: Math.round(r.right),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
    };

    const handTiles = [...document.querySelectorAll('.hand-tiles .mj-tile-hand')].map((el) => {
      const r = el.getBoundingClientRect();
      return {
        left: Math.round(r.left),
        right: Math.round(r.right),
        top: Math.round(r.top),
        bottom: Math.round(r.bottom),
        w: Math.round(r.width),
        h: Math.round(r.height),
      };
    });

    const clippedHandTiles = handTiles.filter(
      (t) => t.left < 0 || t.right > vw + 1 || t.top < 0 || t.bottom > vh + 1
    );

    return {
      vw,
      vh,
      docScrollW,
      docScrollH,
      header: rectOf('.table-header'),
      seats: rectOf('.seats-bar'),
      discard: rectOf('.discard-pond'),
      hand: rectOf('.hand-area'),
      handTileCount: handTiles.length,
      sampleTileSize: handTiles[0] ? `${handTiles[0].w}x${handTiles[0].h}` : 'none',
      clippedHandTileCount: clippedHandTiles.length,
    };
  });

  console.log(`\n=== ${name} (${width}x${height}) ===`);
  console.log(JSON.stringify(report, null, 2));
  console.log(`Screenshot: ${screenshotPath}`);

  const failures = [];
  if (report.docScrollW > report.vw) {
    failures.push(`Horizontal overflow: scrollWidth=${report.docScrollW} > vw=${report.vw}`);
  }
  if (report.docScrollH > report.vh) {
    failures.push(`Vertical overflow: scrollHeight=${report.docScrollH} > vh=${report.vh}`);
  }
  if (report.clippedHandTileCount > 0) {
    failures.push(`${report.clippedHandTileCount} hand tiles clipped outside viewport`);
  }
  if (!report.discard || report.discard.height < minDiscardHeight) {
    failures.push(
      `Discard pond too cramped: height=${report.discard?.height ?? 0}px < min ${minDiscardHeight}px`
    );
  }
  return failures;
}

const serverProc = spawn('node', ['server/dist/index.js'], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: 'pipe',
});

let cleanupBrowser = async () => {};
try {
  await waitForUrl(`${BASE_URL}/health`);
  const { browser, cleanup } = await launchBrowser();
  cleanupBrowser = cleanup;

  const contexts = await Promise.all([
    browser.newContext(),
    browser.newContext(),
    browser.newContext(),
    browser.newContext(),
  ]);
  const pages = await Promise.all(contexts.map((c) => c.newPage()));

  await pages[0].goto(BASE_URL);
  await pages[0].fill('input[placeholder="e.g. Alex"]', 'Alex');
  await pages[0].click('button:has-text("Create New Room")');
  await pages[0].waitForSelector('.invite-box code');
  const inviteUrl = (await pages[0].textContent('.invite-box code')).trim();

  const names = ['Mom', 'Dad', 'Sis'];
  for (let i = 0; i < 3; i++) {
    await pages[i + 1].goto(inviteUrl);
    await pages[i + 1].fill('input[placeholder="e.g. Alex"]', names[i]);
    await pages[i + 1].click('button:has-text("Join Room")');
    await pages[i + 1].waitForSelector('.player-list');
  }

  await pages[0].click('button:has-text("Start Game")');
  await pages[0].waitForSelector('.hand-tiles .mj-tile-hand');

  // Since seat order is randomized at game start, find whichever player is East (has clickable discard tile)
  let dealerIdx = 0;
  for (let i = 0; i < 4; i++) {
    const clickableCount = await pages[i].locator('.hand-tiles .mj-tile-clickable').count();
    if (clickableCount > 0) {
      dealerIdx = i;
      break;
    }
  }
  await pages[dealerIdx].locator('.hand-tiles .mj-tile-clickable').first().click();
  await pages[dealerIdx].waitForTimeout(250);

  // Find whichever player now has the Draw Tile button (next seat after dealer)
  let nextIdx = (dealerIdx + 1) % 4;
  for (let i = 0; i < 4; i++) {
    if ((await pages[i].locator('button:has-text("Draw Tile")').count()) > 0) {
      nextIdx = i;
      break;
    }
  }

  // Audit next player's view (has Draw Tile button!) across iPhone AND Samsung viewports
  const iphoneLand = await auditViewport(pages[nextIdx], 'iphone-landscape', 844, 340, 80);
  const iphonePort = await auditViewport(pages[nextIdx], 'iphone-portrait', 390, 740, 140);
  const samsungLand = await auditViewport(pages[nextIdx], 'samsung-landscape', 740, 300, 70);
  const samsungPort = await auditViewport(pages[nextIdx], 'samsung-portrait', 360, 640, 120);

  const allFailures = [...iphoneLand, ...iphonePort, ...samsungLand, ...samsungPort];
  if (allFailures.length > 0) {
    console.error('\nLAYOUT ASSERTIONS FAILED:\n - ' + allFailures.join('\n - '));
    process.exitCode = 1;
  } else {
    console.log('\nALL MOBILE LAYOUT ASSERTIONS PASSED!');
  }
} finally {
  await cleanupBrowser();
  serverProc.kill();
}
