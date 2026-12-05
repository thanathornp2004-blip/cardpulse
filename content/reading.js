// LingoSub Reading Mode — Highlight-to-Translate + Double-Click to Anki (Zero-Lag)
// Isolated in Shadow DOM; auto light/dark theme; ignores LingoSub video overlay.

(() => {
  if (window.__LINGOSUB_READING_LOADED__) return;
  window.__LINGOSUB_READING_LOADED__ = true;

  const HOST_ID = 'lingosub-reading-host';
  const MAX_SELECTION_LEN = 500;

  let settings = {
    readingEnabled: true,
    targetLang: 'th',
    disabledSites: []
  };

  let hostEl = null;
  let shadowRoot = null;
  let cardEl = null;
  let currentLookup = null;
  let currentSentence = '';
  let currentAnchorRect = null;
  let lookupSeq = 0;
  let saveBusy = false;
  let cachedVoices = [];

  async function loadSettings() {
    try {
      const res = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
      if (res?.ok && res.data) {
        settings = { ...settings, ...res.data };
      }
    } catch {
      // Extension context may be reloading
    }
  }

  function isReadingActive() {
    if (settings.readingEnabled === false) return false;
    const host = window.location.hostname;
    if (!host) return true;
    return !(settings.disabledSites || []).includes(host);
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const [key, { newValue }] of Object.entries(changes)) {
      settings[key] = newValue;
    }
    if (!isReadingActive()) hideCard();
  });

  function isIgnoredTarget(node) {
    if (!node) return false;
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (!el) return false;
    if (el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) {
      return true;
    }
    // Never clash with LingoSub's video subtitle overlay
    if (el.closest('#submine-overlay-host, #lingosub-root, [data-lingosub-overlay]')) {
      return true;
    }
    return false;
  }

  function extractSurroundingSentence(selection, selectedText) {
    try {
      const anchorNode = selection.anchorNode;
      if (!anchorNode) return '';
      const container = anchorNode.nodeType === Node.ELEMENT_NODE ? anchorNode : anchorNode.parentElement;
      if (!container) return '';
      const block = container.closest('p, li, blockquote, td, dd, h1, h2, h3, h4, article, section, div') || container;
      const rawText = (block.innerText || block.textContent || '').replace(/\s+/g, ' ').trim();
      if (!rawText || rawText.length < selectedText.length) return '';

      const idx = rawText.toLowerCase().indexOf(selectedText.toLowerCase());
      if (idx === -1) return rawText.slice(0, 260);

      const before = rawText.slice(0, idx);
      const after = rawText.slice(idx + selectedText.length);
      const startMatch = before.match(/.*[.!?。！？]\s*/);
      const startIdx = startMatch ? startMatch[0].length : Math.max(0, idx - 120);
      const endMatch = after.match(/^[^.!?。！？]*[.!?。！？]?/);
      const endOffset = endMatch ? endMatch[0].length : Math.min(after.length, 140);

      let sentence = rawText.slice(startIdx, idx + selectedText.length + endOffset).trim();
      if (sentence.length > 280) {
        const half = Math.max(0, idx - startIdx - 90);
        sentence = sentence.slice(half, half + 260).trim();
      }
      return sentence;
    } catch {
      return '';
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Soft female browser-voice fallback
  function loadVoices() {
    if (!window.speechSynthesis) return [];
    const list = window.speechSynthesis.getVoices();
    if (list && list.length) cachedVoices = list;
    return cachedVoices;
  }

  if (window.speechSynthesis) {
    loadVoices();
    window.speechSynthesis.addEventListener('voiceschanged', loadVoices);
  }

  function pickSoftFemaleVoice() {
    const voices = loadVoices();
    if (!voices.length) return null;
    const preferred = ['ava', 'allison', 'samantha', 'victoria', 'karen', 'moira', 'google uk english female', 'google us english'];
    const enVoices = voices.filter((v) => /^en[-_]/i.test(v.lang));
    const pool = enVoices.length ? enVoices : voices;
    for (const name of preferred) {
      const m = pool.find((v) => v.name.toLowerCase().includes(name));
      if (m) return m;
    }
    return pool[0];
  }

  async function playAudio(audioUrl, text) {
    if (text) {
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'SYNTHESIZE_TTS',
          payload: { text }
        });
        if (res?.ok && res.data?.audioUrl) {
          await new Audio(res.data.audioUrl).play();
          return;
        }
      } catch {
        // Fallback to browser TTS
      }
      if (window.speechSynthesis) {
        try {
          window.speechSynthesis.cancel();
          const u = new SpeechSynthesisUtterance(text);
          u.lang = 'en-US';
          const v = pickSoftFemaleVoice();
          if (v) u.voice = v;
          u.rate = 0.88;
          u.pitch = 0.96;
          window.speechSynthesis.speak(u);
          return;
        } catch {
          // Ignore
        }
      }
    }
    if (audioUrl) new Audio(audioUrl).play().catch(() => {});
  }

  // Lazy Shadow DOM creation (zero DOM overhead until user actually highlights text)
  function ensureShadowHost() {
    if (hostEl && document.contains(hostEl)) return;

    hostEl = document.createElement('div');
    hostEl.id = HOST_ID;
    hostEl.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; top: 0; left: 0; pointer-events: none;';
    shadowRoot = hostEl.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      :host {
        --lr-bg: #ffffff;
        --lr-border: rgba(15, 23, 42, 0.12);
        --lr-shadow: 0 10px 30px rgba(15, 23, 42, 0.14), 0 2px 6px rgba(15, 23, 42, 0.06);
        --lr-text: #0f172a;
        --lr-muted: #64748b;
        --lr-accent: #2563eb;
        --lr-accent-bg: rgba(37, 99, 235, 0.09);
        --lr-pos-bg: rgba(15, 23, 42, 0.06);
        --lr-pos-text: #334155;
        --lr-divider: rgba(15, 23, 42, 0.08);
        --lr-success: #15803d;
        --lr-success-bg: rgba(21, 128, 61, 0.1);
        --lr-error: #b91c1c;
        --lr-error-bg: rgba(185, 28, 28, 0.1);
      }
      @media (prefers-color-scheme: dark) {
        :host {
          --lr-bg: #18181b;
          --lr-border: rgba(255, 255, 255, 0.12);
          --lr-shadow: 0 12px 32px rgba(0, 0, 0, 0.48), 0 2px 8px rgba(0, 0, 0, 0.3);
          --lr-text: #f4f4f5;
          --lr-muted: #a1a1aa;
          --lr-accent: #60a5fa;
          --lr-accent-bg: rgba(96, 165, 250, 0.14);
          --lr-pos-bg: rgba(255, 255, 255, 0.09);
          --lr-pos-text: #d4d4d8;
          --lr-divider: rgba(255, 255, 255, 0.08);
          --lr-success: #4ade80;
          --lr-success-bg: rgba(74, 222, 128, 0.14);
          --lr-error: #f87171;
          --lr-error-bg: rgba(248, 113, 113, 0.14);
        }
      }
      * { box-sizing: border-box; }
      .lr-card {
        position: fixed;
        pointer-events: auto;
        width: max-content;
        min-width: 230px;
        max-width: 340px;
        background: var(--lr-bg);
        color: var(--lr-text);
        border: 1px solid var(--lr-border);
        border-radius: 12px;
        box-shadow: var(--lr-shadow);
        padding: 11px 13px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 13.5px;
        line-height: 1.45;
        user-select: none;
        opacity: 0;
        transform: translateY(4px) scale(0.98);
        transition: opacity 130ms ease, transform 130ms ease;
      }
      .lr-card.visible { opacity: 1; transform: translateY(0) scale(1); }
      .lr-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
      .lr-word-row { display: flex; align-items: baseline; flex-wrap: wrap; gap: 5px; min-width: 0; }
      .lr-word { font-size: 15px; font-weight: 650; color: var(--lr-text); word-break: break-word; }
      .lr-pos { font-size: 11.5px; font-weight: 600; color: var(--lr-pos-text); background: var(--lr-pos-bg); padding: 1px 6px; border-radius: 999px; }
      .lr-controls { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
      .lr-icon-btn { border: none; background: transparent; color: var(--lr-muted); cursor: pointer; padding: 3px 5px; border-radius: 6px; font-size: 11.5px; font-weight: 600; }
      .lr-icon-btn:hover { background: var(--lr-pos-bg); color: var(--lr-text); }
      .lr-lang-btn { background: var(--lr-accent-bg); color: var(--lr-accent); padding: 2px 6px; }
      .lr-phonetic { font-size: 12px; color: var(--lr-muted); margin-top: 2px; }
      .lr-translation { margin-top: 7px; font-size: 14.5px; font-weight: 600; color: var(--lr-text); word-break: break-word; }
      .lr-def { margin-top: 4px; font-size: 12px; color: var(--lr-muted); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
      .lr-footer { margin-top: 9px; padding-top: 7px; border-top: 1px solid var(--lr-divider); display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11px; color: var(--lr-muted); }
      .lr-anki-btn { border: none; background: var(--lr-accent-bg); color: var(--lr-accent); font-size: 11.5px; font-weight: 600; padding: 3px 8px; border-radius: 6px; cursor: pointer; }
      .lr-ai-btn { border: 1px solid var(--lr-border); background: transparent; color: var(--lr-text); font-size: 11px; font-weight: 600; padding: 3px 7px; border-radius: 6px; cursor: pointer; }
      .lr-ai-btn:hover { background: var(--lr-pos-bg); }
      .lr-ai-box { margin-top: 8px; padding: 7px 9px; border-radius: 8px; background: var(--lr-pos-bg); font-size: 12px; line-height: 1.45; color: var(--lr-text); white-space: pre-wrap; max-height: 150px; overflow-y: auto; }
      .lr-status { margin-top: 7px; padding: 4px 8px; border-radius: 6px; font-size: 11.5px; font-weight: 550; }
      .lr-status.success { background: var(--lr-success-bg); color: var(--lr-success); }
      .lr-status.error { background: var(--lr-error-bg); color: var(--lr-error); }
      .lr-loading { color: var(--lr-muted); font-size: 12.5px; margin-top: 6px; }
    `;

    cardEl = document.createElement('div');
    cardEl.className = 'lr-card';
    cardEl.style.display = 'none';

    cardEl.addEventListener('dblclick', (e) => {
      if (e.target.closest('button')) return;
      e.preventDefault();
      e.stopPropagation();
      triggerSaveWord();
    });

    cardEl.addEventListener('mousedown', (e) => e.stopPropagation());

    shadowRoot.appendChild(style);
    shadowRoot.appendChild(cardEl);
    document.documentElement.appendChild(hostEl);
  }

  function positionCard(rect) {
    if (!cardEl || !rect) return;
    cardEl.style.display = 'block';
    const cardRect = cardEl.getBoundingClientRect();
    const pad = 10;

    let left = rect.right + 8;
    let top = rect.top - cardRect.height - 6;

    if (left + cardRect.width > window.innerWidth - pad) {
      left = Math.max(pad, window.innerWidth - cardRect.width - pad);
    }
    if (left < pad) left = pad;
    if (top < pad) top = Math.min(window.innerHeight - cardRect.height - pad, rect.bottom + 8);
    if (top < pad) top = pad;

    cardEl.style.left = `${Math.round(left)}px`;
    cardEl.style.top = `${Math.round(top)}px`;
    requestAnimationFrame(() => cardEl.classList.add('visible'));
  }

  function hideCard() {
    if (!cardEl) return;
    cardEl.classList.remove('visible');
    cardEl.style.display = 'none';
    currentLookup = null;
    currentSentence = '';
    currentAnchorRect = null;
  }

  function renderLoading(text, rect) {
    ensureShadowHost();
    cardEl.innerHTML = `
      <div class="lr-header">
        <div class="lr-word-row"><span class="lr-word">${escapeHtml(text.length > 48 ? text.slice(0, 48) + '…' : text)}</span></div>
      </div>
      <div class="lr-loading">Translating…</div>
    `;
    positionCard(rect);
  }

  function renderResult(data, statusMsg = null, aiText = null) {
    ensureShadowHost();
    const displayWord = data.text.length > 60 ? data.text.slice(0, 60) + '…' : data.text;
    const posBadge = data.posShort ? `<span class="lr-pos">(${escapeHtml(data.posShort)})</span>` : '';
    const langLabel = data.targetLang === 'en' ? 'EN' : 'TH';
    const audioBtn = data.isSingleWord ? `<button class="lr-icon-btn" data-action="audio" title="Listen">🔊</button>` : '';
    const phoneticHtml = data.phonetic ? `<div class="lr-phonetic">${escapeHtml(data.phonetic)}</div>` : '';
    const defHtml = data.definition ? `<div class="lr-def">${escapeHtml(data.definition)}</div>` : '';
    const aiHtml = aiText ? `<div class="lr-ai-box">${escapeHtml(aiText)}</div>` : '';
    const statusHtml = statusMsg ? `<div class="lr-status ${statusMsg.type}">${escapeHtml(statusMsg.text)}</div>` : '';

    cardEl.innerHTML = `
      <div class="lr-header">
        <div class="lr-word-row">
          <span class="lr-word">${escapeHtml(displayWord)}</span>
          ${posBadge}
        </div>
        <div class="lr-controls">
          ${audioBtn}
          <button class="lr-icon-btn lr-lang-btn" data-action="toggle-lang" title="Switch TH/EN">${langLabel}</button>
        </div>
      </div>
      ${phoneticHtml}
      <div class="lr-translation">${escapeHtml(data.translation || '—')}</div>
      ${defHtml}
      ${aiHtml}
      ${statusHtml}
      <div class="lr-footer">
        <span>Double-click to save</span>
        <div style="display:flex;gap:5px;align-items:center;">
          <button class="lr-ai-btn" data-action="ai" title="AI Contextual Explanation">✨ AI</button>
          <button class="lr-anki-btn" data-action="anki">+ Anki</button>
        </div>
      </div>
    `;

    cardEl.querySelector('[data-action="audio"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      playAudio(data.audioUrl, data.text);
    });

    cardEl.querySelector('[data-action="toggle-lang"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const nextLang = data.targetLang === 'th' ? 'en' : 'th';
      settings.targetLang = nextLang;
      chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', payload: { targetLang: nextLang } });
      runLookup(data.text, currentAnchorRect, currentSentence, nextLang);
    });

    cardEl.querySelector('[data-action="ai"]')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      renderResult(data, null, '✨ Thinking…');
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'AI_EXPLAIN_CONTEXT',
          payload: {
            text: data.text,
            sentence: currentSentence,
            targetLang: data.targetLang || settings.targetLang || 'th'
          }
        });
        if (!res?.ok) throw new Error(res?.error || 'AI error');
        renderResult(data, null, res.data.explanation || 'No explanation');
      } catch (err) {
        renderResult(data, { type: 'error', text: err?.message || 'AI failed' });
      }
    });

    cardEl.querySelector('[data-action="anki"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      triggerSaveWord();
    });

    positionCard(currentAnchorRect);
  }

  async function runLookup(text, rect, sentence, overrideLang = null) {
    const seq = ++lookupSeq;
    currentAnchorRect = rect;
    currentSentence = sentence;
    renderLoading(text, rect);

    try {
      const res = await chrome.runtime.sendMessage({
        type: 'LOOKUP_READING',
        payload: { text, targetLang: overrideLang || settings.targetLang || 'th' }
      });
      if (seq !== lookupSeq) return;
      if (!res?.ok) throw new Error(res?.error || 'Translation failed');
      currentLookup = res.data;
      renderResult(currentLookup);
    } catch (err) {
      if (seq !== lookupSeq) return;
      ensureShadowHost();
      cardEl.innerHTML = `<div class="lr-status error">${escapeHtml(err?.message || 'Error')}</div>`;
      positionCard(rect);
    }
  }

  async function triggerSaveWord() {
    if (!currentLookup || saveBusy) return;
    saveBusy = true;
    renderResult(currentLookup, { type: 'success', text: 'Saving…' });

    try {
      const res = await chrome.runtime.sendMessage({
        type: 'SAVE_READING_WORD',
        payload: {
          ...currentLookup,
          sentence: currentSentence,
          pageTitle: document.title || '',
          pageUrl: window.location.href || ''
        }
      });
      if (!res?.ok) throw new Error(res?.error || 'Failed to save');
      const d = res.data || {};
      const msg = d.queued
        ? `✓ Saved offline (queue: ${d.queueLength || 1})`
        : `✓ Added to "${d.deckName || 'Anki'}"`;
      renderResult(currentLookup, { type: 'success', text: msg });
    } catch (err) {
      const m = String(err?.message || err);
      renderResult(currentLookup, {
        type: 'error',
        text: m.includes('duplicate') ? 'Already in Anki deck' : m
      });
    } finally {
      saveBusy = false;
    }
  }

  function handleSelectionTrigger() {
    if (!isReadingActive()) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
    if (isIgnoredTarget(selection.anchorNode)) return;

    const text = selection.toString().replace(/\s+/g, ' ').trim();
    if (!text || text.length > MAX_SELECTION_LEN) return;
    if (currentLookup && currentLookup.text === text && cardEl?.style.display !== 'none') return;

    const rect = selection.getRangeAt(0).getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return;

    runLookup(text, rect, extractSurroundingSentence(selection, text));
  }

  document.addEventListener('mouseup', (e) => {
    if (e.target === hostEl) return;
    setTimeout(handleSelectionTrigger, 10);
  });

  document.addEventListener('mousedown', (e) => {
    if (e.target === hostEl) return;
    if (cardEl && cardEl.style.display !== 'none') hideCard();
  });

  // -------------------------------------------------------------------------
  // Paragraph Bilingual Translate (Option/Alt + Hover Paragraph)
  // -------------------------------------------------------------------------
  let lastHoveredEl = null;

  document.addEventListener('mousemove', (e) => {
    lastHoveredEl = e.target;
  }, { passive: true });

  async function toggleBilingualParagraph() {
    if (!isReadingActive() || !lastHoveredEl) return;
    if (isIgnoredTarget(lastHoveredEl)) return;

    const block = lastHoveredEl.closest?.('p, li, blockquote, h1, h2, h3, h4, dd, td');
    if (!block) return;

    const existing = block.querySelector(':scope > .cp-bilingual-block');
    if (existing) {
      existing.remove();
      return;
    }

    const text = (block.innerText || block.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text || text.length < 4 || text.length > 1500) return;

    const div = document.createElement('div');
    div.className = 'cp-bilingual-block';
    div.style.cssText =
      'margin-top:6px;padding:4px 10px;border-left:3px solid #3b82f6;font-size:0.92em;line-height:1.5;opacity:0.86;font-weight:400;';
    div.textContent = 'Translating paragraph…';
    block.appendChild(div);

    try {
      const res = await chrome.runtime.sendMessage({
        type: 'LOOKUP_READING',
        payload: { text, targetLang: settings.targetLang || 'th' }
      });
      if (!res?.ok || !res.data?.translation) throw new Error('Failed');
      div.textContent = res.data.translation;
    } catch {
      div.remove();
    }
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      hideCard();
      return;
    }
    if (e.key === 'Alt' && !e.repeat) {
      toggleBilingualParagraph();
      return;
    }
    if (e.altKey && (e.key === 't' || e.key === 'T' || e.code === 'KeyT')) {
      e.preventDefault();
      handleSelectionTrigger();
    }
  });

  loadSettings();
})();
