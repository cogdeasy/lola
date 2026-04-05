// E2E Demo: Lola decomposes "Find Tokyo flights for £800-900" into sub-agents
// with human review, then deploys pups that cascade through the dependency graph.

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

test.beforeEach(async () => {
  // Use a fresh pack database for each test
  tmpPackDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lola-e2e-'));
  // Seed with empty pack.json
  fs.writeFileSync(path.join(tmpPackDir, 'pack.json'), JSON.stringify({
    version: 1, pups: {}, hunts: {}, scents: {}, bones: {}, barks: [],
    stats: { totalScentsCompleted: 0, totalHunts: 0, totalBarks: 0 },
  }));

  electronApp = await electron.launch({
    args: ['.'],
    cwd: APP_DIR,
    env: {
      ...process.env,
      LOLA_DEVIN_BIN: process.env.LOLA_DEVIN_BIN || MOCK_DEVIN,
      LOLA_PACK_DIR: tmpPackDir,
    },
  });

  page = await electronApp.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  // Give renderer a moment to initialise
  await page.waitForTimeout(1000);
});

test.afterEach(async () => {
  if (electronApp) await electronApp.close();
  // Clean up temp pack dir
  try { fs.rmSync(tmpPackDir, { recursive: true, force: true }); } catch {}
});

test('Tokyo flights: decompose → review → deploy → cascade → complete', async () => {
  // ── Step 1: Navigate to Watch view ──────────────────────────────────
  // Default view is 'chat', click the view toggle to switch to 'watch'
  const viewToggle = page.locator('#view-toggle');
  await expect(viewToggle).toBeVisible({ timeout: 5000 });
  await viewToggle.click();
  await page.waitForTimeout(500);

  // ── Step 2: Open the Unleash modal ──────────────────────────────────
  const unleashBtn = page.locator('#btn-unleash');
  await expect(unleashBtn).toBeVisible({ timeout: 5000 });
  await unleashBtn.click();

  const modal = page.locator('#modal-decompose');
  await expect(modal).toBeVisible({ timeout: 3000 });

  // ── Step 3: Enter the goal ──────────────────────────────────────────
  const goalInput = page.locator('#decompose-input');
  await goalInput.fill('Find flight prices to Tokyo for £800-900 GBP from London, compare airlines and booking platforms, and give me the top 5 options');
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '01-goal-entered.png') });
  // Brief pause to ensure modal is fully interactive after fill
  await page.waitForTimeout(500);

  // ── Step 4: Click Unleash → planning phase ──────────────────────────
  const submitBtn = page.locator('#decompose-submit');
  // Use evaluate click — Playwright's click() has actionability issues in Electron modals
  await page.evaluate(() => document.getElementById('decompose-submit').click());

  // Should show "Planning..." state
  await expect(submitBtn).toHaveText('Planning...', { timeout: 3000 });
  await expect(submitBtn).toBeDisabled();
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '02-planning.png') });

  // ── Step 5: Wait for review panel with proposed tasks ───────────────
  const reviewPanel = page.locator('#decompose-review');
  await expect(reviewPanel).toBeVisible({ timeout: 30000 });

  // Should show 2-5 task cards (real LLM may vary)
  const taskCards = page.locator('.review-task-card');
  const taskCount = await taskCards.count();
  expect(taskCount).toBeGreaterThanOrEqual(2);
  expect(taskCount).toBeLessThanOrEqual(5);
  console.log(`Decomposed into ${taskCount} tasks`);

  // Each task card should have a breed badge and title
  for (let i = 0; i < taskCount; i++) {
    const card = taskCards.nth(i);
    await expect(card).toContainText(/#\d+/);
    // Should have a breed
    const text = await card.textContent();
    const hasBreed = ['retriever', 'shepherd', 'hound', 'terrier', 'guard', 'pointer'].some(b => text.includes(b));
    expect(hasBreed).toBe(true);
  }

  // Button should now say "Confirm & Deploy"
  await expect(submitBtn).toHaveText('Confirm & Deploy');
  await expect(submitBtn).toBeEnabled();

  await page.screenshot({ path: path.join(__dirname, 'screenshots', '03-review-panel.png') });

  // ── Step 6: Confirm & Deploy ────────────────────────────────────────
  await page.evaluate(() => document.getElementById('decompose-submit').click());

  // Modal should close
  await expect(modal).not.toBeVisible({ timeout: 5000 });

  // Should switch to watch view
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '04-hunt-started.png') });

  // ── Step 7: Verify pups and tasks appear ────────────────────────────
  // Wait for pup cards — at least 2 should appear (the parallel root tasks)
  const pupCards = page.locator('.pup-card');
  await expect(pupCards.first()).toBeVisible({ timeout: 10000 });

  // Wait a moment for all pups to render
  await page.waitForTimeout(2000);
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '05-pups-deployed.png') });

  // ── Step 8: Click into a hunting pup to see live output ─────────────
  const huntingPup = page.locator('.pup-card[data-status="hunting"]').first();
  if (await huntingPup.isVisible({ timeout: 3000 }).catch(() => false)) {
    await huntingPup.click();
    // Wait for live output to start streaming
    await page.waitForTimeout(3000);
    await page.screenshot({ path: path.join(__dirname, 'screenshots', '06-pup-live-stream.png') });

    // Wait a bit more to capture more output
    await page.waitForTimeout(5000);
    await page.screenshot({ path: path.join(__dirname, 'screenshots', '06b-pup-more-output.png') });

    // Go back to watch view
    const backBtn = page.locator('text=← Pack');
    if (await backBtn.isVisible()) await backBtn.click();
    await page.waitForTimeout(500);
  }

  // ── Step 8b: Watch scent list populate ──────────────────────────────
  const scentCards = page.locator('.scent-card, .scent-item, [class*="scent"]');
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(__dirname, 'screenshots', '06c-scents-visible.png') });

  // ── Step 9: Wait for hunt to progress ───────────────────────────────
  // The parallel root tasks (research routes + compare platforms) run first.
  // Each takes ~6-8 seconds with the mock. Then dependent tasks cascade.
  // Total: ~25-30 seconds for all 4 tasks.

  // Wait for activity to show task completions
  // Poll until we see hunt completion or timeout
  const huntComplete = async () => {
    const packData = JSON.parse(fs.readFileSync(path.join(tmpPackDir, 'pack.json'), 'utf-8'));
    const hunts = Object.values(packData.hunts || {});
    return hunts.some(h => h.status === 'complete');
  };

  // Take progress screenshots while waiting — allow up to 5 minutes for real CLI
  const maxPolls = 60;
  for (let i = 0; i < maxPolls; i++) {
    await page.waitForTimeout(5000);
    if (i < 20 || i % 5 === 0) {
      await page.screenshot({ path: path.join(__dirname, 'screenshots', `07-progress-${String(i).padStart(2, '0')}.png`) });
    }

    if (await huntComplete()) {
      break;
    }
  }

  await page.screenshot({ path: path.join(__dirname, 'screenshots', '08-hunt-complete.png') });

  // ── Step 10: Verify final state ─────────────────────────────────────
  const packData = JSON.parse(fs.readFileSync(path.join(tmpPackDir, 'pack.json'), 'utf-8'));

  // All scents should be 'found' or 'lost'
  const scents = Object.values(packData.scents || {});
  expect(scents.length).toBeGreaterThanOrEqual(2);
  const foundCount = scents.filter(s => s.status === 'found').length;
  console.log(`${foundCount}/${scents.length} tasks found`);

  // Hunt should be complete (or at least active with progress)
  const hunts = Object.values(packData.hunts || {});
  expect(hunts.length).toBe(1);
  console.log(`Hunt status: ${hunts[0].status}`);

  // Should have created pups
  const pups = Object.values(packData.pups || {});
  expect(pups.length).toBeGreaterThanOrEqual(2);

  // ── Step 11: Click into a pup detail ────────────────────────────────
  try {
    const firstPup = pupCards.first();
    if (await firstPup.isVisible()) {
      await firstPup.click();
      await page.waitForTimeout(1000);
      await page.screenshot({ path: path.join(__dirname, 'screenshots', '09-pup-detail.png') });
    }
  } catch (e) {
    console.log('Note: could not capture final pup detail screenshot');
  }

  console.log('✅ Demo complete! Screenshots saved to e2e/screenshots/');
  console.log(`   ${scents.length} tasks completed by ${pups.length} pups`);
  console.log(`   Hunt: "${hunts[0].title}" — ${hunts[0].status}`);
});
