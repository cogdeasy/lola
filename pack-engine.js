// pack-engine.js — The Pack: Lola's multi-agent orchestration engine
// Manages pups (agents), hunts (coordinated work), scents (tasks),
// bones (persistent state), and barks (inter-agent messages).

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const crypto = require('crypto');
const os = require('os');

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const { execSync, execFileSync } = require('child_process');

// Resolve CLI binary: accept bare names ('claude', 'devin'), env override, or auto-detect
const WHICH_CMD = process.platform === 'win32' ? 'where' : 'which';

function resolveBin(envVal) {
  // If explicitly set to a path, use as-is
  if (envVal && (envVal.includes('/') || envVal.includes('\\'))) return envVal;
  // If a bare name was given, resolve via which/where
  if (envVal) {
    try {
      return execFileSync(WHICH_CMD, [envVal], { encoding: 'utf-8' }).trim().split(/\r?\n/)[0];
    } catch {
      return envVal;
    }
  }
  // Auto-detect: try claude first, then devin
  for (const bin of ['claude', 'devin']) {
    try {
      return execFileSync(WHICH_CMD, [bin], { encoding: 'utf-8' }).trim().split(/\r?\n/)[0];
    } catch {}
  }
  // Nothing found — return 'claude' so spawn error message is clear
  return 'claude';
}

const DEVIN_BIN = resolveBin(process.env.LOLA_DEVIN_BIN);
const PACK_DIR = process.env.LOLA_PACK_DIR || path.join(os.homedir(), '.lola', 'pack');
const DB_PATH = path.join(PACK_DIR, 'pack.json');

// Detect CLI type: Claude Code uses `-p "prompt"`, Devin uses `-p -- prompt`
const IS_CLAUDE = DEVIN_BIN.includes('claude');
const BACKEND_NAME = IS_CLAUDE ? 'Claude Code' : DEVIN_BIN.includes('mock') ? 'Mock' : 'Devin';

function buildPrintArgs(prompt, opts = {}) {
  const args = [];
  if (opts.autonomous) {
    if (IS_CLAUDE) {
      args.push('--dangerously-skip-permissions');
    } else {
      args.push('--permission-mode', 'dangerous');
    }
  }
  if (IS_CLAUDE) {
    // Use stream-json for real-time output visibility
    args.push('-p', prompt, '--output-format', 'stream-json', '--verbose');
  } else {
    args.push('-p', prompt);
  }
  return args;
}

/**
 * Create a stream-json parser with its own remainder buffer.
 * Each call site (pup, chat session, main query) should create its own
 * parser instance so concurrent streams don't corrupt each other.
 */
function createStreamJsonParser() {
  let remainder = '';
  return function parseStreamJson(raw) {
    const input = remainder + raw;
    const lines = input.split('\n');
    // Last element may be incomplete — save for next chunk
    remainder = lines.pop() || '';
    const parts = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const evt = JSON.parse(trimmed);
        if (evt.type === 'assistant' && evt.message?.content) {
          for (const block of evt.message.content) {
            if (block.type === 'text' && block.text) parts.push(block.text);
            if (block.type === 'tool_use') parts.push(`\n[${block.name}] ${JSON.stringify(block.input).slice(0, 200)}\n`);
          }
        } else if (evt.type === 'tool_result') {
          const content = evt.content || '';
          if (typeof content === 'string' && content.length > 0) {
            parts.push(`  → ${content.slice(0, 500)}\n`);
          }
        } else if (evt.type === 'result' && evt.result) {
          parts.push(evt.result);
        }
      } catch {
        // Unparseable line — pass through just this line, continue processing rest
        parts.push(trimmed);
      }
    }
    return parts.join('');
  };
}

const BREEDS = {
  retriever: { emoji: '🦮', role: 'Research & data', desc: 'Fetches info, reads docs, gathers context' },
  shepherd:  { emoji: '🐕', role: 'Coordination', desc: 'Herds sub-tasks, manages dependencies' },
  hound:     { emoji: '🐕‍🦺', role: 'Debugging', desc: 'Follows scent trails, tracks down bugs' },
  terrier:   { emoji: '🐾', role: 'Refactoring', desc: 'Digs into code tenaciously' },
  guard:     { emoji: '🦴', role: 'Testing & security', desc: 'Validates, runs tests, checks vulnerabilities' },
  pointer:   { emoji: '👃', role: 'Code review', desc: 'Spots issues, reviews PRs, finds patterns' },
};

const PUP_NAMES = [
  'Rex', 'Luna', 'Scout', 'Bear', 'Daisy', 'Duke', 'Bella', 'Max',
  'Ruby', 'Finn', 'Sadie', 'Ace', 'Poppy', 'Zeus', 'Milo', 'Nala',
  'Rusty', 'Penny', 'Bandit', 'Hazel', 'Cody', 'Maple', 'Tucker',
  'Olive', 'Jasper', 'Willow', 'Bruno', 'Sage', 'Otis', 'Clover',
];

const PUP_STATUS = {
  KENNEL:   'kennel',    // idle, ready for work
  HUNTING:  'hunting',   // actively working on a scent
  PAUSED:   'paused',    // sit/stay — temporarily stopped
  HOWLING:  'howling',   // stuck, needs help
  BURYING:  'burying',   // persisting work state
  RETIRED:  'retired',   // permanently done
};

const SCENT_STATUS = {
  FRESH:     'fresh',     // newly created, unassigned
  TRACKED:   'tracked',   // assigned to a pup
  TRAILED:   'trailed',   // in progress
  FOUND:     'found',     // completed successfully
  LOST:      'lost',      // failed
  COLD:      'cold',      // abandoned/stale
};

const HUNT_STATUS = {
  PLANNING:  'planning',  // being broken down
  ACTIVE:    'active',    // pups are hunting
  COMPLETE:  'complete',  // all scents found
  ABANDONED: 'abandoned', // cancelled
};

// ---------------------------------------------------------------------------
// ID generation
// ---------------------------------------------------------------------------

function genId(prefix = 'lp') {
  return `${prefix}-${crypto.randomBytes(3).toString('hex')}`;
}

// ---------------------------------------------------------------------------
// Persistent store
// ---------------------------------------------------------------------------

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function loadDb() {
  ensureDir(PACK_DIR);
  if (fs.existsSync(DB_PATH)) {
    try {
      return JSON.parse(fs.readFileSync(DB_PATH, 'utf-8'));
    } catch { /* corrupt — reset */ }
  }
  return createFreshDb();
}

function createFreshDb() {
  return {
    version: 1,
    pups: {},
    hunts: {},
    scents: {},
    bones: {},
    barks: [],
    stats: { totalScentsCompleted: 0, totalHunts: 0, totalBarks: 0 },
  };
}

function saveDb(db) {
  ensureDir(PACK_DIR);
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
}

// ---------------------------------------------------------------------------
// PackEngine — main orchestration class
// ---------------------------------------------------------------------------

class PackEngine extends EventEmitter {
  constructor() {
    super();
    this.db = loadDb();
    this.processes = new Map();  // pupId -> { proc, output[] }
    this.outputBuffers = new Map(); // pupId -> string[]
  }

  save() {
    saveDb(this.db);
  }

  // ── Pups ──────────────────────────────────────────────────────────

  createPup(opts = {}) {
    const usedNames = new Set(Object.values(this.db.pups).map(p => p.name));
    const name = opts.name || PUP_NAMES.find(n => !usedNames.has(n)) || `Pup-${Object.keys(this.db.pups).length + 1}`;
    const breed = opts.breed || 'retriever';
    const id = genId('pup');

    const pup = {
      id,
      name,
      breed,
      autonomous: opts.autonomous || false,  // --permission-mode dangerous
      status: PUP_STATUS.KENNEL,
      currentScent: null,
      completedScents: [],
      conversation: [],  // {role:'user'|'pup', text, timestamp}
      createdAt: new Date().toISOString(),
      lastActiveAt: null,
      workDir: opts.workDir || os.homedir(),
      outputTail: [],
    };

    this.db.pups[id] = pup;
    this.save();
    this.emit('pup:created', pup);
    return pup;
  }

  getPup(id) {
    return this.db.pups[id] || null;
  }

  getPupByName(name) {
    return Object.values(this.db.pups).find(p =>
      p.name.toLowerCase() === name.toLowerCase()
    ) || null;
  }

  listPups(filter) {
    let pups = Object.values(this.db.pups).filter(p => p.status !== PUP_STATUS.RETIRED);
    if (filter) {
      if (filter.status) pups = pups.filter(p => p.status === filter.status);
      if (filter.breed) pups = pups.filter(p => p.breed === filter.breed);
    }
    return pups.sort((a, b) => {
      const order = { hunting: 0, howling: 1, paused: 2, burying: 3, kennel: 4 };
      return (order[a.status] ?? 5) - (order[b.status] ?? 5);
    });
  }

  renamePup(id, newName) {
    const pup = this.db.pups[id];
    if (!pup) return null;
    pup.name = newName;
    this.save();
    this.emit('pup:updated', pup);
    return pup;
  }

  retirePup(id) {
    const pup = this.db.pups[id];
    if (!pup) return null;
    this.killPupProcess(id);
    this.outputBuffers.delete(id);
    pup.status = PUP_STATUS.RETIRED;
    this.save();
    this.emit('pup:retired', pup);
    return pup;
  }

  // ── Scents (tasks) ────────────────────────────────────────────────

  createScent(opts) {
    const id = genId('sc');
    const scent = {
      id,
      title: opts.title,
      description: opts.description || '',
      status: SCENT_STATUS.FRESH,
      huntId: opts.huntId || null,
      assignedPup: null,
      breed: opts.breed || null,   // preferred breed
      prompt: opts.prompt || null,  // the actual Devin prompt
      dependsOn: opts.dependsOn || [],  // scent IDs this scent depends on
      createdAt: new Date().toISOString(),
      startedAt: null,
      completedAt: null,
      result: null,
      resultSummary: null,  // short structured summary for downstream injection
      outputLog: [],
    };

    this.db.scents[id] = scent;
    this.save();
    this.emit('scent:created', scent);
    return scent;
  }

  getScent(id) {
    return this.db.scents[id] || null;
  }

  listScents(filter) {
    let scents = Object.values(this.db.scents);
    if (filter) {
      if (filter.status) scents = scents.filter(s => s.status === filter.status);
      if (filter.huntId) scents = scents.filter(s => s.huntId === filter.huntId);
      if (filter.assignedPup) scents = scents.filter(s => s.assignedPup === filter.assignedPup);
    }
    return scents.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  }

  // ── Hunts (coordinated work) ──────────────────────────────────────

  createHunt(opts) {
    const id = genId('hunt');
    const hunt = {
      id,
      title: opts.title,
      description: opts.description || '',
      status: HUNT_STATUS.PLANNING,
      scents: [],     // scent IDs
      createdAt: new Date().toISOString(),
      completedAt: null,
    };

    this.db.hunts[id] = hunt;
    this.db.stats.totalHunts++;
    this.save();
    this.emit('hunt:created', hunt);
    return hunt;
  }

  getHunt(id) {
    return this.db.hunts[id] || null;
  }

  listHunts(filter) {
    let hunts = Object.values(this.db.hunts);
    if (filter && filter.status) {
      hunts = hunts.filter(h => h.status === filter.status);
    }
    // Enrich with progress so the renderer can display it
    return hunts
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .map(h => ({ ...h, progress: this.getHuntProgress(h.id) }));
  }

  addScentToHunt(huntId, scentId) {
    const hunt = this.db.hunts[huntId];
    const scent = this.db.scents[scentId];
    if (!hunt || !scent) return null;
    if (!hunt.scents.includes(scentId)) {
      hunt.scents.push(scentId);
      scent.huntId = huntId;
      this.save();
      this.emit('hunt:updated', hunt);
    }
    return hunt;
  }

  getHuntProgress(huntId) {
    const hunt = this.db.hunts[huntId];
    if (!hunt) return null;
    const scents = hunt.scents.map(id => this.db.scents[id]).filter(Boolean);
    const total = scents.length;
    const found = scents.filter(s => s.status === SCENT_STATUS.FOUND).length;
    const lost = scents.filter(s => s.status === SCENT_STATUS.LOST).length;
    const active = scents.filter(s => s.status === SCENT_STATUS.TRAILED).length;
    return { total, found, lost, active, remaining: total - found - lost };
  }

  // ── Fetch (assign scent to pup) ───────────────────────────────────

  fetch(scentId, pupId) {
    const scent = this.db.scents[scentId];
    const pup = this.db.pups[pupId];
    if (!scent || !pup) return { ok: false, error: 'Scent or pup not found' };
    if (pup.status === PUP_STATUS.HUNTING) {
      return { ok: false, error: `${pup.name} is already hunting ${pup.currentScent}` };
    }

    scent.status = SCENT_STATUS.TRACKED;
    scent.assignedPup = pupId;
    pup.currentScent = scentId;
    pup.status = PUP_STATUS.HUNTING;
    pup.lastActiveAt = new Date().toISOString();
    this.save();

    // Spawn the Devin process
    this._spawnPup(pup, scent);

    this.emit('fetch:assigned', { pup, scent });
    return { ok: true, pup, scent };
  }

  // Auto-fetch: create pup if needed, assign scent
  autoFetch(scentId, breed) {
    const scent = this.db.scents[scentId];
    if (!scent) return { ok: false, error: 'Scent not found' };

    // Find an idle pup of the right breed, or any idle pup, or create one
    const targetBreed = breed || scent.breed || 'retriever';
    let pup = this.listPups({ status: PUP_STATUS.KENNEL, breed: targetBreed })[0]
      || this.listPups({ status: PUP_STATUS.KENNEL })[0];

    if (!pup) {
      pup = this.createPup({ breed: targetBreed });
    }

    return this.fetch(scentId, pup.id);
  }

  // ── Pup process management ────────────────────────────────────────

  _buildPrompt(pup, scent) {
    const breedInfo = BREEDS[pup.breed] || BREEDS.retriever;
    const parts = [
      `You are ${pup.name}, a ${breedInfo.role} specialist (${pup.breed}).`,
      `Your specialty: ${breedInfo.desc}.`,
      '',
      `## Task: ${scent.title}`,
      scent.description ? `\n${scent.description}` : '',
      scent.prompt ? `\n## Instructions\n${scent.prompt}` : '',
    ];

    // Inject upstream results from dependency chain
    if (scent.dependsOn && scent.dependsOn.length > 0) {
      const upstreamParts = [];
      for (const depId of scent.dependsOn) {
        const depScent = this.db.scents[depId];
        if (!depScent) continue;
        const summary = depScent.resultSummary || depScent.result;
        if (summary) {
          upstreamParts.push(
            `### Upstream: ${depScent.title}\n${typeof summary === 'string' ? summary.slice(0, 2000) : JSON.stringify(summary, null, 2).slice(0, 2000)}`
          );
        }
      }
      if (upstreamParts.length > 0) {
        parts.push('', '## Context from Previous Stages', ...upstreamParts);
      }
    }

    parts.push('', 'Complete this task thoroughly. When done, summarize what you accomplished.');

    return parts.filter(Boolean).join('\n');
  }

  _spawnPup(pup, scent) {
    const prompt = this._buildPrompt(pup, scent);
    const args = buildPrintArgs(prompt, { autonomous: pup.autonomous });

    // Register process entry first to avoid race with error handler
    const outputBuf = [];
    const rawBuf = [];
    this.outputBuffers.set(pup.id, outputBuf);

    const proc = spawn(DEVIN_BIN, args, {
      env: { ...process.env },
      cwd: pup.workDir,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    // Close stdin immediately — we don't send interactive input but
    // having it as 'pipe' avoids EPIPE issues on some CLIs
    proc.stdin.end();

    this.processes.set(pup.id, { proc, startedAt: Date.now() });

    const parseChunk = IS_CLAUDE ? createStreamJsonParser() : null;
    const onData = (data) => {
      const raw = data.toString();
      rawBuf.push(raw);
      const text = parseChunk ? parseChunk(raw) : raw;
      if (!text) return;
      outputBuf.push(text);
      if (outputBuf.length > 1000) outputBuf.shift();
      pup.outputTail = outputBuf.slice(-20);
      scent.status = SCENT_STATUS.TRAILED;
      this.emit('pup:output', { pupId: pup.id, scentId: scent.id, text });
    };

    proc.stdout.on('data', onData);
    // For Claude Code, stderr has progress info; for others, capture all
    proc.stderr.on('data', (data) => {
      rawBuf.push(data.toString());
      if (!IS_CLAUDE) onData(data);
    });

    proc.on('close', (code) => {
      this.processes.delete(pup.id);
      scent.completedAt = new Date().toISOString();
      // For Claude stream-json, extract the final result from raw output
      if (IS_CLAUDE) {
        const rawOutput = rawBuf.join('');
        // Try to find the result event
        for (const line of rawOutput.split('\n')) {
          try {
            const evt = JSON.parse(line);
            if (evt.type === 'result' && evt.result) {
              scent.result = evt.result;
              break;
            }
          } catch {}
        }
        if (!scent.result) scent.result = outputBuf.join('');
      } else {
        scent.result = outputBuf.join('');
      }
      scent.outputLog = outputBuf.slice(-50);

      // Extract a concise summary from the last portion of output
      const fullOutput = scent.result;
      scent.resultSummary = fullOutput.slice(-1500);

      if (code === 0) {
        scent.status = SCENT_STATUS.FOUND;
        pup.completedScents.push(scent.id);
        this.db.stats.totalScentsCompleted++;
      } else {
        scent.status = SCENT_STATUS.LOST;
      }

      pup.currentScent = null;
      pup.status = PUP_STATUS.KENNEL;
      pup.lastActiveAt = new Date().toISOString();
      this.save();

      // Check if hunt is complete, and dispatch downstream scents
      if (scent.huntId) {
        this._dispatchReadyScents(scent.huntId);
        this._checkHuntCompletion(scent.huntId);
      }

      this.emit('pup:done', { pupId: pup.id, scentId: scent.id, code });
    });

    proc.on('error', (err) => {
      this.processes.delete(pup.id);
      scent.status = SCENT_STATUS.LOST;
      scent.completedAt = new Date().toISOString();
      pup.currentScent = null;
      pup.status = PUP_STATUS.HOWLING;
      this.save();
      this.emit('pup:error', { pupId: pup.id, scentId: scent.id, error: err.message });
    });

    scent.startedAt = new Date().toISOString();
    scent.status = SCENT_STATUS.TRAILED;
    this.save();
  }

  _checkHuntCompletion(huntId) {
    const progress = this.getHuntProgress(huntId);
    if (!progress) return;
    const hunt = this.db.hunts[huntId];
    if (progress.remaining === 0 && progress.active === 0) {
      hunt.status = HUNT_STATUS.COMPLETE;
      hunt.completedAt = new Date().toISOString();
      this.save();
      this.emit('hunt:complete', hunt);
    }
  }

  /**
   * After a scent completes, find downstream scents in the same hunt
   * whose dependencies are now all satisfied, and auto-dispatch them.
   */
  _dispatchReadyScents(huntId) {
    const hunt = this.db.hunts[huntId];
    if (!hunt) return;

    for (const scentId of hunt.scents) {
      const scent = this.db.scents[scentId];
      if (!scent || scent.status !== SCENT_STATUS.FRESH) continue;
      if (!scent.dependsOn || scent.dependsOn.length === 0) continue;

      // Check if all dependencies are complete (FOUND status)
      const allDepsMet = scent.dependsOn.every(depId => {
        const dep = this.db.scents[depId];
        return dep && dep.status === SCENT_STATUS.FOUND;
      });

      if (allDepsMet) {
        this.autoFetch(scentId, scent.breed);
      }
    }
  }

  // ── Chat with a pup ───────────────────────────────────────────────

  /**
   * Send a message to a pup. Spawns a new devin -p process with
   * conversation context. The pup's breed persona + conversation
   * history is included so it feels like a continuous chat.
   */
  chatPup(pupId, message) {
    const pup = this.db.pups[pupId];
    if (!pup) return { ok: false, error: 'Pup not found' };
    if (pup.status === PUP_STATUS.RETIRED) {
      return { ok: false, error: `${pup.name} is retired` };
    }

    // Kill any existing process for this pup
    this.killPupProcess(pupId);

    // Add user message to conversation
    if (!pup.conversation) pup.conversation = [];
    pup.conversation.push({
      role: 'user',
      text: message,
      timestamp: new Date().toISOString(),
    });
    // Keep last 20 messages for context window
    if (pup.conversation.length > 20) {
      pup.conversation = pup.conversation.slice(-20);
    }

    // Build the prompt with persona + history
    const breedInfo = BREEDS[pup.breed] || BREEDS.retriever;
    const historyLines = pup.conversation.slice(0, -1).map(m =>
      m.role === 'user' ? `Human: ${m.text}` : `${pup.name}: ${m.text}`
    );

    const prompt = [
      `You are ${pup.name}, a ${breedInfo.role} specialist (${pup.breed}).`,
      `Your specialty: ${breedInfo.desc}.`,
      `Respond helpfully and stay in character. Be concise.`,
      '',
      historyLines.length > 0 ? '## Previous conversation\n' + historyLines.join('\n') + '\n' : '',
      `## Current message\nHuman: ${message}`,
      '',
      `Respond as ${pup.name}:`,
    ].filter(Boolean).join('\n');

    // Spawn CLI
    const chatArgs = buildPrintArgs(prompt, { autonomous: pup.autonomous });
    const proc = spawn(DEVIN_BIN, chatArgs, {
      env: { ...process.env },
      cwd: pup.workDir,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    proc.stdin.end();

    // Register process entry first to avoid race with error handler
    const outputBuf = [];
    const rawBuf = [];
    this.outputBuffers.set(pupId, outputBuf);
    this.processes.set(pupId, { proc, startedAt: Date.now() });

    const parseChunk = IS_CLAUDE ? createStreamJsonParser() : null;
    const onData = (data) => {
      const raw = data.toString();
      rawBuf.push(raw);
      const text = parseChunk ? parseChunk(raw) : raw;
      if (!text) return;
      outputBuf.push(text);
      if (outputBuf.length > 200) outputBuf.shift();
      this.emit('pup:output', { pupId, text });
    };

    proc.stdout.on('data', onData);
    proc.stderr.on('data', (data) => {
      rawBuf.push(data.toString());
      if (!IS_CLAUDE) onData(data);
    });

    proc.on('close', (code) => {
      this.processes.delete(pupId);
      // Extract clean result for Claude stream-json
      let fullResponse = outputBuf.join('');
      if (IS_CLAUDE) {
        const rawOutput = rawBuf.join('');
        for (const line of rawOutput.split('\n')) {
          try {
            const evt = JSON.parse(line);
            if (evt.type === 'result' && evt.result) { fullResponse = evt.result; break; }
          } catch {}
        }
      }

      // Add pup's response to conversation
      pup.conversation.push({
        role: 'pup',
        text: fullResponse,
        timestamp: new Date().toISOString(),
      });

      pup.status = PUP_STATUS.KENNEL;
      pup.lastActiveAt = new Date().toISOString();
      pup.outputTail = outputBuf.slice(-20);
      this.save();

      this.emit('pup:chat:done', { pupId, code, response: fullResponse });
    });

    proc.on('error', (err) => {
      this.processes.delete(pupId);
      pup.status = PUP_STATUS.HOWLING;
      this.save();
      this.emit('pup:chat:done', { pupId, code: 1, error: err.message, response: '' });
    });

    // Already registered above before event handlers
    pup.status = PUP_STATUS.HUNTING;
    pup.lastActiveAt = new Date().toISOString();
    this.save();

    this.emit('pup:updated', pup);
    return { ok: true, pup };
  }

  /**
   * Get a pup's conversation history.
   */
  getPupConversation(pupId) {
    const pup = this.db.pups[pupId];
    if (!pup) return [];
    return pup.conversation || [];
  }

  killPupProcess(pupId) {
    const entry = this.processes.get(pupId);
    if (entry) {
      try { entry.proc.kill(); } catch (_) { /* ignore */ }
      this.processes.delete(pupId);
    }
  }

  // ── Sit / Stay / Heel / Recall ────────────────────────────────────

  sit(pupId) {
    const pup = this.db.pups[pupId];
    if (!pup) return null;
    if (pup.status !== PUP_STATUS.HUNTING) return pup;
    this.killPupProcess(pupId);
    // Bury the bone (persist state)
    if (pup.currentScent) {
      this._buryBone(pupId, pup.currentScent);
    }
    pup.status = PUP_STATUS.PAUSED;
    this.save();
    this.emit('pup:paused', pup);
    return pup;
  }

  heel(pupId) {
    // Resume a paused pup
    const pup = this.db.pups[pupId];
    if (!pup || pup.status !== PUP_STATUS.PAUSED) return null;
    const scentId = pup.currentScent;
    if (scentId) {
      const scent = this.db.scents[scentId];
      if (scent) {
        pup.status = PUP_STATUS.HUNTING;
        this._spawnPup(pup, scent);
        this.save();
        this.emit('pup:resumed', pup);
      }
    }
    return pup;
  }

  recall(pupId) {
    const pup = this.db.pups[pupId];
    if (!pup) return null;
    this.killPupProcess(pupId);
    if (pup.currentScent) {
      const scent = this.db.scents[pup.currentScent];
      if (scent) {
        scent.status = SCENT_STATUS.COLD;
        scent.completedAt = new Date().toISOString();
      }
    }
    pup.currentScent = null;
    pup.status = PUP_STATUS.KENNEL;
    this.save();
    this.emit('pup:recalled', pup);
    return pup;
  }

  howl(pupId) {
    const pup = this.db.pups[pupId];
    if (!pup) return null;
    pup.status = PUP_STATUS.HOWLING;
    this.save();
    this.emit('pup:howling', pup);
    return pup;
  }

  // ── Bones (persistent state) ──────────────────────────────────────

  _buryBone(pupId, scentId) {
    const id = genId('bone');
    const pup = this.db.pups[pupId];
    const scent = this.db.scents[scentId];
    const output = this.outputBuffers.get(pupId) || [];

    const bone = {
      id,
      pupId,
      scentId,
      pupName: pup ? pup.name : 'unknown',
      scentTitle: scent ? scent.title : 'unknown',
      state: output.join(''),
      buriedAt: new Date().toISOString(),
      dugUp: false,
    };

    this.db.bones[id] = bone;
    this.save();
    this.emit('bone:buried', bone);
    return bone;
  }

  dig(boneId) {
    const bone = this.db.bones[boneId];
    if (!bone) return null;
    bone.dugUp = true;
    this.save();
    this.emit('bone:dugUp', bone);
    return bone;
  }

  listBones(filter) {
    let bones = Object.values(this.db.bones);
    if (filter) {
      if (filter.pupId) bones = bones.filter(b => b.pupId === filter.pupId);
      if (filter.dugUp !== undefined) bones = bones.filter(b => b.dugUp === filter.dugUp);
    }
    return bones.sort((a, b) => new Date(b.buriedAt) - new Date(a.buriedAt));
  }

  // ── Barks (inter-agent messaging) ─────────────────────────────────

  bark(from, to, message) {
    const entry = {
      id: genId('bark'),
      from,  // pup ID or 'lola' or 'human'
      to,    // pup ID or 'all' or scent ID
      message,
      timestamp: new Date().toISOString(),
      read: false,
    };
    this.db.barks.push(entry);
    this.db.stats.totalBarks++;
    // Keep last 500 barks
    if (this.db.barks.length > 500) {
      this.db.barks = this.db.barks.slice(-500);
    }
    this.save();
    this.emit('bark:new', entry);
    return entry;
  }

  listBarks(filter) {
    let barks = [...this.db.barks];
    if (filter) {
      if (filter.pupId) barks = barks.filter(b => b.from === filter.pupId || b.to === filter.pupId);
      if (filter.limit) barks = barks.slice(-filter.limit);
    }
    return barks;
  }

  // ── Vet Check (health monitoring) ─────────────────────────────────

  vetCheck() {
    const issues = [];
    const now = Date.now();

    for (const pup of this.listPups()) {
      if (pup.status === PUP_STATUS.HOWLING) {
        issues.push({ pup, severity: 'critical', reason: 'Howling — stuck and needs help' });
        continue;
      }

      if (pup.status === PUP_STATUS.HUNTING && pup.lastActiveAt) {
        const elapsed = now - new Date(pup.lastActiveAt).getTime();
        const hasProcess = this.processes.has(pup.id);

        if (!hasProcess) {
          // Process died but status not updated
          issues.push({ pup, severity: 'critical', reason: 'Zombie — process died' });
        } else if (elapsed > 30 * 60 * 1000) {
          issues.push({ pup, severity: 'warning', reason: 'Stalled — no progress for 30m' });
        }
      }
    }

    return issues;
  }

  // ── High-level orchestration ──────────────────────────────────────

  // Create a hunt, break description into scents, auto-assign
  async startHunt(title, scents, opts = {}) {
    const hunt = this.createHunt({ title, description: opts.description || '' });

    // First pass: create all scents and build an ID map
    const scentIdMap = {};  // index -> scent id
    for (let i = 0; i < scents.length; i++) {
      const s = scents[i];
      // Resolve dependsOn from indices to actual scent IDs
      const resolvedDeps = (s.dependsOn || []).map(dep => {
        if (typeof dep === 'number') return scentIdMap[dep];
        return dep;  // already a scent ID
      }).filter(Boolean);

      const scent = this.createScent({
        title: s.title,
        description: s.description || '',
        prompt: s.prompt || '',
        breed: s.breed || null,
        huntId: hunt.id,
        dependsOn: resolvedDeps,
      });
      scentIdMap[i] = scent.id;
      hunt.scents.push(scent.id);
    }

    hunt.status = HUNT_STATUS.ACTIVE;
    this.save();

    // Auto-assign only scents with no dependencies (roots of the DAG)
    if (opts.autoAssign !== false) {
      for (const scentId of hunt.scents) {
        const scent = this.db.scents[scentId];
        if (!scent.dependsOn || scent.dependsOn.length === 0) {
          this.autoFetch(scentId, scent.breed);
        }
      }
    }

    this.emit('hunt:started', hunt);
    return hunt;
  }

  /**
   * Decompose a big goal into subtasks using Devin, then start a hunt.
   * Returns a promise that resolves to the hunt object once decomposition
   * is complete and all pups are spawned.
   *
   * Features:
   *  - Asks Devin for a dependency-aware DAG of tasks
   *  - Retries up to 3 times on malformed JSON
   *  - Validates task structure before proceeding
   *  - Falls back to single-task if all retries fail
   */
  async decomposeAndHunt(goal, opts = {}) {
    const prompt = [
      'Break the following goal into 2-5 subtasks.',
      'Tasks may depend on other tasks. Use the "dependsOn" array with task indices (0-based) to express ordering.',
      'Tasks with no dependencies run in parallel. Tasks with dependencies wait for those to complete.',
      'For each task, pick the best specialist breed from: retriever (research/data), shepherd (coordination), hound (debugging), terrier (refactoring), guard (testing/security), pointer (code review).',
      '',
      'Respond ONLY with valid JSON — no markdown fences, no explanation. Format:',
      '{"tasks":[{"title":"short title","description":"what to do","breed":"retriever","dependsOn":[]}]}',
      '',
      'Example with dependencies:',
      '{"tasks":[',
      '  {"title":"Research auth approaches","description":"Compare OAuth, JWT, session-based","breed":"retriever","dependsOn":[]},',
      '  {"title":"Implement chosen auth","description":"Build the auth middleware","breed":"terrier","dependsOn":[0]},',
      '  {"title":"Write auth tests","description":"Unit and integration tests","breed":"guard","dependsOn":[1]}',
      ']}',
      '',
      `## Goal\n${goal}`,
    ].join('\n');

    const maxRetries = 3;
    let lastError = null;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        const tasks = await this._runDecomposition(prompt, attempt > 0);
        if (tasks && Array.isArray(tasks) && tasks.length > 0) {
          // Validate structure
          const valid = tasks.every(t =>
            t && typeof t.title === 'string' && t.title.length > 0
          );
          if (!valid) {
            lastError = new Error('Invalid task structure in decomposition response');
            continue;
          }

          // Build scents from decomposed tasks
          const scents = tasks.map(t => ({
            title: t.title || 'Subtask',
            description: t.description || '',
            prompt: t.description || t.title || '',
            breed: t.breed || 'retriever',
            dependsOn: Array.isArray(t.dependsOn) ? t.dependsOn : [],
          }));

          const hunt = await this.startHunt(goal.slice(0, 80), scents, {
            description: goal,
            autoAssign: true,
            ...opts,
          });
          return hunt;
        }
        lastError = new Error('Empty tasks array from decomposition');
      } catch (err) {
        lastError = err;
      }
    }

    // All retries failed — fall back to single task
    console.warn(`Decomposition failed after ${maxRetries} attempts: ${lastError?.message}. Falling back to single task.`);
    const scents = [{ title: goal.slice(0, 80), description: goal, prompt: goal, breed: 'retriever', dependsOn: [] }];
    const hunt = await this.startHunt(goal.slice(0, 80), scents, {
      description: goal,
      autoAssign: true,
      ...opts,
    });
    return hunt;
  }

  /**
   * Decompose a goal into tasks and return the proposed task list without starting a hunt.
   * Used for the human review step before deployment.
   */
  async decomposePreview(goal) {
    const prompt = [
      'Break the following goal into 2-5 subtasks.',
      'Tasks may depend on other tasks. Use the "dependsOn" array with task indices (0-based) to express ordering.',
      'Tasks with no dependencies run in parallel. Tasks with dependencies wait for those to complete.',
      'For each task, pick the best specialist breed from: retriever (research/data), shepherd (coordination), hound (debugging), terrier (refactoring), guard (testing/security), pointer (code review).',
      '',
      'Respond ONLY with valid JSON — no markdown fences, no explanation. Format:',
      '{"tasks":[{"title":"short title","description":"what to do","breed":"retriever","dependsOn":[]}]}',
      '',
      `## Goal\n${goal}`,
    ].join('\n');

    const maxRetries = 3;
    let lastError = null;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        const tasks = await this._runDecomposition(prompt, attempt > 0);
        if (tasks && Array.isArray(tasks) && tasks.length > 0) {
          const valid = tasks.every(t => t && typeof t.title === 'string' && t.title.length > 0);
          if (!valid) { lastError = new Error('Invalid task structure'); continue; }
          return tasks.map(t => ({
            title: t.title || 'Subtask',
            description: t.description || '',
            prompt: t.description || t.title || '',
            breed: t.breed || 'retriever',
            dependsOn: Array.isArray(t.dependsOn) ? t.dependsOn : [],
          }));
        }
        lastError = new Error('Empty tasks array from decomposition');
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError || new Error('Decomposition failed');
  }

  /**
   * Run a single decomposition attempt. Spawns Devin, captures JSON.
   */
  _runDecomposition(prompt, isRetry) {
    const retryHint = isRetry
      ? '\n\nIMPORTANT: Your previous response was not valid JSON. Respond with ONLY the JSON object, nothing else.'
      : '';

    return new Promise((resolve, reject) => {
      const proc = spawn(DEVIN_BIN, buildPrintArgs(prompt + retryHint), {
        env: { ...process.env },
        cwd: os.homedir(),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      proc.stdin.end();

      const chunks = [];
      proc.stdout.on('data', (d) => chunks.push(d.toString()));
      proc.stderr.on('data', (d) => chunks.push(d.toString()));

      proc.on('close', (code) => {
        let raw = chunks.join('');
        // For Claude stream-json, extract the result text
        if (IS_CLAUDE) {
          for (const line of raw.split('\n')) {
            try {
              const evt = JSON.parse(line);
              if (evt.type === 'result' && evt.result) { raw = evt.result; break; }
            } catch {}
          }
        }
        try {
          const tasks = this._extractTasks(raw);
          resolve(tasks);
        } catch (err) {
          reject(err);
        }
      });

      proc.on('error', (err) => reject(err));

      // Timeout after 90 seconds
      setTimeout(() => {
        try { proc.kill(); } catch {}
        reject(new Error('Decomposition timed out'));
      }, 90000);
    });
  }

  /**
   * Extract tasks array from raw Devin output.
   * Tries multiple strategies: direct parse, regex extract, line-by-line scan.
   */
  _extractTasks(raw) {
    // Strategy 1: Direct JSON parse
    try {
      const parsed = JSON.parse(raw.trim());
      if (parsed.tasks && Array.isArray(parsed.tasks)) return parsed.tasks;
    } catch {}

    // Strategy 2: Balanced-brace extraction for {"tasks":[...]}
    const tasksIdx = raw.indexOf('"tasks"');
    if (tasksIdx !== -1) {
      // Walk backward to find the opening brace
      let startIdx = raw.lastIndexOf('{', tasksIdx);
      if (startIdx !== -1) {
        let depth = 0;
        for (let i = startIdx; i < raw.length; i++) {
          if (raw[i] === '{') depth++;
          else if (raw[i] === '}') depth--;
          if (depth === 0) {
            try {
              const parsed = JSON.parse(raw.slice(startIdx, i + 1));
              if (parsed.tasks && Array.isArray(parsed.tasks)) return parsed.tasks;
            } catch {}
            break;
          }
        }
      }
    }

    // Strategy 3: Extract from markdown code fences
    const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fenceMatch) {
      try {
        const parsed = JSON.parse(fenceMatch[1].trim());
        if (parsed.tasks && Array.isArray(parsed.tasks)) return parsed.tasks;
      } catch {}
    }

    // Strategy 4: Find array directly
    const arrayStart = raw.indexOf('[');
    if (arrayStart !== -1) {
      let depth = 0;
      for (let i = arrayStart; i < raw.length; i++) {
        if (raw[i] === '[') depth++;
        else if (raw[i] === ']') depth--;
        if (depth === 0) {
          try {
            const arr = JSON.parse(raw.slice(arrayStart, i + 1));
            if (Array.isArray(arr) && arr.length > 0 && arr[0].title) return arr;
          } catch {}
          break;
        }
      }
    }

    // Strategy 5: Extract from stream-json events if result event was missing
    const lines = raw.split('\n');
    const textParts = [];
    for (const line of lines) {
      try {
        const evt = JSON.parse(line.trim());
        if (evt.type === 'assistant' && evt.message?.content) {
          for (const block of evt.message.content) {
            if (block.type === 'text' && block.text) textParts.push(block.text);
          }
        }
      } catch {}
    }
    if (textParts.length > 0) {
      const assembled = textParts.join('');
      // Recurse with assembled text (no infinite loop — assembled won't have stream-json events)
      try { return this._extractTasks(assembled); } catch {}
    }

    throw new Error('Could not extract valid tasks JSON from decomposition output');
  }

  // ── Walkies (run all idle pups with fresh scents) ─────────────────

  walkies() {
    const freshScents = this.listScents({ status: SCENT_STATUS.FRESH });
    const results = [];
    for (const scent of freshScents) {
      const result = this.autoFetch(scent.id, scent.breed);
      results.push(result);
    }
    return results;
  }

  // ── Stats ─────────────────────────────────────────────────────────

  getStats() {
    const pups = this.listPups();
    return {
      ...this.db.stats,
      activePups: pups.filter(p => p.status === PUP_STATUS.HUNTING).length,
      idlePups: pups.filter(p => p.status === PUP_STATUS.KENNEL).length,
      pausedPups: pups.filter(p => p.status === PUP_STATUS.PAUSED).length,
      howlingPups: pups.filter(p => p.status === PUP_STATUS.HOWLING).length,
      totalPups: pups.length,
      activeHunts: this.listHunts({ status: HUNT_STATUS.ACTIVE }).length,
      freshScents: this.listScents({ status: SCENT_STATUS.FRESH }).length,
    };
  }

  // ── Get pup output stream ─────────────────────────────────────────

  getPupOutput(pupId) {
    return this.outputBuffers.get(pupId) || [];
  }

  // ── Recovery on startup ────────────────────────────────────────────

  /**
   * Called once at startup. Finds pups stuck in hunting/paused/burying
   * (i.e. they had active processes that died when the app closed) and
   * marks them as recoverable. Returns the list so the UI can offer
   * a restart prompt.
   */
  recoverZombies() {
    const recovered = [];
    for (const pup of Object.values(this.db.pups)) {
      if (pup.status === PUP_STATUS.RETIRED) continue;

      const hasProcess = this.processes.has(pup.id);
      if ((pup.status === PUP_STATUS.HUNTING || pup.status === PUP_STATUS.BURYING) && !hasProcess) {
        // Process died — mark as paused so it can be restarted
        pup.status = PUP_STATUS.PAUSED;
        recovered.push(pup);
      }
      // Paused pups with a currentScent are also restartable
      if (pup.status === PUP_STATUS.PAUSED && pup.currentScent) {
        if (!recovered.find(r => r.id === pup.id)) {
          recovered.push(pup);
        }
      }
    }
    if (recovered.length > 0) this.save();
    return recovered;
  }

  /**
   * Restart a pup that was paused/interrupted. Re-spawns the Devin
   * process for its current scent, or for its last completed scent
   * if currentScent is null.
   */
  restartPup(pupId) {
    const pup = this.db.pups[pupId];
    if (!pup) return { ok: false, error: 'Pup not found' };
    if (pup.status === PUP_STATUS.HUNTING && this.processes.has(pupId)) {
      return { ok: false, error: `${pup.name} is already hunting` };
    }
    if (pup.status === PUP_STATUS.RETIRED) {
      return { ok: false, error: `${pup.name} is retired` };
    }

    // Find a scent to restart with
    let scent = null;

    // 1. Current scent (was interrupted)
    if (pup.currentScent) {
      scent = this.db.scents[pup.currentScent];
    }

    // 2. Last completed scent that was lost/cold (retry)
    if (!scent) {
      const candidates = [...(pup.completedScents || [])].reverse();
      for (const sId of candidates) {
        const s = this.db.scents[sId];
        if (s && (s.status === SCENT_STATUS.LOST || s.status === SCENT_STATUS.COLD)) {
          scent = s;
          break;
        }
      }
    }

    if (!scent) {
      return { ok: false, error: `${pup.name} has no task to restart` };
    }

    // Reset the scent for a fresh run
    scent.status = SCENT_STATUS.TRACKED;
    scent.completedAt = null;
    scent.result = null;
    scent.outputLog = [];
    scent.assignedPup = pupId;

    pup.currentScent = scent.id;
    pup.status = PUP_STATUS.HUNTING;
    pup.lastActiveAt = new Date().toISOString();
    this.save();

    // Spawn the process
    this._spawnPup(pup, scent);

    this.emit('pup:updated', pup);
    this.emit('fetch:assigned', { pup, scent });
    return { ok: true, pup, scent };
  }

  /**
   * List pups that can be restarted (paused with a scent, or kennel
   * with a previous lost/cold scent).
   */
  listRestartable() {
    return Object.values(this.db.pups).filter(pup => {
      if (pup.status === PUP_STATUS.RETIRED) return false;
      if (pup.status === PUP_STATUS.HUNTING && this.processes.has(pup.id)) return false;

      // Has a current scent (interrupted)
      if (pup.currentScent && this.db.scents[pup.currentScent]) return true;

      // Has a previous lost/cold scent
      if (pup.completedScents && pup.completedScents.length > 0) {
        return pup.completedScents.some(sId => {
          const s = this.db.scents[sId];
          return s && (s.status === SCENT_STATUS.LOST || s.status === SCENT_STATUS.COLD);
        });
      }
      return false;
    });
  }

  // ── Cleanup on shutdown ───────────────────────────────────────────

  shutdown() {
    for (const [pupId, entry] of this.processes) {
      const pup = this.db.pups[pupId];
      if (pup && pup.currentScent) {
        this._buryBone(pupId, pup.currentScent);
        pup.status = PUP_STATUS.PAUSED;
      }
      try { entry.proc.kill(); } catch (_) { /* ignore */ }
    }
    this.processes.clear();
    this.save();
  }
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

module.exports = {
  PackEngine,
  BREEDS,
  PUP_STATUS,
  SCENT_STATUS,
  HUNT_STATUS,
  PUP_NAMES,
  BACKEND_NAME,
  IS_CLAUDE,
  DEVIN_BIN,
  createStreamJsonParser,
};
