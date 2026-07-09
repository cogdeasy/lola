// E2E: Feature 15 — Recall All button kills all hunting pup processes.
const { test, expect } = require('@playwright/test');
const { _electron: electron } = require('playwright');
const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');

const APP_DIR = path.resolve(__dirname, '..');
const MOCK_DEVIN = path.join(__dirname, 'mock-devin.js');
const PACK_DIR = '/tmp/lola-pack';

let electronApp;
let page;

function mockPids() {
  // Only count mock-devin processes belonging to THIS app instance
  // (env contains our LOLA_PACK_DIR) so parallel test runs don't interfere.
  try {
    const out = execSync(`pgrep -f "${MOCK_DEVIN}"`, { encoding: 'utf-8' });
    const pids = out.trim().split('\n').filter(Boolean).map(Number);
    if (process.platform !== 'linux') return pids; // /proc only exists on Linux
    return pids.filter(pid => {
      try {
        const environ = fs.readFileSync(`/proc/${pid}/environ`, 'utf-8');
        return environ.includes(`LOLA_PACK_DIR=${PACK_DIR}`);
      } catch {
        return false;
      }
    });
  } catch {
    return [];
  }
}

test.beforeEach(async () => {
  fs.rmSync(PACK_DIR, { recursive: true, force: true });
  fs.mkdirSync(PACK_DIR, { recursive: true });
  fs.writeFileSync(path.join(PACK_DIR, 'pack.json'), JSON.stringify({
    version: 1, pups: {}, hunts: {}, scents: {}, bones: {}, barks: [],
    stats: { totalScentsCompleted: 0, totalHunts: 0, totalBarks: 0 },
  }));

  electronApp = await electron.launch({
    args: ['.', '--no-sandbox'],
    cwd: APP_DIR,
    env: { ...process.env, LOLA_DEVIN_BIN: MOCK_DEVIN, LOLA_PACK_DIR: PACK_DIR },
  });
  page = await electronApp.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(1000);
});

test.afterEach(async () => {
  if (electronApp) await electronApp.close();
});

test('Recall All stops all hunting pups and kills their processes', async () => {
  // Switch to Watch view
  await page.locator('#view-toggle').click();
  await page.waitForTimeout(500);

  // Unleash a hunt (decompose flow)
  await page.locator('#btn-unleash').click();
  await expect(page.locator('#modal-decompose')).toBeVisible({ timeout: 3000 });
  await page.locator('#decompose-input').fill('Find flight prices to Tokyo for £800-900 GBP from London, compare airlines and booking platforms, and give me the top 5 options');
  const submitBtn = page.locator('#decompose-submit');
  await submitBtn.click();
  await expect(page.locator('#decompose-review')).toBeVisible({ timeout: 30000 });
  await submitBtn.click(); // Confirm & Deploy
  await expect(page.locator('#modal-decompose')).not.toBeVisible({ timeout: 5000 });

  // Wait for hunting pups in UI
  const huntingCards = page.locator('.pup-card[data-status="hunting"]');
  await expect(huntingCards.first()).toBeVisible({ timeout: 10000 });
  await page.waitForTimeout(1500); // let processes spawn and stream

  const pidsBefore = mockPids();
  console.log('Mock devin PIDs while hunting:', pidsBefore);
  expect(pidsBefore.length).toBeGreaterThanOrEqual(1);

  const huntingCountBefore = await huntingCards.count();
  console.log('Hunting pup cards before recall:', huntingCountBefore);
  expect(huntingCountBefore).toBeGreaterThanOrEqual(1);

  await page.screenshot({ path: path.join(__dirname, 'screenshots', 'recall-01-hunting.png') });

  // ── Click Recall All ──
  await page.locator('#btn-recall-all').click();

  // Toast confirmation
  await expect(page.locator('.lola-toast', { hasText: /Recalled \d+ pup/ })).toBeVisible({ timeout: 5000 });
  await page.screenshot({ path: path.join(__dirname, 'screenshots', 'recall-02-toast.png') });

  // Processes actually killed: every PID that was alive while hunting must be gone.
  // (New transient PIDs may appear from the periodic `devin list` poll — ignore those.)
  await page.waitForTimeout(2000);
  const pidsAfter = mockPids();
  console.log('Mock devin PIDs after recall:', pidsAfter);
  const survivors = pidsBefore.filter(pid => pidsAfter.includes(pid));
  console.log('Surviving pre-recall PIDs:', survivors);
  expect(survivors.length).toBe(0);

  // No hunting pups in UI
  await expect(page.locator('.pup-card[data-status="hunting"]')).toHaveCount(0, { timeout: 5000 });

  // Activity entry
  await expect(page.locator('#activity-feed')).toContainText(/Recalled \d+ pup/, { timeout: 5000 });

  // pack.json: no pup left hunting
  const packData = JSON.parse(fs.readFileSync(path.join(PACK_DIR, 'pack.json'), 'utf-8'));
  const pups = Object.values(packData.pups || {});
  expect(pups.length).toBeGreaterThanOrEqual(1);
  const stillHunting = pups.filter(p => p.status === 'hunting');
  console.log('Pup statuses in pack.json:', pups.map(p => `${p.name}:${p.status}`).join(', '));
  expect(stillHunting.length).toBe(0);

  // Recalled scents must be 'cold' (recalled), NOT 'lost'/'found' — the kill
  // must not be treated as a normal task completion.
  const scents = Object.values(packData.scents || {});
  const active = scents.filter(s => s.status === 'trailed' || s.status === 'tracked');
  console.log('Scent statuses:', scents.map(s => `${s.title}:${s.status}`).join(', '));
  expect(active.length).toBe(0);
  const cold = scents.filter(s => s.status === 'cold');
  expect(cold.length).toBeGreaterThanOrEqual(1);

  await page.screenshot({ path: path.join(__dirname, 'screenshots', 'recall-03-after.png') });
});
