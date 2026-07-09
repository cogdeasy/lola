// main.js — Electron main process for Lola
// The Pack: multi-agent orchestration with a dog-themed UX.

const { app, BrowserWindow, ipcMain, shell, Tray, Menu, nativeImage, dialog } = require('electron');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const { PackEngine, BREEDS, PUP_STATUS, SCENT_STATUS, HUNT_STATUS, BACKEND_NAME, IS_CLAUDE } = require('./pack-engine');

// ---------------------------------------------------------------------------
// Paths & environment
// ---------------------------------------------------------------------------

const DEVIN_BIN = process.env.LOLA_DEVIN_BIN || '/Users/deasy/.local/bin/devin';
const ICON_PATH = path.join(__dirname, 'assets', 'icon.icns');
const DEVIN_CONFIG = path.join(process.env.HOME, '.config', 'cognition', 'config.json');

const EXTRA_PATHS = [
  '/Users/deasy/.local/bin',
  '/Users/deasy/.nvm/versions/node/v20.20.0/bin',
];
process.env.PATH = EXTRA_PATHS.join(':') + ':' + (process.env.PATH || '');

// ---------------------------------------------------------------------------
// MCP config helper
// ---------------------------------------------------------------------------

function readDevinConfig() {
  try { return JSON.parse(fs.readFileSync(DEVIN_CONFIG, 'utf-8')); }
  catch { return {}; }
}

function getMcpEnv(serverName) {
  const cfg = readDevinConfig();
  return (cfg.mcpServers?.[serverName]?.env) || {};
}

// ---------------------------------------------------------------------------
// Window & tray references
// ---------------------------------------------------------------------------

let mainWindow = null;
let tray = null;
let activeProcess = null;
let activeSender = null;
let pack = null;

// ---------------------------------------------------------------------------
// Create the main browser window
// ---------------------------------------------------------------------------

function createWindow() {
  const icon = nativeImage.createFromPath(ICON_PATH);

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 800,
    minHeight: 500,
    resizable: true,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 20 },
    backgroundColor: '#0a0a0a',
    vibrancy: 'under-window',
    visualEffectState: 'active',
    icon,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });
  if (app.dock) app.dock.setIcon(icon);
}

// ---------------------------------------------------------------------------
// Tray
// ---------------------------------------------------------------------------

function createTray() {
  let trayIcon;
  try { trayIcon = nativeImage.createFromPath(ICON_PATH).resize({ width: 18, height: 18 }); }
  catch { trayIcon = nativeImage.createEmpty(); }

  tray = new Tray(trayIcon);
  tray.setToolTip('Lola — The Pack');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show Lola', click: () => {
      if (mainWindow) { mainWindow.show(); mainWindow.focus(); }
      else createWindow();
    }},
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]));
}

// ---------------------------------------------------------------------------
// Helper: send event to renderer
// ---------------------------------------------------------------------------

function sendToRenderer(channel, data) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, data);
  }
}

// ---------------------------------------------------------------------------
// Pack engine setup
// ---------------------------------------------------------------------------

function initPack() {
  pack = new PackEngine();

  // Recover pups that were running when app last closed
  const zombies = pack.recoverZombies();
  if (zombies.length > 0) {
    // Send recovery info to renderer once it's ready
    const notify = () => {
      sendToRenderer('pack-recovery', zombies.map(p => ({
        id: p.id, name: p.name, breed: p.breed,
        scentTitle: p.currentScent ? (pack.getScent(p.currentScent)?.title || 'unknown task') : null,
      })));
    };
    // Delay slightly so renderer has time to register listeners
    setTimeout(notify, 1500);
  }

  // Forward all pack events to renderer
  const events = [
    'pup:created', 'pup:updated', 'pup:retired', 'pup:paused', 'pup:resumed',
    'pup:recalled', 'pup:howling', 'pup:output', 'pup:done', 'pup:error',
    'pup:chat:done',
    'scent:created', 'fetch:assigned',
    'hunt:created', 'hunt:started', 'hunt:updated', 'hunt:complete',
    'bone:buried', 'bone:dugUp', 'bark:new',
  ];

  for (const evt of events) {
    pack.on(evt, (data) => sendToRenderer('pack-event', { type: evt, data }));
  }
}

// ---------------------------------------------------------------------------
// IPC: Devin direct query (Lola chat)
// ---------------------------------------------------------------------------

ipcMain.on('devin-query', (event, prompt) => {
  if (activeProcess) {
    try { activeProcess.kill(); } catch (_) {}
  }

  const printArgs = IS_CLAUDE
    ? ['-p', prompt, '--output-format', 'stream-json', '--verbose']
    : ['-p', '--', prompt];
  const proc = spawn(DEVIN_BIN, printArgs, {
    env: { ...process.env },
    cwd: process.env.HOME,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  activeProcess = proc;
  activeSender = event.sender;

  const { parseStreamJson } = require('./pack-engine');
  const onData = (data) => {
    if (activeProcess !== proc) return;
    if (!event.sender.isDestroyed()) {
      const raw = data.toString();
      const text = IS_CLAUDE ? parseStreamJson(raw) : raw;
      if (text) event.sender.send('devin-response-chunk', text);
    }
  };
  proc.stdout.on('data', onData);
  if (!IS_CLAUDE) proc.stderr.on('data', onData);

  proc.on('close', (code) => {
    // Ignore a stale process that was superseded or cancelled — otherwise it
    // would clobber the active process reference and emit a spurious done event.
    if (activeProcess !== proc) return;
    activeProcess = null;
    activeSender = null;
    if (!event.sender.isDestroyed()) event.sender.send('devin-response-done', { code });
  });

  proc.on('error', (err) => {
    if (activeProcess !== proc) return;
    activeProcess = null;
    activeSender = null;
    if (!event.sender.isDestroyed()) event.sender.send('devin-response-done', { code: 1, error: err.message });
  });
});

ipcMain.on('devin-cancel', () => {
  if (activeProcess) {
    const proc = activeProcess;
    const sender = activeSender;
    activeProcess = null;
    activeSender = null;
    try { proc.kill(); } catch (_) {}
    // The process's own 'close' handler bails out because activeProcess no
    // longer points at it, so emit the done event here to unlock the input.
    if (sender && !sender.isDestroyed()) sender.send('devin-response-done', { code: 0, cancelled: true });
  }
});

ipcMain.handle('export-chat', async (_e, markdown) => {
  try {
    const stamp = new Date().toISOString().slice(0, 10);
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Export chat transcript',
      defaultPath: path.join(app.getPath('documents'), `lola-chat-${stamp}.md`),
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (canceled || !filePath) return { ok: false, error: 'cancelled' };
    fs.writeFileSync(filePath, markdown, 'utf-8');
    return { ok: true, data: filePath };
  } catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('devin-session-list', async () => {
  try {
    const output = execSync(`${DEVIN_BIN} list --format json`, {
      env: process.env, cwd: process.env.HOME, timeout: 15000, encoding: 'utf-8',
    });
    return { ok: true, data: JSON.parse(output) };
  } catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('mcp-list', async () => {
  try {
    const output = execSync(`${DEVIN_BIN} mcp list`, {
      env: process.env, cwd: process.env.HOME, timeout: 15000, encoding: 'utf-8',
    });
    return { ok: true, data: output.trim() };
  } catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.on('open-external', (_event, url) => {
  if (typeof url === 'string' && (url.startsWith('http://') || url.startsWith('https://'))) {
    shell.openExternal(url);
  }
});

// ---------------------------------------------------------------------------
// IPC: Pack commands
// ---------------------------------------------------------------------------

// -- Pups --
ipcMain.handle('pack:pup:create', async (_e, opts) => {
  try { return { ok: true, data: pack.createPup(opts) }; }
  catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('pack:pup:list', async (_e, filter) => {
  const pups = pack.listPups(filter).map(pup => {
    const enriched = { ...pup };
    if (pup.currentScent) {
      const scent = pack.getScent(pup.currentScent);
      enriched.currentScentTitle = scent ? scent.title : null;
    }
    return enriched;
  });
  return { ok: true, data: pups };
});

ipcMain.handle('pack:pup:get', async (_e, id) => {
  const pup = pack.getPup(id) || pack.getPupByName(id);
  return pup ? { ok: true, data: pup } : { ok: false, error: 'Not found' };
});

ipcMain.handle('pack:pup:rename', async (_e, id, name) => {
  const pup = pack.renamePup(id, name);
  return pup ? { ok: true, data: pup } : { ok: false, error: 'Not found' };
});

ipcMain.handle('pack:pup:retire', async (_e, id) => {
  const pup = pack.retirePup(id);
  return pup ? { ok: true, data: pup } : { ok: false, error: 'Not found' };
});

ipcMain.handle('pack:pup:output', async (_e, pupId) => {
  return { ok: true, data: pack.getPupOutput(pupId) };
});

// -- Scents --
ipcMain.handle('pack:scent:create', async (_e, opts) => {
  try { return { ok: true, data: pack.createScent(opts) }; }
  catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('pack:scent:list', async (_e, filter) => {
  return { ok: true, data: pack.listScents(filter) };
});

ipcMain.handle('pack:scent:get', async (_e, id) => {
  const scent = pack.getScent(id);
  return scent ? { ok: true, data: scent } : { ok: false, error: 'Not found' };
});

// -- Hunts --
ipcMain.handle('pack:hunt:create', async (_e, opts) => {
  try { return { ok: true, data: pack.createHunt(opts) }; }
  catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('pack:hunt:start', async (_e, title, scents, opts) => {
  try { return { ok: true, data: await pack.startHunt(title, scents, opts) }; }
  catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('pack:hunt:list', async (_e, filter) => {
  return { ok: true, data: pack.listHunts(filter) };
});

ipcMain.handle('pack:hunt:get', async (_e, id) => {
  const hunt = pack.getHunt(id);
  if (!hunt) return { ok: false, error: 'Not found' };
  const progress = pack.getHuntProgress(id);
  return { ok: true, data: { ...hunt, progress } };
});

// -- Fetch (assign) --
ipcMain.handle('pack:fetch', async (_e, scentId, pupId) => {
  return pack.fetch(scentId, pupId);
});

ipcMain.handle('pack:autoFetch', async (_e, scentId, breed) => {
  return pack.autoFetch(scentId, breed);
});

// -- Commands (sit, heel, recall, howl) --
ipcMain.handle('pack:sit', async (_e, pupId) => {
  const pup = pack.sit(pupId);
  return pup ? { ok: true, data: pup } : { ok: false, error: 'Not found' };
});

ipcMain.handle('pack:heel', async (_e, pupId) => {
  const pup = pack.heel(pupId);
  return pup ? { ok: true, data: pup } : { ok: false, error: 'Not found' };
});

ipcMain.handle('pack:recall', async (_e, pupId) => {
  const pup = pack.recall(pupId);
  return pup ? { ok: true, data: pup } : { ok: false, error: 'Not found' };
});

ipcMain.handle('pack:howl', async (_e, pupId) => {
  const pup = pack.howl(pupId);
  return pup ? { ok: true, data: pup } : { ok: false, error: 'Not found' };
});

// -- Walkies --
ipcMain.handle('pack:walkies', async () => {
  return { ok: true, data: pack.walkies() };
});

// -- Bones --
ipcMain.handle('pack:bones', async (_e, filter) => {
  return { ok: true, data: pack.listBones(filter) };
});

ipcMain.handle('pack:dig', async (_e, boneId) => {
  const bone = pack.dig(boneId);
  return bone ? { ok: true, data: bone } : { ok: false, error: 'Not found' };
});

// -- Barks --
ipcMain.handle('pack:bark', async (_e, from, to, message) => {
  return { ok: true, data: pack.bark(from, to, message) };
});

ipcMain.handle('pack:barks', async (_e, filter) => {
  return { ok: true, data: pack.listBarks(filter) };
});

// -- Vet & Stats --
ipcMain.handle('pack:vet', async () => {
  return { ok: true, data: pack.vetCheck() };
});

ipcMain.handle('pack:stats', async () => {
  return { ok: true, data: pack.getStats() };
});

ipcMain.handle('pack:breeds', async () => {
  return { ok: true, data: BREEDS };
});

ipcMain.handle('pack:backend', async () => {
  return { ok: true, data: { name: BACKEND_NAME, bin: DEVIN_BIN, isClaude: IS_CLAUDE } };
});

// -- Restart / Recovery --
ipcMain.handle('pack:pup:restart', async (_e, pupId) => {
  return pack.restartPup(pupId);
});

ipcMain.handle('pack:restartable', async () => {
  return { ok: true, data: pack.listRestartable() };
});

// -- Chat --
ipcMain.handle('pack:pup:chat', async (_e, pupId, message) => {
  return pack.chatPup(pupId, message);
});

ipcMain.handle('pack:pup:conversation', async (_e, pupId) => {
  return { ok: true, data: pack.getPupConversation(pupId) };
});

// -- Decompose & Hunt --
ipcMain.handle('pack:decompose', async (_e, goal) => {
  try {
    const hunt = await pack.decomposeAndHunt(goal);
    return { ok: true, data: hunt };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('pack:decompose:preview', async (_e, goal) => {
  try {
    const tasks = await pack.decomposePreview(goal);
    return { ok: true, data: tasks };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// -- Get live output snippet for a pup (for dashboard tiles) --
ipcMain.handle('pack:pup:lastOutput', async (_e, pupId) => {
  const buf = pack.getPupOutput(pupId);
  if (buf.length === 0) return { ok: true, data: '' };
  // Return the last chunk (trimmed to 200 chars)
  const last = buf.slice(-3).join('').trim();
  return { ok: true, data: last.slice(-200) };
});

// ---------------------------------------------------------------------------
// Context panel — direct API calls to Slack, Granola, Notion
// ---------------------------------------------------------------------------

async function apiFetch(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally { clearTimeout(timer); }
}

ipcMain.handle('panel-fetch-slack', async () => {
  try {
    const env = getMcpEnv('slack');
    const token = env.SLACK_BOT_TOKEN;
    if (!token || token.includes('PASTE')) return { ok: false, error: 'No Slack token configured' };
    const headers = { Authorization: `Bearer ${token}` };
    const chans = await apiFetch('https://slack.com/api/conversations.list?types=public_channel&limit=10&exclude_archived=true', { headers });
    if (!chans.ok) return { ok: false, error: chans.error || 'Slack API error' };
    const results = [];
    for (const ch of (chans.channels || []).filter(c => c.num_members > 5).slice(0, 4)) {
      try {
        const hist = await apiFetch(`https://slack.com/api/conversations.history?channel=${ch.id}&limit=3`, { headers });
        if (hist.ok && hist.messages) {
          for (const msg of hist.messages.filter(m => m.text && !m.bot_id).slice(0, 2)) {
            results.push({ channel: `#${ch.name}`, text: msg.text.slice(0, 200), ts: msg.ts, user: msg.user });
          }
        }
      } catch {}
    }
    return { ok: true, data: results };
  } catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('panel-fetch-granola', async () => {
  try {
    const env = getMcpEnv('granola');
    const token = env.GRANOLA_API_KEY;
    if (!token || token.includes('PASTE')) return { ok: false, error: 'No Granola API key configured' };
    const data = await apiFetch('https://public-api.granola.ai/v1/notes?page_size=5', { headers: { Authorization: `Bearer ${token}` } });
    return { ok: true, data: (data.notes || []).map(n => ({ id: n.id, title: n.title, owner: n.owner, created_at: n.created_at, updated_at: n.updated_at })) };
  } catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('panel-fetch-notion', async () => {
  try {
    const env = getMcpEnv('notion');
    const token = env.NOTION_TOKEN;
    if (!token || token.includes('PASTE')) return { ok: false, error: 'No Notion token configured' };
    const data = await apiFetch('https://api.notion.com/v1/search', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' },
      body: JSON.stringify({ sort: { direction: 'descending', timestamp: 'last_edited_time' }, page_size: 8 }),
    });
    const pages = (data.results || []).map(p => {
      const title = p.properties?.title?.title?.[0]?.plain_text || p.properties?.Name?.title?.[0]?.plain_text || (p.object === 'database' ? (p.title?.[0]?.plain_text || 'Untitled database') : 'Untitled');
      return { id: p.id, title, type: p.object, status: p.properties?.Status?.status?.name || null, url: p.url, last_edited: p.last_edited_time, icon: p.icon?.emoji || null };
    });
    return { ok: true, data: pages };
  } catch (err) { return { ok: false, error: err.message }; }
});

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------

app.whenReady().then(() => {
  initPack();
  createWindow();
  createTray();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (pack) pack.shutdown();
  if (activeProcess) { try { activeProcess.kill(); } catch (_) {} }
  if (tray) { tray.destroy(); tray = null; }
});
