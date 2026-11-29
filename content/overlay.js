// SubMine Core Interactive Subtitle Overlay & Hovercard Engine
// Behavior:
//   - Native YouTube subtitle look & exact footprint (tight per-line dark pills, mirrored font size)
//   - Hover word -> pause video + show instant Thai & English translation hovercard
//   - Leave subtitle/hovercard -> hide hovercard immediately & resume video
//   - Double-click word -> upload flashcard to Anki (blocked from triggering YouTube fullscreen)
//   - Optional hover-only floating mini-bar below subtitles for drag/size/reset (zero side padding!)

(() => {
  const adapter = window.SubMineAdapter;
  if (!adapter) return;

  const lookupCache = new Map();
  const sentenceCache = new Map();
  const audioCache = new Map();
  const savedWordsInSession = new Set();

  let settings = {
    enabled: true,
    autoPause: true,
    includeScreenshot: true,
    deckName: 'Default',
    modelName: 'Basic',
    subFontSize: null, // null = auto-match YouTube native caption fontSize
    subPosX: null,
    subPosY: null,
    subMaxWidth: 760
  };

  let hostEl = null;
  let shadow = null;
  let stageEl = null;
  let subWrapEl = null;
  let subTextEl = null;
  let cardEl = null;
  let attachedVideo = null;

  let currentSentence = '';
  let activeWord = '';
  let activeLookup = null;
  let activeLookupPromise = null;
  let activeSentenceTranslation = '';
  let pausedByHover = false;
  let hideTimer = null;
  let lookupToken = 0;
  let isUploadingAnki = false;
  let isDragging = false;
  let pointerInSub = false;
  let pointerInCard = false;

  const SVG_NS = 'http://www.w3.org/2000/svg';

  function createSvgIcon(paths, size = 14) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.85');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of paths) {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    }
    return svg;
  }

  function speakerIcon() {
    return createSvgIcon([
      'M11 5L6 9H2v6h4l5 4V5z',
      'M15.54 8.46a5 5 0 0 1 0 7.07',
      'M19.07 4.93a10 10 0 0 1 0 14.14'
    ]);
  }

  function checkIcon() {
    return createSvgIcon(['M20 6L9 17l-5-5']);
  }

  function alertIcon() {
    return createSvgIcon([
      'M12 9v4',
      'M12 17h.01',
      'M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z'
    ]);
  }

  function gripIcon() {
    return createSvgIcon(
      [
        'M9 6h.01',
        'M9 12h.01',
        'M9 18h.01',
        'M15 6h.01',
        'M15 12h.01',
        'M15 18h.01'
      ],
      12
    );
  }

  function resetIcon() {
    return createSvgIcon(['M3 12a9 9 0 1 0 3-6.7L3 8', 'M3 3v5h5'], 11);
  }

  async function sendMessage(message) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(response || { ok: false, error: 'No response from background' });
      });
    });
  }

  function persistLayout(partial) {
    settings = { ...settings, ...partial };
    sendMessage({ type: 'SAVE_SETTINGS', payload: partial });
  }

  function applyEnabledState() {
    if (settings.enabled) {
      document.body.classList.add('submine-active');
      if (hostEl) hostEl.style.display = 'block';
    } else {
      document.body.classList.remove('submine-active');
      if (hostEl) hostEl.style.display = 'none';
      closeCardImmediate();
    }
  }

  function getEffectiveFontSize() {
    if (typeof settings.subFontSize === 'number' && settings.subFontSize >= 12) {
      return Math.max(12, Math.min(42, settings.subFontSize));
    }
    return typeof adapter.getNativeFontSize === 'function' ? adapter.getNativeFontSize() : 18;
  }

  function applyBoxLayout() {
    if (!stageEl || !subWrapEl || !subTextEl) return;

    const fontSize = getEffectiveFontSize();
    subTextEl.style.fontSize = `${fontSize}px`;

    if (typeof settings.subPosX === 'number' && typeof settings.subPosY === 'number') {
      stageEl.style.left = `${settings.subPosX}%`;
      stageEl.style.top = `${settings.subPosY}%`;
      stageEl.style.bottom = 'auto';
      stageEl.style.transform = 'translate(-50%, -100%)';
    } else {
      stageEl.style.left = '50%';
      stageEl.style.top = 'auto';
      stageEl.style.bottom = '62px';
      stageEl.style.transform = 'translateX(-50%)';
    }
  }

  function buildStyles() {
    return `
      :host {
        position: absolute;
        inset: 0;
        pointer-events: none;
        z-index: 2147483640;
        font-family: "YouTube Noto", Roboto, -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans Thai", sans-serif;
        -webkit-font-smoothing: antialiased;
      }

      ::selection {
        background: rgba(110, 231, 183, 0.28);
        color: #fafafa;
      }

      .sm-stage {
        position: absolute;
        left: 50%;
        bottom: 62px;
        transform: translateX(-50%);
        max-width: 82%;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
        pointer-events: none;
      }

      /* Native YouTube-like subtitle wrapper: zero extra side space */
      .sm-sub-wrap {
        pointer-events: auto;
        position: relative;
        display: inline-block;
        user-select: none;
      }

      .sm-sub-wrap.is-empty {
        display: none;
      }

      .sm-sub-text {
        font-size: 18px;
        font-weight: 400;
        line-height: 1.32;
        text-align: center;
        color: #ffffff;
      }

      .sm-line-row {
        display: block;
        text-align: center;
        line-height: 1.5;
        margin-top: 2px;
      }

      .sm-line-row:first-child {
        margin-top: 0;
      }

      /* Tight per-line pill matching YouTube's native subtitle look (inline so wrapped lines hug text) */
      .sm-line {
        display: inline;
        background: rgba(8, 8, 8, 0.75);
        padding: 2px 7px;
        border-radius: 3px;
        box-decoration-break: clone;
        -webkit-box-decoration-break: clone;
      }

      .sm-word {
        appearance: none;
        background: transparent;
        border: none;
        color: inherit;
        font: inherit;
        padding: 0 2px;
        margin: 0;
        border-radius: 3px;
        cursor: pointer;
        text-underline-offset: 3px;
        transition: background-color 0.1s ease, color 0.1s ease;
      }

      .sm-word:hover,
      .sm-word:focus-visible,
      .sm-word.is-active {
        background: rgba(255, 255, 255, 0.24);
        color: #ffffff;
        text-decoration: underline;
        text-decoration-color: rgba(255, 255, 255, 0.75);
        outline: none;
      }

      .sm-word.is-saved {
        color: #6ee7b7;
        background: rgba(52, 211, 153, 0.22);
      }

      .sm-punct {
        color: inherit;
      }

      /* Floating compact drag/size toolbar underneath (adds 0px width to subtitle!) */
      .sm-toolbar {
        position: absolute;
        top: calc(100% + 4px);
        left: 50%;
        transform: translateX(-50%);
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 3px 5px;
        border-radius: 8px;
        background: rgba(17, 17, 20, 0.92);
        border: 1px solid rgba(255, 255, 255, 0.12);
        box-shadow: 0 6px 16px rgba(0, 0, 0, 0.45);
        opacity: 0;
        pointer-events: none;
        transition: opacity 0.14s ease;
        white-space: nowrap;
      }

      .sm-sub-wrap:hover .sm-toolbar,
      .sm-sub-wrap.is-dragging .sm-toolbar {
        opacity: 1;
        pointer-events: auto;
      }

      .sm-drag-handle {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 20px;
        padding: 0 4px;
        color: #a1a1aa;
        cursor: grab;
        border-radius: 4px;
      }

      .sm-drag-handle:hover {
        color: #ffffff;
        background: rgba(255, 255, 255, 0.1);
      }

      .sm-drag-handle:active {
        cursor: grabbing;
      }

      .sm-mini-btn {
        appearance: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 20px;
        min-width: 22px;
        padding: 0 5px;
        border-radius: 4px;
        background: transparent;
        border: none;
        color: #d4d4d8;
        font-size: 10.5px;
        font-weight: 600;
        cursor: pointer;
      }

      .sm-mini-btn:hover {
        background: rgba(255, 255, 255, 0.14);
        color: #ffffff;
      }

      /* Editorial dictionary hovercard */
      .sm-card {
        pointer-events: auto;
        display: none;
        width: min(352px, 88vw);
        background: rgba(17, 17, 20, 0.96);
        backdrop-filter: blur(18px) saturate(150%);
        color: #fafafa;
        border: 1px solid rgba(255, 255, 255, 0.11);
        border-radius: 14px;
        padding: 14px 16px 12px;
        box-shadow: 0 20px 44px rgba(0, 0, 0, 0.62), 0 4px 12px rgba(0, 0, 0, 0.32);
        text-align: left;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "Noto Sans Thai", sans-serif;
        opacity: 0;
        transform: translateY(8px) scale(0.985);
      }

      .sm-card.is-open {
        display: block;
        opacity: 1;
        transform: translateY(0) scale(1);
      }

      @starting-style {
        .sm-card.is-open {
          opacity: 0;
          transform: translateY(8px) scale(0.985);
        }
      }

      @media (prefers-reduced-motion: no-preference) {
        .sm-card {
          transition: opacity 0.16s cubic-bezier(0.22, 1, 0.36, 1),
                      transform 0.16s cubic-bezier(0.22, 1, 0.36, 1),
                      display 0.16s cubic-bezier(0.22, 1, 0.36, 1);
          transition-behavior: allow-discrete;
        }
      }

      .sm-card-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }

      .sm-word-group {
        display: flex;
        align-items: baseline;
        flex-wrap: wrap;
        gap: 8px;
        min-width: 0;
      }

      .sm-word-title {
        font-size: 20px;
        font-weight: 600;
        letter-spacing: -0.02em;
        color: #ffffff;
        word-break: break-word;
      }

      .sm-phonetic {
        font-size: 12.5px;
        color: #a1a1aa;
        font-weight: 400;
      }

      .sm-icon-btn {
        appearance: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 28px;
        height: 28px;
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.07);
        border: 1px solid rgba(255, 255, 255, 0.1);
        color: #e4e4e7;
        cursor: pointer;
        flex-shrink: 0;
        transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
      }

      .sm-icon-btn:hover {
        background: rgba(255, 255, 255, 0.15);
        color: #ffffff;
      }

      .sm-icon-btn.is-playing {
        border-color: #6ee7b7;
        color: #6ee7b7;
        background: rgba(52, 211, 153, 0.14);
      }

      .sm-thai {
        font-size: 17px;
        font-weight: 600;
        color: #6ee7b7;
        margin: 8px 0 6px;
        line-height: 1.4;
      }

      .sm-eng-def {
        font-size: 13px;
        color: #d4d4d8;
        line-height: 1.5;
        margin-bottom: 10px;
      }

      .sm-pos {
        color: #a1a1aa;
        font-style: italic;
        margin-right: 6px;
      }

      .sm-sentence-th {
        font-size: 12.5px;
        color: #e4e4e7;
        background: rgba(255, 255, 255, 0.045);
        border: 1px solid rgba(255, 255, 255, 0.08);
        padding: 7px 10px;
        border-radius: 8px;
        margin-bottom: 10px;
        line-height: 1.45;
      }

      .sm-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding-top: 9px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
        font-size: 11.5px;
        color: #a1a1aa;
      }

      .sm-hint {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        min-width: 0;
      }

      .sm-hint.is-ok {
        color: #6ee7b7;
        font-weight: 500;
      }

      .sm-hint.is-err {
        color: #fca5a5;
      }

      .sm-kbd {
        display: inline-block;
        padding: 1px 5px;
        border-radius: 5px;
        background: rgba(255, 255, 255, 0.08);
        border: 1px solid rgba(255, 255, 255, 0.12);
        color: #e4e4e7;
        font-size: 10.5px;
        font-weight: 500;
      }

      .sm-text-btn {
        appearance: none;
        background: transparent;
        border: none;
        color: #d4d4d8;
        font-size: 11.5px;
        font-weight: 500;
        padding: 2px 6px;
        border-radius: 6px;
        cursor: pointer;
        flex-shrink: 0;
      }

      .sm-text-btn:hover {
        background: rgba(255, 255, 255, 0.08);
        color: #ffffff;
      }

      .sm-text-btn:disabled {
        opacity: 0.5;
        cursor: wait;
      }

      .sm-loading {
        font-size: 13px;
        color: #a1a1aa;
        padding: 8px 0 2px;
      }
    `;
  }

  function isPointNearRect(x, y, rect, pad = 16) {
    if (!rect || rect.width === 0 || rect.height === 0) return false;
    return (
      x >= rect.left - pad &&
      x <= rect.right + pad &&
      y >= rect.top - pad &&
      y <= rect.bottom + pad
    );
  }

  function scheduleCloseIfOutside() {
    if (isDragging) return;
    if (pointerInSub || pointerInCard) return;

    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (pointerInSub || pointerInCard || isDragging) return;
      closeCardImmediate();
      if (pausedByHover) {
        pausedByHover = false;
        adapter.play();
      }
    }, 140);
  }

  function cancelClose() {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  }

  function bindVideoPlayListener() {
    const video = adapter.getVideo();
    if (!video || video === attachedVideo) return;
    attachedVideo = video;
    video.addEventListener('play', () => {
      if (!pointerInSub && !pointerInCard) {
        pausedByHover = false;
        closeCardImmediate();
      }
    });
  }

  function setupDrag(handleEl) {
    handleEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const player = adapter.getPlayerContainer();
      if (!player || !stageEl) return;

      isDragging = true;
      subWrapEl.classList.add('is-dragging');
      closeCardImmediate();

      const playerRect = player.getBoundingClientRect();
      const stageRect = stageEl.getBoundingClientRect();
      const offsetX = e.clientX - (stageRect.left + stageRect.width / 2);
      const offsetY = e.clientY - stageRect.bottom;

      const onMove = (ev) => {
        const centerX = ev.clientX - offsetX - playerRect.left;
        const bottomY = ev.clientY - offsetY - playerRect.top;
        const pctX = Math.max(10, Math.min(90, (centerX / playerRect.width) * 100));
        const pctY = Math.max(14, Math.min(96, (bottomY / playerRect.height) * 100));
        settings.subPosX = Math.round(pctX * 10) / 10;
        settings.subPosY = Math.round(pctY * 10) / 10;
        applyBoxLayout();
      };

      const onUp = () => {
        isDragging = false;
        subWrapEl.classList.remove('is-dragging');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        persistLayout({ subPosX: settings.subPosX, subPosY: settings.subPosY });
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  }

  function ensureMounted() {
    const player = adapter.getPlayerContainer();
    if (!player) return false;

    bindVideoPlayListener();

    if (hostEl && hostEl.parentElement === player) {
      return true;
    }

    if (hostEl) {
      hostEl.remove();
    }

    hostEl = document.createElement('div');
    hostEl.id = 'submine-overlay-host';
    shadow = hostEl.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = buildStyles();

    stageEl = document.createElement('div');
    stageEl.className = 'sm-stage';

    cardEl = document.createElement('div');
    cardEl.className = 'sm-card';
    cardEl.setAttribute('role', 'tooltip');

    subWrapEl = document.createElement('div');
    subWrapEl.className = 'sm-sub-wrap is-empty';

    subTextEl = document.createElement('div');
    subTextEl.className = 'sm-sub-text';

    // Floating mini toolbar below the subtitle (never adds width to left or right!)
    const toolbarEl = document.createElement('div');
    toolbarEl.className = 'sm-toolbar';

    const dragHandle = document.createElement('div');
    dragHandle.className = 'sm-drag-handle';
    dragHandle.title = 'ลากเพื่อย้ายตำแหน่งซับ';
    dragHandle.appendChild(gripIcon());
    setupDrag(dragHandle);

    const btnSmaller = document.createElement('button');
    btnSmaller.type = 'button';
    btnSmaller.className = 'sm-mini-btn';
    btnSmaller.textContent = 'A-';
    btnSmaller.title = 'ลดขนาดตัวอักษร';
    btnSmaller.addEventListener('click', (e) => {
      e.stopPropagation();
      const next = Math.max(12, getEffectiveFontSize() - 2);
      persistLayout({ subFontSize: next });
      applyBoxLayout();
    });

    const btnLarger = document.createElement('button');
    btnLarger.type = 'button';
    btnLarger.className = 'sm-mini-btn';
    btnLarger.textContent = 'A+';
    btnLarger.title = 'เพิ่มขนาดตัวอักษร';
    btnLarger.addEventListener('click', (e) => {
      e.stopPropagation();
      const next = Math.min(42, getEffectiveFontSize() + 2);
      persistLayout({ subFontSize: next });
      applyBoxLayout();
    });

    const btnReset = document.createElement('button');
    btnReset.type = 'button';
    btnReset.className = 'sm-mini-btn';
    btnReset.title = 'รีเซ็ตกลับขนาด YouTube เดิม';
    btnReset.appendChild(resetIcon());
    btnReset.addEventListener('click', (e) => {
      e.stopPropagation();
      persistLayout({ subPosX: null, subPosY: null, subFontSize: null });
      applyBoxLayout();
    });

    toolbarEl.append(dragHandle, btnSmaller, btnLarger, btnReset);
    subWrapEl.append(subTextEl, toolbarEl);
    stageEl.append(cardEl, subWrapEl);
    shadow.append(styleEl, stageEl);
    player.appendChild(hostEl);

    subWrapEl.addEventListener('pointerenter', () => {
      pointerInSub = true;
      cancelClose();
      if (settings.autoPause && !pausedByHover && !isDragging) {
        if (adapter.pause()) pausedByHover = true;
      }
    });
    subWrapEl.addEventListener('pointerleave', () => {
      pointerInSub = false;
      scheduleCloseIfOutside();
    });

    cardEl.addEventListener('pointerenter', () => {
      pointerInCard = true;
      cancelClose();
    });
    cardEl.addEventListener('pointerleave', () => {
      pointerInCard = false;
      scheduleCloseIfOutside();
    });

    const blockYouTubePointer = (e) => e.stopPropagation();
    const blockYouTubeDblClick = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };

    for (const el of [subWrapEl, cardEl]) {
      el.addEventListener('mousedown', blockYouTubePointer);
      el.addEventListener('mouseup', blockYouTubePointer);
      el.addEventListener('click', blockYouTubePointer);
      el.addEventListener('dblclick', blockYouTubeDblClick);
    }

    applyBoxLayout();
    applyEnabledState();
    return true;
  }

  function closeCardImmediate() {
    if (cardEl) {
      cardEl.classList.remove('is-open');
    }
    if (subTextEl) {
      for (const el of subTextEl.querySelectorAll('.sm-word.is-active')) {
        el.classList.remove('is-active');
      }
    }
    activeWord = '';
    activeLookup = null;
    activeLookupPromise = null;
  }

  function renderSubtitle(text) {
    currentSentence = text.replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
    activeSentenceTranslation = '';

    if (!ensureMounted() || !subTextEl || !subWrapEl) return;

    // Keep font size synced with YouTube native caption size (normal vs theater vs fullscreen)
    if (settings.subFontSize === null) {
      applyBoxLayout();
    }

    if (!pointerInSub && !pointerInCard) {
      closeCardImmediate();
    }

    subTextEl.textContent = '';
    if (!text) {
      subWrapEl.classList.add('is-empty');
      closeCardImmediate();
      return;
    }

    subWrapEl.classList.remove('is-empty');

    const lines = text.split('\n');
    const frag = document.createDocumentFragment();

    for (const line of lines) {
      const rowEl = document.createElement('span');
      rowEl.className = 'sm-line-row';

      const lineEl = document.createElement('span');
      lineEl.className = 'sm-line';

      const tokens = line.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*|[^A-Za-z]+/g) || [line];
      for (const token of tokens) {
        if (/^[A-Za-z]/.test(token)) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'sm-word';
          if (savedWordsInSession.has(token.toLowerCase())) {
            btn.classList.add('is-saved');
          }
          btn.textContent = token;
          btn.dataset.word = token;

          btn.addEventListener('pointerenter', () => {
            pointerInSub = true;
            cancelClose();
            if (settings.autoPause && !pausedByHover && !isDragging) {
              if (adapter.pause()) pausedByHover = true;
            }
            handleWordInterest(token, btn);
          });

          btn.addEventListener('dblclick', (e) => {
            e.preventDefault();
            e.stopPropagation();
            handleDoubleClickToAnki(token, btn);
          });

          lineEl.appendChild(btn);
        } else {
          const span = document.createElement('span');
          span.className = 'sm-punct';
          span.textContent = token;
          lineEl.appendChild(span);
        }
      }
      rowEl.appendChild(lineEl);
      frag.appendChild(rowEl);
    }

    subTextEl.appendChild(frag);
  }

  function speakFallback(word, onEnd) {
    if (!('speechSynthesis' in window)) {
      if (onEnd) onEnd();
      return;
    }
    try {
      window.speechSynthesis.cancel();
      window.speechSynthesis.resume();
      const utter = new SpeechSynthesisUtterance(word);
      utter.lang = 'en-US';
      utter.rate = 0.95;
      const voices = window.speechSynthesis.getVoices();
      const enVoice =
        voices.find((v) => v.lang === 'en-US') || voices.find((v) => v.lang.startsWith('en'));
      if (enVoice) utter.voice = enVoice;
      utter.onend = () => {
        if (onEnd) onEnd();
      };
      utter.onerror = () => {
        if (onEnd) onEnd();
      };
      window.speechSynthesis.speak(utter);
    } catch (_err) {
      if (onEnd) onEnd();
    }
  }

  async function playPronunciation(word, audioUrl, btnEl) {
    const cacheKey = word.toLowerCase();
    const stopAnim = () => {
      if (btnEl) btnEl.classList.remove('is-playing');
    };
    if (btnEl) btnEl.classList.add('is-playing');

    try {
      let dataUrl = audioCache.get(cacheKey);
      if (!dataUrl) {
        const res = await sendMessage({ type: 'FETCH_AUDIO', word, audioUrl });
        if (res.ok && res.data?.dataUrl) {
          dataUrl = res.data.dataUrl;
          audioCache.set(cacheKey, dataUrl);
        }
      }

      if (dataUrl) {
        const audio = new Audio(dataUrl);
        audio.volume = 1.0;
        audio.onended = stopAnim;
        audio.onerror = () => speakFallback(word, stopAnim);
        await audio.play();
        return;
      }
    } catch (_err) {
      // Fallback to Web Speech API
    }

    speakFallback(word, stopAnim);
  }

  function renderCardLoading(word) {
    if (!cardEl) return;
    cardEl.textContent = '';

    const top = document.createElement('div');
    top.className = 'sm-card-top';
    const title = document.createElement('span');
    title.className = 'sm-word-title';
    title.textContent = word;
    top.appendChild(title);

    const loading = document.createElement('div');
    loading.className = 'sm-loading';
    loading.textContent = 'กำลังแปลคำศัพท์...';

    cardEl.append(top, loading);
    cardEl.classList.add('is-open');
  }

  function setFooterStatus(hintEl, state, message) {
    if (!hintEl) return;
    hintEl.textContent = '';
    hintEl.className = 'sm-hint';

    if (state === 'ok') {
      hintEl.classList.add('is-ok');
      hintEl.appendChild(checkIcon());
      hintEl.appendChild(document.createTextNode(message));
    } else if (state === 'err') {
      hintEl.classList.add('is-err');
      hintEl.appendChild(alertIcon());
      hintEl.appendChild(document.createTextNode(message));
    } else if (state === 'saving') {
      hintEl.textContent = message;
    } else {
      const kbd = document.createElement('span');
      kbd.className = 'sm-kbd';
      kbd.textContent = 'Double-click';
      hintEl.append(kbd, document.createTextNode('เพื่อส่งเข้า Anki'));
    }
  }

  function renderCardData(data, statusOverride = null) {
    if (!cardEl) return;
    cardEl.textContent = '';

    const top = document.createElement('div');
    top.className = 'sm-card-top';

    const wordGroup = document.createElement('div');
    wordGroup.className = 'sm-word-group';

    const title = document.createElement('span');
    title.className = 'sm-word-title';
    title.textContent = data.word;
    wordGroup.appendChild(title);

    if (data.phonetic) {
      const ph = document.createElement('span');
      ph.className = 'sm-phonetic';
      ph.textContent = data.phonetic;
      wordGroup.appendChild(ph);
    }

    const audioBtn = document.createElement('button');
    audioBtn.type = 'button';
    audioBtn.className = 'sm-icon-btn';
    audioBtn.setAttribute('aria-label', 'ฟังเสียงออกเสียง');
    audioBtn.appendChild(speakerIcon());
    audioBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      playPronunciation(data.word, data.audioUrl, audioBtn);
    });

    top.append(wordGroup, audioBtn);

    const thaiEl = document.createElement('div');
    thaiEl.className = 'sm-thai';
    thaiEl.textContent = data.thaiTranslation;

    cardEl.append(top, thaiEl);

    if (data.englishDefinition) {
      const defEl = document.createElement('div');
      defEl.className = 'sm-eng-def';
      if (data.partOfSpeech) {
        const pos = document.createElement('span');
        pos.className = 'sm-pos';
        pos.textContent = data.partOfSpeech;
        defEl.appendChild(pos);
      }
      defEl.appendChild(document.createTextNode(data.englishDefinition));
      cardEl.appendChild(defEl);
    }

    const sentenceThEl = document.createElement('div');
    sentenceThEl.className = 'sm-sentence-th';
    if (activeSentenceTranslation) {
      sentenceThEl.textContent = activeSentenceTranslation;
    } else {
      sentenceThEl.style.display = 'none';
    }
    cardEl.appendChild(sentenceThEl);

    const footer = document.createElement('div');
    footer.className = 'sm-footer';

    const hintEl = document.createElement('div');
    hintEl.className = 'sm-hint';
    hintEl.dataset.role = 'anki-status';

    if (statusOverride) {
      setFooterStatus(hintEl, statusOverride.state, statusOverride.message);
    } else if (savedWordsInSession.has(data.word.toLowerCase())) {
      setFooterStatus(hintEl, 'ok', 'บันทึกเข้า Anki แล้ว');
    } else {
      setFooterStatus(hintEl, 'idle', '');
    }

    const translateSentBtn = document.createElement('button');
    translateSentBtn.type = 'button';
    translateSentBtn.className = 'sm-text-btn';
    translateSentBtn.textContent = 'แปลทั้งประโยค';
    translateSentBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!currentSentence) return;
      translateSentBtn.disabled = true;
      translateSentBtn.textContent = 'กำลังแปล...';
      try {
        if (sentenceCache.has(currentSentence)) {
          activeSentenceTranslation = sentenceCache.get(currentSentence);
        } else {
          const res = await sendMessage({
            type: 'TRANSLATE_SENTENCE',
            sentence: currentSentence
          });
          if (res.ok && res.data?.translation) {
            activeSentenceTranslation = res.data.translation;
            sentenceCache.set(currentSentence, activeSentenceTranslation);
          }
        }
        if (activeSentenceTranslation) {
          sentenceThEl.textContent = activeSentenceTranslation;
          sentenceThEl.style.display = 'block';
        }
      } finally {
        translateSentBtn.disabled = false;
        translateSentBtn.textContent = 'แปลทั้งประโยค';
      }
    });

    footer.append(hintEl, translateSentBtn);
    cardEl.appendChild(footer);
    cardEl.classList.add('is-open');
  }

  async function fetchWordLookup(normalized) {
    const cacheKey = normalized.toLowerCase();
    if (lookupCache.has(cacheKey)) {
      return lookupCache.get(cacheKey);
    }
    const res = await sendMessage({ type: 'LOOKUP_WORD', word: normalized });
    if (res.ok && res.data) {
      lookupCache.set(cacheKey, res.data);
      return res.data;
    }
    return {
      word: normalized,
      thaiTranslation: '(แปลไม่สำเร็จ — ลองใหม่อีกครั้ง)',
      phonetic: '',
      audioUrl: '',
      partOfSpeech: '',
      englishDefinition: res.error || ''
    };
  }

  async function handleWordInterest(word, btnEl) {
    if (!settings.enabled || isDragging) return;
    const normalized = word.trim();
    if (!normalized) return;

    if (subTextEl) {
      for (const el of subTextEl.querySelectorAll('.sm-word.is-active')) {
        el.classList.remove('is-active');
      }
    }
    btnEl.classList.add('is-active');

    if (activeWord === normalized && activeLookup) {
      renderCardData(activeLookup);
      return;
    }

    activeWord = normalized;
    const token = ++lookupToken;
    const cacheKey = normalized.toLowerCase();

    if (lookupCache.has(cacheKey)) {
      activeLookup = lookupCache.get(cacheKey);
      activeLookupPromise = Promise.resolve(activeLookup);
      renderCardData(activeLookup);
      return;
    }

    renderCardLoading(normalized);

    const promise = fetchWordLookup(normalized);
    activeLookupPromise = promise;
    const data = await promise;

    if (token !== lookupToken) return;
    if (!pointerInSub && !pointerInCard) {
      closeCardImmediate();
      return;
    }
    activeLookup = data;
    renderCardData(data);
  }

  async function handleDoubleClickToAnki(word, btnEl) {
    if (!settings.enabled || isUploadingAnki) return;
    const normalized = word.trim();
    if (!normalized) return;

    isUploadingAnki = true;
    try {
      let data = lookupCache.get(normalized.toLowerCase());
      if (!data) {
        if (activeWord === normalized && activeLookupPromise) {
          data = await activeLookupPromise;
        } else {
          data = await fetchWordLookup(normalized);
        }
      }
      activeWord = normalized;
      activeLookup = data;
      renderCardData(data, { state: 'saving', message: 'กำลังส่งเข้า Anki...' });

      const meta = adapter.getVideoMeta();
      const screenshotBase64 = settings.includeScreenshot ? adapter.captureScreenshot() : null;

      const res = await sendMessage({
        type: 'ANKI_ADD_CARD',
        payload: {
          word: data.word,
          phonetic: data.phonetic,
          partOfSpeech: data.partOfSpeech,
          allPartsOfSpeech: data.allPartsOfSpeech || [],
          thaiTranslation: data.thaiTranslation,
          englishDefinition: data.englishDefinition,
          sentence: currentSentence,
          sentenceTranslation: activeSentenceTranslation,
          screenshotBase64,
          videoTitle: meta.title,
          videoUrl: meta.url
        }
      });

      const hintEl = cardEl?.querySelector('[data-role="anki-status"]');
      if (res.ok) {
        savedWordsInSession.add(normalized.toLowerCase());
        if (btnEl) btnEl.classList.add('is-saved');
        setFooterStatus(hintEl, 'ok', `บันทึกลง "${res.data.deckName}" แล้ว`);
      } else {
        setFooterStatus(hintEl, 'err', res.error || 'ส่งเข้า Anki ไม่สำเร็จ');
      }
    } finally {
      isUploadingAnki = false;
    }
  }

  // Global pointer safety net: guarantees hovercard closes & video resumes when mouse moves away
  window.addEventListener(
    'pointermove',
    (e) => {
      if (isDragging) return;
      if (!cardEl || !cardEl.classList.contains('is-open')) return;

      const inSub = isPointNearRect(e.clientX, e.clientY, subWrapEl?.getBoundingClientRect(), 22);
      const inCard = isPointNearRect(e.clientX, e.clientY, cardEl.getBoundingClientRect(), 16);

      if (!inSub && !inCard) {
        pointerInSub = false;
        pointerInCard = false;
        scheduleCloseIfOutside();
      }
    },
    { passive: true }
  );

  window.addEventListener('keydown', (e) => {
    if (!settings.enabled || !cardEl || !cardEl.classList.contains('is-open')) return;
    if (e.key === 'Escape') {
      pointerInSub = false;
      pointerInCard = false;
      closeCardImmediate();
      if (pausedByHover) {
        pausedByHover = false;
        adapter.play();
      }
    }
  });

  async function init() {
    const res = await sendMessage({ type: 'GET_SETTINGS' });
    if (res.ok && res.data) {
      settings = { ...settings, ...res.data };
    }
    ensureMounted();
    applyBoxLayout();
    applyEnabledState();

    adapter.startObserving(
      (text) => renderSubtitle(text),
      () => {
        ensureMounted();
        applyBoxLayout();
        applyEnabledState();
      }
    );

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      for (const [key, change] of Object.entries(changes)) {
        settings[key] = change.newValue;
      }
      applyBoxLayout();
      applyEnabledState();
    });
  }

  init();
})();
