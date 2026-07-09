// E2E: Verify Feature 2 — clear chat via #clear-chat button and /clear command.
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

async function launch() {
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
}

test.beforeEach(async () => {
  tmpPackDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lola-clear-'));
  fs.writeFileSync(path.join(tmpPackDir, 'pack.json'), JSON.stringify({
    version: 1, pups: {}, hunts: {}, scents: {}, bones: {}, barks: [],
    stats: { totalScentsCompleted: 0, totalHunts: 0, totalBarks: 0 },
  }));
  await launch();
});

test.afterEach(async () => {
  if (electronApp) await electronApp.close();
  try { fs.rmSync(tmpPackDir, { recursive: true, force: true }); } catch {}
});

async function sendUserMessage(text) {
  const input = page.locator('#prompt-input');
  await input.fill(text);
  await page.locator('#send-btn').click();
  // wait for the user message to render
  await expect(page.locator('#messages .message.user').last()).toContainText(text, { timeout: 5000 });
  // wait for generation to finish (send button visible again, stop hidden)
  await expect(page.locator('#send-btn')).toBeVisible({ timeout: 60000 });
  await expect(page.locator('#stop-btn')).toBeHidden({ timeout: 60000 });
  await page.waitForTimeout(300);
}

test('clear chat via #clear-chat titlebar button', async () => {
  // Send a message so chat is non-empty
  await sendUserMessage('hello lola');
  await page.waitForTimeout(500);

  await expect(page.locator('#messages .message')).not.toHaveCount(0);
  await expect(page.locator('#welcome')).toBeHidden();

  // localStorage should hold history
  let hist = await page.evaluate(() => localStorage.getItem('lola-chat-history'));
  expect(hist && hist.length > 2).toBeTruthy();

  // Click the titlebar clear button
  await page.locator('#clear-chat').click();
  await page.waitForTimeout(300);

  // Messages removed
  await expect(page.locator('#messages .message')).toHaveCount(0);
  // Welcome visible
  await expect(page.locator('#welcome')).toBeVisible();
  // Toast shows
  await expect(page.locator('#toast-container')).toContainText('Chat cleared');
  // localStorage cleared
  hist = await page.evaluate(() => localStorage.getItem('lola-chat-history'));
  expect(hist).toBeNull();

  await page.screenshot({ path: path.join(__dirname, 'screenshots', 'clear-button.png') });

  // Relaunch and confirm empty
  await electronApp.close();
  await launch();
  await expect(page.locator('#messages .message')).toHaveCount(0);
  await expect(page.locator('#welcome')).toBeVisible();
});

test('clear chat mid-stream stays empty after relaunch', async () => {
  // Send a message but clear WHILE Lola is still streaming a response.
  const input = page.locator('#prompt-input');
  await input.fill('mid stream message');
  await page.locator('#send-btn').click();
  await expect(page.locator('#messages .message.user').last()).toContainText('mid stream message', { timeout: 5000 });
  // Do NOT wait for completion — clear immediately while streaming.
  await page.locator('#clear-chat').click();
  await page.waitForTimeout(300);

  await expect(page.locator('#messages .message')).toHaveCount(0);
  await expect(page.locator('#welcome')).toBeVisible();
  await expect(page.locator('#toast-container')).toContainText('Chat cleared');

  // Give any in-flight response time to (incorrectly) re-persist.
  await page.waitForTimeout(4000);
  await expect(page.locator('#messages .message')).toHaveCount(0);
  const hist = await page.evaluate(() => localStorage.getItem('lola-chat-history'));
  expect(hist).toBeNull();

  // Relaunch must stay empty.
  await electronApp.close();
  await launch();
  await expect(page.locator('#messages .message')).toHaveCount(0);
  await expect(page.locator('#welcome')).toBeVisible();
});

test('clear mid-stream then immediately send new message: no ghost "Done", new reply streams', async () => {
  const input = page.locator('#prompt-input');
  await input.fill('first message');
  await page.locator('#send-btn').click();
  await expect(page.locator('#messages .message.user').last()).toContainText('first message', { timeout: 5000 });

  // Clear while streaming, then immediately send a new message.
  await page.locator('#clear-chat').click();
  await input.fill('second message');
  await page.locator('#send-btn').click();
  await expect(page.locator('#messages .message.user').last()).toContainText('second message', { timeout: 5000 });

  // Wait for the new generation to complete.
  await expect(page.locator('#send-btn')).toBeVisible({ timeout: 60000 });
  await expect(page.locator('#stop-btn')).toBeHidden({ timeout: 60000 });
  await page.waitForTimeout(1000);

  // The stale/cancelled query must NOT inject a ghost "Done. (No output returned)".
  const bodyText = await page.locator('#messages').innerText();
  expect(bodyText).not.toContain('Done. (No output returned)');

  // Exactly one user message ('second message') should remain; 'first message' was cleared.
  await expect(page.locator('#messages .message.user')).toHaveCount(1);
  await expect(page.locator('#messages .message.user')).toContainText('second message');
  // The new query should have produced a lola reply.
  await expect(page.locator('#messages .message.lola')).not.toHaveCount(0);
});

test('clear chat via /clear slash command', async () => {
  await sendUserMessage('another message');
  await page.waitForTimeout(500);
  await expect(page.locator('#messages .message')).not.toHaveCount(0);

  const input = page.locator('#prompt-input');
  await input.click();
  await input.type('/clear');
  await page.waitForTimeout(300);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);

  await expect(page.locator('#messages .message')).toHaveCount(0);
  await expect(page.locator('#welcome')).toBeVisible();
  await expect(page.locator('#toast-container')).toContainText('Chat cleared');
  const hist = await page.evaluate(() => localStorage.getItem('lola-chat-history'));
  expect(hist).toBeNull();

  await page.screenshot({ path: path.join(__dirname, 'screenshots', 'clear-slash.png') });
});
