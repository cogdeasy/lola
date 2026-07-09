// Lola — Renderer Process
// Pack leader. Agent orchestrator.
(() => {
  'use strict';

  // ── State ──────────────────────────────────────────────────────────
  const messages = [];
  let isProcessing = false;
  let currentLolaEl = null;
  let currentLolaText = '';
  let fetchCount = parseInt(localStorage.getItem('lola-fetch-count') || '0', 10);
  let currentView = 'chat';
  let selectedPupId = null;
  let activityLog = [];
  let refreshTimer = null;
  let lastPrompt = '';
  let userCancelled = false;
  let discardResponse = false;
  let inputHistory = [];
  let inputHistoryPos = -1;
  let inputHistoryDraft = '';
  let pupSearchQuery = '';
  let scentFilter = 'all';

  try { inputHistory = JSON.parse(localStorage.getItem('lola-input-history') || '[]'); } catch {}
  try {
    const saved = JSON.parse(localStorage.getItem('lola-activity-log') || '[]');
    activityLog = saved.map(a => ({ ...a, time: new Date(a.time) }));
  } catch {}

  // Konami code
  const KONAMI = [
    'ArrowUp','ArrowUp','ArrowDown','ArrowDown',
    'ArrowLeft','ArrowRight','ArrowLeft','ArrowRight','b','a'
  ];
  let konamiPos = 0;

  // ── DOM Helpers ────────────────────────────────────────────────────
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => document.querySelectorAll(s);

  // ── DOM References ─────────────────────────────────────────────────
  const welcomeEl   = $('#welcome');
  const messagesEl  = $('#messages');
  const inputEl     = $('#prompt-input');
  const sendBtn     = $('#send-btn');
  const statusDot   = $('.status-dot');
  const statusText  = $('.status-text');
  const viewToggle  = $('#view-toggle');

  // Watch elements
  const statActive    = $('#stat-active');
  const statIdle      = $('#stat-idle');
  const statHowling   = $('#stat-howling');
  const statHunts     = $('#stat-hunts');
  const statCompleted = $('#stat-completed');
  const pupList       = $('#pup-list');
  const huntList      = $('#hunt-list');
  const scentList     = $('#scent-list');
  const activityFeed  = $('#activity-feed');

  // Pup detail elements
  const pupDIcon    = $('#pup-d-icon');
  const pupDName    = $('#pup-d-name');
  const pupDBreed   = $('#pup-d-breed');
  const pupDStatus  = $('#pup-d-status');
  const pupDActions = $('#pup-d-actions');
  const pupDMessages = $('#pup-d-messages');
  const pupDInput   = $('#pup-d-input');
  const pupDSend    = $('#pup-d-send');
  const pupDInputArea = $('#pup-d-input-area');

  // Chat state per pup
  let pupChatStreaming = false;

  // ── Breeds cache ───────────────────────────────────────────────────
  let breeds = {};
  (async () => {
    try {
      const res = await window.lola.getBreeds();
      if (res.ok) breeds = res.data;
    } catch {}
  })();

  // ── Backend indicator ─────────────────────────────────────────────
  (async () => {
    try {
      const res = await window.lola.getBackend();
      if (res.ok) {
        const badge = document.getElementById('backend-badge');
        if (badge) {
          badge.textContent = res.data.name;
          badge.classList.add(res.data.isClaude ? 'backend-claude' : 'backend-devin');
          badge.title = res.data.bin;
        }
      }
    } catch {}
  })();

  // ── Markdown Renderer ──────────────────────────────────────────────
  function esc(t) {
    return t.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
      .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  }

  function renderMarkdown(raw) {
    const blocks = [];
    let src = raw.replace(/```(\w*)\n([\s\S]*?)```/g, (_, lang, code) => {
      const i = blocks.length;
      blocks.push(`<pre><code class="lang-${lang || 'text'}">${esc(code.trimEnd())}</code></pre>`);
      return `\x00BLOCK${i}\x00`;
    });

    src = esc(src);
    src = src.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    src = src.replace(/^#{4}\s+(.+)$/gm, '<h4>$1</h4>');
    src = src.replace(/^#{3}\s+(.+)$/gm, '<h3>$1</h3>');
    src = src.replace(/^#{2}\s+(.+)$/gm, '<h2>$1</h2>');
    src = src.replace(/^#{1}\s+(.+)$/gm, '<h1>$1</h1>');
    src = src.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    src = src.replace(/(?<!\*)\*(.+?)\*(?!\*)/g, '<em>$1</em>');
    src = src.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" data-external>$1</a>');

    src = src.replace(/^[*\-]\s+(.+)$/gm, '\x00LI$1\x00/LI');
    src = src.replace(/((?:\x00LI[\s\S]*?\x00\/LI\n?)+)/g, (m) => {
      const items = m.replace(/\x00LI([\s\S]*?)\x00\/LI/g, '<li>$1</li>');
      return `<ul>${items}</ul>`;
    });

    src = src.replace(/^\d+\.\s+(.+)$/gm, '\x00OL$1\x00/OL');
    src = src.replace(/((?:\x00OL[\s\S]*?\x00\/OL\n?)+)/g, (m) => {
      const items = m.replace(/\x00OL([\s\S]*?)\x00\/OL/g, '<li>$1</li>');
      return `<ol>${items}</ol>`;
    });

    src = src.replace(/^---+$/gm, '<hr>');
    src = src.replace(/\n{2,}/g, '</p><p>');
    src = src.replace(/\n/g, '<br>');

    blocks.forEach((b, i) => {
      src = src.replace(`\x00BLOCK${i}\x00`, b);
    });

    return `<p>${src}</p>`.replace(/<p>\s*<\/p>/g, '');
  }

  // ── Time helpers ───────────────────────────────────────────────────
  function timeAgo(iso) {
    if (!iso) return '';
    const diff = Date.now() - new Date(iso).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
  }

  function timeShort(d) {
    return (d || new Date()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function fullTime(d) {
    try { return new Date(d).toLocaleString(); } catch { return ''; }
  }

  // ── View System ────────────────────────────────────────────────────
  function switchView(name) {
    if (name === currentView) return;
    currentView = name;

    $$('.view').forEach(v => v.classList.remove('active'));
    const target = $(`#view-${name}`);
    if (target) target.classList.add('active');

    // Update toggle button
    if (viewToggle) viewToggle.setAttribute('data-view', name);

    // Refresh data when entering views
    if (name === 'watch') refreshWatch();
    if (name === 'pup' && selectedPupId) refreshPupDetail(selectedPupId);
    if (name === 'split') renderSplitGrid();
  }

  // ── Status ─────────────────────────────────────────────────────────
  function setStatus(state) {
    statusDot.className = 'status-dot';
    if (state === 'thinking') {
      statusDot.classList.add('thinking');
      statusText.textContent = 'thinking\u2026';
    } else if (state === 'error') {
      statusDot.classList.add('error');
      statusText.textContent = 'error';
    } else if (state === 'working') {
      statusDot.classList.add('working');
      statusText.textContent = 'working\u2026';
    } else {
      statusText.textContent = 'ready';
    }
  }

  // ── Chat: Welcome / Messages toggle ────────────────────────────────
  function showChat() {
    if (welcomeEl.style.display !== 'none') {
      welcomeEl.style.display = 'none';
      messagesEl.style.display = 'flex';
    }
  }

  // ── Chat: Message DOM ──────────────────────────────────────────────
  function addMessageEl(role, content, timestamp) {
    showChat();
    const wrapper = document.createElement('div');
    wrapper.className = `message ${role}`;
    wrapper.style.opacity = '0';
    wrapper.style.transform = 'translateY(8px)';

    const bubble = document.createElement('div');
    bubble.className = 'message-bubble';
    if (role === 'lola') {
      bubble.innerHTML = renderMarkdown(content);
    } else {
      bubble.textContent = content;
    }

    const when = timestamp ? new Date(timestamp) : new Date();
    const ts = document.createElement('span');
    ts.className = 'message-time';
    ts.textContent = timeShort(when);
    ts.title = fullTime(when);

    wrapper.appendChild(bubble);
    wrapper.appendChild(ts);
    messagesEl.appendChild(wrapper);

    requestAnimationFrame(() => {
      wrapper.style.transition = 'opacity .25s ease, transform .25s ease';
      wrapper.style.opacity = '1';
      wrapper.style.transform = 'translateY(0)';
    });

    scrollToBottom();
    return wrapper;
  }

  function updateBubble(el, content) {
    const bubble = el.querySelector('.message-bubble');
    if (bubble) bubble.innerHTML = renderMarkdown(content);
    attachExternalLinks(el);
    scrollToBottom();
  }

  function pushMessage(role, content) {
    messages.push({ role, content, timestamp: new Date() });
    saveChatHistory();
    const el = addMessageEl(role, content);
    if (role === 'lola') {
      addCopyBtn(el, () => content);
      enhanceCodeBlocks(el);
    }
    return el;
  }

  // ── Chat: History persistence ──────────────────────────────────────
  function saveChatHistory() {
    try {
      localStorage.setItem('lola-chat-history', JSON.stringify(messages.slice(-200)));
    } catch {}
  }

  function restoreChatHistory() {
    let saved = [];
    try { saved = JSON.parse(localStorage.getItem('lola-chat-history') || '[]'); } catch {}
    if (!Array.isArray(saved) || saved.length === 0) return;
    for (const msg of saved) {
      messages.push({ role: msg.role, content: msg.content, timestamp: new Date(msg.timestamp) });
      const el = addMessageEl(msg.role, msg.content, msg.timestamp);
      if (msg.role === 'lola') {
        addCopyBtn(el, () => msg.content);
        enhanceCodeBlocks(el);
        attachExternalLinks(el);
      }
    }
  }

  function clearChat() {
    // Cancel any in-flight generation so its streamed response can't
    // re-populate the chat or re-persist history after we've cleared it.
    if (isProcessing) {
      userCancelled = true;
      discardResponse = true;
      window.lola.cancelQuery();
      isProcessing = false;
      unlockInput();
      setStatus('ready');
    }
    removeTyping();
    currentLolaEl = null;
    currentLolaText = '';
    messages.length = 0;
    localStorage.removeItem('lola-chat-history');
    messagesEl.innerHTML = '';
    messagesEl.style.display = 'none';
    welcomeEl.style.display = '';
    toast('Chat cleared', 'info');
  }

  // ── Chat: Export transcript ────────────────────────────────────────
  async function exportChat() {
    if (messages.length === 0) {
      toast('Nothing to export yet', 'warning');
      return;
    }
    const lines = ['# Lola chat transcript', ''];
    for (const msg of messages) {
      const who = msg.role === 'user' ? 'You' : 'Lola';
      lines.push(`### ${who} — ${fullTime(msg.timestamp)}`, '', msg.content, '');
    }
    try {
      const res = await window.lola.exportChat(lines.join('\n'));
      if (res.ok) toast(`Exported to ${res.data}`, 'success');
      else if (res.error !== 'cancelled') toast(res.error || 'Export failed', 'error');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // ── Chat: Copy buttons ─────────────────────────────────────────────
  function addCopyBtn(wrapper, getText) {
    if (!wrapper || wrapper.querySelector('.msg-copy-btn')) return;
    const btn = document.createElement('button');
    btn.className = 'msg-copy-btn';
    btn.title = 'Copy message';
    btn.textContent = '\u2398';
    btn.addEventListener('click', () => {
      navigator.clipboard.writeText(getText()).then(() => {
        btn.textContent = '\u2713';
        setTimeout(() => { btn.textContent = '\u2398'; }, 1200);
      }).catch(() => toast('Copy failed', 'error'));
    });
    wrapper.appendChild(btn);
  }

  function enhanceCodeBlocks(root) {
    (root || document).querySelectorAll('pre').forEach(pre => {
      if (pre.querySelector('.code-copy-btn')) return;
      const btn = document.createElement('button');
      btn.className = 'code-copy-btn';
      btn.textContent = 'copy';
      btn.addEventListener('click', () => {
        const code = pre.querySelector('code');
        navigator.clipboard.writeText(code ? code.textContent : pre.textContent).then(() => {
          btn.textContent = 'copied!';
          setTimeout(() => { btn.textContent = 'copy'; }, 1200);
        }).catch(() => toast('Copy failed', 'error'));
      });
      pre.appendChild(btn);
    });
  }

  function addActionMessage(text) {
    showChat();
    const wrapper = document.createElement('div');
    wrapper.className = 'message lola lola-action';
    const bubble = document.createElement('div');
    bubble.className = 'message-bubble';
    bubble.innerHTML = `<span class="lola-action-prefix">${esc(text)}</span>`;
    wrapper.appendChild(bubble);
    messagesEl.appendChild(wrapper);
    scrollToBottom();
    return wrapper;
  }

  function scrollToBottom() {
    requestAnimationFrame(() => {
      messagesEl.scrollTop = messagesEl.scrollHeight;
    });
  }

  // ── Chat: Typing indicator ─────────────────────────────────────────
  function showTyping() {
    removeTyping();
    const el = document.createElement('div');
    el.className = 'message lola';
    el.id = 'typing-indicator';
    el.innerHTML = `
      <div class="typing-indicator">
        <span class="typing-dot"></span>
        <span class="typing-dot"></span>
        <span class="typing-dot"></span>
      </div>`;
    messagesEl.appendChild(el);
    scrollToBottom();
  }

  function removeTyping() {
    const t = document.getElementById('typing-indicator');
    if (t) t.remove();
  }

  // ── Chat: Input ────────────────────────────────────────────────────
  function autoResize() {
    inputEl.style.height = 'auto';
    const lineH = parseInt(getComputedStyle(inputEl).lineHeight, 10) || 20;
    inputEl.style.height = Math.min(inputEl.scrollHeight, lineH * 5) + 'px';
    inputEl.style.overflowY = inputEl.scrollHeight > lineH * 5 ? 'auto' : 'hidden';
  }

  const stopBtn = $('#stop-btn');

  function lockInput() {
    inputEl.disabled = true;
    sendBtn.disabled = true;
    sendBtn.style.display = 'none';
    if (stopBtn) stopBtn.style.display = '';
    inputEl.closest('.input-wrapper')?.classList.add('glow');
  }

  function unlockInput() {
    inputEl.disabled = false;
    sendBtn.disabled = false;
    sendBtn.style.display = '';
    if (stopBtn) stopBtn.style.display = 'none';
    inputEl.closest('.input-wrapper')?.classList.remove('glow');
    inputEl.focus();
  }

  // ── Chat: External links ───────────────────────────────────────────
  function attachExternalLinks(root) {
    (root || document).querySelectorAll('a[data-external]').forEach(a => {
      if (a._extBound) return;
      a._extBound = true;
      a.addEventListener('click', (e) => {
        e.preventDefault();
        window.lola.openExternal(a.href);
      });
    });
  }

  // ── Chat: Send message ─────────────────────────────────────────────
  async function sendMessage() {
    const text = inputEl.value.trim();
    if (!text || isProcessing) return;

    // Check for pack commands first
    if (handlePackCommand(text)) {
      inputEl.value = '';
      autoResize();
      return;
    }

    isProcessing = true;
    lastPrompt = text;
    if (inputHistory[inputHistory.length - 1] !== text) {
      inputHistory.push(text);
      if (inputHistory.length > 50) inputHistory.shift();
      try { localStorage.setItem('lola-input-history', JSON.stringify(inputHistory)); } catch {}
    }
    inputHistoryPos = -1;
    localStorage.removeItem('lola-draft');
    pushMessage('user', text);
    inputEl.value = '';
    autoResize();
    lockInput();
    setStatus('thinking');
    showTyping();

    // Increment fetch counter
    fetchCount++;
    localStorage.setItem('lola-fetch-count', fetchCount);

    // Stream response from Devin
    currentLolaText = '';
    currentLolaEl = null;
    discardResponse = false;

    window.lola.query(text);
  }

  // ── Pack Commands (chat shortcuts) ─────────────────────────────────
  function handlePackCommand(text) {
    // Accept slash-prefixed commands too (/hunt, /vet, ...)
    if (text.startsWith('/')) text = text.slice(1);
    const lower = text.toLowerCase().trim();

    if (lower === 'clear') { clearChat(); return true; }
    if (lower === 'export') { exportChat(); return true; }
    if (lower === 'help') {
      pushMessage('lola', [
        'Here are my commands:',
        '',
        '- **hunt** [title] — start a hunt (multi-task mission)',
        '- **pack** — open The Watch dashboard',
        '- **vet** — health-check all pups',
        '- **walkies** — auto-assign all fresh tasks',
        '- **clear** — clear this chat',
        '- **export** — export the transcript as Markdown',
        '',
        'Tip: type `/` to see the command menu. Use ↑/↓ to recall previous prompts.',
      ].join('\n'));
      return true;
    }

    // "pack" or "show pack" — switch to watch
    if (lower === 'pack' || lower === 'show pack' || lower === 'the watch') {
      switchView('watch');
      return true;
    }

    // "hunt <title>" — open hunt modal with pre-filled title
    if (lower.startsWith('hunt ')) {
      const title = text.slice(5).trim();
      openHuntModal(title);
      return true;
    }
    if (lower === 'hunt') {
      openHuntModal();
      return true;
    }

    // "vet" — run vet check
    if (lower === 'vet' || lower === 'vet check') {
      runVetCheck();
      return true;
    }

    // "walkies" — assign all fresh scents
    if (lower === 'walkies') {
      runWalkies();
      return true;
    }

    return false;
  }

  // ── Pack: Vet check from chat ──────────────────────────────────────
  async function runVetCheck() {
    addActionMessage('Running vet check on the pack\u2026');
    setStatus('thinking');
    try {
      const res = await window.lola.vetCheck();
      if (res.ok) {
        const issues = res.data;
        if (issues.length === 0) {
          pushMessage('lola', 'All pups are healthy! No issues found.');
        } else {
          const lines = issues.map(i =>
            `- **${i.pup.name}** (${i.severity}): ${i.reason}`
          );
          pushMessage('lola', `Found ${issues.length} issue(s):\n\n${lines.join('\n')}`);
        }
      } else {
        pushMessage('lola', 'Vet check failed: ' + (res.error || 'unknown error'));
      }
    } catch (err) {
      pushMessage('lola', 'Vet check error: ' + err.message);
    }
    setStatus('ready');
  }

  // ── Pack: Walkies from chat ────────────────────────────────────────
  async function runWalkies() {
    addActionMessage('Taking the pack for walkies\u2026');
    setStatus('working');
    try {
      const res = await window.lola.walkies();
      if (res.ok) {
        const results = res.data;
        const assigned = results.filter(r => r.ok).length;
        const failed = results.filter(r => !r.ok).length;
        if (results.length === 0) {
          pushMessage('lola', 'No fresh scents to assign. Create some tasks first!');
        } else {
          pushMessage('lola', `Walkies done! Assigned ${assigned} scent(s)${failed > 0 ? `, ${failed} failed` : ''}.`);
        }
      }
    } catch (err) {
      pushMessage('lola', 'Walkies error: ' + err.message);
    }
    setStatus('ready');
    refreshWatch();
  }

  // ── Devin Response Handlers ────────────────────────────────────────
  window.lola.onResponseChunk((chunk) => {
    if (discardResponse) return;
    if (!currentLolaEl) {
      removeTyping();
      currentLolaEl = addMessageEl('lola', '');
    }
    currentLolaText += chunk;
    updateBubble(currentLolaEl, currentLolaText);
  });

  window.lola.onResponseDone((info) => {
    removeTyping();
    if (discardResponse) {
      discardResponse = false;
      currentLolaEl = null;
      currentLolaText = '';
      isProcessing = false;
      userCancelled = false;
      unlockInput();
      setStatus('ready');
      return;
    }
    if (!currentLolaEl && currentLolaText === '') {
      pushMessage('lola', info.error
        ? `Something went wrong: ${info.error}`
        : 'Done. (No output returned)');
    }
    if (currentLolaEl) {
      messages.push({ role: 'lola', content: currentLolaText, timestamp: new Date() });
      saveChatHistory();
      attachExternalLinks(currentLolaEl);
      const finalText = currentLolaText;
      addCopyBtn(currentLolaEl, () => finalText);
      enhanceCodeBlocks(currentLolaEl);
    }
    if (info.code !== 0 && lastPrompt && !userCancelled) addRetryChip();
    userCancelled = false;
    currentLolaEl = null;
    currentLolaText = '';
    isProcessing = false;
    unlockInput();
    setStatus(info.code === 0 ? 'ready' : 'error');
  });

  // ── Chat: Retry on error ────────────────────────────────────────────
  function addRetryChip() {
    const wrapper = document.createElement('div');
    wrapper.className = 'message lola retry-row';
    const btn = document.createElement('button');
    btn.className = 'btn btn-secondary retry-btn';
    btn.textContent = '\u21BB Retry last prompt';
    btn.addEventListener('click', () => {
      wrapper.remove();
      if (isProcessing || !lastPrompt) return;
      inputEl.value = lastPrompt;
      sendMessage();
    });
    wrapper.appendChild(btn);
    messagesEl.appendChild(wrapper);
    scrollToBottom();
  }

  // ── Chat: Stop generation ──────────────────────────────────────────
  if (stopBtn) {
    stopBtn.addEventListener('click', () => {
      if (!isProcessing) return;
      userCancelled = true;
      window.lola.cancelQuery();
      toast('Stopped', 'info');
    });
  }

  // ── Desktop notifications ──────────────────────────────────────────
  function notify(title, body) {
    if (document.hasFocus()) return;
    try {
      if (Notification.permission === 'granted') {
        new Notification(title, { body, silent: false });
      } else if (Notification.permission !== 'denied') {
        Notification.requestPermission().then(p => {
          if (p === 'granted') new Notification(title, { body });
        });
      }
    } catch {}
  }

  // ── The Watch: Refresh dashboard ───────────────────────────────────
  async function refreshWatch() {
    try {
      const [statsRes, pupsRes, huntsRes, scentsRes] = await Promise.all([
        window.lola.packStats(),
        window.lola.listPups(),
        window.lola.listHunts(),
        window.lola.listScents(),
      ]);

      if (statsRes.ok) renderWatchStats(statsRes.data);
      if (pupsRes.ok) renderPupList(pupsRes.data);
      if (huntsRes.ok) renderHuntList(huntsRes.data);
      if (scentsRes.ok) renderScentList(scentsRes.data, pupsRes.ok ? pupsRes.data : []);
      renderActivityFeed();
      renderBoneList();
      renderBarkList();
      updateMiniStats(statsRes.ok ? statsRes.data : null);
    } catch (err) {
      console.error('Watch refresh error:', err);
    }
  }

  function renderWatchStats(stats) {
    setStatValue(statActive, stats.activePups);
    setStatValue(statIdle, stats.idlePups);
    setStatValue(statHowling, stats.howlingPups);
    setStatValue(statHunts, stats.activeHunts);
    setStatValue(statCompleted, stats.totalScentsCompleted);
  }

  function setStatValue(el, val) {
    if (!el) return;
    el.textContent = val;
    el.setAttribute('data-value', val);
    if (val > 0) {
      el.classList.add('active');
    } else {
      el.classList.remove('active');
    }
  }

  function updateMiniStats(stats) {
    const el = $('#pack-stats-mini');
    if (!el || !stats) return;
    const parts = [];
    if (stats.activePups > 0) parts.push(`${stats.activePups} hunting`);
    if (stats.howlingPups > 0) parts.push(`${stats.howlingPups} howling`);
    if (stats.activeHunts > 0) parts.push(`${stats.activeHunts} hunts`);
    el.textContent = parts.length > 0 ? parts.join(' \u00b7 ') : '';
  }

  // ── The Watch: Pup list — Live Tiles ─────────────────────────────
  async function renderPupList(pups) {
    if (!pupList) return;
    if (pupSearchQuery) {
      const q = pupSearchQuery.toLowerCase();
      pups = pups.filter(p =>
        p.name.toLowerCase().includes(q) ||
        p.breed.toLowerCase().includes(q) ||
        p.status.toLowerCase().includes(q)
      );
      if (pups.length === 0) {
        pupList.innerHTML = '<div class="watch-empty">No pups match your search.</div>';
        return;
      }
    }
    if (pups.length === 0) {
      pupList.innerHTML = '<div class="watch-empty">No pups yet. Create one to get started.</div>';
      return;
    }

    // Fetch last output for hunting pups in parallel
    const outputPromises = pups.map(async pup => {
      if (pup.status === 'hunting' || pup.status === 'howling') {
        try {
          const res = await window.lola.getPupLastOutput(pup.id);
          return res.ok ? res.data : '';
        } catch { return ''; }
      }
      return '';
    });
    const outputs = await Promise.all(outputPromises);

    pupList.innerHTML = pups.map((pup, i) => {
      const breed = breeds[pup.breed] || { emoji: '\uD83D\uDC3E', role: pup.breed };
      const canRestart = (pup.status === 'paused' || pup.status === 'kennel' || pup.status === 'howling')
        && (pup.currentScent || (pup.completedScents && pup.completedScents.length > 0));
      const lastOutput = outputs[i];
      const elapsed = pup.lastActiveAt && pup.status === 'hunting' ? elapsedTime(pup.lastActiveAt) : '';
      return `
        <div class="pup-card status-${pup.status}" data-status="${pup.status}" data-pup-id="${pup.id}">
          <div class="pup-card-top">
            <div class="pup-card-icon">${breed.emoji}</div>
            <div class="pup-card-info">
              <div class="pup-card-name">${esc(pup.name)}${pup.autonomous ? ' <span style="font-size:9px;color:var(--accent);">AUTO</span>' : ''}</div>
              <div class="pup-card-meta">
                <span class="pup-card-status" data-status="${pup.status}">${pup.status}</span>
                ${pup.currentScentTitle ? ` \u00b7 ${esc(pup.currentScentTitle.slice(0, 50))}` : ''}
              </div>
            </div>
            ${elapsed ? `<span class="pup-card-elapsed">${elapsed}</span>` : ''}
            ${canRestart ? `<button class="btn btn-primary pup-restart-btn" data-restart-id="${pup.id}" title="Restart">\u25B6</button>` : ''}
          </div>
          ${lastOutput ? `<div class="pup-card-output">${esc(lastOutput)}</div>` : ''}
        </div>`;
    }).join('');

    // Restart buttons (stop propagation so card click doesn't fire)
    pupList.querySelectorAll('.pup-restart-btn').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-restart-id');
        btn.disabled = true;
        btn.textContent = '\u23F3';
        try {
          const res = await window.lola.restartPup(id);
          if (res.ok) {
            toast(`${res.pup.name} is back on the hunt!`, 'success');
            addActivity(breeds[res.pup.breed]?.emoji || '\uD83D\uDC3E', `${res.pup.name} restarted: ${res.scent.title}`);
          } else {
            toast(res.error || 'Restart failed', 'error');
          }
        } catch (err) {
          toast(err.message, 'error');
        }
        refreshWatch();
      });
    });

    // Click to view pup detail
    pupList.querySelectorAll('.pup-card').forEach(card => {
      card.addEventListener('click', () => {
        const id = card.getAttribute('data-pup-id');
        showPupDetail(id);
      });
    });
  }

  function elapsedTime(iso) {
    const secs = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
    if (secs < 60) return `${secs}s`;
    if (secs < 3600) return `${Math.floor(secs / 60)}m`;
    return `${Math.floor(secs / 3600)}h ${Math.floor((secs % 3600) / 60)}m`;
  }

  // ── The Watch: Hunt list ───────────────────────────────────────────
  function renderHuntList(hunts) {
    if (!huntList) return;
    const active = hunts.filter(h => h.status === 'active' || h.status === 'planning');
    const recent = hunts.filter(h => h.status === 'complete').slice(0, 3);
    const all = [...active, ...recent];

    if (all.length === 0) {
      huntList.innerHTML = '<div class="watch-empty">No hunts yet. Start one from chat.</div>';
      return;
    }

    huntList.innerHTML = '';
    for (const hunt of all) {
      const card = document.createElement('div');
      card.className = 'hunt-card';
      card.setAttribute('data-hunt-id', hunt.id);

      // Get progress
      const progress = hunt.progress || { total: 0, found: 0, lost: 0, active: 0 };
      const pct = progress.total > 0
        ? Math.round(((progress.found + progress.lost) / progress.total) * 100)
        : 0;

      card.innerHTML = `
        <div class="hunt-card-title">${esc(hunt.title)}</div>
        <div class="hunt-card-progress">
          <div class="hunt-progress-bar">
            <div class="hunt-progress-fill" style="width: ${pct}%"></div>
          </div>
        </div>
        <div class="hunt-card-meta">
          <span>${hunt.status}</span>
          <span>${progress.found}/${progress.total} found</span>
          <span>${timeAgo(hunt.createdAt)}</span>
        </div>`;
      huntList.appendChild(card);
    }
  }

  // ── The Watch: Task / Scent list ───────────────────────────────────
  const SCENT_ICONS = {
    fresh: '\uD83D\uDFE2',   // green circle
    tracked: '\uD83D\uDD35',  // blue circle
    trailed: '\u23F3',        // hourglass
    found: '\u2705',          // check
    lost: '\u274C',           // cross
    cold: '\u26AA',           // white circle
  };

  function renderScentList(scents, pups) {
    if (!scentList) return;
    let all;
    if (scentFilter === 'active') {
      all = scents.filter(s => s.status === 'fresh' || s.status === 'tracked' || s.status === 'trailed');
    } else if (scentFilter === 'done') {
      all = scents.filter(s => s.status === 'found').slice(0, 20);
    } else if (scentFilter === 'failed') {
      all = scents.filter(s => s.status === 'lost').slice(0, 20);
    } else {
      // Show recent + active scents (not ancient completed ones)
      const relevant = scents.filter(s =>
        s.status !== 'found' && s.status !== 'lost' && s.status !== 'cold'
      );
      const recentDone = scents.filter(s =>
        s.status === 'found' || s.status === 'lost'
      ).slice(0, 5);
      all = [...relevant, ...recentDone];
    }

    if (all.length === 0) {
      scentList.innerHTML = '<div class="watch-empty">No tasks here.</div>';
      return;
    }

    const pupMap = {};
    for (const p of pups) pupMap[p.id] = p;

    scentList.innerHTML = all.map(s => {
      const icon = SCENT_ICONS[s.status] || '\u2753';
      const pup = s.assignedPup ? pupMap[s.assignedPup] : null;
      const pupLabel = pup ? pup.name : '';
      const statusCls = s.status === 'trailed' ? 'hunting' : s.status === 'found' ? 'done' : s.status === 'lost' ? 'failed' : '';
      const depCount = (s.dependsOn && s.dependsOn.length > 0) ? s.dependsOn.length : 0;
      const depBadge = depCount > 0 ? `<span class="scent-deps">\u2190 ${depCount} dep${depCount > 1 ? 's' : ''}</span>` : '';
      const errorHint = s.status === 'lost' && s.resultSummary
        ? `<div class="scent-error">${esc(s.resultSummary.slice(-200))}</div>` : '';
      const assignBtn = s.status === 'fresh'
        ? `<button class="btn btn-secondary scent-assign-btn" data-scent-id="${s.id}" data-scent-title="${esc(s.title)}">Assign</button>` : '';
      return `
        <div class="scent-card ${statusCls}">
          <span class="scent-icon">${icon}</span>
          <div class="scent-info">
            <div class="scent-title">${esc(s.title)}${depBadge}</div>
            <div class="scent-meta">
              <span class="scent-status">${s.status}</span>
              ${pupLabel ? ` \u00b7 ${esc(pupLabel)}` : ''}
              ${s.startedAt ? ` \u00b7 ${timeAgo(s.startedAt)}` : ''}
            </div>
            ${errorHint}
          </div>
          ${assignBtn}
        </div>`;
    }).join('');

    scentList.querySelectorAll('.scent-assign-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openAssignModal(btn.getAttribute('data-scent-id'), btn.getAttribute('data-scent-title'));
      });
    });
  }

  // ── The Watch: Manual task assignment ───────────────────────────────
  let assignScentId = null;

  async function openAssignModal(scentId, scentTitle) {
    assignScentId = scentId;
    const titleEl = $('#assign-scent-title');
    if (titleEl) titleEl.textContent = scentTitle || '';
    const listEl = $('#assign-pup-list');
    if (listEl) {
      listEl.innerHTML = '<div class="watch-empty">Loading pups\u2026</div>';
      try {
        const res = await window.lola.listPups();
        const available = res.ok ? res.data.filter(p => p.status === 'kennel' || p.status === 'paused') : [];
        if (available.length === 0) {
          listEl.innerHTML = '<div class="watch-empty">No idle pups. Use Auto-pick to spawn one.</div>';
        } else {
          listEl.innerHTML = available.map(p => {
            const breed = breeds[p.breed] || { emoji: '\uD83D\uDC3E', role: p.breed };
            return `
              <div class="assign-pup-option" data-pup-id="${p.id}">
                <span class="breed-option-icon">${breed.emoji}</span>
                <span class="breed-option-name">${esc(p.name)}</span>
                <span class="breed-option-role">${esc(breed.role || p.breed)} \u00b7 ${p.status}</span>
              </div>`;
          }).join('');
          listEl.querySelectorAll('.assign-pup-option').forEach(opt => {
            opt.addEventListener('click', () => doAssign(opt.getAttribute('data-pup-id')));
          });
        }
      } catch {
        listEl.innerHTML = '<div class="watch-empty">Error loading pups.</div>';
      }
    }
    openModal('modal-assign');
  }

  async function doAssign(pupId) {
    if (!assignScentId) return;
    closeModal('modal-assign');
    setStatus('working');
    try {
      const res = pupId
        ? await window.lola.packFetch(assignScentId, pupId)
        : await window.lola.autoFetch(assignScentId);
      if (res.ok) {
        toast('Task assigned!', 'success');
      } else {
        toast(res.error || 'Assignment failed', 'error');
      }
    } catch (err) {
      toast(err.message, 'error');
    }
    assignScentId = null;
    setStatus('ready');
    refreshWatch();
  }

  const assignAutoBtn = $('#assign-auto');
  if (assignAutoBtn) {
    assignAutoBtn.addEventListener('click', () => doAssign(null));
  }

  // ── The Watch: Activity feed ───────────────────────────────────────
  function addActivity(icon, text) {
    activityLog.unshift({ icon, text, time: new Date() });
    if (activityLog.length > 50) activityLog.pop();
    try { localStorage.setItem('lola-activity-log', JSON.stringify(activityLog)); } catch {}
    if (currentView === 'watch') renderActivityFeed();
  }

  function renderActivityFeed() {
    if (!activityFeed) return;
    if (activityLog.length === 0) {
      activityFeed.innerHTML = '<div class="watch-empty">Waiting for pack activity...</div>';
      return;
    }

    activityFeed.innerHTML = activityLog.slice(0, 20).map(a => `
      <div class="activity-item">
        <span class="activity-icon">${a.icon}</span>
        <span>${esc(a.text)}</span>
        <span class="activity-time" title="${esc(fullTime(a.time))}">${timeAgo(a.time.toISOString())}</span>
      </div>`
    ).join('');
  }

  // ── The Watch: Bones list ──────────────────────────────────────────
  const boneList = $('#bone-list');

  async function renderBoneList() {
    if (!boneList) return;
    try {
      const res = await window.lola.listBones();
      if (!res.ok || !res.data || res.data.length === 0) {
        boneList.innerHTML = '<div class="watch-empty">No bones buried yet.</div>';
        return;
      }
      boneList.innerHTML = res.data.slice(0, 10).map(bone => `
        <div class="bone-card ${bone.dugUp ? 'dug-up' : ''}" data-bone-id="${bone.id}">
          <div class="bone-card-header">
            <span class="bone-card-icon">${bone.dugUp ? '\uD83E\uDDB4' : '\uD83D\uDC3E'}</span>
            <span class="bone-card-title">${esc(bone.scentTitle || 'unknown task')}</span>
            <span class="bone-card-meta">${timeAgo(bone.buriedAt)}</span>
          </div>
          <div class="bone-card-preview">${esc((bone.state || '').slice(-120))}</div>
        </div>`
      ).join('');

      boneList.querySelectorAll('.bone-card').forEach(card => {
        card.addEventListener('click', async () => {
          const boneId = card.getAttribute('data-bone-id');
          try {
            const res = await window.lola.dig(boneId);
            if (res.ok) {
              toast('Bone dug up! State recovered.', 'success');
              renderBoneList();
            }
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });
    } catch (err) {
      boneList.innerHTML = '<div class="watch-empty">Error loading bones.</div>';
    }
  }

  // ── The Watch: Barks list ──────────────────────────────────────────
  const barkList = $('#bark-list');

  async function renderBarkList() {
    if (!barkList) return;
    try {
      const res = await window.lola.listBarks({ limit: 20 });
      if (!res.ok || !res.data || res.data.length === 0) {
        barkList.innerHTML = '<div class="watch-empty">No barks yet.</div>';
        return;
      }
      barkList.innerHTML = res.data.slice(-15).reverse().map(bark => `
        <div class="bark-card">
          <span class="bark-card-from">${esc(bark.from)}</span>
          <span class="bark-card-message">${esc(bark.message)}</span>
          <span class="bark-card-time">${timeAgo(bark.timestamp)}</span>
        </div>`
      ).join('');
    } catch (err) {
      barkList.innerHTML = '<div class="watch-empty">Error loading barks.</div>';
    }
  }

  // ── Context Panel: Slack, Granola, Notion ──────────────────────────
  async function refreshContextPanel() {
    // Fetch all three in parallel
    const [slackRes, granolaRes, notionRes] = await Promise.allSettled([
      window.lola.fetchSlack(),
      window.lola.fetchGranola(),
      window.lola.fetchNotion(),
    ]);

    const slackBody = $('#ctx-slack-body');
    const granolaBody = $('#ctx-granola-body');
    const notionBody = $('#ctx-notion-body');

    // Slack
    if (slackBody) {
      const res = slackRes.status === 'fulfilled' ? slackRes.value : null;
      if (res && res.ok && res.data && res.data.length > 0) {
        slackBody.innerHTML = res.data.map(item => `
          <div class="context-item">
            <div class="context-item-channel">${esc(item.channel)}</div>
            <div class="context-item-text">${esc(item.text)}</div>
          </div>`
        ).join('');
      } else {
        const err = res && res.error ? res.error : 'Not connected';
        slackBody.innerHTML = `<div class="watch-empty">${esc(err)}</div>`;
      }
    }

    // Granola
    if (granolaBody) {
      const res = granolaRes.status === 'fulfilled' ? granolaRes.value : null;
      if (res && res.ok && res.data && res.data.length > 0) {
        granolaBody.innerHTML = res.data.map(note => `
          <div class="context-item">
            <div class="context-item-title">${esc(note.title || 'Untitled')}</div>
            <div class="context-item-meta">${timeAgo(note.updated_at || note.created_at)}</div>
          </div>`
        ).join('');
      } else {
        const err = res && res.error ? res.error : 'Not connected';
        granolaBody.innerHTML = `<div class="watch-empty">${esc(err)}</div>`;
      }
    }

    // Notion
    if (notionBody) {
      const res = notionRes.status === 'fulfilled' ? notionRes.value : null;
      if (res && res.ok && res.data && res.data.length > 0) {
        notionBody.innerHTML = res.data.map(page => `
          <div class="context-item">
            <div class="context-item-title">${page.icon ? page.icon + ' ' : ''}${esc(page.title || 'Untitled')}</div>
            <div class="context-item-meta">${page.status ? page.status + ' \u00B7 ' : ''}${timeAgo(page.last_edited)}</div>
          </div>`
        ).join('');
      } else {
        const err = res && res.error ? res.error : 'Not connected';
        notionBody.innerHTML = `<div class="watch-empty">${esc(err)}</div>`;
      }
    }
  }

  // Context panel refresh button
  const btnRefreshContext = $('#btn-refresh-context');
  if (btnRefreshContext) {
    btnRefreshContext.addEventListener('click', () => {
      btnRefreshContext.textContent = '\u23F3';
      refreshContextPanel().finally(() => {
        btnRefreshContext.textContent = '\u21BB';
      });
    });
  }

  // ── Pup Detail View — Chat Interface ────────────────────────────────
  async function showPupDetail(pupId) {
    selectedPupId = pupId;
    switchView('pup');
    await refreshPupDetail(pupId);
    if (pupDInput) {
      pupDInput.focus();
    }
  }

  async function refreshPupDetail(pupId) {
    try {
      const res = await window.lola.getPup(pupId);
      if (!res.ok) return;
      const pup = res.data;
      const breed = breeds[pup.breed] || { emoji: '\uD83D\uDC3E', role: pup.breed };

      // Header
      if (pupDIcon) pupDIcon.textContent = breed.emoji;
      if (pupDName) {
        pupDName.textContent = pup.name;
        pupDName.title = 'Click to rename';
        pupDName.classList.add('renameable');
        pupDName.onclick = () => startRenamePup(pup.id, pup.name);
      }
      if (pupDBreed) pupDBreed.textContent = `${breed.role || pup.breed}`;
      if (pupDStatus) {
        pupDStatus.textContent = pup.status;
        pupDStatus.className = `pup-status-badge status-${pup.status}`;
        pupDStatus.setAttribute('data-status', pup.status);
      }

      // Actions
      if (pupDActions) {
        pupDActions.innerHTML = '';
        if (pup.status === 'hunting') {
          pupDActions.appendChild(makeBtn('Sit', 'btn-secondary', () => doPupAction('sit', pupId)));
          pupDActions.appendChild(makeBtn('Recall', 'btn-secondary', () => doPupAction('recall', pupId)));
        } else if (pup.status === 'paused') {
          pupDActions.appendChild(makeBtn('Resume', 'btn-primary', () => doRestart(pupId)));
          pupDActions.appendChild(makeBtn('Recall', 'btn-secondary', () => doPupAction('recall', pupId)));
        } else if (pup.status === 'howling') {
          pupDActions.appendChild(makeBtn('Retry', 'btn-primary', () => doRestart(pupId)));
          pupDActions.appendChild(makeBtn('Recall', 'btn-secondary', () => doPupAction('recall', pupId)));
        }
        if (pup.status !== 'retired' && pup.status !== 'hunting') {
          pupDActions.appendChild(makeBtn('Retire', 'btn-danger', () => doPupAction('retire', pupId)));
        }
      }

      // Input placeholder
      if (pupDInput) {
        pupDInput.placeholder = `Message ${pup.name}...`;
        pupDInput.disabled = (pup.status === 'retired');
      }
      if (pupDSend) {
        pupDSend.disabled = (pup.status === 'retired');
      }

      // Render conversation
      await renderPupChat(pupId, pup);
    } catch (err) {
      console.error('Pup detail error:', err);
    }
  }

  async function renderPupChat(pupId, pup) {
    if (!pupDMessages) return;

    // Get conversation history
    const convRes = await window.lola.getPupConversation(pupId);
    const conversation = convRes.ok ? convRes.data : [];
    const breed = breeds[pup.breed] || { emoji: '\uD83D\uDC3E', role: pup.breed };

    // If pup is actively hunting a scent (not via chat), show live output panel
    if (pup.status === 'hunting' && pup.currentScent && !pupChatStreaming) {
      const scentRes = await window.lola.getScent(pup.currentScent);
      const scentTitle = scentRes.ok ? scentRes.data.title : 'task';
      // Get existing output buffer
      let existingOutput = '';
      try {
        const outputRes = await window.lola.getPupOutput(pup.id);
        if (outputRes.ok && Array.isArray(outputRes.data)) {
          existingOutput = outputRes.data.join('');
        }
      } catch {}

      pupDMessages.innerHTML = `
        <div class="pup-live-output">
          <div class="pup-live-header">
            <span class="pup-live-dot"></span>
            <strong>${esc(pup.name)}</strong> is hunting: "${esc(scentTitle)}"
          </div>
          <pre class="pup-live-stream" id="pup-live-stream">${esc(existingOutput)}</pre>
        </div>`;
      const streamEl = document.getElementById('pup-live-stream');
      if (streamEl) streamEl.scrollTop = streamEl.scrollHeight;
      return;
    }

    // If no conversation, show welcome or recent task output
    if (conversation.length === 0 && pup.status !== 'hunting') {
      const currentTask = pup.currentScent
        ? await window.lola.getScent(pup.currentScent).then(r => r.ok ? r.data.title : null).catch(() => null)
        : null;

      // Check for recent completed/failed scent output
      let recentOutput = '';
      if (pup.completedScents && pup.completedScents.length > 0) {
        const lastScentId = pup.completedScents[pup.completedScents.length - 1];
        try {
          const scentRes = await window.lola.getScent(lastScentId);
          if (scentRes.ok && scentRes.data.resultSummary) {
            const s = scentRes.data;
            const statusLabel = s.status === 'found' ? '✅ Completed' : '❌ Failed';
            recentOutput = `
              <div class="pup-recent-output">
                <div class="pup-recent-header">${statusLabel}: ${esc(s.title)}</div>
                <pre class="pup-recent-content">${esc(s.resultSummary)}</pre>
              </div>`;
          }
        } catch {}
      }
      // Also check outputTail for pups that failed before completing
      if (!recentOutput && pup.outputTail && pup.outputTail.length > 0) {
        recentOutput = `
          <div class="pup-recent-output">
            <div class="pup-recent-header">Last output</div>
            <pre class="pup-recent-content">${esc(pup.outputTail.join(''))}</pre>
          </div>`;
      }

      pupDMessages.innerHTML = `
        <div class="pup-chat-welcome">
          <div class="welcome-icon">${breed.emoji}</div>
          <div class="welcome-text">
            ${currentTask
              ? `<strong>${esc(pup.name)}</strong> is working on: "${esc(currentTask)}"`
              : `<strong>${esc(pup.name)}</strong> is in the kennel. Send a message to put them to work!`
            }
          </div>
          ${recentOutput}
        </div>`;
      return;
    }

    // Render messages
    let html = '';
    for (const msg of conversation) {
      const isUser = msg.role === 'user';
      const time = msg.timestamp ? formatTime(msg.timestamp) : '';
      html += `
        <div class="pup-chat-msg ${isUser ? 'from-user' : 'from-pup'}">
          <div class="pup-chat-bubble">${isUser ? esc(msg.text) : renderMarkdown(msg.text)}</div>
          <div class="pup-chat-meta">${isUser ? 'You' : pup.name} ${time ? '\u00B7 ' + time : ''}</div>
        </div>`;
    }

    // If pup is currently hunting (streaming), add indicator
    if (pup.status === 'hunting' && pupChatStreaming) {
      html += `
        <div class="pup-chat-msg from-pup" id="pup-streaming-msg">
          <div class="pup-chat-bubble" id="pup-streaming-text"></div>
          <div class="pup-chat-streaming">
            <span class="dot"></span><span class="dot"></span><span class="dot"></span>
            <span style="margin-left:4px">${esc(pup.name)} is thinking...</span>
          </div>
        </div>`;
    }

    pupDMessages.innerHTML = html;
    pupDMessages.scrollTop = pupDMessages.scrollHeight;
  }

  function formatTime(ts) {
    try {
      const d = new Date(ts);
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch { return ''; }
  }

  // ── Send chat message to pup ──────────────────────────────────────
  async function sendPupMessage() {
    if (!selectedPupId || !pupDInput) return;
    const text = (pupDInput.value || '').trim();
    if (!text) return;

    pupDInput.value = '';
    pupDInput.style.height = 'auto';
    pupChatStreaming = true;

    // Immediately add user message to UI
    if (pupDMessages) {
      // Remove welcome if present
      const welcome = pupDMessages.querySelector('.pup-chat-welcome');
      if (welcome) welcome.remove();

      const msgEl = document.createElement('div');
      msgEl.className = 'pup-chat-msg from-user';
      msgEl.innerHTML = `
        <div class="pup-chat-bubble">${esc(text)}</div>
        <div class="pup-chat-meta">You \u00B7 ${formatTime(new Date().toISOString())}</div>`;
      pupDMessages.appendChild(msgEl);

      // Add streaming indicator
      const streamEl = document.createElement('div');
      streamEl.className = 'pup-chat-msg from-pup';
      streamEl.id = 'pup-streaming-msg';
      streamEl.innerHTML = `
        <div class="pup-chat-bubble" id="pup-streaming-text"></div>
        <div class="pup-chat-streaming">
          <span class="dot"></span><span class="dot"></span><span class="dot"></span>
          <span style="margin-left:4px">Thinking...</span>
        </div>`;
      pupDMessages.appendChild(streamEl);
      pupDMessages.scrollTop = pupDMessages.scrollHeight;
    }

    if (pupDSend) pupDSend.disabled = true;
    setStatus('working');

    try {
      const res = await window.lola.chatPup(selectedPupId, text);
      if (!res.ok) {
        toast(res.error || 'Chat failed', 'error');
        pupChatStreaming = false;
        removeStreamingIndicator();
      }
    } catch (err) {
      toast(err.message, 'error');
      pupChatStreaming = false;
      removeStreamingIndicator();
    }
    setStatus('ready');
  }

  function removeStreamingIndicator() {
    const streamEl = document.getElementById('pup-streaming-msg');
    if (streamEl) streamEl.remove();
  }

  // Pup chat input handlers
  if (pupDSend) {
    pupDSend.addEventListener('click', sendPupMessage);
  }
  if (pupDInput) {
    pupDInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendPupMessage();
      }
    });
    // Auto-resize textarea
    pupDInput.addEventListener('input', () => {
      pupDInput.style.height = 'auto';
      pupDInput.style.height = Math.min(pupDInput.scrollHeight, 120) + 'px';
    });
  }

  async function doPupAction(action, pupId) {
    try {
      let res;
      switch (action) {
        case 'sit': res = await window.lola.sit(pupId); break;
        case 'heel': res = await window.lola.heel(pupId); break;
        case 'recall': res = await window.lola.recall(pupId); break;
        case 'howl': res = await window.lola.howl(pupId); break;
        case 'retire': res = await window.lola.retirePup(pupId); break;
      }
      if (res && res.ok) {
        toast(`${res.data.name}: ${action}`, 'success');
        await refreshPupDetail(pupId);
        refreshWatch();
      } else {
        toast(res?.error || 'Action failed', 'error');
      }
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function doRestart(pupId) {
    setStatus('working');
    try {
      const res = await window.lola.restartPup(pupId);
      if (res.ok) {
        toast(`${res.pup.name} is back on the hunt!`, 'success');
        addActivity(breeds[res.pup.breed]?.emoji || '\uD83D\uDC3E', `${res.pup.name} restarted: ${res.scent.title}`);
        await refreshPupDetail(pupId);
        refreshWatch();
      } else {
        toast(res.error || 'Restart failed', 'error');
      }
    } catch (err) {
      toast(err.message, 'error');
    }
    setStatus('ready');
  }

  // ── Pup Detail: Inline rename ─────────────────────────────────────
  function startRenamePup(pupId, currentName) {
    if (!pupDName || pupDName.querySelector('input')) return;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'pup-rename-input';
    input.value = currentName;
    pupDName.textContent = '';
    pupDName.appendChild(input);
    input.focus();
    input.select();

    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      const newName = input.value.trim();
      if (save && newName && newName !== currentName) {
        try {
          const res = await window.lola.renamePup(pupId, newName);
          if (res.ok) {
            toast(`Renamed to ${newName}`, 'success');
            addActivity('\u270F\uFE0F', `${currentName} renamed to ${newName}`);
          } else {
            toast(res.error || 'Rename failed', 'error');
          }
        } catch (err) {
          toast(err.message, 'error');
        }
      }
      await refreshPupDetail(pupId);
      refreshWatch();
    };

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.stopPropagation(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('click', (e) => e.stopPropagation());
  }

  function makeBtn(label, cls, onclick) {
    const btn = document.createElement('button');
    btn.className = `btn ${cls}`;
    btn.textContent = label;
    btn.addEventListener('click', onclick);
    return btn;
  }

  // ── Modals ─────────────────────────────────────────────────────────
  function openModal(id) {
    const overlay = $(`#${id}`);
    if (!overlay) return;
    overlay.style.display = 'flex';
    requestAnimationFrame(() => overlay.classList.add('visible'));
    // Focus first input
    const inp = overlay.querySelector('input, textarea');
    if (inp) setTimeout(() => inp.focus(), 100);
  }

  function closeModal(id) {
    const overlay = $(`#${id}`);
    if (!overlay) return;
    overlay.classList.remove('visible');
    setTimeout(() => { overlay.style.display = 'none'; }, 200);
  }

  // Close buttons
  document.querySelectorAll('[data-close]').forEach(btn => {
    btn.addEventListener('click', () => {
      const modal = btn.closest('.modal-overlay');
      if (modal) {
        modal.classList.remove('visible');
        setTimeout(() => { modal.style.display = 'none'; }, 200);
      }
    });
  });

  // Click outside modal to close
  document.querySelectorAll('.modal-overlay').forEach(overlay => {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        overlay.classList.remove('visible');
        setTimeout(() => { overlay.style.display = 'none'; }, 200);
      }
    });
  });

  // ── Hunt Modal ─────────────────────────────────────────────────────
  function openHuntModal(prefillTitle) {
    const titleInput = $('#hunt-title-input');
    const scentsInput = $('#hunt-scents-input');
    const autoAssign = $('#hunt-auto-assign');
    if (titleInput) titleInput.value = prefillTitle || '';
    if (scentsInput) scentsInput.value = '';
    if (autoAssign) autoAssign.checked = true;
    openModal('modal-hunt');
  }

  const huntSubmitBtn = $('#hunt-submit');
  if (huntSubmitBtn) {
    huntSubmitBtn.addEventListener('click', async () => {
      const title = ($('#hunt-title-input')?.value || '').trim();
      const scentsRaw = ($('#hunt-scents-input')?.value || '').trim();
      const autoAssign = $('#hunt-auto-assign')?.checked ?? true;

      if (!title) {
        toast('Give the hunt a name!', 'warning');
        return;
      }

      const scentLines = scentsRaw.split('\n').map(s => s.trim()).filter(Boolean);
      if (scentLines.length === 0) {
        toast('Add at least one task', 'warning');
        return;
      }

      const scents = scentLines.map(line => ({
        title: line,
        prompt: line,
      }));

      closeModal('modal-hunt');
      setStatus('working');
      addActionMessage(`Starting hunt: ${title}`);

      try {
        const res = await window.lola.startHunt(title, scents, { autoAssign });
        if (res.ok) {
          toast(`Hunt started: ${title}`, 'success');
          pushMessage('lola', `Hunt **${esc(title)}** started with ${scents.length} task(s). ${autoAssign ? 'Pups are auto-assigned.' : 'Assign pups manually from The Watch.'}`);
          refreshWatch();
        } else {
          toast(res.error || 'Hunt failed', 'error');
        }
      } catch (err) {
        toast(err.message, 'error');
      }
      setStatus('ready');
    });
  }

  // ── Pup Modal ──────────────────────────────────────────────────────
  let selectedBreed = 'retriever';

  function openPupModal() {
    const nameInput = $('#pup-name-input');
    const taskInput = $('#pup-task-input');
    const autoToggle = $('#pup-autonomous');
    if (nameInput) nameInput.value = '';
    if (taskInput) taskInput.value = '';
    if (autoToggle) autoToggle.checked = false;
    selectedBreed = 'retriever';
    renderBreedGrid();
    openModal('modal-pup');
  }

  function renderBreedGrid() {
    const grid = $('#breed-grid');
    if (!grid) return;
    grid.innerHTML = '';

    for (const [key, info] of Object.entries(breeds)) {
      const opt = document.createElement('div');
      opt.className = `breed-option${key === selectedBreed ? ' selected' : ''}`;
      opt.setAttribute('data-breed', key);
      opt.innerHTML = `
        <span class="breed-option-icon">${info.emoji}</span>
        <span class="breed-option-name">${key}</span>
        <span class="breed-option-role">${info.role}</span>`;
      opt.addEventListener('click', () => {
        selectedBreed = key;
        grid.querySelectorAll('.breed-option').forEach(o => o.classList.remove('selected'));
        opt.classList.add('selected');
      });
      grid.appendChild(opt);
    }
  }

  const pupSubmitBtn = $('#pup-submit');
  if (pupSubmitBtn) {
    pupSubmitBtn.addEventListener('click', async () => {
      const name = ($('#pup-name-input')?.value || '').trim();
      const task = ($('#pup-task-input')?.value || '').trim();
      const autonomous = $('#pup-autonomous')?.checked || false;

      if (!task) {
        toast('Give the pup something to do!', 'warning');
        return;
      }

      closeModal('modal-pup');
      setStatus('working');
      try {
        // Create the pup
        const pupRes = await window.lola.createPup({
          name: name || undefined,
          breed: selectedBreed,
          autonomous,
        });
        if (!pupRes.ok) {
          toast(pupRes.error || 'Failed to create pup', 'error');
          setStatus('ready');
          return;
        }
        const pup = pupRes.data;
        const breedEmoji = breeds[selectedBreed]?.emoji || '\uD83D\uDC3E';
        addActivity(breedEmoji, `${pup.name} (${selectedBreed}) joined the pack`);

        // Create a scent (task) for this pup
        const scentRes = await window.lola.createScent({
          title: task,
          prompt: task,
          breed: selectedBreed,
        });
        if (!scentRes.ok) {
          toast('Pup created but task failed: ' + (scentRes.error || 'unknown'), 'error');
          setStatus('ready');
          refreshWatch();
          return;
        }

        // Assign the scent to the pup — this spawns the Devin process
        const fetchRes = await window.lola.packFetch(scentRes.data.id, pup.id);
        if (fetchRes.ok) {
          toast(`${pup.name} is on it!`, 'success');
          addActivity(breedEmoji, `${pup.name} is hunting: ${task}`);
        } else {
          toast(`${pup.name} created but fetch failed: ${fetchRes.error}`, 'error');
        }
        refreshWatch();
      } catch (err) {
        toast(err.message, 'error');
      }
      setStatus('ready');
    });
  }

  // ── Toasts ─────────────────────────────────────────────────────────
  function toast(msg, type = 'info') {
    const container = $('#toast-container');
    if (!container) return;

    // Cap stacked toasts at 4
    while (container.children.length >= 4) container.firstChild.remove();

    const el = document.createElement('div');
    el.className = `lola-toast ${type}`;
    el.textContent = msg;
    el.title = 'Click to dismiss';
    container.appendChild(el);

    const dismiss = () => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 400);
    };
    el.addEventListener('click', dismiss);
    setTimeout(dismiss, 3500);
  }

  // ── Decompose Modal (Unleash the Pack) — two-phase: preview → review → deploy
  const decomposeSubmitBtn = $('#decompose-submit');
  let _decomposePhase = 'input'; // 'input' | 'review'
  let _decomposeTasks = [];      // proposed tasks from preview
  let _decomposeGoal = '';

  const BREED_EMOJI = {
    retriever: '🦮', shepherd: '🐕', hound: '🐕‍🦺',
    terrier: '🐾', guard: '🦴', pointer: '👃',
  };

  function renderReviewPanel(tasks) {
    const list = $('#decompose-review-list');
    if (!list) return;
    list.innerHTML = tasks.map((t, i) => {
      const emoji = BREED_EMOJI[t.breed] || '🐕';
      const deps = t.dependsOn.length
        ? `<span class="review-dep-badge">depends on: ${t.dependsOn.map(d => `#${d + 1}`).join(', ')}</span>`
        : `<span class="review-dep-badge review-dep-parallel">parallel</span>`;
      return `
        <div class="review-task-card" data-task-index="${i}">
          <label class="review-task-toggle">
            <input type="checkbox" checked data-task-index="${i}">
            <span class="review-task-num">#${i + 1}</span>
          </label>
          <div class="review-task-info">
            <div class="review-task-header">
              <span class="review-breed-badge">${emoji} ${t.breed}</span>
              ${deps}
            </div>
            <div class="review-task-title">${t.title}</div>
            <div class="review-task-desc">${t.description}</div>
          </div>
        </div>`;
    }).join('');
  }

  function resetDecomposeModal() {
    _decomposePhase = 'input';
    _decomposeTasks = [];
    _decomposeGoal = '';
    decomposeSubmitBtn.disabled = false;
    decomposeSubmitBtn.textContent = 'Unleash';
    const statusEl = $('#decompose-status');
    const reviewEl = $('#decompose-review');
    const inputEl = $('#decompose-input');
    if (statusEl) statusEl.style.display = 'none';
    if (reviewEl) reviewEl.style.display = 'none';
    if (inputEl) inputEl.style.display = '';
  }

  if (decomposeSubmitBtn) {
    decomposeSubmitBtn.addEventListener('click', async () => {
      // Phase 1: Preview — decompose and show tasks for review
      if (_decomposePhase === 'input') {
        const goal = ($('#decompose-input')?.value || '').trim();
        if (!goal) {
          toast('Describe what you want the pack to do!', 'warning');
          return;
        }
        _decomposeGoal = goal;

        const statusEl = $('#decompose-status');
        if (statusEl) statusEl.style.display = 'flex';
        decomposeSubmitBtn.disabled = true;
        decomposeSubmitBtn.textContent = 'Planning...';

        try {
          const res = await window.lola.decomposePreview(goal);
          if (statusEl) statusEl.style.display = 'none';

          if (res.ok && res.data && res.data.length > 0) {
            _decomposeTasks = res.data;
            _decomposePhase = 'review';
            renderReviewPanel(_decomposeTasks);
            const reviewEl = $('#decompose-review');
            const inputEl = $('#decompose-input');
            if (reviewEl) reviewEl.style.display = 'block';
            if (inputEl) inputEl.style.display = 'none';
            decomposeSubmitBtn.disabled = false;
            decomposeSubmitBtn.textContent = 'Confirm & Deploy';
            const hintEl = document.querySelector('#modal-decompose .modal-hint');
            if (hintEl) hintEl.textContent = `${_decomposeTasks.length} tasks proposed. Review and deploy.`;
          } else {
            toast(res.error || 'Decomposition returned no tasks', 'error');
            resetDecomposeModal();
          }
        } catch (err) {
          toast(err.message, 'error');
          resetDecomposeModal();
        }
        return;
      }

      // Phase 2: Deploy — start hunt with approved tasks
      if (_decomposePhase === 'review') {
        const checkboxes = document.querySelectorAll('#decompose-review-list input[type="checkbox"]');
        const approvedTasks = [];
        checkboxes.forEach((cb) => {
          if (cb.checked) {
            const idx = parseInt(cb.dataset.taskIndex, 10);
            approvedTasks.push(_decomposeTasks[idx]);
          }
        });

        if (approvedTasks.length === 0) {
          toast('Select at least one task to deploy', 'warning');
          return;
        }

        // Remap dependsOn indices after filtering
        const oldToNew = {};
        _decomposeTasks.forEach((t, oldIdx) => {
          const newIdx = approvedTasks.indexOf(t);
          if (newIdx !== -1) oldToNew[oldIdx] = newIdx;
        });
        const remappedTasks = approvedTasks.map(t => ({
          ...t,
          dependsOn: t.dependsOn.filter(d => d in oldToNew).map(d => oldToNew[d]),
        }));

        decomposeSubmitBtn.disabled = true;
        decomposeSubmitBtn.textContent = 'Deploying...';

        try {
          const res = await window.lola.startHunt(_decomposeGoal.slice(0, 80), remappedTasks, { autoAssign: true });
          closeModal('modal-decompose');
          if (res.ok) {
            const hunt = res.data;
            const numTasks = hunt.scents ? hunt.scents.length : 0;
            toast(`Pack unleashed! ${numTasks} pups deployed.`, 'success');
            addActivity('\uD83C\uDFAF', `Hunt "${_decomposeGoal.slice(0, 40)}..." started with ${numTasks} tasks`);
            switchView('watch');
            refreshWatch();
          } else {
            toast(res.error || 'Hunt start failed', 'error');
          }
        } catch (err) {
          toast(err.message, 'error');
          closeModal('modal-decompose');
        }
        resetDecomposeModal();
        return;
      }
    });
  }

  // Reset decompose modal when closed
  document.querySelectorAll('#modal-decompose [data-close]').forEach(btn => {
    btn.addEventListener('click', resetDecomposeModal);
  });

  // ── Split View (multiple pup chats side-by-side) ──────────────────
  let splitPupIds = [];

  function openSplitView(pupIds) {
    if (!pupIds || pupIds.length === 0) return;
    splitPupIds = pupIds.slice(0, 4);
    switchView('split');
    renderSplitGrid();
  }

  async function renderSplitGrid() {
    const grid = $('#split-grid');
    if (!grid) return;

    const count = splitPupIds.length;
    grid.className = 'split-grid' + (count === 1 ? ' cols-1' : count === 3 ? ' cols-3' : count >= 4 ? ' cols-4' : '');

    grid.innerHTML = '';

    for (const pupId of splitPupIds) {
      const res = await window.lola.getPup(pupId);
      if (!res.ok) continue;
      const pup = res.data;
      const breed = breeds[pup.breed] || { emoji: '\uD83D\uDC3E', role: pup.breed };

      const panel = document.createElement('div');
      panel.className = 'split-panel';
      panel.setAttribute('data-pup-id', pupId);

      // Get output
      let outputText = '';
      try {
        const outRes = await window.lola.getPupOutput(pupId);
        if (outRes.ok && outRes.data.length > 0) {
          outputText = outRes.data.join('');
        } else if (pup.outputTail && pup.outputTail.length > 0) {
          outputText = pup.outputTail.join('');
        }
      } catch {}

      panel.innerHTML = `
        <div class="split-panel-header" data-pup-id="${pupId}">
          <span class="split-panel-icon">${breed.emoji}</span>
          <span class="split-panel-name">${esc(pup.name)}</span>
          <span class="split-panel-status" data-status="${pup.status}">${pup.status}</span>
        </div>
        <div class="split-panel-output" id="split-output-${pupId}">${outputText ? esc(outputText) : '<div class="split-panel-empty">No output yet</div>'}</div>
        <div class="split-panel-input">
          <input type="text" placeholder="Message ${esc(pup.name)}..." data-pup-id="${pupId}">
          <button data-pup-id="${pupId}">\u2191</button>
        </div>`;

      grid.appendChild(panel);

      // Auto-scroll output
      const outputEl = panel.querySelector('.split-panel-output');
      if (outputEl) outputEl.scrollTop = outputEl.scrollHeight;

      // Click header to open full chat
      panel.querySelector('.split-panel-header').addEventListener('click', () => {
        showPupDetail(pupId);
      });

      // Send message from split panel
      const inputEl = panel.querySelector('input');
      const sendBtn = panel.querySelector('button');

      const sendSplitMsg = async () => {
        const text = (inputEl.value || '').trim();
        if (!text) return;
        inputEl.value = '';
        try {
          await window.lola.chatPup(pupId, text);
        } catch (err) {
          toast(err.message, 'error');
        }
      };

      sendBtn.addEventListener('click', sendSplitMsg);
      inputEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); sendSplitMsg(); }
      });
    }
  }

  // Update split view output streaming
  function updateSplitOutput(pupId, text) {
    const outputEl = document.getElementById(`split-output-${pupId}`);
    if (!outputEl) return;
    // Remove empty placeholder
    const empty = outputEl.querySelector('.split-panel-empty');
    if (empty) empty.remove();
    outputEl.textContent += text;
    outputEl.scrollTop = outputEl.scrollHeight;
  }

  // ── Pack Events from Main Process ──────────────────────────────────
  let watchRefreshPending = null;

  function scheduleWatchRefresh(immediate) {
    if (immediate) {
      if (watchRefreshPending) clearTimeout(watchRefreshPending);
      watchRefreshPending = null;
      if (currentView === 'watch') refreshWatch();
      return;
    }
    // Debounce: batch rapid output events into one refresh per second
    if (!watchRefreshPending) {
      watchRefreshPending = setTimeout(() => {
        watchRefreshPending = null;
        if (currentView === 'watch') refreshWatch();
      }, 1000);
    }
  }

  window.lola.onPackEvent(async (evt) => {
    const { type, data } = evt;

    switch (type) {
      case 'pup:created':
        addActivity(breeds[data.breed]?.emoji || '\uD83D\uDC3E', `${data.name} joined the pack`);
        break;
      case 'pup:retired':
        addActivity('\uD83D\uDCA4', `${data.name} retired`);
        break;
      case 'pup:paused':
        addActivity('\u23F8\uFE0F', `${data.name} paused (sit)`);
        break;
      case 'pup:resumed':
        addActivity('\u25B6\uFE0F', `${data.name} resumed (heel)`);
        break;
      case 'pup:recalled':
        addActivity('\uD83D\uDCE3', `${data.name} recalled`);
        break;
      case 'pup:howling':
        addActivity('\uD83D\uDE31', `${data.name} is howling! Needs help.`);
        toast(`${data.name} is howling!`, 'error');
        notify('Lola \u2014 pup howling', `${data.name} hit a problem and needs help.`);
        break;
      case 'pup:done':
        addActivity('\u2705', `Pup finished (exit ${data.code})`);
        notify('Lola \u2014 pup finished', `A pup finished its task (exit ${data.code}).`);
        break;
      case 'pup:error':
        addActivity('\u274C', `Error: ${data.error}`);
        break;
      case 'pup:output':
        // Stream live output into the pup detail view
        if (selectedPupId === data.pupId && currentView === 'pup') {
          // Try the live stream panel first (task hunting)
          const liveStream = document.getElementById('pup-live-stream');
          if (liveStream) {
            liveStream.textContent += data.text;
            liveStream.scrollTop = liveStream.scrollHeight;
          }
          // Also try the chat streaming bubble (chatPup)
          const streamText = document.getElementById('pup-streaming-text');
          if (streamText) {
            streamText.textContent += data.text;
            if (pupDMessages) pupDMessages.scrollTop = pupDMessages.scrollHeight;
          }
        }
        // Stream to split view panel
        if (currentView === 'split') {
          updateSplitOutput(data.pupId, data.text);
        }
        scheduleWatchRefresh(false);
        return; // skip the immediate refresh below
      case 'pup:chat:done':
        // Chat response complete — refresh conversation
        if (selectedPupId === data.pupId && currentView === 'pup') {
          pupChatStreaming = false;
          removeStreamingIndicator();
          await refreshPupDetail(selectedPupId);
          if (pupDSend) pupDSend.disabled = false;
        }
        scheduleWatchRefresh(true);
        return;
      case 'fetch:assigned':
        addActivity('\uD83C\uDFF7\uFE0F', `${data.pup.name} fetching: ${data.scent.title}`);
        break;
      case 'hunt:created':
        addActivity('\uD83C\uDFAF', `Hunt created: ${data.title}`);
        break;
      case 'hunt:started':
        addActivity('\uD83D\uDE80', `Hunt started: ${data.title}`);
        break;
      case 'hunt:complete':
        addActivity('\uD83C\uDFC6', `Hunt complete: ${data.title}`);
        toast(`Hunt complete: ${data.title}`, 'success');
        notify('Lola \u2014 hunt complete', data.title);
        break;
      case 'bone:buried':
        addActivity('\uD83E\uDDB4', `Bone buried: ${data.scentTitle}`);
        break;
      case 'bark:new':
        addActivity('\uD83D\uDCAC', `Bark from ${data.from}: ${data.message.slice(0, 60)}`);
        break;
    }

    // Status-change events: refresh immediately
    scheduleWatchRefresh(true);

    // Refresh pup detail if viewing affected pup
    if (currentView === 'pup' && selectedPupId) {
      if (data.pupId === selectedPupId || data.id === selectedPupId) {
        refreshPupDetail(selectedPupId);
      }
    }
  });

  // ── Easter Eggs ────────────────────────────────────────────────────
  function triggerFetchBall() {
    const ball = document.createElement('div');
    ball.className = 'fetch-ball';
    ball.textContent = '\u26BD';
    document.body.appendChild(ball);
    setTimeout(() => ball.remove(), 2000);
  }

  function triggerPawBurst(count = 6) {
    for (let i = 0; i < count; i++) {
      const paw = document.createElement('div');
      paw.className = 'paw-burst';
      paw.textContent = '\uD83D\uDC3E';
      paw.style.left = (20 + Math.random() * 60) + '%';
      paw.style.animationDelay = (Math.random() * 0.5) + 's';
      document.body.appendChild(paw);
      setTimeout(() => paw.remove(), 2500);
    }
  }

  function triggerTreat() {
    const treat = document.createElement('div');
    treat.className = 'treat-drop';
    treat.textContent = '\uD83C\uDF56';
    treat.style.left = (30 + Math.random() * 40) + '%';
    document.body.appendChild(treat);
    setTimeout(() => {
      treat.classList.add('treat-snap');
      setTimeout(() => treat.remove(), 500);
    }, 1500);
  }

  function triggerZoomies() {
    for (let i = 0; i < 3; i++) {
      const streak = document.createElement('div');
      streak.className = 'zoomie-streak';
      streak.textContent = '\uD83D\uDC15';
      streak.style.top = (20 + Math.random() * 60) + '%';
      streak.style.animationDelay = (i * 0.3) + 's';
      document.body.appendChild(streak);
      setTimeout(() => streak.remove(), 2000);
    }
  }

  function triggerScreenShake() {
    document.body.classList.add('screen-shake');
    setTimeout(() => document.body.classList.remove('screen-shake'), 400);
  }

  // Fetch count milestones
  function checkFetchMilestone() {
    if (fetchCount === 10) triggerFetchBall();
    else if (fetchCount === 25) triggerPawBurst();
    else if (fetchCount === 50) triggerTreat();
    else if (fetchCount === 100) triggerZoomies();
    else if (fetchCount % 100 === 0) triggerPawBurst(10);
  }

  // ── Slash Command Menu ──────────────────────────────────────────────
  const slashMenuEl = $('#slash-menu');
  const SLASH_COMMANDS = [
    { cmd: '/hunt', hint: 'Start a hunt (multi-task mission)' },
    { cmd: '/pack', hint: 'Open The Watch dashboard' },
    { cmd: '/vet', hint: 'Health-check all pups' },
    { cmd: '/walkies', hint: 'Auto-assign all fresh tasks' },
    { cmd: '/clear', hint: 'Clear this chat' },
    { cmd: '/export', hint: 'Export transcript as Markdown' },
    { cmd: '/help', hint: 'Show available commands' },
  ];
  let slashSelected = 0;
  let slashMatches = [];

  function updateSlashMenu() {
    if (!slashMenuEl) return;
    const val = inputEl.value;
    if (!val.startsWith('/') || val.includes(' ') || val.includes('\n')) {
      hideSlashMenu();
      return;
    }
    slashMatches = SLASH_COMMANDS.filter(c => c.cmd.startsWith(val.toLowerCase()));
    if (slashMatches.length === 0) {
      hideSlashMenu();
      return;
    }
    if (slashSelected >= slashMatches.length) slashSelected = 0;
    slashMenuEl.innerHTML = slashMatches.map((c, i) => `
      <div class="slash-item${i === slashSelected ? ' selected' : ''}" data-cmd="${c.cmd}">
        <span class="slash-cmd">${c.cmd}</span>
        <span class="slash-hint">${c.hint}</span>
      </div>`).join('');
    slashMenuEl.style.display = 'block';
    slashMenuEl.querySelectorAll('.slash-item').forEach(item => {
      item.addEventListener('mousedown', (e) => {
        e.preventDefault();
        applySlashCommand(item.getAttribute('data-cmd'));
      });
    });
  }

  function hideSlashMenu() {
    if (slashMenuEl) slashMenuEl.style.display = 'none';
    slashMatches = [];
    slashSelected = 0;
  }

  function applySlashCommand(cmd) {
    hideSlashMenu();
    inputEl.value = cmd;
    if (cmd === '/hunt') {
      inputEl.value = '/hunt ';
      inputEl.focus();
      return;
    }
    sendMessage();
  }

  // ── Event Wiring ───────────────────────────────────────────────────

  // Send message + draft persistence + slash menu
  inputEl.addEventListener('input', () => {
    autoResize();
    try { localStorage.setItem('lola-draft', inputEl.value); } catch {}
    updateSlashMenu();
  });
  inputEl.addEventListener('blur', () => setTimeout(hideSlashMenu, 150));
  inputEl.addEventListener('keydown', (e) => {
    // Slash menu navigation
    if (slashMatches.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        slashSelected = (slashSelected + 1) % slashMatches.length;
        updateSlashMenu();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        slashSelected = (slashSelected - 1 + slashMatches.length) % slashMatches.length;
        updateSlashMenu();
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        applySlashCommand(slashMatches[slashSelected].cmd);
        return;
      }
      if (e.key === 'Escape') {
        e.stopPropagation();
        hideSlashMenu();
        return;
      }
    }

    // Input history (↑/↓ when caret at edges)
    if (e.key === 'ArrowUp' && inputHistory.length > 0 && inputEl.selectionStart === 0 && inputEl.selectionEnd === 0) {
      e.preventDefault();
      if (inputHistoryPos === -1) {
        inputHistoryDraft = inputEl.value;
        inputHistoryPos = inputHistory.length - 1;
      } else if (inputHistoryPos > 0) {
        inputHistoryPos--;
      }
      inputEl.value = inputHistory[inputHistoryPos];
      autoResize();
      return;
    }
    if (e.key === 'ArrowDown' && inputHistoryPos !== -1 && inputEl.selectionStart === inputEl.value.length) {
      e.preventDefault();
      if (inputHistoryPos < inputHistory.length - 1) {
        inputHistoryPos++;
        inputEl.value = inputHistory[inputHistoryPos];
      } else {
        inputHistoryPos = -1;
        inputEl.value = inputHistoryDraft;
      }
      autoResize();
      return;
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      hideSlashMenu();
      sendMessage();
    }
  });
  sendBtn.addEventListener('click', sendMessage);

  // ── Theme toggle ──────────────────────────────────────────────────
  const themeToggle = $('#theme-toggle');
  function applyTheme(theme) {
    document.body.classList.toggle('theme-light', theme === 'light');
    if (themeToggle) themeToggle.textContent = theme === 'light' ? '\u263E' : '\u263C';
    try { localStorage.setItem('lola-theme', theme); } catch {}
  }
  applyTheme(localStorage.getItem('lola-theme') || 'dark');
  if (themeToggle) {
    themeToggle.addEventListener('click', () => {
      applyTheme(document.body.classList.contains('theme-light') ? 'dark' : 'light');
    });
  }

  // ── Titlebar chat actions ──────────────────────────────────────────
  const exportBtn = $('#export-chat');
  if (exportBtn) exportBtn.addEventListener('click', exportChat);
  const clearBtn = $('#clear-chat');
  if (clearBtn) clearBtn.addEventListener('click', clearChat);

  // ── Watch controls: pup search, scent filters, recall all ───────────────
  const pupSearchEl = $('#pup-search');
  if (pupSearchEl) {
    pupSearchEl.addEventListener('input', () => {
      pupSearchQuery = pupSearchEl.value.trim();
      refreshWatch();
    });
  }

  $$('#scent-filter-tabs .scent-filter-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      scentFilter = tab.getAttribute('data-filter');
      $$('#scent-filter-tabs .scent-filter-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      refreshWatch();
    });
  });

  const btnRecallAll = $('#btn-recall-all');
  if (btnRecallAll) {
    btnRecallAll.addEventListener('click', async () => {
      const res = await window.lola.listPups();
      if (!res.ok) return;
      const hunting = res.data.filter(p => p.status === 'hunting' || p.status === 'howling');
      if (hunting.length === 0) {
        toast('No hunting pups to recall', 'warning');
        return;
      }
      for (const pup of hunting) {
        try { await window.lola.recall(pup.id); } catch {}
      }
      toast(`Recalled ${hunting.length} pup(s)`, 'success');
      addActivity('\uD83D\uDCE3', `Recalled ${hunting.length} pup(s)`);
      refreshWatch();
    });
  }

  // View toggle button
  if (viewToggle) {
    viewToggle.addEventListener('click', () => {
      const order = ['chat', 'watch'];
      const next = order[(order.indexOf(currentView) + 1) % order.length];
      switchView(next);
    });
  }

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    // Cmd+1 = chat, Cmd+2 = watch, Cmd+3 = pup detail, Cmd+4 = split
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey) {
      if (e.key === '1') { e.preventDefault(); switchView('chat'); }
      else if (e.key === '2') { e.preventDefault(); switchView('watch'); }
      else if (e.key === '3' && selectedPupId) { e.preventDefault(); switchView('pup'); }
      else if (e.key === '4' && splitPupIds.length > 0) { e.preventDefault(); switchView('split'); }
    }

    // Escape: close modals or go back
    if (e.key === 'Escape') {
      const openModal = document.querySelector('.modal-overlay[style*="flex"]');
      if (openModal) {
        openModal.classList.remove('visible');
        setTimeout(() => { openModal.style.display = 'none'; }, 200);
      } else if (currentView === 'pup' || currentView === 'split') {
        switchView('watch');
      }
    }

    // Konami code
    if (e.key === KONAMI[konamiPos]) {
      konamiPos++;
      if (konamiPos === KONAMI.length) {
        konamiPos = 0;
        triggerZoomies();
        triggerPawBurst(12);
        toast('ZOOMIES!!!', 'success');
      }
    } else {
      konamiPos = e.key === KONAMI[0] ? 1 : 0;
    }
  });

  // Back button in pup detail
  const pupBackBtn = $('#pup-back');
  if (pupBackBtn) {
    pupBackBtn.addEventListener('click', () => switchView('watch'));
  }

  // Back button in split view
  const splitBackBtn = $('#split-back');
  if (splitBackBtn) {
    splitBackBtn.addEventListener('click', () => switchView('watch'));
  }

  // "All Active" button in split view
  const splitSelectAll = $('#split-select-all');
  if (splitSelectAll) {
    splitSelectAll.addEventListener('click', async () => {
      const res = await window.lola.listPups();
      if (res.ok) {
        const activePups = res.data.filter(p => p.status === 'hunting' || p.status === 'howling');
        if (activePups.length === 0) {
          toast('No active pups to display', 'warning');
          return;
        }
        splitPupIds = activePups.slice(0, 4).map(p => p.id);
        renderSplitGrid();
      }
    });
  }

  // Unleash button (decompose)
  const btnUnleash = $('#btn-unleash');
  if (btnUnleash) {
    btnUnleash.addEventListener('click', () => {
      const input = $('#decompose-input');
      if (input) input.value = '';
      openModal('modal-decompose');
    });
  }

  // Split view button
  const btnSplitView = $('#btn-split-view');
  if (btnSplitView) {
    btnSplitView.addEventListener('click', async () => {
      const res = await window.lola.listPups();
      if (!res.ok) return;
      const activePups = res.data.filter(p => p.status === 'hunting' || p.status === 'howling' || p.status === 'paused');
      if (activePups.length === 0) {
        toast('No active pups to show in split view', 'warning');
        return;
      }
      openSplitView(activePups.slice(0, 4).map(p => p.id));
    });
  }

  // New pup button
  const btnNewPup = $('#btn-new-pup');
  if (btnNewPup) {
    btnNewPup.addEventListener('click', openPupModal);
  }

  // New hunt button
  const btnNewHunt = $('#btn-new-hunt');
  if (btnNewHunt) {
    btnNewHunt.addEventListener('click', () => openHuntModal());
  }

  // Welcome hint chips
  document.querySelectorAll('.hint-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      const prompt = chip.getAttribute('data-prompt');
      const action = chip.getAttribute('data-action');

      if (prompt) {
        inputEl.value = prompt;
        sendMessage();
      } else if (action === 'new-hunt') {
        openHuntModal();
      } else if (action === 'show-pack') {
        switchView('watch');
      }
    });
  });

  // External links delegation
  document.addEventListener('click', (e) => {
    const link = e.target.closest('a[data-external]');
    if (link) {
      e.preventDefault();
      window.lola.openExternal(link.href);
    }
  });

  // ── Auto-refresh (paused while window is hidden) ───────────────────
  refreshTimer = setInterval(() => {
    if (!document.hidden && currentView === 'watch') refreshWatch();
  }, 3000);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && currentView === 'watch') refreshWatch();
  });

  // ── Init ───────────────────────────────────────────────────────────
  setStatus('ready');
  restoreChatHistory();
  try {
    const draft = localStorage.getItem('lola-draft');
    if (draft) { inputEl.value = draft; autoResize(); }
  } catch {}
  inputEl.focus();

  // Initial watch data load (background)
  refreshWatch();

  // Load context panel data (background, doesn't block UI)
  refreshContextPanel();

  // Render breed grid if modal exists
  if ($('#breed-grid')) renderBreedGrid();

  // ── Recovery: handle pups from previous session ────────────────────
  window.lola.onPackRecovery((zombies) => {
    if (!zombies || zombies.length === 0) return;
    const names = zombies.map(z => z.name).join(', ');
    const count = zombies.length;
    toast(`${count} pup${count > 1 ? 's' : ''} from last session need restarting`, 'warning');
    addActivity('\u26A0\uFE0F', `Recovered ${count} interrupted pup${count > 1 ? 's' : ''}: ${names}`);
    refreshWatch();

    // If on chat view, show a message suggesting restart
    if (currentView === 'chat') {
      const lines = zombies.map(z =>
        `- **${z.name}** (${z.breed})${z.scentTitle ? `: ${z.scentTitle}` : ''}`
      );
      pushMessage('lola',
        `I found ${count} pup${count > 1 ? 's' : ''} from your last session that ${count > 1 ? 'were' : 'was'} interrupted:\n\n` +
        lines.join('\n') +
        `\n\nSwitch to **The Watch** (Cmd+2) and hit the \u25B6 restart button to pick up where they left off.`
      );
    }
  });

})();
