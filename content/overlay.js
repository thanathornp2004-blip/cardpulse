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
  const imageCache = new Map();
  const savedWordsInSession = new Set();

  let settings = {
    enabled: true,
    autoPause: true,
    imageMode: 'word',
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
  let syncPillEl = null;
  let syncPanelEl = null;
  let syncPanelOpen = false;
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
  let lastPointerX = null;
  let lastPointerY = null;
  let lastRealPointerMoveAt = 0;
  let lastSubtitleRenderAt = 0;
  let amRafId = null;
  let amWordEls = [];
  let amLastLineIndex = -1;
  let amLastNextText = '';

  function isSyntheticHoverAfterRender() {
    if (pointerInSub || pointerInCard || lastRealPointerMoveAt === 0) return false;
    const now = performance.now();
    // Ignore only browser-synthesized pointerenter right when a new subtitle spawns under a long-stationary cursor
    return now - lastSubtitleRenderAt < 100 && now - lastRealPointerMoveAt > 900;
  }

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
        cursor: grab;
      }

      .sm-sub-wrap.is-dragging,
      .sm-sub-wrap.is-dragging .sm-line,
      .sm-sub-wrap.is-dragging .sm-word {
        cursor: grabbing;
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

      /* Apple Music 2-line Smooth Realtime Lyrics Style (Music Lyrics only) */
      @keyframes smAmSlideUp {
        from {
          opacity: 0.35;
          transform: translateY(10px) scale(0.97);
        }
        to {
          opacity: 1;
          transform: translateY(0) scale(1);
        }
      }

      @keyframes smAmNextFade {
        from {
          opacity: 0;
          transform: translateY(6px);
        }
        to {
          opacity: 0.46;
          transform: translateY(0);
        }
      }

      .sm-sub-wrap.is-apple-lyrics {
        padding: 6px 14px;
        border-radius: 14px;
        transition: background-color 0.22s ease, backdrop-filter 0.22s ease;
      }

      .sm-sub-wrap.is-apple-lyrics:hover {
        background: rgba(12, 12, 16, 0.44);
        backdrop-filter: blur(10px);
      }

      .sm-sub-wrap.is-apple-lyrics .sm-line {
        background: transparent;
        padding: 0 4px;
        border-radius: 0;
        filter: drop-shadow(0 2px 10px rgba(0, 0, 0, 0.85));
      }

      .sm-sub-wrap.is-apple-lyrics .sm-line-row.is-am-active {
        font-weight: 700;
        letter-spacing: -0.015em;
        line-height: 1.42;
        animation: smAmSlideUp 0.52s cubic-bezier(0.22, 1, 0.36, 1) both;
      }

      /* Exact Apple Music Sing slow left-to-right gradient sweep + silky up/down float */
      .sm-sub-wrap.is-apple-lyrics .sm-line-row.is-am-active .sm-word {
        display: inline-block;
        background-image: linear-gradient(
          90deg,
          #ffffff 0%,
          #ffffff var(--am-fill, -24%),
          rgba(255, 255, 255, 0.34) calc(var(--am-fill, -24%) + 28%),
          rgba(255, 255, 255, 0.34) 100%
        );
        -webkit-background-clip: text;
        background-clip: text;
        color: transparent;
        -webkit-text-fill-color: transparent;
        transform: translate3d(0, var(--am-y, 0px), 0) scale(var(--am-sc, 1));
        filter: var(--am-glow, none);
        transition: none;
        will-change: transform, background-image;
      }

      .sm-sub-wrap.is-apple-lyrics .sm-line-row.is-am-active .sm-word:hover,
      .sm-sub-wrap.is-apple-lyrics .sm-line-row.is-am-active .sm-word.is-active {
        background-image: none;
        background-color: rgba(255, 255, 255, 0.24);
        -webkit-background-clip: border-box;
        background-clip: border-box;
        color: #ffffff;
        -webkit-text-fill-color: #ffffff;
      }

      .sm-sub-wrap.is-apple-lyrics .sm-line-row.is-am-active .sm-word.is-saved {
        background-image: none;
        background-color: rgba(52, 211, 153, 0.22);
        -webkit-background-clip: border-box;
        background-clip: border-box;
        color: #6ee7b7;
        -webkit-text-fill-color: #6ee7b7;
      }

      .sm-sub-wrap.is-apple-lyrics .sm-line-row.is-am-active .sm-punct {
        color: rgba(255, 255, 255, 0.78);
      }

      .sm-sub-wrap.is-apple-lyrics .sm-line-row.is-am-next {
        font-size: 0.8em;
        font-weight: 600;
        letter-spacing: -0.01em;
        margin-top: 6px;
        opacity: 0.44;
        filter: blur(0.9px);
        transition: opacity 0.2s ease, filter 0.2s ease;
        animation: smAmNextFade 0.32s cubic-bezier(0.22, 1, 0.36, 1) both;
      }

      .sm-sub-wrap.is-apple-lyrics .sm-line-row.is-am-next:hover {
        opacity: 0.92;
        filter: blur(0px);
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
        transition: opacity 0.18s ease 0.45s;
        white-space: nowrap;
      }

      /* Invisible bridge so moving mouse from subtitle down to toolbar never breaks :hover */
      .sm-toolbar::before {
        content: '';
        position: absolute;
        left: -12px;
        right: -12px;
        top: -10px;
        height: 12px;
      }

      .sm-sub-wrap:hover .sm-toolbar,
      .sm-toolbar:hover,
      .sm-sub-wrap.is-dragging .sm-toolbar {
        opacity: 1;
        pointer-events: auto;
        transition: opacity 0.12s ease 0s;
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

      .sm-img-box {
        position: relative;
        margin: 8px 0 10px;
        border-radius: 9px;
        overflow: hidden;
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(255, 255, 255, 0.09);
        display: none;
      }

      .sm-img-box.is-visible {
        display: block;
      }

      .sm-img-preview {
        display: block;
        width: 100%;
        height: 112px;
        object-fit: cover;
        background: rgba(0, 0, 0, 0.25);
      }

      .sm-img-cycle {
        position: absolute;
        right: 6px;
        bottom: 6px;
        appearance: none;
        background: rgba(12, 12, 15, 0.78);
        color: #f4f4f5;
        border: 1px solid rgba(255, 255, 255, 0.16);
        border-radius: 6px;
        padding: 2px 7px;
        font-size: 10.5px;
        font-weight: 500;
        cursor: pointer;
        backdrop-filter: blur(6px);
      }

      .sm-img-cycle:hover {
        background: rgba(24, 24, 30, 0.94);
        color: #6ee7b7;
      }

      /* Floating persistent ♪ Sync pill (visible even during silent Intro / instrumental!) */
      .sm-sync-pill {
        position: absolute;
        right: 16px;
        bottom: 66px;
        pointer-events: auto;
        display: none;
        align-items: center;
        gap: 5px;
        height: 28px;
        padding: 0 10px;
        border-radius: 999px;
        background: rgba(17, 17, 20, 0.86);
        backdrop-filter: blur(10px);
        border: 1px solid rgba(255, 255, 255, 0.14);
        color: #e4e4e7;
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.42);
        transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease, transform 0.14s ease;
        z-index: 5;
      }

      .sm-sync-pill.is-visible {
        display: none;
      }

      .sm-sync-pill:hover,
      .sm-sync-pill.is-open {
        background: rgba(24, 24, 30, 0.96);
        border-color: rgba(110, 231, 183, 0.55);
        color: #6ee7b7;
      }

      .sm-sync-pill-off {
        font-size: 10.5px;
        color: #6ee7b7;
        font-variant-numeric: tabular-nums;
      }

      /* Pinned Any-Second Lyrics Sync Panel (never vanishes on hover-out!) */
      .sm-sync-panel {
        position: absolute;
        right: 16px;
        bottom: 102px;
        width: min(320px, 84vw);
        max-height: 310px;
        pointer-events: auto;
        display: none;
        flex-direction: column;
        background: rgba(15, 15, 19, 0.96);
        backdrop-filter: blur(18px) saturate(140%);
        color: #fafafa;
        border: 1px solid rgba(255, 255, 255, 0.13);
        border-radius: 13px;
        box-shadow: 0 20px 44px rgba(0, 0, 0, 0.65);
        overflow: hidden;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "Noto Sans Thai", sans-serif;
        z-index: 6;
      }

      .sm-sync-panel.is-open {
        display: flex;
      }

      .sm-sync-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 9px 11px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      }

      .sm-sync-title {
        font-size: 12px;
        font-weight: 600;
        color: #f4f4f5;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        min-width: 0;
      }

      .sm-sync-head-actions {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
      }

      .sm-sync-controls {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 4px;
        padding: 7px 10px;
        background: rgba(255, 255, 255, 0.03);
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      }

      .sm-sync-btn {
        appearance: none;
        flex: 1;
        height: 24px;
        border-radius: 6px;
        background: rgba(255, 255, 255, 0.07);
        border: 1px solid rgba(255, 255, 255, 0.1);
        color: #e4e4e7;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        font-variant-numeric: tabular-nums;
      }

      .sm-sync-btn:hover {
        background: rgba(255, 255, 255, 0.16);
        color: #ffffff;
      }

      .sm-sync-off-badge {
        min-width: 44px;
        text-align: center;
        font-size: 11px;
        font-weight: 600;
        color: #6ee7b7;
        font-variant-numeric: tabular-nums;
      }

      .sm-sync-tip {
        padding: 5px 11px;
        font-size: 10.5px;
        color: #a1a1aa;
        background: rgba(110, 231, 183, 0.06);
        border-bottom: 1px solid rgba(255, 255, 255, 0.06);
      }

      .sm-sync-list {
        flex: 1;
        overflow-y: auto;
        padding: 4px;
        max-height: 195px;
      }

      .sm-sync-list::-webkit-scrollbar {
        width: 5px;
      }

      .sm-sync-list::-webkit-scrollbar-thumb {
        background: rgba(255, 255, 255, 0.18);
        border-radius: 99px;
      }

      .sm-sync-row {
        appearance: none;
        width: 100%;
        display: flex;
        align-items: baseline;
        gap: 8px;
        text-align: left;
        padding: 6px 8px;
        border: none;
        border-radius: 7px;
        background: transparent;
        color: #d4d4d8;
        font-size: 12px;
        line-height: 1.35;
        cursor: pointer;
      }

      .sm-sync-row:hover {
        background: rgba(255, 255, 255, 0.1);
        color: #ffffff;
      }

      .sm-sync-row.is-active {
        background: rgba(110, 231, 183, 0.16);
        color: #6ee7b7;
        font-weight: 600;
      }

      .sm-sync-time {
        font-size: 10.5px;
        color: #71717a;
        font-variant-numeric: tabular-nums;
        flex-shrink: 0;
        min-width: 34px;
      }

      .sm-sync-row.is-active .sm-sync-time {
        color: #6ee7b7;
      }

      .sm-sync-text {
        flex: 1;
        min-width: 0;
        word-break: break-word;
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

  function setupDrag(handleEl, thresholdPx = 0) {
    handleEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (e.target && e.target.closest && e.target.closest('.sm-mini-btn')) return;
      e.preventDefault();
      e.stopPropagation();
      const player = adapter.getPlayerContainer();
      if (!player || !stageEl) return;

      const startX = e.clientX;
      const startY = e.clientY;
      let started = thresholdPx <= 0;

      const playerRect = player.getBoundingClientRect();
      const stageRect = stageEl.getBoundingClientRect();
      const offsetX = e.clientX - (stageRect.left + stageRect.width / 2);
      const offsetY = e.clientY - stageRect.bottom;

      const startDrag = () => {
        started = true;
        isDragging = true;
        subWrapEl.classList.add('is-dragging');
        closeCardImmediate();
      };

      if (started) {
        startDrag();
      }

      const onMove = (ev) => {
        // Safety release: if mouse button is no longer held, stop dragging immediately
        if (typeof ev.buttons === 'number' && ev.buttons === 0) {
          onUp();
          return;
        }
        if (!started) {
          if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < thresholdPx) return;
          startDrag();
        }
        const centerX = ev.clientX - offsetX - playerRect.left;
        const bottomY = ev.clientY - offsetY - playerRect.top;
        const pctX = Math.max(10, Math.min(90, (centerX / playerRect.width) * 100));
        const pctY = Math.max(14, Math.min(96, (bottomY / playerRect.height) * 100));
        settings.subPosX = Math.round(pctX * 10) / 10;
        settings.subPosY = Math.round(pctY * 10) / 10;
        applyBoxLayout();
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', onUp, true);
        window.removeEventListener('pointercancel', onUp, true);
        window.removeEventListener('mouseup', onUp, true);
        window.removeEventListener('blur', onUp);
        if (started) {
          isDragging = false;
          subWrapEl.classList.remove('is-dragging');
          persistLayout({ subPosX: settings.subPosX, subPosY: settings.subPosY });
        }
      };

      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', onUp, true);
      window.addEventListener('pointercancel', onUp, true);
      window.addEventListener('mouseup', onUp, true);
      window.addEventListener('blur', onUp);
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
    hostEl.className = 'notranslate';
    hostEl.setAttribute('translate', 'no');
    shadow = hostEl.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = buildStyles();

    stageEl = document.createElement('div');
    stageEl.className = 'sm-stage notranslate';
    stageEl.setAttribute('translate', 'no');

    cardEl = document.createElement('div');
    cardEl.className = 'sm-card notranslate';
    cardEl.setAttribute('translate', 'no');
    cardEl.setAttribute('role', 'tooltip');

    subWrapEl = document.createElement('div');
    subWrapEl.className = 'sm-sub-wrap is-empty notranslate';
    subWrapEl.setAttribute('translate', 'no');

    subTextEl = document.createElement('div');
    subTextEl.className = 'sm-sub-text notranslate';
    subTextEl.setAttribute('translate', 'no');
    setupDrag(subTextEl, 4);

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
    btnReset.title = 'รีเซ็ตตำแหน่งและขนาดเดิม';
    btnReset.appendChild(resetIcon());
    btnReset.addEventListener('click', (e) => {
      e.stopPropagation();
      persistLayout({ subPosX: null, subPosY: null, subFontSize: null });
      applyBoxLayout();
    });

    const lyricsSyncWrap = document.createElement('span');
    lyricsSyncWrap.className = 'sm-lyrics-sync';
    lyricsSyncWrap.style.cssText = 'display:none;align-items:center;gap:3px;margin-left:2px;padding-left:4px;border-left:1px solid rgba(255,255,255,0.18);';

    const btnSyncBackFast = document.createElement('button');
    btnSyncBackFast.type = 'button';
    btnSyncBackFast.className = 'sm-mini-btn';
    btnSyncBackFast.textContent = '-2s';
    btnSyncBackFast.title = 'เลื่อนเนื้อเพลงช้าลง 2 วิ (สำหรับ MV ที่มีอินโทร)';

    const btnSyncBack = document.createElement('button');
    btnSyncBack.type = 'button';
    btnSyncBack.className = 'sm-mini-btn';
    btnSyncBack.textContent = '-0.5s';
    btnSyncBack.title = 'เลื่อนเนื้อเพลงช้าลง 0.5 วิ';

    const syncLabel = document.createElement('span');
    syncLabel.style.cssText = 'font-size:10px;color:#cbd5e1;min-width:26px;text-align:center;font-variant-numeric:tabular-nums;';
    syncLabel.textContent = '♪';

    const btnSyncFwd = document.createElement('button');
    btnSyncFwd.type = 'button';
    btnSyncFwd.className = 'sm-mini-btn';
    btnSyncFwd.textContent = '+0.5s';
    btnSyncFwd.title = 'เลื่อนเนื้อเพลงเร็วขึ้น 0.5 วิ';

    const btnSyncFwdFast = document.createElement('button');
    btnSyncFwdFast.type = 'button';
    btnSyncFwdFast.className = 'sm-mini-btn';
    btnSyncFwdFast.textContent = '+2s';
    btnSyncFwdFast.title = 'เลื่อนเนื้อเพลงเร็วขึ้น 2 วิ';

    const updateSyncLabel = (offset) => {
      syncLabel.textContent = offset === 0 ? '♪' : `${offset > 0 ? '+' : ''}${offset.toFixed(1)}s`;
    };
    btnSyncBackFast.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof adapter.adjustLyricsOffset === 'function') {
        updateSyncLabel(adapter.adjustLyricsOffset(-2));
      }
    });
    btnSyncBack.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof adapter.adjustLyricsOffset === 'function') {
        updateSyncLabel(adapter.adjustLyricsOffset(-0.5));
      }
    });
    btnSyncFwd.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof adapter.adjustLyricsOffset === 'function') {
        updateSyncLabel(adapter.adjustLyricsOffset(0.5));
      }
    });
    btnSyncFwdFast.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof adapter.adjustLyricsOffset === 'function') {
        updateSyncLabel(adapter.adjustLyricsOffset(2));
      }
    });

    const btnSyncStart = document.createElement('button');
    btnSyncStart.type = 'button';
    btnSyncStart.className = 'sm-mini-btn';
    btnSyncStart.textContent = 'Sync';
    btnSyncStart.title = 'เปิดแผง Sync เลือกบรรทัดที่กำลังร้องได้ทุกวินาที';
    btnSyncStart.style.color = '#6ee7b7';
    btnSyncStart.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleSyncPanel();
    });

    lyricsSyncWrap.append(btnSyncStart, btnSyncBackFast, btnSyncBack, syncLabel, btnSyncFwd, btnSyncFwdFast);
    toolbarEl.append(dragHandle, btnSmaller, btnLarger, btnReset, lyricsSyncWrap);
    subWrapEl._lyricsSyncWrap = lyricsSyncWrap;
    subWrapEl._updateSyncLabel = updateSyncLabel;
    subWrapEl.append(subTextEl, toolbarEl);
    stageEl.append(cardEl, subWrapEl);

    // Persistent floating ♪ Sync pill + Pinned Any-Second Sync Panel
    syncPillEl = document.createElement('button');
    syncPillEl.type = 'button';
    syncPillEl.className = 'sm-sync-pill notranslate';
    syncPillEl.setAttribute('translate', 'no');
    syncPillEl.title = 'เปิดแผง Sync เนื้อเพลง (ใช้ได้ทุกวินาที แม้ช่วง Intro)';
    syncPillEl.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleSyncPanel();
    });

    syncPanelEl = document.createElement('div');
    syncPanelEl.className = 'sm-sync-panel notranslate';
    syncPanelEl.setAttribute('translate', 'no');
    syncPanelEl.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });

    shadow.append(styleEl, stageEl, syncPillEl, syncPanelEl);
    player.appendChild(hostEl);

    subWrapEl.addEventListener('pointerenter', () => {
      if (isSyntheticHoverAfterRender()) return;
      pointerInSub = true;
      cancelClose();
      if (settings.autoPause && !isDragging) {
        if (adapter.pause()) pausedByHover = true;
      }
    });
    subWrapEl.addEventListener('pointermove', () => {
      lastRealPointerMoveAt = performance.now();
      pointerInSub = true;
      cancelClose();
      if (settings.autoPause && !isDragging) {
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

    for (const el of [subWrapEl, cardEl, syncPillEl, syncPanelEl]) {
      el.addEventListener('pointerdown', blockYouTubePointer);
      el.addEventListener('pointerup', blockYouTubePointer);
      el.addEventListener('mousedown', blockYouTubePointer);
      el.addEventListener('mouseup', blockYouTubePointer);
      el.addEventListener('click', blockYouTubePointer);
      el.addEventListener('dblclick', blockYouTubeDblClick);
    }

    applyBoxLayout();
    applyEnabledState();
    refreshLyricsSyncUi();
    return true;
  }

  function formatSec(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
  }

  function closeSyncPanel() {
    syncPanelOpen = false;
    if (syncPanelEl) syncPanelEl.classList.remove('is-open');
    if (syncPillEl) syncPillEl.classList.remove('is-open');
  }

  function toggleSyncPanel() {
    if (!adapter.hasLoadedLyrics || !adapter.hasLoadedLyrics()) {
      closeSyncPanel();
      return;
    }
    syncPanelOpen = !syncPanelOpen;
    renderSyncPanel();
  }

  function renderSyncPanel() {
    if (!syncPanelEl || !syncPillEl) return;
    const hasLyrics = typeof adapter.hasLoadedLyrics === 'function' && adapter.hasLoadedLyrics();
    if (!hasLyrics) {
      closeSyncPanel();
      syncPillEl.classList.remove('is-visible');
      return;
    }

    const offset = typeof adapter.getLyricsOffset === 'function' ? adapter.getLyricsOffset() : 0;
    const offText = offset === 0 ? '' : `${offset > 0 ? '+' : ''}${offset.toFixed(1)}s`;
    syncPillEl.textContent = '';
    syncPillEl.appendChild(document.createTextNode('♪ Sync'));
    if (offText) {
      const offSpan = document.createElement('span');
      offSpan.className = 'sm-sync-pill-off';
      offSpan.textContent = offText;
      syncPillEl.appendChild(offSpan);
    }
    syncPillEl.classList.add('is-visible');
    syncPillEl.classList.toggle('is-open', syncPanelOpen);

    if (!syncPanelOpen) {
      syncPanelEl.classList.remove('is-open');
      return;
    }

    syncPanelEl.textContent = '';

    const head = document.createElement('div');
    head.className = 'sm-sync-head';

    const title = document.createElement('div');
    title.className = 'sm-sync-title';
    title.textContent = (typeof adapter.getLyricsTrackLabel === 'function' && adapter.getLyricsTrackLabel()) || 'Lyrics Sync';

    const headActions = document.createElement('div');
    headActions.className = 'sm-sync-head-actions';

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'sm-mini-btn';
    resetBtn.textContent = 'Reset';
    resetBtn.title = 'รีเซ็ตค่า Sync กลับเป็นค่าเริ่มต้น';
    resetBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof adapter.resetLyricsOffset === 'function') {
        adapter.resetLyricsOffset();
      }
      renderSyncPanel();
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'sm-mini-btn';
    closeBtn.textContent = '✕';
    closeBtn.title = 'ปิดแผง Sync';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeSyncPanel();
    });

    headActions.append(resetBtn, closeBtn);
    head.append(title, headActions);

    const controls = document.createElement('div');
    controls.className = 'sm-sync-controls';
    const makeNudge = (label, delta) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sm-sync-btn';
      b.textContent = label;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof adapter.adjustLyricsOffset === 'function') {
          adapter.adjustLyricsOffset(delta);
        }
        renderSyncPanel();
      });
      return b;
    };
    const offBadge = document.createElement('span');
    offBadge.className = 'sm-sync-off-badge';
    offBadge.textContent = offset === 0 ? '0.0s' : `${offset > 0 ? '+' : ''}${offset.toFixed(1)}s`;

    controls.append(
      makeNudge('-2s', -2),
      makeNudge('-0.5s', -0.5),
      offBadge,
      makeNudge('+0.5s', 0.5),
      makeNudge('+2s', 2)
    );

    const tip = document.createElement('div');
    tip.className = 'sm-sync-tip';
    tip.textContent = 'คลิกบรรทัดที่กำลังร้องอยู่ตอนนี้เพื่อซิงก์ทันที (ใช้ได้ทุกวินาที)';

    const list = document.createElement('div');
    list.className = 'sm-sync-list';

    const lines = typeof adapter.getLyricsLines === 'function' ? adapter.getLyricsLines() : [];
    const activeIdx = typeof adapter.getActiveLyricIndex === 'function' ? adapter.getActiveLyricIndex() : -1;
    let activeRowEl = null;

    for (const item of lines) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'sm-sync-row';
      if (item.index === activeIdx) {
        row.classList.add('is-active');
        activeRowEl = row;
      }

      const tm = document.createElement('span');
      tm.className = 'sm-sync-time';
      tm.textContent = formatSec(item.time);

      const tx = document.createElement('span');
      tx.className = 'sm-sync-text';
      tx.textContent = item.text;

      row.append(tm, tx);
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof adapter.syncLyricsToLine === 'function') {
          adapter.syncLyricsToLine(item.index);
        }
        renderSyncPanel();
      });
      list.appendChild(row);
    }

    syncPanelEl.append(head, controls, tip, list);
    syncPanelEl.classList.add('is-open');

    if (activeRowEl) {
      requestAnimationFrame(() => {
        activeRowEl.scrollIntoView({ block: 'center' });
      });
    }
  }

  function refreshLyricsSyncUi() {
    if (!syncPillEl || !syncPanelEl) return;
    const hasLyrics = typeof adapter.hasLoadedLyrics === 'function' && adapter.hasLoadedLyrics();
    if (!hasLyrics) {
      closeSyncPanel();
      syncPillEl.classList.remove('is-visible');
      return;
    }
    renderSyncPanel();
  }

  let wordSegmenter = null;
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
      wordSegmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
    }
  } catch (_err) {
    wordSegmenter = null;
  }

  function tokenizeSubtitleLine(line) {
    if (!line) return [];
    if (wordSegmenter) {
      const out = [];
      for (const seg of wordSegmenter.segment(line)) {
        const text = seg.segment;
        const isWord = Boolean(seg.isWordLike) && /[\p{L}]/u.test(text);
        out.push({ text, isWord });
      }
      return out;
    }
    const parts = line.match(/[\p{L}]+(?:['’-][\p{L}]+)*|[^\p{L}]+/gu) || [line];
    return parts.map((text) => ({ text, isWord: /[\p{L}]/u.test(text) }));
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

  function stopAppleLyricsLoop() {
    if (amRafId) {
      cancelAnimationFrame(amRafId);
      amRafId = null;
    }
    amWordEls = [];
    amLastLineIndex = -1;
    amLastNextText = '';
  }

  function applyAppleWordSweep(progress) {
    if (!amWordEls.length) return;
    for (const btn of amWordEls) {
      const pStart = parseFloat(btn.dataset.pStart || '0');
      const pEnd = parseFloat(btn.dataset.pEnd || '1');
      const span = Math.max(0.03, pEnd - pStart);
      const local = Math.max(0, Math.min(1, (progress - pStart) / span));

      // Silky left-to-right gradient fill (-28% -> 108%) with soft 28% feather
      const fillPct = -28 + local * 136;

      // Smooth Apple Music up-and-down wave (lifts -3.2px & scales 1.045x at peak, then settles gently)
      const wave = local > 0 && local < 1 ? Math.sin(local * Math.PI) : 0;
      const y = -wave * 3.2;
      const sc = 1 + wave * 0.045;

      btn.style.setProperty('--am-fill', `${fillPct.toFixed(1)}%`);
      btn.style.setProperty('--am-y', `${y.toFixed(2)}px`);
      btn.style.setProperty('--am-sc', sc.toFixed(4));
      if (wave > 0.08) {
        const glowAlpha = (0.18 + wave * 0.34).toFixed(2);
        btn.style.setProperty('--am-glow', `drop-shadow(0 0 12px rgba(255, 255, 255, ${glowAlpha}))`);
      } else {
        btn.style.removeProperty('--am-glow');
      }
    }
  }

  function startAppleLyricsLoop() {
    if (amRafId) return;
    const tick = () => {
      if (!settings.enabled || typeof adapter.getLyricsFrameState !== 'function') {
        amRafId = null;
        return;
      }
      const frame = adapter.getLyricsFrameState();
      if (!frame) {
        amRafId = null;
        return;
      }
      // If line changed between 80ms polls, trigger immediate re-render for zero-lag transition!
      if (frame.lineIndex !== amLastLineIndex || frame.nextText !== amLastNextText) {
        renderSubtitle(frame.activeText);
      } else {
        applyAppleWordSweep(frame.progress);
      }
      amRafId = requestAnimationFrame(tick);
    };
    amRafId = requestAnimationFrame(tick);
  }

  function buildInteractiveLineRow(lineText, rowClass, collectSweepWords = false) {
    const rowEl = document.createElement('span');
    rowEl.className = rowClass ? `sm-line-row ${rowClass}` : 'sm-line-row';

    const lineEl = document.createElement('span');
    lineEl.className = 'sm-line';

    const tokens = tokenizeSubtitleLine(lineText);
    const createdWords = [];
    for (const { text: token, isWord } of tokens) {
      if (isWord) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sm-word';
        if (savedWordsInSession.has(token.toLowerCase())) {
          btn.classList.add('is-saved');
        }
        btn.textContent = token;
        btn.dataset.word = token;

        const activateWordHover = () => {
          pointerInSub = true;
          cancelClose();
          if (settings.autoPause && !isDragging) {
            if (adapter.pause()) pausedByHover = true;
          }
          handleWordInterest(token, btn);
        };

        btn.addEventListener('pointerenter', () => {
          if (isSyntheticHoverAfterRender()) return;
          activateWordHover();
        });

        btn.addEventListener('pointermove', () => {
          lastRealPointerMoveAt = performance.now();
          if (settings.autoPause && !isDragging) {
            if (adapter.pause()) pausedByHover = true;
          }
          if (activeWord === token && cardEl && cardEl.classList.contains('is-open')) return;
          activateWordHover();
        });

        btn.addEventListener('dblclick', (e) => {
          e.preventDefault();
          e.stopPropagation();
          handleDoubleClickToAnki(token, btn);
        });

        lineEl.appendChild(btn);
        if (collectSweepWords) createdWords.push(btn);
      } else {
        const span = document.createElement('span');
        span.className = 'sm-punct';
        span.textContent = token;
        lineEl.appendChild(span);
      }
    }

    if (collectSweepWords && createdWords.length) {
      const weights = createdWords.map((b) => Math.max(2, (b.textContent || '').length));
      const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
      let acc = 0;
      for (let i = 0; i < createdWords.length; i++) {
        const w = weights[i] / totalWeight;
        createdWords[i].dataset.pStart = acc.toFixed(4);
        acc += w;
        createdWords[i].dataset.pEnd = acc.toFixed(4);
      }
      amWordEls = createdWords;
    }

    rowEl.appendChild(lineEl);
    return rowEl;
  }

  function renderSubtitle(text) {
    lastSubtitleRenderAt = performance.now();
    currentSentence = text.replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
    activeSentenceTranslation = '';

    if (!ensureMounted() || !subTextEl || !subWrapEl) return;
    bindVideoPlayListener();

    // Keep font size synced with YouTube native caption size (normal vs theater vs fullscreen)
    if (settings.subFontSize === null) {
      applyBoxLayout();
    }

    if (!pointerInSub && !pointerInCard) {
      closeCardImmediate();
    }

    subTextEl.textContent = '';
    if (!text) {
      stopAppleLyricsLoop();
      subWrapEl.classList.remove('is-apple-lyrics');
      subWrapEl.classList.add('is-empty');
      pointerInSub = false;
      closeCardImmediate();
      return;
    }

    subWrapEl.classList.remove('is-empty');

    const isLyrics = typeof adapter.hasActiveLyrics === 'function' && adapter.hasActiveLyrics();
    if (subWrapEl._lyricsSyncWrap) {
      subWrapEl._lyricsSyncWrap.style.display = isLyrics ? 'inline-flex' : 'none';
      if (isLyrics && typeof adapter.getLyricsOffset === 'function' && subWrapEl._updateSyncLabel) {
        subWrapEl._updateSyncLabel(adapter.getLyricsOffset());
      }
    }

    const frag = document.createDocumentFragment();
    const amFrame = isLyrics && typeof adapter.getLyricsFrameState === 'function'
      ? adapter.getLyricsFrameState()
      : null;

    if (amFrame) {
      subWrapEl.classList.add('is-apple-lyrics');
      amLastLineIndex = amFrame.lineIndex;
      amLastNextText = amFrame.nextText || '';
      amWordEls = [];

      frag.appendChild(buildInteractiveLineRow(amFrame.activeText, 'is-am-active', true));
      if (amFrame.nextText) {
        frag.appendChild(buildInteractiveLineRow(amFrame.nextText, 'is-am-next', false));
      }
      subTextEl.appendChild(frag);
      applyAppleWordSweep(amFrame.progress);
      startAppleLyricsLoop();
    } else {
      stopAppleLyricsLoop();
      subWrapEl.classList.remove('is-apple-lyrics');
      const lines = text.split('\n');
      for (const line of lines) {
        frag.appendChild(buildInteractiveLineRow(line, '', false));
      }
      subTextEl.appendChild(frag);
    }

    if (syncPanelOpen) {
      renderSyncPanel();
    }
  }

  function speakFallback(word, onEnd, lang = 'en') {
    if (!('speechSynthesis' in window)) {
      if (onEnd) onEnd();
      return;
    }
    try {
      window.speechSynthesis.cancel();
      window.speechSynthesis.resume();
      const utter = new SpeechSynthesisUtterance(word);
      const targetPrefix = lang && lang !== 'auto' ? lang : 'en';
      utter.lang = targetPrefix === 'en' ? 'en-US' : targetPrefix;
      utter.rate = 0.95;
      const voices = window.speechSynthesis.getVoices();
      const matchedVoice =
        voices.find((v) => v.lang.toLowerCase() === utter.lang.toLowerCase()) ||
        voices.find((v) => v.lang.toLowerCase().startsWith(targetPrefix.toLowerCase()));
      if (matchedVoice) utter.voice = matchedVoice;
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

  async function playPronunciation(word, audioUrl, btnEl, lang = 'en') {
    const cacheKey = `${lang || 'en'}::${word.toLowerCase()}`;
    const stopAnim = () => {
      if (btnEl) btnEl.classList.remove('is-playing');
    };
    if (btnEl) btnEl.classList.add('is-playing');

    try {
      let dataUrl = audioCache.get(cacheKey);
      if (!dataUrl) {
        const res = await sendMessage({ type: 'FETCH_AUDIO', word, audioUrl, lang });
        if (res.ok && res.data?.dataUrl) {
          dataUrl = res.data.dataUrl;
          audioCache.set(cacheKey, dataUrl);
        }
      }

      if (dataUrl) {
        const audio = new Audio(dataUrl);
        audio.volume = 1.0;
        audio.onended = stopAnim;
        audio.onerror = () => speakFallback(word, stopAnim, lang);
        await audio.play();
        return;
      }
    } catch (_err) {
      // Fallback to Web Speech API
    }

    speakFallback(word, stopAnim, lang);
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

  function getEffectiveImageMode() {
    if (settings.imageMode === 'word' || settings.imageMode === 'screenshot' || settings.imageMode === 'none') {
      return settings.imageMode;
    }
    return settings.includeScreenshot === false ? 'none' : 'word';
  }

  async function fetchWordImages(word) {
    const key = word.toLowerCase().trim();
    if (imageCache.has(key)) {
      return imageCache.get(key);
    }
    const res = await sendMessage({ type: 'SEARCH_WORD_IMAGES', word: key });
    const urls = res.ok && Array.isArray(res.data?.urls) ? res.data.urls : [];
    const entry = { urls, index: 0 };
    imageCache.set(key, entry);
    return entry;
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
      playPronunciation(data.word, data.audioUrl, audioBtn, data.detectedLang || 'en');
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

    if (getEffectiveImageMode() === 'word') {
      const imgBox = document.createElement('div');
      imgBox.className = 'sm-img-box';

      const imgEl = document.createElement('img');
      imgEl.className = 'sm-img-preview';
      imgEl.alt = data.word;
      imgEl.referrerPolicy = 'no-referrer';

      const cycleBtn = document.createElement('button');
      cycleBtn.type = 'button';
      cycleBtn.className = 'sm-img-cycle';

      imgBox.append(imgEl, cycleBtn);
      cardEl.appendChild(imgBox);

      const wordKey = data.word.toLowerCase().trim();
      const applyImageEntry = (entry) => {
        if (!entry || !entry.urls.length) {
          imgBox.classList.remove('is-visible');
          return;
        }
        const safeIdx = entry.index % entry.urls.length;
        entry.index = safeIdx;
        imgEl.src = entry.urls[safeIdx];
        imgBox.classList.add('is-visible');
        if (entry.urls.length > 1) {
          cycleBtn.style.display = 'inline-block';
          cycleBtn.textContent = `เปลี่ยนรูป ${safeIdx + 1}/${entry.urls.length}`;
        } else {
          cycleBtn.style.display = 'none';
        }
      };

      imgEl.addEventListener('error', () => {
        const entry = imageCache.get(wordKey);
        if (!entry || !entry.urls.length) return;
        entry.urls.splice(entry.index, 1);
        if (entry.urls.length > 0) {
          entry.index = entry.index % entry.urls.length;
          applyImageEntry(entry);
        } else {
          imgBox.classList.remove('is-visible');
        }
      });

      cycleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const entry = imageCache.get(wordKey);
        if (!entry || entry.urls.length < 2) return;
        entry.index = (entry.index + 1) % entry.urls.length;
        applyImageEntry(entry);
      });

      const cachedEntry = imageCache.get(wordKey);
      if (cachedEntry) {
        applyImageEntry(cachedEntry);
      } else {
        const renderToken = lookupToken;
        (async () => {
          const entry = await fetchWordImages(data.word);
          if (renderToken !== lookupToken || !imgBox.isConnected) return;
          applyImageEntry(entry);
        })();
      }
    }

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
      const imageMode = getEffectiveImageMode();
      const screenshotBase64 = imageMode === 'screenshot' ? adapter.captureScreenshot() : null;
      const imgEntry = imageMode === 'word' ? imageCache.get(normalized.toLowerCase()) : null;
      const wordImageUrl = imgEntry && imgEntry.urls.length ? imgEntry.urls[imgEntry.index] || '' : '';

      const res = await sendMessage({
        type: 'ANKI_ADD_CARD',
        payload: {
          word: data.word,
          phonetic: data.phonetic,
          partOfSpeech: data.partOfSpeech,
          allPartsOfSpeech: data.allPartsOfSpeech || [],
          thaiTranslation: data.thaiTranslation,
          englishDefinition: data.englishDefinition,
          detectedLang: data.detectedLang || '',
          germanArticle: data.germanArticle || '',
          sentence: currentSentence,
          sentenceTranslation: activeSentenceTranslation,
          imageMode,
          wordImageUrl,
          screenshotBase64,
          videoTitle: meta.title,
          videoUrl: meta.url,
          sourceTag: meta.sourceTag || 'youtube'
        }
      });

      const hintEl = cardEl?.querySelector('[data-role="anki-status"]');
      if (res.ok) {
        savedWordsInSession.add(normalized.toLowerCase());
        if (btnEl) btnEl.classList.add('is-saved');
        if (res.data?.queued) {
          setFooterStatus(
            hintEl,
            'ok',
            `เก็บเข้าคิวรอซิงก์แล้ว (${res.data.queueLength} การ์ด) — เปิด Anki เมื่อไรส่งให้ทันที`
          );
        } else {
          setFooterStatus(hintEl, 'ok', `บันทึกลง "${res.data.deckName}" แล้ว`);
        }
      } else {
        setFooterStatus(hintEl, 'err', res.error || 'ส่งเข้า Anki ไม่สำเร็จ');
      }
    } finally {
      isUploadingAnki = false;
    }
  }

  // Global pointer tracker & safety net:
  // 1) Records genuine pointer motion so newly spawned subtitles under a stationary cursor don't auto-translate
  // 2) Guarantees hovercard closes & video resumes when mouse moves away
  window.addEventListener(
    'pointermove',
    (e) => {
      if (
        lastPointerX === null ||
        lastPointerY === null ||
        Math.hypot(e.clientX - lastPointerX, e.clientY - lastPointerY) >= 2
      ) {
        lastPointerX = e.clientX;
        lastPointerY = e.clientY;
        lastRealPointerMoveAt = performance.now();
      }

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
    if (!settings.enabled) return;
    if (e.key === 'Escape') {
      if (syncPanelOpen) {
        closeSyncPanel();
      }
      if (cardEl && cardEl.classList.contains('is-open')) {
        pointerInSub = false;
        pointerInCard = false;
        closeCardImmediate();
        if (pausedByHover) {
          pausedByHover = false;
          adapter.play();
        }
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

    if (typeof adapter.setOnLyricsStateChange === 'function') {
      adapter.setOnLyricsStateChange(() => {
        ensureMounted();
        refreshLyricsSyncUi();
      });
    }

    adapter.startObserving(
      (text) => renderSubtitle(text),
      () => {
        closeSyncPanel();
        ensureMounted();
        applyBoxLayout();
        applyEnabledState();
        refreshLyricsSyncUi();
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
