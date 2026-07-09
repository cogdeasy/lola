// E2E verification for Feature 18: full-time tooltips on timestamps.
// Asserts message timestamps AND relative timestamps in the activity feed
// and Watch view items (hunt / scent / bone / bark cards) carry a `title`
// attribute containing a full date-time string (year + seconds).

const { test, expect } = require('@playwright/test');
const { _electron: electron } = require('playwright');
const path = require('path');
const fs = require('fs');
const os = require('os');

const APP_DIR = path.resolve(__dirname, '..');
const MOCK_DEVIN = path.join(__dirname, 'mock-devin.js');

let electronApp;
let page;
let tmpPackDir;

const nowIso = () => new Date().toISOString();

// Asserts a tooltip string looks like a full date-time (year + H:MM:SS).
function assertFullTime(title, label) {
  expect(title, `${label}: title present`).toBeTruthy();
  const year = String(new Date().getFullYear());
  expect(title, `${label}: contains year`).toContain(year);
  expect(title, `${label}: contains H:MM:SS`).toMatch(/\d{1,2}:\d{2}:\d{2}/);
}

test.beforeEach(async () => {
  tmpPackDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lola-f18-'));
  const t = nowIso();
  fs.writeFileSync(path.join(tmpPackDir, 'pack.json'), JSON.stringify({
    version: 1,
    pups: {
      pup_a: { id: 'pup_a', name: 'Rex', breed: 'retriever', status: 'hunting', createdAt: t },
    },
    hunts: {
      hunt_a: { id: 'hunt_a', title: 'Find Tokyo flights', status: 'active',
        scents: ['scent_a'], createdAt: t, completedAt: null },
    },
    scents: {
      scent_a: { id: 'scent_a', title: 'Research routes', status: 'trailed',
        dependsOn: [], assignedPup: 'pup_a', createdAt: t, startedAt: t, completedAt: null },
    },
    bones: {
      bone_a: { id: 'bone_a', pupId: 'pup_a', pupName: 'Rex', scentTitle: 'Research routes',
        state: 'partial progress saved', buriedAt: t, dugUp: false },
    },
    barks: [
      { id: 'bark_a', from: 'Rex', to: 'all', message: 'Found 5 routes', timestamp: t, read: false },
    ],
    stats: { totalScentsCompleted: 0, totalHunts: 1, totalBarks: 1 },
  }));

  electronApp = await electron.launch({
    args: ['.', '--no-sandbox'],
    cwd: APP_DIR,
    env: {
      ...process.env,
      LOLA_DEVIN_BIN: process.env.LOLA_DEVIN_BIN || MOCK_DEVIN,
      LOLA_PACK_DIR: tmpPackDir,
    },
  });

  page = await electronApp.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(1000);
});

test.afterEach(async () => {
  if (electronApp) await electronApp.close();
  try { fs.rmSync(tmpPackDir, { recursive: true, force: true }); } catch {}
});

test('Feature 18: full-time tooltips on message + activity + watch timestamps', async () => {
  // ── 1. Chat message timestamp ───────────────────────────────────────
  const input = page.locator('#prompt-input');
  await expect(input).toBeVisible({ timeout: 5000 });
  await input.fill('hello lola');
  await page.locator('#send-btn').click();

  const msgTime = page.locator('.message.user .message-time').first();
  await expect(msgTime).toBeVisible({ timeout: 5000 });
  const msgTitle = await msgTime.getAttribute('title');
  assertFullTime(msgTitle, 'message-time');
  console.log(`message-time title = "${msgTitle}"`);

  // ── 2. Seed an activity-log entry, then reload so it renders ─────────
  await page.evaluate((iso) => {
    localStorage.setItem('lola-activity-log', JSON.stringify([
      { icon: '\uD83D\uDC3E', text: 'Pack recalled', time: iso },
    ]));
  }, nowIso());
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(1000);

  // ── 3. Switch to Watch view ─────────────────────────────────────────
  await page.locator('#view-toggle').click();
  await page.waitForTimeout(1500);

  // Activity feed
  const actTime = page.locator('.activity-item .activity-time').first();
  await expect(actTime).toBeVisible({ timeout: 5000 });
  assertFullTime(await actTime.getAttribute('title'), 'activity-time');
  console.log(`activity-time title = "${await actTime.getAttribute('title')}"`);

  // Hunt card timestamp
  const huntTime = page.locator('.hunt-card .hunt-card-meta span').last();
  await expect(huntTime).toBeVisible({ timeout: 5000 });
  assertFullTime(await huntTime.getAttribute('title'), 'hunt-card time');
  console.log(`hunt time title = "${await huntTime.getAttribute('title')}"`);

  // Scent card timestamp
  const scentTime = page.locator('.scent-card .scent-time').first();
  await expect(scentTime).toBeVisible({ timeout: 5000 });
  assertFullTime(await scentTime.getAttribute('title'), 'scent-card time');
  console.log(`scent time title = "${await scentTime.getAttribute('title')}"`);

  // Bone card timestamp
  const boneTime = page.locator('.bone-card .bone-card-meta').first();
  await expect(boneTime).toBeVisible({ timeout: 5000 });
  assertFullTime(await boneTime.getAttribute('title'), 'bone-card time');
  console.log(`bone time title = "${await boneTime.getAttribute('title')}"`);

  // Bark card timestamp
  const barkTime = page.locator('.bark-card .bark-card-time').first();
  await expect(barkTime).toBeVisible({ timeout: 5000 });
  assertFullTime(await barkTime.getAttribute('title'), 'bark-card time');
  console.log(`bark time title = "${await barkTime.getAttribute('title')}"`);

  console.log('\u2705 Feature 18 verified: all timestamps carry full-time titles');
});
