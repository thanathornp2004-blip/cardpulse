// CardPulse Duolingo Mode — Instant German (and Multi-Language) Hover Translator + Anki Flashcards
// Works on https://www.duolingo.com/* without interfering with Duolingo's clickable word tiles.

(() => {
  if (window.__CARDPULSE_DUOLINGO_LOADED__) return;
  window.__CARDPULSE_DUOLINGO_LOADED__ = true;

  const HOST_ID = 'cardpulse-duolingo-host';
  const lookupCache = new Map();
  const sentenceCache = new Map();
  const audioCache = new Map();

  let settings = {
    duolingoEnabled: true,
    targetLang: 'th'
  };

  let hostEl = null;
  let shadow = null;
  let cardEl = null;
  let hoverTimer = null;
  let hideTimer = null;
  let pointerInCard = false;
  let pointerInTarget = false;
  let activeWord = '';
  let activeSentence = '';
  let activeSentenceThai = '';
  let activeData = null;
  let selectedArticle = ''; // 'der' | 'die' | 'das' | ''
  let activeRect = null;
  let lookupSeq = 0;
  let isSaving = false;

  async function sendMessage(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(res || { ok: false, error: 'No response' });
        });
      } catch (err) {
        resolve({ ok: false, error: String(err) });
      }
    });
  }

  async function loadSettings() {
    const res = await sendMessage({ type: 'GET_SETTINGS' });
    if (res?.ok && res.data) {
      settings = { ...settings, ...res.data };
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const [k, { newValue }] of Object.entries(changes)) {
      settings[k] = newValue;
    }
    if (settings.duolingoEnabled === false) {
      hideCardImmediate();
    }
  });

  function ensureHost() {
    if (hostEl && document.contains(hostEl)) return;
    hostEl = document.createElement('div');
    hostEl.id = HOST_ID;
    hostEl.className = 'notranslate';
    hostEl.setAttribute('translate', 'no');
    hostEl.style.cssText = 'all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483645;';
    shadow = hostEl.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      * { box-sizing: border-box; }
      .cp-duo-card {
        position: fixed;
        pointer-events: auto;
        display: none;
        width: min(336px, 90vw);
        background: rgba(17, 17, 21, 0.97);
        backdrop-filter: blur(16px);
        color: #f4f4f5;
        border: 1px solid rgba(255, 255, 255, 0.13);
        border-radius: 14px;
        padding: 13px 15px 11px;
        box-shadow: 0 18px 42px rgba(0, 0, 0, 0.52);
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "Noto Sans Thai", sans-serif;
        font-size: 13.5px;
        line-height: 1.45;
        user-select: none;
      }
      .cp-duo-card.is-open { display: block; }
      .cp-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
      .cp-word-row { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px; min-width: 0; }
      .cp-word { font-size: 19px; font-weight: 700; color: #ffffff; word-break: break-word; }
      .cp-pos { font-size: 11px; color: #a1a1aa; font-style: italic; }
      .cp-audio-btn {
        appearance: none; border: 1px solid rgba(255,255,255,0.12); background: rgba(255,255,255,0.07);
        color: #e4e4e7; border-radius: 8px; width: 28px; height: 28px; cursor: pointer;
        display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; font-size: 13px;
      }
      .cp-audio-btn:hover { background: rgba(255,255,255,0.16); color: #fff; }
      .cp-articles {
        display: flex; align-items: center; gap: 6px; margin: 8px 0 6px; flex-wrap: wrap;
      }
      .cp-art-btn {
        appearance: none; border-radius: 999px; padding: 3px 9px; font-size: 11.5px; font-weight: 700;
        cursor: pointer; border: 1px solid rgba(255,255,255,0.14); background: rgba(255,255,255,0.05);
        color: #a1a1aa; transition: all 0.12s ease;
      }
      .cp-art-btn:hover { color: #ffffff; border-color: rgba(255,255,255,0.3); }
      .cp-art-btn[data-art="der"].is-selected {
        background: rgba(56, 189, 248, 0.22); border-color: #38bdf8; color: #7dd3fc;
      }
      .cp-art-btn[data-art="die"].is-selected {
        background: rgba(244, 114, 182, 0.22); border-color: #f472b6; color: #f9a8d4;
      }
      .cp-art-btn[data-art="das"].is-selected {
        background: rgba(74, 222, 128, 0.22); border-color: #4ade80; color: #86efac;
      }
      .cp-plural {
        font-size: 12px; color: #cbd5e1; margin-bottom: 6px;
        padding: 4px 8px; border-radius: 7px; background: rgba(255,255,255,0.05);
      }
      .cp-thai { font-size: 16.5px; font-weight: 700; color: #6ee7b7; margin: 4px 0; }
      .cp-def { font-size: 12.5px; color: #d4d4d8; margin-bottom: 8px; }
      .cp-sent-th {
        font-size: 12px; color: #e4e4e7; background: rgba(255,255,255,0.05);
        border: 1px solid rgba(255,255,255,0.09); border-radius: 8px; padding: 6px 9px; margin-bottom: 8px;
      }
      .cp-footer {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        padding-top: 8px; border-top: 1px solid rgba(255,255,255,0.09);
      }
      .cp-btn {
        appearance: none; border: none; border-radius: 7px; padding: 5px 10px;
        font-size: 12px; font-weight: 600; cursor: pointer;
      }
      .cp-btn-anki { background: #10b981; color: #052e16; }
      .cp-btn-anki:hover { background: #34d399; }
      .cp-btn-anki:disabled { opacity: 0.6; cursor: wait; }
      .cp-btn-ghost { background: transparent; color: #cbd5e1; padding: 5px 7px; }
      .cp-btn-ghost:hover { background: rgba(255,255,255,0.1); color: #ffffff; }
      .cp-status { font-size: 11.5px; margin-top: 6px; }
      .cp-status.ok { color: #6ee7b7; }
      .cp-status.err { color: #fca5a5; }
      .cp-loading { color: #a1a1aa; font-size: 12.5px; padding: 6px 0; }
    `;

    cardEl = document.createElement('div');
    cardEl.className = 'cp-duo-card';
    cardEl.addEventListener('pointerenter', () => {
      pointerInCard = true;
      cancelHide();
    });
    cardEl.addEventListener('pointerleave', () => {
      pointerInCard = false;
      scheduleHide();
    });

    shadow.append(style, cardEl);
    document.documentElement.appendChild(hostEl);
  }

  function cancelHide() {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  }

  function hideCardImmediate() {
    cancelHide();
    if (cardEl) cardEl.classList.remove('is-open');
    activeWord = '';
  }

  function scheduleHide() {
    cancelHide();
    hideTimer = setTimeout(() => {
      if (!pointerInCard && !pointerInTarget) {
        hideCardImmediate();
      }
    }, 240);
  }

  function positionCard(rect) {
    if (!cardEl || !rect) return;
    cardEl.classList.add('is-open');
    const pad = 10;
    const cw = cardEl.offsetWidth || 320;
    const ch = cardEl.offsetHeight || 180;
    let left = rect.left + rect.width / 2 - cw / 2;
    left = Math.max(pad, Math.min(window.innerWidth - cw - pad, left));
    let top = rect.top - ch - 10;
    if (top < pad) {
      top = Math.min(window.innerHeight - ch - pad, rect.bottom + 10);
    }
    cardEl.style.left = `${Math.round(left)}px`;
    cardEl.style.top = `${Math.round(top)}px`;
  }

  async function playGermanAudio(word, lang = 'de') {
    const cacheKey = `${lang}::${word.toLowerCase()}`;
    try {
      let dataUrl = audioCache.get(cacheKey);
      if (!dataUrl) {
        const res = await sendMessage({ type: 'FETCH_AUDIO', word, audioUrl: '', lang });
        if (res?.ok && res.data?.dataUrl) {
          dataUrl = res.data.dataUrl;
          audioCache.set(cacheKey, dataUrl);
        }
      }
      if (dataUrl) {
        await new Audio(dataUrl).play();
        return;
      }
    } catch (_err) {}

    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(word);
        u.lang = lang === 'de' ? 'de-DE' : lang;
        u.rate = 0.92;
        window.speechSynthesis.speak(u);
      } catch (_err) {}
    }
  }

  function renderLoading(word) {
    ensureHost();
    cardEl.textContent = '';
    const top = document.createElement('div');
    top.className = 'cp-top';
    const w = document.createElement('span');
    w.className = 'cp-word';
    w.textContent = word;
    top.appendChild(w);
    const ld = document.createElement('div');
    ld.className = 'cp-loading';
    ld.textContent = 'กำลังแปลภาษาเยอรมัน...';
    cardEl.append(top, ld);
    positionCard(activeRect);
  }

  function renderCard(data, status = null) {
    ensureHost();
    cardEl.textContent = '';

    const top = document.createElement('div');
    top.className = 'cp-top';

    const wordRow = document.createElement('div');
    wordRow.className = 'cp-word-row';

    const wordEl = document.createElement('span');
    wordEl.className = 'cp-word';
    wordEl.textContent = selectedArticle ? `${selectedArticle} ${data.word}` : data.word;
    wordRow.appendChild(wordEl);

    if (data.partOfSpeech) {
      const pos = document.createElement('span');
      pos.className = 'cp-pos';
      pos.textContent = data.partOfSpeech;
      wordRow.appendChild(pos);
    }

    const audioBtn = document.createElement('button');
    audioBtn.type = 'button';
    audioBtn.className = 'cp-audio-btn';
    audioBtn.textContent = '🔊';
    audioBtn.title = 'ฟังเสียงออกเสียงภาษาเยอรมัน';
    audioBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const speakText = selectedArticle ? `${selectedArticle} ${data.word}` : data.word;
      playGermanAudio(speakText, data.detectedLang || 'de');
    });

    top.append(wordRow, audioBtn);
    cardEl.appendChild(top);

    // Interactive der / die / das selector (🔵 der, 🔴 die, 🟢 das)
    const artRow = document.createElement('div');
    artRow.className = 'cp-articles';
    const artChoices = [
      { art: 'der', label: '🔵 der' },
      { art: 'die', label: '🔴 die' },
      { art: 'das', label: '🟢 das' }
    ];
    for (const item of artChoices) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cp-art-btn';
      btn.dataset.art = item.art;
      btn.textContent = item.label;
      if (selectedArticle === item.art) btn.classList.add('is-selected');
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        selectedArticle = selectedArticle === item.art ? '' : item.art;
        renderCard(data, status);
      });
      artRow.appendChild(btn);
    }
    cardEl.appendChild(artRow);

    if (data.germanPlural) {
      const pl = document.createElement('div');
      pl.className = 'cp-plural';
      pl.textContent = `พหูพจน์ (Plural): ${data.germanPlural}`;
      cardEl.appendChild(pl);
    }

    const thaiEl = document.createElement('div');
    thaiEl.className = 'cp-thai';
    thaiEl.textContent = data.thaiTranslation || '—';
    cardEl.appendChild(thaiEl);

    if (data.englishDefinition) {
      const defEl = document.createElement('div');
      defEl.className = 'cp-def';
      defEl.textContent = data.englishDefinition;
      cardEl.appendChild(defEl);
    }

    if (activeSentenceThai) {
      const sentEl = document.createElement('div');
      sentEl.className = 'cp-sent-th';
      sentEl.textContent = activeSentenceThai;
      cardEl.appendChild(sentEl);
    }

    const footer = document.createElement('div');
    footer.className = 'cp-footer';

    const ankiBtn = document.createElement('button');
    ankiBtn.type = 'button';
    ankiBtn.className = 'cp-btn cp-btn-anki';
    ankiBtn.textContent = isSaving ? 'กำลังส่ง...' : '+ ส่งเข้า Anki';
    ankiBtn.disabled = isSaving;
    ankiBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      saveToAnki();
    });

    const sentBtn = document.createElement('button');
    sentBtn.type = 'button';
    sentBtn.className = 'cp-btn cp-btn-ghost';
    sentBtn.textContent = 'แปลทั้งประโยค';
    sentBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!activeSentence) return;
      sentBtn.textContent = 'กำลังแปล...';
      if (sentenceCache.has(activeSentence)) {
        activeSentenceThai = sentenceCache.get(activeSentence);
      } else {
        const res = await sendMessage({ type: 'TRANSLATE_SENTENCE', sentence: activeSentence });
        if (res?.ok && res.data?.translation) {
          activeSentenceThai = res.data.translation;
          sentenceCache.set(activeSentence, activeSentenceThai);
        }
      }
      renderCard(data, status);
    });

    footer.append(ankiBtn, sentBtn);
    cardEl.appendChild(footer);

    if (status) {
      const st = document.createElement('div');
      st.className = `cp-status ${status.type}`;
      st.textContent = status.text;
      cardEl.appendChild(st);
    }

    positionCard(activeRect);
  }

  async function saveToAnki() {
    if (!activeData || isSaving) return;
    isSaving = true;
    renderCard(activeData, { type: 'ok', text: 'กำลังส่งเข้า Anki...' });

    const article = selectedArticle || activeData.germanArticle || '';
    const plural = activeData.germanPlural || '';
    const phonetic = article
      ? plural
        ? `${article} ${activeData.word} (${plural})`
        : `${article} ${activeData.word}`
      : activeData.phonetic || '';

    try {
      const res = await sendMessage({
        type: 'ANKI_ADD_CARD',
        payload: {
          word: activeData.word,
          phonetic,
          partOfSpeech: activeData.partOfSpeech || '',
          allPartsOfSpeech: activeData.allPartsOfSpeech || [],
          thaiTranslation: activeData.thaiTranslation || '',
          englishDefinition: activeData.englishDefinition || '',
          detectedLang: 'de',
          germanArticle: article,
          germanPlural: plural,
          sentence: activeSentence,
          sentenceTranslation: activeSentenceThai,
          imageMode: 'none',
          videoTitle: 'Duolingo (Deutsch)',
          videoUrl: window.location.href,
          tags: ['cardpulse', 'duolingo', 'lang:de', ...(article ? [`de:${article}`] : [])]
        }
      });
      if (res?.ok) {
        const msg = res.data?.queued
          ? `✓ เก็บลงคิวรอซิงก์แล้ว (${res.data.queueLength})`
          : `✓ บันทึกลง "${res.data?.deckName || 'Anki'}" แล้ว`;
        renderCard(activeData, { type: 'ok', text: msg });
      } else {
        renderCard(activeData, { type: 'err', text: res?.error || 'ส่งไม่สำเร็จ' });
      }
    } finally {
      isSaving = false;
    }
  }

  function extractTargetInfo(el) {
    if (!el || !(el instanceof Element)) return null;
    if (el.closest(`#${HOST_ID}`)) return null;

    // 1. Duolingo hint tokens & word bank tap tokens
    const tokenEl = el.closest(
      '[data-test="hint-token"], [data-test="challenge-tap-token"], [data-test="challenge-tap-token-text"]'
    );
    if (tokenEl) {
      const raw = (tokenEl.textContent || '').replace(/\s+/g, ' ').trim();
      const word = raw.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
      if (!word || word.length > 40 || /\s/.test(word)) return null;
      const promptContainer =
        tokenEl.closest('[data-test="challenge-translate-prompt"], [data-test="challenge-header"], [data-test="challenge"]') ||
        tokenEl.parentElement;
      const sentence = (promptContainer?.innerText || promptContainer?.textContent || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 220);
      return { word, sentence, rect: tokenEl.getBoundingClientRect(), el: tokenEl };
    }
    return null;
  }

  async function triggerLookup(info) {
    const seq = ++lookupSeq;
    activeWord = info.word;
    activeSentence = info.sentence || info.word;
    activeSentenceThai = '';
    activeRect = info.rect;

    const cacheKey = info.word.toLowerCase();
    if (lookupCache.has(cacheKey)) {
      activeData = lookupCache.get(cacheKey);
      selectedArticle = activeData.germanArticle || '';
      renderCard(activeData);
      return;
    }

    renderLoading(info.word);
    const res = await sendMessage({ type: 'LOOKUP_WORD', word: info.word });
    if (seq !== lookupSeq) return;
    if (res?.ok && res.data) {
      lookupCache.set(cacheKey, res.data);
      activeData = res.data;
      selectedArticle = res.data.germanArticle || '';
      renderCard(activeData);
    }
  }

  document.addEventListener(
    'pointerover',
    (e) => {
      if (settings.duolingoEnabled === false) return;
      const info = extractTargetInfo(e.target);
      if (!info) return;
      pointerInTarget = true;
      cancelHide();
      if (info.word === activeWord && cardEl?.classList.contains('is-open')) return;
      if (hoverTimer) clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => {
        triggerLookup(info);
      }, 180);
    },
    true
  );

  document.addEventListener(
    'pointerout',
    (e) => {
      const info = extractTargetInfo(e.target);
      if (!info) return;
      pointerInTarget = false;
      if (hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
      scheduleHide();
    },
    true
  );

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideCardImmediate();
  });

  loadSettings();
})();
