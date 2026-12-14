// LingoSub Service Worker — handles Translation, Dictionary, Audio, and AnkiConnect API calls.
// Follows Manifest V3 rules: no persistent global state; settings stored in chrome.storage.local.

const DEFAULT_SETTINGS = {
  enabled: true,
  readingEnabled: true,
  duolingoEnabled: true,
  uiLang: 'en', // 'en' | 'th'
  autoPause: true,
  imageMode: 'word', // 'word' | 'screenshot' | 'none'
  includeScreenshot: true,
  ankiUrl: 'http://127.0.0.1:8765',
  deckName: 'Default',
  modelName: 'Basic',
  tags: ['cardpulse', 'video'],
  targetLang: 'th',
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

function isAsciiEnglishWord(word) {
  return /^[a-zA-Z]+(?:['’-][a-zA-Z]+)*$/.test(String(word || '').trim());
}

function highlightWordInSentence(sentence, word) {
  if (!sentence) return '';
  const safeSentence = escapeHtml(sentence);
  if (!word) return safeSentence;
  const escapedWord = escapeHtml(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = isAsciiEnglishWord(word)
    ? new RegExp(`\\b(${escapedWord})\\b`, 'gi')
    : new RegExp(`(${escapedWord})`, 'gi');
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
  if (!clean || !isAsciiEnglishWord(clean)) return '';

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

function buildGermanGrammarHtml(payload) {
  if (!payload || payload.detectedLang !== 'de') return '';
  const article = String(payload.germanArticle || '').toLowerCase().trim();
  if (!['der', 'die', 'das'].includes(article)) return '';

  const palette = {
    der: { icon: '🔵', bg: 'rgba(56,189,248,0.16)', border: '#38bdf8', label: 'Maskulin (เพศชาย)' },
    die: { icon: '🔴', bg: 'rgba(244,114,182,0.16)', border: '#f472b6', label: 'Feminin (เพศหญิง)' },
    das: { icon: '🟢', bg: 'rgba(74,222,128,0.16)', border: '#4ade80', label: 'Neutrum (เพศกลาง)' }
  }[article];

  const pluralText = payload.germanPlural ? ` <span style="color:#94a3b8;">(${escapeHtml(payload.germanPlural)})</span>` : '';

  return `
    <div style="margin-top:10px;padding:9px 11px;border-radius:8px;background:${palette.bg};border-left:3px solid ${palette.border};text-align:left;font-size:0.92em;line-height:1.5;">
      <div style="font-weight:700;color:${palette.border};margin-bottom:3px;">${palette.icon} ${escapeHtml(article)} · ${escapeHtml(palette.label)}</div>
      <div style="font-size:1.05em;"><b>${escapeHtml(article)} ${escapeHtml(payload.word || '')}</b>${pluralText}</div>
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
  const grammarHtml =
    payload.detectedLang === 'de'
      ? buildGermanGrammarHtml(payload)
      : buildSubjectVerbAgreementHtml(word, posList);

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

  const backHtml = [thaiHtml, posBadgesHtml, sentenceThaiHtml, engDefHtml, grammarHtml, sourceHtml]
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
  if (payload.detectedLang && payload.detectedLang !== 'auto' && !baseTags.includes(`lang:${payload.detectedLang}`)) {
    baseTags.push(`lang:${payload.detectedLang}`);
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
// Translation & Dictionary Helpers (Multi-Language: EN, JA, KO, ZH, TH, etc.)
// ---------------------------------------------------------------------------
async function translateMyMemory(text, targetLang = 'th', sourceLang = 'autodetect') {
  const langpair = `${sourceLang || 'autodetect'}|${targetLang}`;
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
    text
  )}&langpair=${encodeURIComponent(langpair)}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`MyMemory HTTP ${response.status}`);
  }
  const data = await response.json();
  const translated = data?.responseData?.translatedText || '';
  return translated.trim();
}

async function translateGoogleRich(text, targetLang = 'th', sourceLang = 'auto') {
  const clean = String(text || '').trim();
  if (!clean) {
    return { translation: '', detectedLang: 'en', romanization: '', partOfSpeech: '', allPartsOfSpeech: [], altMeanings: [] };
  }

  const sl = sourceLang || 'auto';
  try {
    const url =
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(targetLang)}` +
      `&dt=t&dt=bd&dt=rm&q=${encodeURIComponent(clean)}`;

    const response = await fetch(url);
    if (response.ok) {
      const data = await response.json();
      let translation = '';
      let romanization = '';
      if (Array.isArray(data?.[0])) {
        const transParts = [];
        const romParts = [];
        for (const part of data[0]) {
          if (Array.isArray(part)) {
            if (typeof part[0] === 'string' && part[0]) transParts.push(part[0]);
            // part[3] is source transliteration/romanization (e.g. romaji, pinyin, Korean rom.)
            if (typeof part[3] === 'string' && part[3]) romParts.push(part[3]);
          }
        }
        translation = transParts.join('').trim();
        romanization = romParts.join(' ').trim();
      }

      const detectedLang = typeof data?.[2] === 'string' && data[2] ? data[2] : 'en';

      // Extract dictionary parts of speech & top alternate meanings from dt=bd
      const posList = [];
      const altMeanings = [];
      if (Array.isArray(data?.[1])) {
        for (const entry of data[1]) {
          if (Array.isArray(entry)) {
            if (typeof entry[0] === 'string' && entry[0]) {
              posList.push(entry[0].toLowerCase().trim());
            }
            if (Array.isArray(entry[1])) {
              for (const m of entry[1].slice(0, 3)) {
                if (typeof m === 'string' && m && !altMeanings.includes(m) && altMeanings.length < 5) {
                  altMeanings.push(m);
                }
              }
            }
          }
        }
      }

      // If primary translation is empty or identical to source when altMeanings exist, prefer altMeanings[0]
      if ((!translation || translation.toLowerCase() === clean.toLowerCase()) && altMeanings.length) {
        translation = altMeanings[0];
      }

      if (translation) {
        return {
          translation,
          detectedLang,
          romanization: romanization && romanization.toLowerCase() !== clean.toLowerCase() ? romanization : '',
          partOfSpeech: posList[0] || '',
          allPartsOfSpeech: posList,
          altMeanings
        };
      }
    }
  } catch (_err) {
    // Fall through to MyMemory fallback
  }

  try {
    const fallback = await translateMyMemory(clean, targetLang, 'autodetect');
    return {
      translation: fallback,
      detectedLang: isAsciiEnglishWord(clean) ? 'en' : 'auto',
      romanization: '',
      partOfSpeech: '',
      allPartsOfSpeech: [],
      altMeanings: []
    };
  } catch (_err) {
    return {
      translation: '',
      detectedLang: 'en',
      romanization: '',
      partOfSpeech: '',
      allPartsOfSpeech: [],
      altMeanings: []
    };
  }
}

async function translateGoogle(text, targetLang = 'th') {
  const rich = await translateGoogleRich(text, targetLang);
  return rich.translation || '';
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

function stripHtmlTags(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function hasGermanChars(word) {
  return /[äöüßÄÖÜ]/.test(String(word || ''));
}

function applyGermanUmlaut(word) {
  // Umlaut the last umlautable vowel/diphthong (au -> äu, a -> ä, o -> ö, u -> ü)
  return String(word || '').replace(/(au|[aou])([^aouäöü]*)$/i, (m, v, tail) => {
    const map = { au: 'äu', Au: 'Äu', a: 'ä', A: 'Ä', o: 'ö', O: 'Ö', u: 'ü', U: 'Ü' };
    return (map[v] || v) + tail;
  });
}

function parseGermanPluralFromTemplate(lemma, templateBody) {
  if (!lemma || !templateBody) return '';
  // Template format: {{de-noun|gender,genitive,plural|...}} e.g. "n,,^er" or "f,^e" or "m,s,^" or "f,-"
  const head = templateBody.split('|')[0] || '';
  const parts = head.split(',');
  let plSpec = parts.length >= 3 ? parts[2] : parts.length === 2 ? parts[1] : '';
  plSpec = plSpec.split(':')[0].replace(/\[[^\]]*\]/g, '').trim();
  if (plSpec === '-') return '';
  if (!plSpec) {
    const g = (parts[0] || '').trim().toLowerCase();
    if (g === 'f' && /e$/i.test(lemma)) return `die ${lemma}n`;
    return '';
  }

  // Common Wiktionary shorthand: ^er (umlaut + er), ^e (umlaut + e), ^ (umlaut only), n, en, s, e, er
  if (plSpec === '^') {
    return `die ${applyGermanUmlaut(lemma)}`;
  }
  if (plSpec.startsWith('^')) {
    return `die ${applyGermanUmlaut(lemma)}${plSpec.slice(1)}`;
  }
  if (/^(e|en|n|s|er|nen|ien)$/i.test(plSpec)) {
    return `die ${lemma}${plSpec}`;
  }
  if (/^[A-ZÄÖÜ]/.test(plSpec)) {
    return `die ${plSpec}`;
  }
  return '';
}

async function lookupGermanWiktionary(word) {
  const clean = String(word || '').trim();
  if (!clean || clean.length > 45 || /\s/.test(clean)) return null;

  // German nouns are capitalized; try exact form first, then capitalized, then lowercase
  const cap = clean.charAt(0).toUpperCase() + clean.slice(1);
  const low = clean.toLowerCase();
  const candidates = Array.from(new Set([clean, cap, low]));

  for (const term of candidates) {
    try {
      const [defRes, wikiRes] = await Promise.allSettled([
        fetch(`https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(term)}`),
        fetch(
          `https://en.wiktionary.org/w/api.php?action=query&prop=revisions&rvprop=content&rvslots=main&titles=${encodeURIComponent(term)}&format=json&origin=*`
        )
      ]);

      let partOfSpeech = '';
      let englishDefinition = '';
      const posSet = new Set();
      let germanArticle = '';
      let germanPlural = '';

      if (defRes.status === 'fulfilled' && defRes.value.ok) {
        const data = await defRes.value.json();
        const deEntries = Array.isArray(data?.de) ? data.de : [];
        if (deEntries.length) {
          for (const entry of deEntries) {
            const pos = String(entry.partOfSpeech || '').toLowerCase().trim();
            if (pos) {
              posSet.add(pos);
              if (!partOfSpeech) partOfSpeech = pos;
            }
            if (!englishDefinition && Array.isArray(entry.definitions)) {
              for (const d of entry.definitions) {
                const txt = stripHtmlTags(d.definition);
                if (txt && txt.length >= 2) {
                  englishDefinition = txt;
                  break;
                }
              }
            }
          }
        }
      }

      // Extract exact German grammatical gender (der/die/das) & plural from {{de-noun|...}}
      if (wikiRes.status === 'fulfilled' && wikiRes.value.ok) {
        const wData = await wikiRes.value.json();
        const pages = Object.values(wData?.query?.pages || {});
        const wikitext = pages[0]?.revisions?.[0]?.slots?.main?.['*'] || '';
        const deNounMatch = wikitext.match(/\{\{de-noun\|([^}]+)\}\}/);
        if (deNounMatch) {
          const body = deNounMatch[1].trim();
          const g = (body.split(/[|,]/)[0] || '').trim().toLowerCase();
          if (g.startsWith('m')) germanArticle = 'der';
          else if (g.startsWith('f')) germanArticle = 'die';
          else if (g.startsWith('n')) germanArticle = 'das';
          germanPlural = parseGermanPluralFromTemplate(term, body);
        }
      }

      if (partOfSpeech || englishDefinition || germanArticle) {
        return {
          germanArticle,
          germanPlural,
          partOfSpeech,
          allPartsOfSpeech: Array.from(posSet),
          englishDefinition
        };
      }
    } catch (_err) {
      // Try next form
    }
  }
  return null;
}

async function lookupWord(word) {
  const settings = await getSettings();
  const targetLang = settings.targetLang || 'th';
  const isEnglish = isAsciiEnglishWord(word);
  const maybeGerman = hasGermanChars(word);
  const initialSourceLang = maybeGerman ? 'de' : 'auto';

  const [richResult, dictResult, deInitialResult] = await Promise.allSettled([
    translateGoogleRich(word, targetLang, initialSourceLang),
    isEnglish && !maybeGerman ? lookupEnglishDict(word) : Promise.resolve(null),
    maybeGerman ? lookupGermanWiktionary(word) : Promise.resolve(null)
  ]);

  let rich =
    richResult.status === 'fulfilled' && richResult.value
      ? richResult.value
      : { translation: '', detectedLang: maybeGerman ? 'de' : isEnglish ? 'en' : 'auto', romanization: '', partOfSpeech: '', allPartsOfSpeech: [], altMeanings: [] };

  const enDict = dictResult.status === 'fulfilled' ? dictResult.value : null;
  let deDict = deInitialResult.status === 'fulfilled' ? deInitialResult.value : null;

  // If Google detected 'de' OR if English dict missed a word (e.g. German noun "Haus" mis-detected as 'en'),
  // check German Wiktionary and re-translate with explicit sl=de for accurate Thai meaning!
  if (!deDict && (rich.detectedLang === 'de' || (isEnglish && !enDict))) {
    deDict = await lookupGermanWiktionary(word);
    if (deDict && rich.detectedLang !== 'de') {
      const deRich = await translateGoogleRich(word, targetLang, 'de');
      if (deRich.translation) {
        rich = { ...deRich, detectedLang: 'de' };
      }
    }
  }

  const isGerman = maybeGerman || rich.detectedLang === 'de' || Boolean(deDict && !enDict);
  const dict = isGerman && deDict ? deDict : (enDict || deDict || {});

  const combinedPos = [
    ...(Array.isArray(dict.allPartsOfSpeech) ? dict.allPartsOfSpeech : []),
    ...(Array.isArray(rich.allPartsOfSpeech) ? rich.allPartsOfSpeech : [])
  ];
  const allPartsOfSpeech = normalizePosList(
    dict.partOfSpeech || rich.partOfSpeech,
    combinedPos,
    isEnglish && !isGerman ? word : ''
  );

  // Format primary translation + up to 2 distinct alternate meanings for clarity
  let thaiTranslation = rich.translation || '';
  if (rich.altMeanings && rich.altMeanings.length > 1) {
    const extras = rich.altMeanings
      .filter((m) => m.toLowerCase() !== thaiTranslation.toLowerCase())
      .slice(0, 2);
    if (extras.length && thaiTranslation.length < 28) {
      thaiTranslation = `${thaiTranslation} (${extras.join(', ')})`;
    }
  }

  const germanArticle = deDict?.germanArticle || '';
  const germanPlural = deDict?.germanPlural || '';
  const phoneticParts = [];
  if (germanArticle) {
    phoneticParts.push(germanPlural ? `${germanArticle} ${word} (${germanPlural})` : `${germanArticle} ${word}`);
  }
  if (dict.phonetic) phoneticParts.push(dict.phonetic);
  else if (rich.romanization && !isGerman) phoneticParts.push(rich.romanization);

  return {
    word,
    thaiTranslation: thaiTranslation || '(ไม่พบคำแปล)',
    phonetic: phoneticParts.join(' · '),
    audioUrl: dict.audioUrl || '',
    detectedLang: isGerman ? 'de' : (rich.detectedLang || (isEnglish ? 'en' : 'auto')),
    germanArticle,
    germanPlural,
    partOfSpeech: dict.partOfSpeech || rich.partOfSpeech || allPartsOfSpeech[0] || '',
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

async function fetchAudioDataUrl(word, audioUrl, lang = 'en') {
  const candidates = [];
  if (audioUrl) {
    const normalized = audioUrl.startsWith('//') ? `https:${audioUrl}` : audioUrl;
    candidates.push(normalized);
  }
  const ttsLang = lang && lang !== 'auto' ? lang : (isAsciiEnglishWord(word) ? 'en' : 'en');
  candidates.push(
    `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(ttsLang)}&q=${encodeURIComponent(word)}`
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
// Auto Synced Lyrics (LRCLIB — free, zero API key) for all languages & music videos without CC
// ---------------------------------------------------------------------------
const lyricsCache = new Map();
const LYRICS_CACHE_MAX = 80;

const NOISE_WORDS_RE =
  /\b(official\s*(music\s*)?video|official\s*lyric\s*video|official\s*audio|official\s*mv|official\s*m\/v|offizielles\s*(musik)?video|musikvideo|songtext|akustik|lyric\s*video|color\s*coded\s*lyrics?|lyrics?|m\/v|mv|4k|hd|hq|uhd|visualizer|audio\s*only|full\s*ver\.?|short\s*ver\.?|legendado|traducida|sub\s*español|sub\s*thai|eng\s*sub|rom\/han\/eng|han\/rom\/eng|kan\/rom\/eng|cc)\b/gi;
const CJK_NOISE_RE = /(ซับไทย|แปลไทย|เนื้อเพลง|พร้อมคำแปล|歌詞|中文字幕|官方MV|完整版|가사|뮤직비디오)/gi;

function stripNoiseTags(str) {
  return String(str || '')
    .replace(/^\(\d+\)\s*/, '')
    // Remove bracketed noise tags (half-width & full-width)
    .replace(/[\[\(（［【][^\]\)）］】]*(official|video|audio|lyric|lyrics|mv|m\/v|hd|4k|hq|live|visualizer|legendado|traducida|sub|แปลไทย|ซับไทย|karaoke|cover|remix|acoustic|sped\s*up|slowed|reverb|clean|explicit|version|ver\.|edit|prod\.|feat\.|ft\.|color\s*coded|가사|歌詞|中文字幕|官方|完整版)[^\]\)）］】]*[\]\)）］】]/gi, ' ')
    .replace(/\(([^)]{1,24})\)/g, (m, inner) => (/\d{4}/.test(inner) ? ' ' : m))
    .replace(NOISE_WORDS_RE, ' ')
    .replace(CJK_NOISE_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanChannelArtist(channelName) {
  return String(channelName || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\b(official|vevo|music|records|entertainment|channel|tv)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanMusicTitle(rawTitle, channelName = '') {
  const pre = stripNoiseTags(rawTitle);
  const channelArtist = cleanChannelArtist(channelName);

  // 1. Check for quoted/CJK-bracketed track title: e.g. YOASOBI「アイドル」, Jay Chou【告白氣球 Love Confession】, NewJeans 'Hype Boy'
  const quotedMatch = pre.match(/^(.*?)\s*[「『【"'‘“]([^」』】"'’”]{1,80})[」』】"'’”](.*)$/);
  if (quotedMatch) {
    const before = quotedMatch[1].replace(/[-–—_|/]+$/g, '').trim();
    const inside = quotedMatch[2].trim();
    const after = quotedMatch[3].replace(/^[-–—_|/]+/g, '').trim();
    const artist = before || after || channelArtist;
    return {
      full: `${artist} ${inside}`.replace(/\s+/g, ' ').trim(),
      artist,
      track: inside
    };
  }

  // Normalize separators & strip ft./feat./+ collaborators for main split
  const normalized = pre
    .replace(/\s+[|•·]\s+/g, ' - ')
    .replace(/\s+_\s+/g, ' - ')
    .replace(/\s+\/\s+/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim();

  const dashMatch = normalized.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dashMatch) {
    const artist = dashMatch[1].trim();
    const track = dashMatch[2].replace(/[.!?]+$/g, '').trim();
    return {
      full: `${artist} ${track}`.replace(/\s+/g, ' ').trim(),
      artist,
      track
    };
  }

  const plain = normalized.replace(/[.!?]+$/g, '').trim();
  return {
    full: channelArtist && !plain.toLowerCase().includes(channelArtist.toLowerCase())
      ? `${channelArtist} ${plain}`.trim()
      : plain,
    artist: channelArtist,
    track: plain
  };
}

function buildSearchAttempts(rawTitle, channelName = '') {
  const parsed = cleanMusicTitle(rawTitle, channelName);
  const attempts = [];
  const seen = new Set();

  const addStructured = (track, artist) => {
    const t = String(track || '').trim();
    const a = String(artist || '').trim();
    if (!t || t.length < 1) return;
    const key = `S:${a.toLowerCase()}|${t.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    attempts.push({ type: 'structured', track: t, artist: a });
  };

  const addQuery = (q) => {
    const s = String(q || '').replace(/\s+/g, ' ').trim();
    if (!s || s.length < 2) return;
    const key = `Q:${s.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    attempts.push({ type: 'q', q: s });
  };

  // Strip collaborator suffixes like "+ Zara Larsson", "ft. X", "feat. X", "x Y"
  const stripCollab = (s) =>
    String(s || '')
      .replace(/\s*(?:\+|&|\bft\.?|\bfeat\.?|\bx\b|\bwith\b)\s+.+$/i, '')
      .trim();

  // Extract parenthetical alternate name e.g. "Blueming(블루밍)" -> ["Blueming", "블루밍"]
  const splitBilingual = (s) => {
    const out = [];
    const str = String(s || '').trim();
    if (!str) return out;
    const m = str.match(/^(.+?)\s*[\(（]([^\)）]+)[\)）]\s*$/);
    if (m) {
      out.push(m[1].trim(), m[2].trim());
    } else {
      // Also split CJK + Latin in same string, e.g. "告白氣球 Love Confession" or "米津玄師 Kenshi Yonezu"
      const cjk = str.replace(/[A-Za-z0-9\s'".,!?&+-]+/g, ' ').replace(/\s+/g, ' ').trim();
      const latin = str.replace(/[^\x00-\x7F]+/g, ' ').replace(/\s+/g, ' ').trim();
      out.push(str);
      if (cjk && latin) {
        if (cjk.length >= 2) out.push(cjk);
        if (latin.length >= 2) out.push(latin);
      }
    }
    return out.filter(Boolean);
  };

  const artistVariants = splitBilingual(stripCollab(parsed.artist));
  const trackVariants = splitBilingual(stripCollab(parsed.track));
  const rawTrack = parsed.track;
  const rawArtist = parsed.artist;

  // 1. Structured search: artist + track (cleaned of collaborators)
  if (artistVariants.length && trackVariants.length) {
    addStructured(trackVariants[0], artistVariants[0]);
    if (trackVariants[1]) addStructured(trackVariants[1], artistVariants[0]);
    if (artistVariants[1]) addStructured(trackVariants[0], artistVariants[1]);
  }
  if (rawArtist && rawTrack) {
    addStructured(rawTrack, rawArtist);
  }

  // 2. General q search: artist + track
  if (artistVariants[0] && trackVariants[0]) {
    addQuery(`${artistVariants[0]} ${trackVariants[0]}`);
  }
  addQuery(parsed.full);

  // 3. Reversed "Track - Artist" (some Asian/YouTube uploads put Song - Artist)
  if (artistVariants[0] && trackVariants[0]) {
    addStructured(artistVariants[0], trackVariants[0]);
  }

  // 4. Track-only fallback (for covers, bilingual titles, or channel mismatch)
  for (const tv of trackVariants) {
    if (tv.length >= 2) addQuery(tv);
  }

  return { parsed, attempts: attempts.slice(0, 7) };
}

function parseLrc(lrcText) {
  if (!lrcText) return [];
  const lines = [];
  const rawLines = lrcText.split(/\r?\n/);
  for (const raw of rawLines) {
    const timeRegex = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;
    const timestamps = [];
    let match;
    while ((match = timeRegex.exec(raw)) !== null) {
      const mins = parseInt(match[1], 10);
      const secs = parseInt(match[2], 10);
      const fracStr = match[3] || '0';
      const frac = parseInt(fracStr.padEnd(3, '0').slice(0, 3), 10) / 1000;
      timestamps.push(mins * 60 + secs + frac);
    }
    if (!timestamps.length) continue;
    const text = raw.replace(/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g, '').trim();
    // Treat pure music-note / intro / instrumental / LRC credit metadata markers as empty
    const isNonVocal =
      !text ||
      /^[♪♫•·.\-_\s~～]+$/.test(text) ||
      /^[\(\[（【](intro|outro|instrumental|music|interlude|solo|break|chorus|verse\s*\d*|間奏|前奏|後奏|간주)[\)\]）】]$/i.test(text) ||
      /^(作词|作曲|编曲|词|曲|制作人|演唱|作詞|作曲|編曲|lyrics?\s*by|composed\s*by|arranged\s*by|produced\s*by)\s*[:：]/i.test(text);
    for (const time of timestamps) {
      lines.push({ time, text: isNonVocal ? '' : text });
    }
  }
  lines.sort((a, b) => a.time - b.time);
  return lines;
}

function normalizeForMatch(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[\s\-–—_'"`.,!?()（）\[\]【】「」『』]+/g, '')
    .trim();
}

function detectExpectedMusicScript(rawTitle, channelName) {
  const combined = `${rawTitle || ''} ${channelName || ''}`;
  if (/[\uAC00-\uD7AF]/.test(combined) || /\b(hybe|smtown|jyp|yg\s*entertainment|1thek|stone\s*music|kq\s*entertainment|starship|theblacklabel|genie\s*music|cube\s*entertainment)\b/i.test(combined)) {
    return 'ko';
  }
  if (/[\u3040-\u30FF]/.test(combined) || /\b(the\s*first\s*take|avex|sony\s*music\s*\(japan\)|toy'?s\s*factory|yoasobi|kenshi\s*yonezu|fujii\s*kaze|vaundy|king\s*gnu|radwimps|aimyon|ado)\b/i.test(combined)) {
    return 'ja';
  }
  return '';
}

function scoreLrcCandidate(candidate, parsed, targetDuration, expectedScript = '') {
  let score = 0;
  const candTrack = normalizeForMatch(candidate.trackName);
  const candArtist = normalizeForMatch(candidate.artistName);
  const wantTrack = normalizeForMatch(parsed.track);
  const wantArtist = normalizeForMatch(parsed.artist);

  if (wantTrack && candTrack) {
    if (candTrack === wantTrack) score += 100;
    else if (candTrack.includes(wantTrack) || wantTrack.includes(candTrack)) score += 65;
  }
  if (wantArtist && candArtist) {
    if (candArtist === wantArtist) score += 60;
    else if (candArtist.includes(wantArtist) || wantArtist.includes(candArtist)) score += 40;
  }

  if (Number.isFinite(targetDuration) && targetDuration > 15 && Number.isFinite(candidate.duration)) {
    const diff = Math.abs(candidate.duration - targetDuration);
    if (diff <= 3) score += 50;
    else if (diff <= 10) score += 35;
    else if (diff <= 25) score += 15;
    else if (diff > 60) score -= 40;
  }

  // Strongly prefer native Japanese (日本語) or Korean (한국어) lyrics when detected as JP/KR song
  const lyricsText = candidate.syncedLyrics || '';
  if (expectedScript === 'ja' && /[\u3040-\u30FF]/.test(lyricsText)) {
    score += 55;
  } else if (expectedScript === 'ko' && /[\uAC00-\uD7AF]/.test(lyricsText)) {
    score += 55;
  }

  // Prefer entries with actual multi-line synced lyrics
  const lineCount = lyricsText.split('\n').length;
  if (lineCount >= 8) score += 10;

  return score;
}

function pickBestLrcCandidate(results, parsed, targetDuration, expectedScript = '') {
  if (!Array.isArray(results) || !results.length) return null;
  const synced = results.filter((r) => {
    if (!r || typeof r.syncedLyrics !== 'string' || r.syncedLyrics.trim().length <= 20) return false;
    // Reject mismatched versions (e.g. Live / Reaction / Interview) when duration differs by > 45s
    if (Number.isFinite(targetDuration) && targetDuration > 15 && Number.isFinite(r.duration)) {
      if (Math.abs(r.duration - targetDuration) > 45) return false;
    }
    return true;
  });
  if (!synced.length) return null;

  synced.sort(
    (a, b) =>
      scoreLrcCandidate(b, parsed, targetDuration, expectedScript) -
      scoreLrcCandidate(a, parsed, targetDuration, expectedScript)
  );
  return synced[0];
}

async function queryLrclib(attempt) {
  let url = '';
  if (attempt.type === 'structured') {
    const params = new URLSearchParams();
    params.set('track_name', attempt.track);
    if (attempt.artist) params.set('artist_name', attempt.artist);
    url = `https://lrclib.net/api/search?${params.toString()}`;
  } else {
    if (!attempt.q || attempt.q.length < 2) return [];
    url = `https://lrclib.net/api/search?q=${encodeURIComponent(attempt.q)}`;
  }
  const res = await fetch(url, {
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) return [];
  const json = await res.json();
  return Array.isArray(json) ? json : [];
}

async function fetchSyncedLyrics(rawTitle, duration, channelName = '') {
  const key = `${(rawTitle || '').trim().toLowerCase()}|${(channelName || '').trim().toLowerCase()}|${Math.round(duration || 0)}`;
  if (lyricsCache.has(key)) {
    return lyricsCache.get(key);
  }

  const { parsed, attempts } = buildSearchAttempts(rawTitle, channelName);
  if (!attempts.length) {
    return { found: false, lines: [] };
  }

  const expectedScript = detectExpectedMusicScript(rawTitle, channelName);
  let best = null;
  let bestScore = -999;
  try {
    for (const attempt of attempts) {
      const results = await queryLrclib(attempt);
      const cand = pickBestLrcCandidate(results, parsed, duration, expectedScript);
      if (cand) {
        const sc = scoreLrcCandidate(cand, parsed, duration, expectedScript);
        if (sc > bestScore) {
          best = cand;
          bestScore = sc;
        }
        // Good enough match — stop querying early for zero lag
        if (sc >= (expectedScript ? 150 : 100)) break;
      }
    }
  } catch (_err) {
    return { found: false, lines: [] };
  }

  const parsedLines = best ? parseLrc(best.syncedLyrics) : [];
  const hasRealLines = parsedLines.some((l) => l.text && l.text.trim());

  const result = best && hasRealLines
    ? {
        found: true,
        trackName: best.trackName || parsed.track || parsed.full,
        artistName: best.artistName || parsed.artist || '',
        trackDuration: Number.isFinite(best.duration) ? best.duration : 0,
        lines: parsedLines
      }
    : { found: false, lines: [] };

  if (lyricsCache.size >= LYRICS_CACHE_MAX) {
    const oldestKey = lyricsCache.keys().next().value;
    lyricsCache.delete(oldestKey);
  }
  lyricsCache.set(key, result);
  return result;
}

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
          const dataUrl = await fetchAudioDataUrl(message.word || '', message.audioUrl || '', message.lang || 'en');
          sendResponse({ ok: true, data: { dataUrl } });
          break;
        }
        case 'SEARCH_WORD_IMAGES': {
          const urls = await searchWordImages(message.word || '');
          sendResponse({ ok: true, data: { urls } });
          break;
        }
        case 'FETCH_LYRICS': {
          const data = await fetchSyncedLyrics(
            message.title || '',
            message.duration || 0,
            message.channelName || ''
          );
          sendResponse({ ok: true, data });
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
        case 'SAVE_READING_WORD': {
          const p = message.payload || {};
          const data = await createAnkiCard({
            word: p.text || '',
            thaiTranslation: p.translation || '',
            phonetic: p.phonetic || '',
            partOfSpeech: p.partOfSpeech || '',
            englishDefinition: p.definition || '',
            detectedLang: p.detectedLang || '',
            germanArticle: p.germanArticle || '',
            germanPlural: p.germanPlural || '',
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

  const isSingleWord = !/\s/.test(trimmed) && /^[\p{L}'’-]+$/u.test(trimmed);
  const isEnglishWord = isSingleWord && isAsciiEnglishWord(trimmed);
  const maybeGerman = isSingleWord && hasGermanChars(trimmed);

  const trPromise = translateGoogleRich(trimmed, targetLang, maybeGerman ? 'de' : 'auto');

  const dictPromise = isEnglishWord && !maybeGerman
    ? lookupEnglishDict(trimmed).catch(() => null)
    : maybeGerman
      ? lookupGermanWiktionary(trimmed).catch(() => null)
      : Promise.resolve(null);

  let [tr, dict] = await Promise.all([trPromise, dictPromise]);
  if (!dict && isSingleWord && (tr.detectedLang === 'de' || isEnglishWord)) {
    const deDict = await lookupGermanWiktionary(trimmed).catch(() => null);
    if (deDict) {
      dict = deDict;
      if (tr.detectedLang !== 'de') {
        const deTr = await translateGoogleRich(trimmed, targetLang, 'de');
        if (deTr.translation) tr = { ...deTr, detectedLang: 'de' };
      }
    }
  }

  const isGerman = maybeGerman || tr.detectedLang === 'de' || Boolean(dict?.germanArticle);
  const rawPos = dict?.partOfSpeech || tr.partOfSpeech || '';
  const germanArticle = dict?.germanArticle || '';
  const phoneticParts = [];
  if (germanArticle) phoneticParts.push(`${germanArticle} ${trimmed}`);
  if (dict?.phonetic) phoneticParts.push(dict.phonetic);
  else if (tr.romanization && !isGerman) phoneticParts.push(tr.romanization);

  const result = {
    text: trimmed,
    targetLang,
    detectedLang: isGerman ? 'de' : (tr.detectedLang || (isEnglishWord ? 'en' : 'auto')),
    germanArticle,
    translation: tr.translation || '',
    partOfSpeech: rawPos,
    posShort: formatPosShort(rawPos),
    phonetic: phoneticParts.join(' · '),
    audioUrl: dict?.audioUrl || '',
    definition: dict?.englishDefinition || dict?.definition || '',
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
