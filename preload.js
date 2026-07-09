const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lola', {
  // ── Devin direct chat ──────────────────────────────────────────────
  query: (prompt) => ipcRenderer.send('devin-query', prompt),
  cancelQuery: () => ipcRenderer.send('devin-cancel'),
  exportChat: (markdown) => ipcRenderer.invoke('export-chat', markdown),
  onResponseChunk: (cb) => ipcRenderer.on('devin-response-chunk', (_, d) => cb(d)),
  onResponseDone: (cb) => ipcRenderer.on('devin-response-done', (_, d) => cb(d)),
  onResponseError: (cb) => ipcRenderer.on('devin-response-error', (_, d) => cb(d)),
  listSessions: () => ipcRenderer.invoke('devin-session-list'),
  listMcp: () => ipcRenderer.invoke('mcp-list'),

  // ── Context panel data ─────────────────────────────────────────────
  fetchSlack: () => ipcRenderer.invoke('panel-fetch-slack'),
  fetchGranola: () => ipcRenderer.invoke('panel-fetch-granola'),
  fetchNotion: () => ipcRenderer.invoke('panel-fetch-notion'),

  // ── Pack: Pups ─────────────────────────────────────────────────────
  createPup: (opts) => ipcRenderer.invoke('pack:pup:create', opts),
  listPups: (filter) => ipcRenderer.invoke('pack:pup:list', filter),
  getPup: (id) => ipcRenderer.invoke('pack:pup:get', id),
  renamePup: (id, name) => ipcRenderer.invoke('pack:pup:rename', id, name),
  retirePup: (id) => ipcRenderer.invoke('pack:pup:retire', id),
  getPupOutput: (pupId) => ipcRenderer.invoke('pack:pup:output', pupId),

  // ── Pack: Scents ───────────────────────────────────────────────────
  createScent: (opts) => ipcRenderer.invoke('pack:scent:create', opts),
  listScents: (filter) => ipcRenderer.invoke('pack:scent:list', filter),
  getScent: (id) => ipcRenderer.invoke('pack:scent:get', id),

  // ── Pack: Hunts ────────────────────────────────────────────────────
  createHunt: (opts) => ipcRenderer.invoke('pack:hunt:create', opts),
  startHunt: (title, scents, opts) => ipcRenderer.invoke('pack:hunt:start', title, scents, opts),
  listHunts: (filter) => ipcRenderer.invoke('pack:hunt:list', filter),
  getHunt: (id) => ipcRenderer.invoke('pack:hunt:get', id),

  // ── Pack: Commands ─────────────────────────────────────────────────
  packFetch: (scentId, pupId) => ipcRenderer.invoke('pack:fetch', scentId, pupId),
  autoFetch: (scentId, breed) => ipcRenderer.invoke('pack:autoFetch', scentId, breed),
  sit: (pupId) => ipcRenderer.invoke('pack:sit', pupId),
  heel: (pupId) => ipcRenderer.invoke('pack:heel', pupId),
  recall: (pupId) => ipcRenderer.invoke('pack:recall', pupId),
  howl: (pupId) => ipcRenderer.invoke('pack:howl', pupId),
  walkies: () => ipcRenderer.invoke('pack:walkies'),

  // ── Pack: Bones ────────────────────────────────────────────────────
  listBones: (filter) => ipcRenderer.invoke('pack:bones', filter),
  dig: (boneId) => ipcRenderer.invoke('pack:dig', boneId),

  // ── Pack: Barks ────────────────────────────────────────────────────
  bark: (from, to, msg) => ipcRenderer.invoke('pack:bark', from, to, msg),
  listBarks: (filter) => ipcRenderer.invoke('pack:barks', filter),

  // ── Pack: Meta ─────────────────────────────────────────────────────
  vetCheck: () => ipcRenderer.invoke('pack:vet'),
  getBackend: () => ipcRenderer.invoke('pack:backend'),
  packStats: () => ipcRenderer.invoke('pack:stats'),
  getBreeds: () => ipcRenderer.invoke('pack:breeds'),
  restartPup: (id) => ipcRenderer.invoke('pack:pup:restart', id),
  listRestartable: () => ipcRenderer.invoke('pack:restartable'),

  // ── Pack: Chat ────────────────────────────────────────────────────
  chatPup: (id, message) => ipcRenderer.invoke('pack:pup:chat', id, message),
  getPupConversation: (id) => ipcRenderer.invoke('pack:pup:conversation', id),

  // ── Pack: Decompose ──────────────────────────────────────────────
  decompose: (goal) => ipcRenderer.invoke('pack:decompose', goal),
  decomposePreview: (goal) => ipcRenderer.invoke('pack:decompose:preview', goal),
  getPupLastOutput: (id) => ipcRenderer.invoke('pack:pup:lastOutput', id),

  // ── Pack: Events ───────────────────────────────────────────────────
  onPackEvent: (cb) => ipcRenderer.on('pack-event', (_, d) => cb(d)),
  onPackRecovery: (cb) => ipcRenderer.on('pack-recovery', (_, d) => cb(d)),

  // ── Utilities ──────────────────────────────────────────────────────
  openExternal: (url) => ipcRenderer.send('open-external', url),
  removeAllListeners: (channel) => ipcRenderer.removeAllListeners(channel),
});
