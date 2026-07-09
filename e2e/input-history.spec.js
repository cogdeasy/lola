// E2E: Feature 8 — input history recall with ArrowUp/ArrowDown in #prompt-input.
// Verifies history navigation, draft preservation, multiline caret edge case,
// and persistence across app relaunch (localStorage 'lola-input-history').

const { test, expect } = require('@playwright/test');
const { _electron: electron } = require('playwright');
const path = require('path');
const fs = require('fs');
const os = require('os');

const APP_DIR = path.resolve(__dirname, '..');
const MOCK_DEVIN = path.join(__dirname, 'mock-devin.js');
const SHOTS = path.join(__dirname, 'screenshots');
const USER_DATA_DIR = process.env.LOLA_TEST_UD || '/tmp/lola-ud';

let tmpPackDir;

function launch() {
  return electron.launch({
    args: ['.', '--no-sandbox', `--user-data-dir=${USER_DATA_DIR}`],
    cwd: APP_DIR,
    env: {
      ...process.env,
      LOLA_DEVIN_BIN: process.env.LOLA_DEVIN_BIN || MOCK_DEVIN,
      LOLA_PACK_DIR: tmpPackDir,
    },
  });
}

const input = (page) => page.locator('#prompt-input');

async function ready(app) {
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(800);
  return page;
}

// Send a prompt through the UI and wait for the task to finish (input re-enabled).
async function send(page, text) {
  const el = input(page);
  await el.click();
  await el.fill(text);
  await page.keyboard.press('Enter');
  // Input locks during processing, then unlocks when the mock devin exits.
  await expect(el).toBeDisabled({ timeout: 5000 });
  await expect(el).toBeEnabled({ timeout: 30000 });
  await page.waitForTimeout(200);
}

test.beforeAll(() => {
  tmpPackDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lola-e2e-hist-'));
  fs.writeFileSync(path.join(tmpPackDir, 'pack.json'), JSON.stringify({
    version: 1, pups: {}, hunts: {}, scents: {}, bones: {}, barks: [],
    stats: { totalScentsCompleted: 0, totalHunts: 0, totalBarks: 0 },
  }));
  // Start from a clean localStorage so history begins empty.
  try { fs.rmSync(USER_DATA_DIR, { recursive: true, force: true }); } catch {}
  fs.mkdirSync(SHOTS, { recursive: true });
});

test.afterAll(() => {
  try { fs.rmSync(tmpPackDir, { recursive: true, force: true }); } catch {}
});

test('Feature 8: input history recall, draft, multiline edge', async () => {
  const app = await launch();
  const page = await ready(app);
  const el = input(page);

  // ── Seed history: send 'one' then 'two' ────────────────────────────
  await send(page, 'one');
  await send(page, 'two');

  // Verify persisted to localStorage
  const stored = await page.evaluate(() => localStorage.getItem('lola-input-history'));
  expect(JSON.parse(stored)).toEqual(['one', 'two']);

  // ── History navigation with empty input ────────────────────────────
  await el.click();
  await el.fill('');
  await expect(el).toHaveValue('');

  await page.keyboard.press('ArrowUp');
  await expect(el).toHaveValue('two');   // most recent first

  await page.keyboard.press('ArrowUp');
  await expect(el).toHaveValue('one');   // older

  await page.keyboard.press('ArrowUp');
  await expect(el).toHaveValue('one');   // clamps at oldest

  await page.keyboard.press('ArrowDown');
  await expect(el).toHaveValue('two');

  await page.keyboard.press('ArrowDown');
  await expect(el).toHaveValue('');      // back to empty draft
  await page.screenshot({ path: path.join(SHOTS, 'hist-01-nav.png') });

  // ── Draft preservation: unsent text is restored ────────────────────
  await el.click();
  await el.fill('my draft');
  // caret at end; ArrowUp from a single-line at pos 0 requires caret at start
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowUp');
  await expect(el).toHaveValue('two');
  await page.keyboard.press('ArrowDown');
  await expect(el).toHaveValue('my draft');
  await page.screenshot({ path: path.join(SHOTS, 'hist-02-draft.png') });

  // Reset to empty, pos back to -1
  await el.fill('');

  // ── Multiline caret edge: ArrowUp mid-text moves caret, not history ─
  await el.click();
  await el.fill('line1\nline2');   // caret ends on line2
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowUp'); // should move caret to line1, NOT recall history
  await expect(el).toHaveValue('line1\nline2');
  await page.screenshot({ path: path.join(SHOTS, 'hist-03-multiline.png') });

  // Give Chromium's localStorage commit timer a chance to flush before quit,
  // so the relaunch test sees the persisted history.
  await el.fill('');
  await page.waitForTimeout(3000);
  await app.close();
});

test('Feature 8: history survives relaunch', async () => {
  const app = await launch();
  const page = await ready(app);
  const el = input(page);

  const stored = await page.evaluate(() => localStorage.getItem('lola-input-history'));
  expect(JSON.parse(stored)).toEqual(['one', 'two']);

  await el.click();
  await el.fill('');
  await page.keyboard.press('ArrowUp');
  await expect(el).toHaveValue('two');
  await page.keyboard.press('ArrowUp');
  await expect(el).toHaveValue('one');
  await page.screenshot({ path: path.join(SHOTS, 'hist-04-relaunch.png') });

  await app.close();
});
