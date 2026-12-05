// LingoSub Service Worker — handles Translation, Dictionary, Audio, and AnkiConnect API calls.
// Follows Manifest V3 rules: no persistent global state; settings stored in chrome.storage.local.

const DEFAULT_SETTINGS = {
  enabled: true,
  readingEnabled: true,
  uiLang: 'en', // 'en' | 'th'
  autoPause: true,
  imageMode: 'word', // 'word' | 'screenshot' | 'none'
  includeScreenshot: true,
  ankiUrl: 'http://127.0.0.1:8765',
  deckName: 'Default',
  modelName: 'Basic',
  tags: ['cardpulse', 'video'],
  targetLang: 'th',
  aiProvider: 'gemini', // 'gemini' | 'groq' | 'ollama'
  aiApiKey: '',
  disabledSites: [],
  subFontSize: null,
  subPosX: null,
  subPosY: null,
  subMaxWidth: 760
};

const ANKI_QUEUE_KEY = 'lingosub_anki_queue';
const ANKI_SYNC_ALARM = 'lingosub-sync-queue';
let isSyncingQueue = false;

async function getSettings() {
  const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
  return { ...DEFAULT_SETTINGS, ...stored };
}

async function saveSettings(partial) {
  await chrome.storage.local.set(partial);
  return getSettings();
}

async function getAnkiQueue() {
  const stored = await chrome.storage.local.get({ [ANKI_QUEUE_KEY]: [] });
  return Array.isArray(stored[ANKI_QUEUE_KEY]) ? stored[ANKI_QUEUE_KEY] : [];
}

async function saveAnkiQueue(queue) {
  await chrome.storage.local.set({ [ANKI_QUEUE_KEY]: queue });
  await updateQueueBadge(queue.length);
  return queue;
}

async function updateQueueBadge(count) {
  try {
    await chrome.action.setBadgeText({ text: count > 0 ? String(count) : '' });
    if (count > 0) {
      await chrome.action.setBadgeBackgroundColor({ color: '#f59e0b' });
    }
  } catch {
    // Ignore badge errors in contexts where action API is unavailable
  }
}

function isAnkiConnectionError(err) {
  const msg = String(err?.message || err || '');
  return (
    msg.includes('เชื่อมต่อ AnkiConnect ไม่ได้') ||
    msg.includes('Failed to fetch') ||
    msg.includes('NetworkError') ||
    msg.includes('ECONNREFUSED')
  );
}

// ---------------------------------------------------------------------------
// AnkiConnect JSON-RPC Helper
// ---------------------------------------------------------------------------
async function ankiInvoke(action, params = {}, customUrl = null) {
  const settings = await getSettings();
  const url = customUrl || settings.ankiUrl || 'http://127.0.0.1:8765';

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, version: 6, params })
    });
  } catch (err) {
    throw new Error(
      'เชื่อมต่อ AnkiConnect ไม่ได้ — กรุณาเปิดโปรแกรม Anki และตรวจสอบว่าติดตั้ง Add-on AnkiConnect (รหัส 2055492159) แล้ว'
    );
  }

  if (!response.ok) {
    throw new Error(`AnkiConnect HTTP ${response.status}: ${response.statusText}`);
  }

  const data = await response.json();
  if (data.error) {
    throw new Error(`AnkiConnect Error: ${data.error}`);
  }
  return data.result;
}

async function checkAnkiConnection(customUrl = null) {
  const version = await ankiInvoke('version', {}, customUrl);
  const [decks, models] = await Promise.all([
    ankiInvoke('deckNames', {}, customUrl),
    ankiInvoke('modelNames', {}, customUrl)
  ]);
  const syncResult = await syncAnkiQueue();
  return {
    connected: true,
    version,
    decks,
    models,
    syncedFromQueue: syncResult.synced,
    queueRemaining: syncResult.remaining
  };
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function highlightWordInSentence(sentence, word) {
  if (!sentence) return '';
  const safeSentence = escapeHtml(sentence);
  if (!word) return safeSentence;
  const escapedWord = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`\\b(${escapedWord})\\b`, 'gi');
  return safeSentence.replace(
    regex,
    '<b style="color:#f59e0b;text-decoration:underline;">$1</b>'
  );
}

// ---------------------------------------------------------------------------
// Part of Speech & Subject-Verb Agreement Helpers
// ---------------------------------------------------------------------------
const POS_META = {
  verb: { label: 'Verb', th: 'คำกริยา', bg: '#1e3a8a', fg: '#bfdbfe' },
  noun: { label: 'Noun', th: 'คำนาม', bg: '#065f46', fg: '#a7f3d0' },
  pronoun: { label: 'Pronoun', th: 'คำสรรพนาม', bg: '#581c87', fg: '#e9d5ff' },
  adjective: { label: 'Adjective', th: 'คำคุณศัพท์', bg: '#92400e', fg: '#fde68a' },
  adverb: { label: 'Adverb', th: 'คำกริยาวิเศษณ์', bg: '#9d174d', fg: '#fbcfe8' },
  preposition: { label: 'Preposition', th: 'คำบุพบท', bg: '#155e75', fg: '#a5f3fc' },
  conjunction: { label: 'Conjunction', th: 'คำสันธาน', bg: '#3f6212', fg: '#d9f99d' },
  interjection: { label: 'Interjection', th: 'คำอุทาน', bg: '#7c2d12', fg: '#fed7aa' },
  exclamation: { label: 'Exclamation', th: 'คำอุทาน', bg: '#7c2d12', fg: '#fed7aa' },
  determiner: { label: 'Determiner', th: 'คำนำหน้านาม', bg: '#334155', fg: '#e2e8f0' },
  article: { label: 'Article', th: 'คำนำหน้านาม', bg: '#334155', fg: '#e2e8f0' }
};

const SINGULAR_PRONOUNS = new Set([
  'he', 'she', 'it', 'everyone', 'everybody', 'everything',
  'someone', 'somebody', 'something', 'anyone', 'anybody', 'anything',
  'no one', 'nobody', 'nothing', 'each', 'either', 'neither', 'one'
]);

const PLURAL_PRONOUNS = new Set([
  'you', 'we', 'they', 'both', 'few', 'many', 'several', 'others'
]);

const OBJECT_OR_REFLEXIVE_PRONOUNS = new Set([
  'me', 'him', 'her', 'us', 'them', 'myself', 'yourself', 'himself',
  'herself', 'itself', 'ourselves', 'yourselves', 'themselves',
  'mine', 'yours', 'hers', 'ours', 'theirs'
]);

const MODAL_VERBS = new Set([
  'can', 'could', 'will', 'would', 'shall', 'should', 'may', 'might', 'must'
]);

const IRREGULAR_PLURALS = {
  man: 'men', woman: 'women', child: 'children', person: 'people',
  foot: 'feet', tooth: 'teeth', mouse: 'mice', goose: 'geese',
  life: 'lives', wife: 'wives', knife: 'knives', leaf: 'leaves',
  wolf: 'wolves', shelf: 'shelves', half: 'halves',
  information: 'information (นับไม่ได้)', advice: 'advice (นับไม่ได้)',
  water: 'water (นับไม่ได้)', money: 'money (นับไม่ได้)',
  music: 'music (นับไม่ได้)', news: 'news (นับไม่ได้)',
  furniture: 'furniture (นับไม่ได้)', equipment: 'equipment (นับไม่ได้)',
  research: 'research (นับไม่ได้)', work: 'work (นับไม่ได้)'
};

function inferPosFallback(word) {
  const w = String(word || '').toLowerCase().trim();
  if (!w) return [];
  if (w === 'i' || SINGULAR_PRONOUNS.has(w) || PLURAL_PRONOUNS.has(w) || OBJECT_OR_REFLEXIVE_PRONOUNS.has(w)) {
    return ['pronoun'];
  }
  if (MODAL_VERBS.has(w) || ['am', 'is', 'are', 'was', 'were', 'be', 'been', 'have', 'has', 'had', 'do', 'does', 'did'].includes(w)) {
    return ['verb'];
  }
  return [];
}

function toThirdPersonSingular(verb) {
  const v = verb.toLowerCase().trim();
  if (v === 'have' || v === 'has') return 'has';
  if (v === 'do' || v === 'does') return 'does';
  if (v === 'go' || v === 'goes') return 'goes';
  if (/(s|sh|ch|x|z|o)$/.test(v)) return `${v}es`;
  if (/[^aeiou]y$/.test(v)) return `${v.slice(0, -1)}ies`;
  return `${v}s`;
}

function toPluralNoun(noun) {
  const n = noun.toLowerCase().trim();
  if (IRREGULAR_PLURALS[n]) return IRREGULAR_PLURALS[n];
  if (/(s|sh|ch|x|z)$/.test(n)) return `${n}es`;
  if (/[^aeiou]y$/.test(n)) return `${n.slice(0, -1)}ies`;
  return `${n}s`;
}

function normalizePosList(partOfSpeech, allPartsOfSpeech, word) {
  const set = new Set();
  if (Array.isArray(allPartsOfSpeech)) {
    for (const p of allPartsOfSpeech) {
      if (p) set.add(String(p).toLowerCase().trim());
    }
  }
  if (partOfSpeech) {
    set.add(String(partOfSpeech).toLowerCase().trim());
  }
  if (set.size === 0) {
    for (const p of inferPosFallback(word)) set.add(p);
  }
  return Array.from(set);
}

function renderPosBadgesHtml(posList) {
  if (!posList.length) return '';
  const badges = posList.map((pos) => {
    const meta = POS_META[pos] || {
      label: pos.charAt(0).toUpperCase() + pos.slice(1),
      th: '',
      bg: '#334155',
      fg: '#e2e8f0'
    };
    const labelText = meta.th ? `${meta.label} (${meta.th})` : meta.label;
    return `<span style="display:inline-block;padding:3px 8px;border-radius:999px;background:${meta.bg};color:${meta.fg};font-size:0.78em;font-weight:600;margin:0 5px 5px 0;">${escapeHtml(labelText)}</span>`;
  });
  return `<div style="margin:6px 0 8px 0;">${badges.join('')}</div>`;
}

function buildSubjectVerbAgreementHtml(word, posList) {
  const clean = String(word || '').toLowerCase().trim();
  if (!clean) return '';

  const primary = posList[0] || '';
  const hasVerb = posList.includes('verb');
  const hasNoun = posList.includes('noun');
  const hasPronoun = posList.includes('pronoun');
  const hasAdj = posList.includes('adjective');
  const hasAdv = posList.includes('adverb');

  const rows = [];

  if (hasPronoun && (primary === 'pronoun' || clean === 'i' || SINGULAR_PRONOUNS.has(clean) || PLURAL_PRONOUNS.has(clean))) {
    if (clean === 'i') {
      rows.push(`<b>I</b> (บุรุษที่ 1 เอกพจน์) → ใช้ <b>am / have / do / V1</b> (เช่น <i>I work, I am ready</i>)`);
    } else if (SINGULAR_PRONOUNS.has(clean)) {
      const cap = clean.charAt(0).toUpperCase() + clean.slice(1);
      rows.push(`<b>${escapeHtml(cap)}</b> (ประธานเอกพจน์) → ใช้กริยาเอกพจน์ <b>is / has / does / V+s</b> (เช่น <i>${escapeHtml(cap)} works</i>)`);
    } else if (PLURAL_PRONOUNS.has(clean)) {
      const cap = clean.charAt(0).toUpperCase() + clean.slice(1);
      rows.push(`<b>${escapeHtml(cap)}</b> (ประธานพหูพจน์) → ใช้กริยาพหูพจน์ <b>are / have / do / V1</b> (เช่น <i>${escapeHtml(cap)} work</i>)`);
    } else {
      rows.push(`<b>${escapeHtml(clean)}</b> ใช้เป็นกรรม/แสดงความเป็นเจ้าของ (ไม่ได้ทำหน้าที่ประธานโดยตรง)`);
    }
  } else if (hasVerb) {
    if (['be', 'am', 'is', 'are', 'was', 'were'].includes(clean)) {
      rows.push(`<b>I</b> → <b>am</b> (อดีต: <b>was</b>)`);
      rows.push(`<b>You / We / They</b> → <b>are</b> (อดีต: <b>were</b>)`);
      rows.push(`<b>He / She / It</b> → <b>is</b> (อดีต: <b>was</b>)`);
    } else if (MODAL_VERBS.has(clean)) {
      rows.push(`<b>ทุกประธาน (I / You / He / She / It / We / They)</b> → <b>${escapeHtml(clean)} + V1</b> (ไม่เติม -s)`);
    } else {
      const base = clean === 'has' ? 'have' : clean === 'does' ? 'do' : clean === 'goes' ? 'go' : clean;
      const third = toThirdPersonSingular(base);
      rows.push(`<b>I / You / We / They</b> → <b>${escapeHtml(base)}</b> (ไม่เติม -s)`);
      rows.push(`<b>He / She / It</b> (เอกพจน์) → <b>${escapeHtml(third)}</b> (เติม -s/-es)`);
    }
  } else if (hasNoun) {
    const plural = toPluralNoun(clean);
    const isUncountable = plural.includes('(นับไม่ได้)');
    if (isUncountable) {
      rows.push(`<b>นามนับไม่ได้ (Uncountable)</b> → ใช้กริยาเอกพจน์เสมอ: <i>The ${escapeHtml(clean)} <b>is / has</b>...</i>`);
    } else {
      rows.push(`<b>เอกพจน์ (1)</b> → <i>The ${escapeHtml(clean)} <b>is / has / does</b>...</i>`);
      rows.push(`<b>พหูพจน์ (2+)</b> → <i>The ${escapeHtml(plural)} <b>are / have / do</b>...</i>`);
    }
  } else if (hasAdj) {
    rows.push(`<b>I</b> → <i>I <b>am</b> ${escapeHtml(clean)}.</i>`);
    rows.push(`<b>He / She / It</b> → <i>It <b>is</b> ${escapeHtml(clean)}.</i>`);
    rows.push(`<b>You / We / They</b> → <i>They <b>are</b> ${escapeHtml(clean)}.</i>`);
  } else if (hasAdv) {
    rows.push(`<b>He / She / It</b> → <i>She <b>works</b> ${escapeHtml(clean)}.</i> (กริยาเติม -s)`);
    rows.push(`<b>I / You / We / They</b> → <i>They <b>work</b> ${escapeHtml(clean)}.</i> (กริยาไม่เติม -s)`);
  } else {
    rows.push(`<b>เอกพจน์ (He / She / It)</b> → กริยาเติม <b>-s/-es</b> (is / has / does)`);
    rows.push(`<b>พหูพจน์ (I / You / We / They)</b> → กริยารูปเดิม <b>V1</b> (are / have / do)`);
  }

  return `
    <div style="margin-top:10px;padding:9px 11px;border-radius:8px;background:rgba(148,163,184,0.12);border-left:3px solid #38bdf8;text-align:left;font-size:0.86em;line-height:1.55;">
      <div style="font-weight:700;color:#38bdf8;margin-bottom:4px;font-size:0.9em;">Subject-Verb Agreement</div>
      ${rows.map((r) => `<div>• ${r}</div>`).join('')}
    </div>
  `.trim();
}

function buildCardFieldsAndTags(payload, settings, imageHtml = '') {
  const word = payload.word || '';
  const phonetic = payload.phonetic
    ? ` <span style="color:#888;font-size:0.85em;">${escapeHtml(payload.phonetic)}</span>`
    : '';
  const posList = normalizePosList(payload.partOfSpeech, payload.allPartsOfSpeech, word);
  const posBadgesHtml = renderPosBadgesHtml(posList);
  const svaHtml = buildSubjectVerbAgreementHtml(word, posList);

  const sentenceHtml = payload.sentence
    ? `<div style="margin-top:10px;font-size:1.05em;line-height:1.5;">${highlightWordInSentence(payload.sentence, word)}</div>`
    : '';

  const frontHtml = [
    `<div style="font-size:1.5em;font-weight:700;">${escapeHtml(word)}${phonetic}</div>`,
    sentenceHtml,
    imageHtml
  ]
    .filter(Boolean)
    .join('');

  const thaiHtml = payload.thaiTranslation
    ? `<div style="font-size:1.35em;font-weight:700;color:#22c55e;margin-bottom:4px;">${escapeHtml(payload.thaiTranslation)}</div>`
    : '';

  const sentenceThaiHtml = payload.sentenceTranslation
    ? `<div style="font-size:0.95em;color:#94a3b8;margin-bottom:8px;">${escapeHtml(payload.sentenceTranslation)}</div>`
    : '';

  const engDefHtml = payload.englishDefinition
    ? `<div style="font-size:0.95em;line-height:1.45;margin-bottom:8px;">${escapeHtml(payload.englishDefinition)}</div>`
    : '';

  const sourceHtml = payload.videoUrl
    ? `<div style="margin-top:12px;font-size:0.8em;color:#64748b;"><a href="${escapeHtml(payload.videoUrl)}">${escapeHtml(payload.videoTitle || 'Video Source')}</a></div>`
    : '';

  const backHtml = [thaiHtml, posBadgesHtml, sentenceThaiHtml, engDefHtml, svaHtml, sourceHtml]
    .filter(Boolean)
    .join('');

  const sourceTag = payload.sourceTag ? String(payload.sourceTag).toLowerCase().trim() : '';
  const baseTags = Array.isArray(payload.tags)
    ? [...payload.tags]
    : sourceTag && sourceTag !== 'youtube'
      ? ['lingosub', sourceTag]
      : [...settings.tags];
  if (posList.length && !baseTags.includes(`pos:${posList[0]}`)) {
    baseTags.push(`pos:${posList[0]}`);
  }

  return { frontHtml, backHtml, tags: baseTags };
}

async function sendCardToAnkiOnline(payload) {
  const settings = await getSettings();
  const deckName = payload.deckName || settings.deckName || 'Default';
  const modelName = payload.modelName || settings.modelName || 'Basic';

  // Ensure the deck exists (creates it if user typed a new deck name)
  await ankiInvoke('createDeck', { deck: deckName });

  // Discover the model's field names so we work with Basic or any custom Note Type
  const fieldNames = await ankiInvoke('modelFieldNames', { modelName });
  if (!Array.isArray(fieldNames) || fieldNames.length < 2) {
    throw new Error(`Note Type "${modelName}" ต้องมีอย่างน้อย 2 fields (เช่น Front, Back)`);
  }

  const frontField = fieldNames.includes('Front') ? 'Front' : fieldNames[0];
  const backField = fieldNames.includes('Back') ? 'Back' : fieldNames[1];

  // Store image in Anki media folder based on imageMode ('word' | 'screenshot' | 'none')
  let imageHtml = '';
  const imageMode =
    payload.imageMode || settings.imageMode || (settings.includeScreenshot ? 'screenshot' : 'none');

  if (imageMode === 'word' && payload.word) {
    let targetUrl = payload.wordImageUrl || '';
    if (!targetUrl) {
      const found = await searchWordImages(payload.word);
      targetUrl = found[0] || '';
    }
    if (targetUrl) {
      const imgData = await fetchImageAsBase64(targetUrl);
      if (imgData && imgData.base64) {
        const filename = `lingosub_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${imgData.ext}`;
        await ankiInvoke('storeMediaFile', {
          filename,
          data: imgData.base64
        });
        imageHtml = `<div style="margin-top:12px;"><img src="${filename}" style="max-width:100%;max-height:220px;object-fit:contain;border-radius:8px;"></div>`;
      }
    }
  } else if (imageMode === 'screenshot' && payload.screenshotBase64) {
    const cleanBase64 = payload.screenshotBase64.replace(/^data:image\/\w+;base64,/, '');
    const filename = `lingosub_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.jpg`;
    await ankiInvoke('storeMediaFile', {
      filename,
      data: cleanBase64
    });
    imageHtml = `<div style="margin-top:12px;"><img src="${filename}" style="max-width:100%;border-radius:8px;"></div>`;
  }

  const { frontHtml, backHtml, tags } = buildCardFieldsAndTags(payload, settings, imageHtml);

  const noteId = await ankiInvoke('addNote', {
    note: {
      deckName,
      modelName,
      fields: {
        [frontField]: frontHtml,
        [backField]: backHtml
      },
      options: {
        allowDuplicate: true,
        duplicateScope: 'deck'
      },
      tags
    }
  });

  return { noteId, deckName, modelName, queued: false };
}

async function enqueueAnkiCard(payload) {
  const settings = await getSettings();
  const deckName = payload.deckName || settings.deckName || 'Default';
  const modelName = payload.modelName || settings.modelName || 'Basic';
  const imageMode =
    payload.imageMode || settings.imageMode || (settings.includeScreenshot ? 'screenshot' : 'none');

  const queue = await getAnkiQueue();
  queue.push({
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: Date.now(),
    payload: { ...payload, deckName, modelName, imageMode }
  });
  await saveAnkiQueue(queue);

  return {
    queued: true,
    queueLength: queue.length,
    deckName,
    modelName
  };
}

async function createAnkiCard(payload) {
  try {
    return await sendCardToAnkiOnline(payload);
  } catch (err) {
    if (isAnkiConnectionError(err)) {
      return enqueueAnkiCard(payload);
    }
    throw err;
  }
}

async function syncAnkiQueue() {
  if (isSyncingQueue) {
    const q = await getAnkiQueue();
    return { synced: 0, remaining: q.length, busy: true };
  }

  isSyncingQueue = true;
  try {
    const queue = await getAnkiQueue();
    if (!queue.length) {
      await updateQueueBadge(0);
      return { synced: 0, remaining: 0 };
    }

    try {
      await ankiInvoke('version', {});
    } catch {
      await updateQueueBadge(queue.length);
      return { synced: 0, remaining: queue.length, offline: true };
    }

    const remaining = [];
    let synced = 0;
    let abortedOffline = false;

    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      if (abortedOffline) {
        remaining.push(item);
        continue;
      }
      try {
        await sendCardToAnkiOnline(item.payload);
        synced += 1;
      } catch (err) {
        if (isAnkiConnectionError(err)) {
          abortedOffline = true;
        } else {
          item.lastError = err?.message || String(err);
        }
        remaining.push(item);
      }
    }

    await saveAnkiQueue(remaining);
    return { synced, remaining: remaining.length, offline: abortedOffline };
  } finally {
    isSyncingQueue = false;
  }
}

async function exportAnkiQueueTsv() {
  const settings = await getSettings();
  const queue = await getAnkiQueue();
  const sanitizeField = (html) => String(html || '').replace(/\t/g, ' ').replace(/\r?\n/g, '<br>');

  const lines = [
    '#separator:tab',
    '#html:true',
    '#deck column:1',
    '#tags column:4'
  ];

  for (const item of queue) {
    const p = item.payload || {};
    const deckName = p.deckName || settings.deckName || 'Default';
    const imgHtml =
      p.imageMode === 'word' && p.wordImageUrl
        ? `<div style="margin-top:12px;"><img src="${escapeHtml(p.wordImageUrl)}" style="max-width:100%;max-height:220px;object-fit:contain;border-radius:8px;"></div>`
        : '';
    const { frontHtml, backHtml, tags } = buildCardFieldsAndTags(p, settings, imgHtml);
    lines.push(
      [
        sanitizeField(deckName),
        sanitizeField(frontHtml),
        sanitizeField(backHtml),
        sanitizeField(tags.join(' '))
      ].join('\t')
    );
  }

  return { tsv: lines.join('\n'), count: queue.length };
}

// ---------------------------------------------------------------------------
// Translation & Dictionary Helpers
// ---------------------------------------------------------------------------
async function translateMyMemory(text, targetLang = 'th') {
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
    text
  )}&langpair=en|${encodeURIComponent(targetLang)}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`MyMemory HTTP ${response.status}`);
  }
  const data = await response.json();
  const translated = data?.responseData?.translatedText || '';
  return translated.trim();
}

async function translateGoogle(text, targetLang = 'th') {
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=${encodeURIComponent(
      targetLang
    )}&dt=t&q=${encodeURIComponent(text)}`;

    const response = await fetch(url);
    if (response.ok) {
      const data = await response.json();
      if (Array.isArray(data) && Array.isArray(data[0])) {
        const result = data[0]
          .map((part) => (Array.isArray(part) ? part[0] : ''))
          .join('')
          .trim();
        if (result && result.toLowerCase() !== text.trim().toLowerCase()) {
          return result;
        }
      }
    }
  } catch (_err) {
    // Fall through to MyMemory fallback
  }

  return translateMyMemory(text, targetLang);
}

async function lookupEnglishDict(word) {
  const cleanWord = word.toLowerCase().trim();
  const url = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(cleanWord)}`;

  const response = await fetch(url);
  if (!response.ok) {
    return null;
  }
  const entries = await response.json();
  if (!Array.isArray(entries) || entries.length === 0) {
    return null;
  }

  const entry = entries[0];
  let phonetic = entry.phonetic || '';
  let audioUrl = '';

  if (Array.isArray(entry.phonetics)) {
    for (const p of entry.phonetics) {
      if (!phonetic && p.text) phonetic = p.text;
      if (!audioUrl && p.audio) audioUrl = p.audio;
    }
  }

  let partOfSpeech = '';
  let englishDefinition = '';
  const posSet = new Set();

  for (const e of entries) {
    if (!Array.isArray(e.meanings)) continue;
    for (const m of e.meanings) {
      if (m.partOfSpeech) {
        posSet.add(m.partOfSpeech.toLowerCase().trim());
        if (!partOfSpeech) partOfSpeech = m.partOfSpeech.toLowerCase().trim();
      }
      if (!englishDefinition && Array.isArray(m.definitions) && m.definitions.length > 0) {
        englishDefinition = m.definitions[0].definition || '';
      }
    }
  }

  return {
    phonetic,
    audioUrl,
    partOfSpeech,
    allPartsOfSpeech: Array.from(posSet),
    englishDefinition
  };
}

async function lookupWord(word) {
  const settings = await getSettings();
  const targetLang = settings.targetLang || 'th';

  const [thaiResult, dictResult] = await Promise.allSettled([
    translateGoogle(word, targetLang),
    lookupEnglishDict(word)
  ]);

  const thaiTranslation = thaiResult.status === 'fulfilled' ? thaiResult.value : '';
  const dict = dictResult.status === 'fulfilled' && dictResult.value ? dictResult.value : {};
  const allPartsOfSpeech = normalizePosList(dict.partOfSpeech, dict.allPartsOfSpeech, word);

  return {
    word,
    thaiTranslation: thaiTranslation || '(ไม่พบคำแปล)',
    phonetic: dict.phonetic || '',
    audioUrl: dict.audioUrl || '',
    partOfSpeech: dict.partOfSpeech || allPartsOfSpeech[0] || '',
    allPartsOfSpeech,
    englishDefinition: dict.englishDefinition || ''
  };
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

// ---------------------------------------------------------------------------
// Word Image Search Helpers (Openverse + Wikipedia + Wikimedia Commons)
// ---------------------------------------------------------------------------
async function searchOpenverseImages(word) {
  const url = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(word)}&page_size=6&mature=false`;
  const res = await fetch(url);
  if (!res.ok) return [];
  const data = await res.json();
  const results = Array.isArray(data?.results) ? data.results : [];
  return results
    .map((item) => item.thumbnail || item.url || '')
    .filter((u) => u && !/\.svg(\?|$)/i.test(u));
}

async function searchWikipediaSummaryImage(word) {
  const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(word)}`;
  const res = await fetch(url);
  if (!res.ok) return [];
  const data = await res.json();
  if (data?.type === 'disambiguation') return [];
  const src = data?.thumbnail?.source || '';
  if (!src || /\.svg(\?|$)/i.test(src)) return [];
  return [src];
}

async function searchWikimediaCommonsImages(word) {
  const url = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(
    word
  )}&gsrlimit=6&prop=imageinfo&iiprop=url|mime&iiurlwidth=640&format=json&origin=*`;
  const res = await fetch(url);
  if (!res.ok) return [];
  const data = await res.json();
  const pages = Object.values(data?.query?.pages || {});
  return pages
    .map((p) => p.imageinfo?.[0])
    .filter((info) => info && /^image\/(jpeg|png|webp)$/i.test(info.mime || ''))
    .map((info) => info.thumburl || info.url || '')
    .filter(Boolean);
}

async function searchWordImages(word) {
  const clean = String(word || '').trim().toLowerCase();
  if (!clean) return [];

  const [wikiRes, openverseRes] = await Promise.allSettled([
    searchWikipediaSummaryImage(clean),
    searchOpenverseImages(clean)
  ]);

  const seen = new Set();
  const urls = [];
  const addUrls = (list) => {
    for (const u of list) {
      if (u && !seen.has(u) && urls.length < 6) {
        seen.add(u);
        urls.push(u);
      }
    }
  };

  if (wikiRes.status === 'fulfilled') addUrls(wikiRes.value);
  if (openverseRes.status === 'fulfilled') addUrls(openverseRes.value);

  if (urls.length === 0) {
    try {
      const commons = await searchWikimediaCommonsImages(clean);
      addUrls(commons);
    } catch (_err) {
      // Ignore fallback failure
    }
  }

  return urls;
}

async function fetchImageAsBase64(imageUrl) {
  if (!imageUrl) return null;
  try {
    const res = await fetch(imageUrl);
    if (!res.ok) return null;
    const contentType = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].toLowerCase();
    if (!contentType.startsWith('image/')) return null;
    const buffer = await res.arrayBuffer();
    if (!buffer.byteLength || buffer.byteLength > 4 * 1024 * 1024) return null;
    const ext = contentType.includes('png') ? 'png' : contentType.includes('webp') ? 'webp' : 'jpg';
    return {
      base64: arrayBufferToBase64(buffer),
      ext,
      dataUrl: `data:${contentType};base64,${arrayBufferToBase64(buffer)}`
    };
  } catch (_err) {
    return null;
  }
}

async function fetchAudioDataUrl(word, audioUrl) {
  const candidates = [];
  if (audioUrl) {
    const normalized = audioUrl.startsWith('//') ? `https:${audioUrl}` : audioUrl;
    candidates.push(normalized);
  }
  candidates.push(
    `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=en&q=${encodeURIComponent(word)}`
  );

  for (const url of candidates) {
    try {
      const response = await fetch(url);
      if (!response.ok) continue;
      const contentType = response.headers.get('content-type') || 'audio/mpeg';
      const buffer = await response.arrayBuffer();
      if (!buffer.byteLength) continue;
      return `data:${contentType.split(';')[0]};base64,${arrayBufferToBase64(buffer)}`;
    } catch (_err) {
      // Try next candidate
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Message Router
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    try {
      switch (message.type) {
        case 'GET_SETTINGS': {
          const settings = await getSettings();
          sendResponse({ ok: true, data: settings });
          break;
        }
        case 'SAVE_SETTINGS': {
          const settings = await saveSettings(message.payload || {});
          sendResponse({ ok: true, data: settings });
          break;
        }
        case 'LOOKUP_WORD': {
          const data = await lookupWord(message.word);
          sendResponse({ ok: true, data });
          break;
        }
        case 'TRANSLATE_SENTENCE': {
          const settings = await getSettings();
          const translation = await translateGoogle(message.sentence, settings.targetLang || 'th');
          sendResponse({ ok: true, data: { translation } });
          break;
        }
        case 'FETCH_AUDIO': {
          const dataUrl = await fetchAudioDataUrl(message.word || '', message.audioUrl || '');
          sendResponse({ ok: true, data: { dataUrl } });
          break;
        }
        case 'SEARCH_WORD_IMAGES': {
          const urls = await searchWordImages(message.word || '');
          sendResponse({ ok: true, data: { urls } });
          break;
        }
        case 'ANKI_CHECK': {
          const data = await checkAnkiConnection(message.ankiUrl);
          sendResponse({ ok: true, data });
          break;
        }
        case 'ANKI_ADD_CARD': {
          const data = await createAnkiCard(message.payload || {});
          sendResponse({ ok: true, data });
          break;
        }
        case 'ANKI_QUEUE_STATUS': {
          const queue = await getAnkiQueue();
          await updateQueueBadge(queue.length);
          sendResponse({
            ok: true,
            data: {
              count: queue.length,
              items: queue.map((item) => ({
                id: item.id,
                word: item.payload?.word || '',
                deckName: item.payload?.deckName || 'Default',
                createdAt: item.createdAt,
                lastError: item.lastError || ''
              }))
            }
          });
          break;
        }
        case 'ANKI_SYNC_QUEUE': {
          const data = await syncAnkiQueue();
          sendResponse({ ok: true, data });
          break;
        }
        case 'ANKI_EXPORT_QUEUE': {
          const data = await exportAnkiQueueTsv();
          sendResponse({ ok: true, data });
          break;
        }
        case 'ANKI_CLEAR_QUEUE': {
          await saveAnkiQueue([]);
          sendResponse({ ok: true, data: { count: 0 } });
          break;
        }
        case 'LOOKUP_READING': {
          const data = await lookupReadingSelection(message.payload || {});
          sendResponse({ ok: true, data });
          break;
        }
        case 'SYNTHESIZE_TTS': {
          const data = await synthesizeLocalNeuralTts(message.payload?.text || '');
          sendResponse({ ok: true, data });
          break;
        }
        case 'AI_EXPLAIN_CONTEXT': {
          const data = await explainWordWithAI(message.payload || {});
          sendResponse({ ok: true, data });
          break;
        }
        case 'WORD_BANK_LIST': {
          const data = await getWordBank();
          sendResponse({ ok: true, data });
          break;
        }
        case 'WORD_BANK_DELETE': {
          const data = await deleteFromWordBank(message.payload?.id);
          sendResponse({ ok: true, data });
          break;
        }
        case 'SAVE_READING_WORD': {
          const p = message.payload || {};
          await addToWordBank({
            word: p.text || '',
            posShort: p.posShort || '',
            phonetic: p.phonetic || '',
            translation: p.translation || '',
            definition: p.definition || '',
            sentence: p.sentence || '',
            pageTitle: p.pageTitle || '',
            pageUrl: p.pageUrl || ''
          });
          const data = await createAnkiCard({
            word: p.text || '',
            thaiTranslation: p.translation || '',
            phonetic: p.phonetic || '',
            partOfSpeech: p.partOfSpeech || '',
            englishDefinition: p.definition || '',
            sentence: p.sentence || '',
            audioUrl: p.audioUrl || '',
            videoTitle: p.pageTitle || '',
            videoUrl: p.pageUrl || '',
            tags: ['cardpulse', 'reading']
          });
          sendResponse({ ok: true, data });
          break;
        }
        default:
          sendResponse({ ok: false, error: `Unknown message type: ${message.type}` });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();

  return true; // Keep message channel open for async response
});

// ---------------------------------------------------------------------------
// Reading Mode: Zero-Lag LRU Cache + Lookup + Local Neural AI TTS
// ---------------------------------------------------------------------------
const READING_CACHE = new Map();
const TTS_CACHE = new Map();
const MAX_LRU_SIZE = 200;
const LOCAL_TTS_URL = 'http://127.0.0.1:8767/tts';

const POS_SHORT_MAP = {
  noun: 'N',
  verb: 'V',
  adjective: 'Adj',
  adverb: 'Adv',
  pronoun: 'Pron',
  preposition: 'Prep',
  conjunction: 'Conj',
  interjection: 'Interj',
  determiner: 'Det',
  article: 'Art',
  exclamation: 'Excl'
};

function lruSet(map, key, value) {
  if (map.size >= MAX_LRU_SIZE) {
    map.delete(map.keys().next().value);
  }
  map.set(key, value);
}

function formatPosShort(pos) {
  if (!pos) return '';
  const k = String(pos).trim().toLowerCase();
  return POS_SHORT_MAP[k] || k.slice(0, 4).replace(/^./, (c) => c.toUpperCase());
}

async function lookupReadingSelection({ text, targetLang = 'th' }) {
  const trimmed = String(text || '').trim();
  if (!trimmed) throw new Error('Empty selection');

  const cacheKey = `${targetLang}::${trimmed.toLowerCase()}`;
  if (READING_CACHE.has(cacheKey)) {
    return READING_CACHE.get(cacheKey);
  }

  const isSingleWord = !/\s/.test(trimmed) && /^[a-zA-Z'-]+$/.test(trimmed);

  const trPromise = (async () => {
    try {
      const url =
        'https://translate.googleapis.com/translate_a/single?client=gtx' +
        `&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&dt=bd&q=${encodeURIComponent(trimmed)}`;
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        const translated = Array.isArray(data?.[0])
          ? data[0].map((p) => p?.[0] || '').join('').trim()
          : '';
        const googlePos = Array.isArray(data?.[1]) && data[1][0]?.[0] ? String(data[1][0][0]) : '';
        if (translated) return { translated, googlePos };
      }
    } catch {
      // Fallback to MyMemory
    }
    const pair = targetLang === 'en' ? 'th|en' : 'en|th';
    const res = await fetch(
      `https://api.mymemory.translated.net/get?q=${encodeURIComponent(trimmed)}&langpair=${encodeURIComponent(pair)}`
    );
    const data = res.ok ? await res.json() : null;
    return { translated: data?.responseData?.translatedText || '', googlePos: '' };
  })();

  const dictPromise = isSingleWord
    ? (async () => {
        try {
          const clean = trimmed.toLowerCase().replace(/^[^a-z'-]+|[^a-z'-]+$/gi, '');
          const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(clean)}`);
          if (!res.ok) return null;
          const entries = await res.json();
          const entry = Array.isArray(entries) ? entries[0] : null;
          if (!entry) return null;
          let phonetic = entry.phonetic || '';
          let audioUrl = '';
          for (const p of entry.phonetics || []) {
            if (!phonetic && p?.text) phonetic = p.text;
            if (!audioUrl && p?.audio) audioUrl = p.audio.startsWith('//') ? `https:${p.audio}` : p.audio;
          }
          const m = entry.meanings?.[0];
          return {
            phonetic,
            audioUrl,
            partOfSpeech: m?.partOfSpeech || '',
            definition: m?.definitions?.[0]?.definition || ''
          };
        } catch {
          return null;
        }
      })()
    : Promise.resolve(null);

  const [tr, dict] = await Promise.all([trPromise, dictPromise]);
  const rawPos = dict?.partOfSpeech || tr.googlePos || '';
  const result = {
    text: trimmed,
    targetLang,
    translation: tr.translated || '',
    partOfSpeech: rawPos,
    posShort: formatPosShort(rawPos),
    phonetic: dict?.phonetic || '',
    audioUrl: dict?.audioUrl || '',
    definition: dict?.definition || '',
    isSingleWord
  };

  lruSet(READING_CACHE, cacheKey, result);
  return result;
}

async function synthesizeLocalNeuralTts(text) {
  const clean = String(text || '').trim();
  if (!clean) throw new Error('Empty text');

  const key = clean.toLowerCase();
  if (TTS_CACHE.has(key)) {
    return { audioUrl: TTS_CACHE.get(key) };
  }

  const res = await fetch(LOCAL_TTS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: clean })
  });
  if (!res.ok) throw new Error(`Local TTS HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  const dataUrl = `data:audio/mpeg;base64,${arrayBufferToBase64(buf)}`;
  lruSet(TTS_CACHE, key, dataUrl);
  return { audioUrl: dataUrl };
}

// ---------------------------------------------------------------------------
// Built-in Word Bank (works with or without Anki)
// ---------------------------------------------------------------------------
const WORD_BANK_KEY = 'cardpulse_word_bank';

async function getWordBank() {
  const stored = await chrome.storage.local.get({ [WORD_BANK_KEY]: [] });
  return Array.isArray(stored[WORD_BANK_KEY]) ? stored[WORD_BANK_KEY] : [];
}

async function addToWordBank(entry) {
  const word = String(entry.word || '').trim();
  if (!word) return;
  const list = await getWordBank();
  if (list.some((item) => item.word.toLowerCase() === word.toLowerCase())) return;
  list.unshift({
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    ...entry,
    word,
    savedAt: new Date().toISOString()
  });
  await chrome.storage.local.set({ [WORD_BANK_KEY]: list.slice(0, 500) });
}

async function deleteFromWordBank(id) {
  const list = (await getWordBank()).filter((item) => item.id !== id);
  await chrome.storage.local.set({ [WORD_BANK_KEY]: list });
  return list;
}

// ---------------------------------------------------------------------------
// Optional BYOK AI Context Explain (Gemini / Groq / Ollama)
// ---------------------------------------------------------------------------
async function explainWordWithAI({ text, sentence, targetLang = 'th' }) {
  const settings = await getSettings();
  const provider = settings.aiProvider || 'gemini';
  const apiKey = String(settings.aiApiKey || '').trim();
  const langName = targetLang === 'en' ? 'English' : 'Thai';

  const prompt =
    `Explain the word/phrase "${text}" in the context of this sentence: "${sentence || text}". ` +
    `Reply concisely in ${langName} (max 3 short bullet points): 1) Contextual meaning, 2) Part of speech & grammar role, 3) One short example.`;

  if (provider === 'ollama') {
    const res = await fetch('http://127.0.0.1:11434/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'llama3.2', prompt, stream: false })
    });
    if (!res.ok) throw new Error('Ollama not running on 127.0.0.1:11434');
    const data = await res.json();
    return { explanation: (data?.response || '').trim() };
  }

  if (!apiKey) {
    throw new Error('Add a free Gemini/Groq API Key in CardPulse Popup (or select Ollama)');
  }

  if (provider === 'groq') {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: 'llama-3.1-8b-instant',
        messages: [{ role: 'user', content: prompt }],
        max_tokens: 220
      })
    });
    if (!res.ok) throw new Error(`Groq HTTP ${res.status}`);
    const data = await res.json();
    return { explanation: (data?.choices?.[0]?.message?.content || '').trim() };
  }

  // Default: Gemini (free tier)
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: 220 }
    })
  });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
  const data = await res.json();
  const explanation = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  return { explanation: explanation.trim() };
}

// Auto-sync offline queue periodically and on browser startup
function ensureSyncAlarm() {
  if (chrome.alarms) {
    chrome.alarms.create(ANKI_SYNC_ALARM, { periodInMinutes: 1 });
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.set({ autoPause: true });
  ensureSyncAlarm();
  getAnkiQueue().then((q) => updateQueueBadge(q.length));
});

chrome.runtime.onStartup.addListener(() => {
  chrome.storage.local.set({ autoPause: true });
  ensureSyncAlarm();
  syncAnkiQueue();
});

if (chrome.alarms) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ANKI_SYNC_ALARM) {
      syncAnkiQueue();
    }
  });
}

ensureSyncAlarm();
