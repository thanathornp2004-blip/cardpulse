// CardPulse Popup Script — Clean 2-tab UX, full EN/TH i18n, AnkiConnect & offline queue.

const optEnabled = document.getElementById('optEnabled');
const optReadingEnabled = document.getElementById('optReadingEnabled');
const optDuolingoEnabled = document.getElementById('optDuolingoEnabled');
const optAutoPause = document.getElementById('optAutoPause');
const btnUiLang = document.getElementById('btnUiLang');
const selectImageMode = document.getElementById('selectImageMode');
const inputAnkiUrl = document.getElementById('inputAnkiUrl');
const selectDeck = document.getElementById('selectDeck');
const selectModel = document.getElementById('selectModel');
const ankiBadge = document.getElementById('ankiBadge');
const btnCheckAnki = document.getElementById('btnCheckAnki');
const btnTestCard = document.getElementById('btnTestCard');
const queueText = document.getElementById('queueText');
const tabQueuePill = document.getElementById('tabQueuePill');
const btnSyncQueue = document.getElementById('btnSyncQueue');
const btnExportQueue = document.getElementById('btnExportQueue');
const statusText = document.getElementById('statusText');

const tabs = document.querySelectorAll('.tab');
const paneModes = document.getElementById('paneModes');
const paneAnki = document.getElementById('paneAnki');

const I18N = {
  en: {
    badgeIdle: 'Checking',
    badgeConnected: 'Anki On',
    badgeOffline: 'Offline',
    tabModes: 'Modes',
    tabAnki: 'Anki Setup',
    videoTitle: 'Video & Music Subtitles',
    videoDesc: 'YouTube CC + auto lyrics for songs',
    readingTitle: 'Web Reading Mode',
    readingDesc: 'Highlight any webpage text to translate',
    duolingoTitle: 'Duolingo Mode (Deutsch)',
    duolingoDesc: 'Hover words for der/die/das + plural → Anki',
    autoPauseTitle: 'Auto-pause video when hovering a word',
    guideTitle: 'Quick Guide',
    guideKey1: 'Hover / Highlight',
    guideVal1: 'Translate + PoS + audio',
    guideKey2: 'Double-click',
    guideVal2: 'Save flashcard to Anki',
    guideVal3: 'Fine-tune song lyrics sync',
    imageModeLabel: 'Card Image (Video)',
    imgWord: 'Word Image (Recommended)',
    imgScreenshot: 'Video Frame Screenshot',
    imgNone: 'No Image',
    checkBtn: 'Check',
    testCardBtn: 'Send Test Card',
    sendingTest: 'Sending...',
    syncBtn: 'Sync',
    exportBtn: 'Export .txt',
    queueLabel: (n) => `Offline queue: ${n} card${n === 1 ? '' : 's'}`,
    syncing: 'Syncing queue to Anki...',
    syncOffline: (rem) => `Anki is closed — ${rem} card(s) still queued`,
    syncDone: (s, rem) => `✓ Synced ${s} card(s) to Anki (${rem} left)`,
    syncFail: 'Sync failed',
    exportEmpty: 'No queued cards to export',
    exportDone: (n) => `✓ Exported ${n} card(s) to .txt`,
    ankiOfflineNote: 'Anki is closed — cards will be queued automatically.',
    ankiAutoSynced: (n) => `✓ Auto-synced ${n} queued card(s) to Anki`,
    testQueued: (n) => `✓ Anki closed — test card queued (${n} in queue)`,
    testSent: (deck, id) => `✓ Sent test card to "${deck}" (Note #${id})`,
    testFail: 'Failed to send test card'
  },
  th: {
    badgeIdle: 'กำลังเช็ก',
    badgeConnected: 'Anki พร้อม',
    badgeOffline: 'ออฟไลน์',
    tabModes: 'ใช้งาน',
    tabAnki: 'ตั้งค่า Anki',
    videoTitle: 'โหมดซับวิดีโอ & เพลง',
    videoDesc: 'ซับ YouTube + ดึงเนื้อเพลงอัตโนมัติ',
    readingTitle: 'โหมดอ่านเว็บ',
    readingDesc: 'ไฮไลต์ข้อความบนเว็บเพื่อแปลทันที',
    duolingoTitle: 'โหมด Duolingo (เยอรมัน)',
    duolingoDesc: 'ชี้คำดูเพศ der/die/das + พหูพจน์ → Anki',
    autoPauseTitle: 'หยุดวิดีโออัตโนมัติเมื่อชี้คำศัพท์',
    guideTitle: 'วิธีใช้งานด่วน',
    guideKey1: 'ชี้คำ / ไฮไลต์',
    guideVal1: 'แปลทันที + ชนิดคำ + เสียงอ่าน',
    guideKey2: 'ดับเบิลคลิก',
    guideVal2: 'บันทึกการ์ดเข้า Anki',
    guideVal3: 'ปรับจังหวะเนื้อเพลงบนแถบซับ',
    imageModeLabel: 'รูปภาพในการ์ด (วิดีโอ)',
    imgWord: 'หารูปจากคำศัพท์ (แนะนำ)',
    imgScreenshot: 'แคปฉากจากวิดีโอ',
    imgNone: 'ไม่แนบรูป',
    checkBtn: 'เช็กการเชื่อมต่อ',
    testCardBtn: 'ทดสอบส่งการ์ดตัวอย่าง',
    sendingTest: 'กำลังส่ง...',
    syncBtn: 'ซิงก์เลย',
    exportBtn: 'Export .txt',
    queueLabel: (n) => `คิวรอซิงก์: ${n} การ์ด`,
    syncing: 'กำลังซิงก์คิวเข้า Anki...',
    syncOffline: (rem) => `ยังไม่ได้เปิด Anki — เหลือในคิว ${rem} การ์ด`,
    syncDone: (s, rem) => `✓ ซิงก์เข้า Anki สำเร็จ ${s} การ์ด (เหลือ ${rem})`,
    syncFail: 'ซิงก์ไม่สำเร็จ',
    exportEmpty: 'ไม่มีการ์ดในคิวสำหรับ Export',
    exportDone: (n) => `✓ Export ${n} การ์ดเป็นไฟล์ .txt แล้ว`,
    ankiOfflineNote: 'ยังไม่เปิด Anki — กดเก็บคำได้ปกติ ระบบจะเก็บคิวรอซิงก์ให้',
    ankiAutoSynced: (n) => `✓ ซิงก์การ์ดค้างส่งเข้า Anki อัตโนมัติ ${n} การ์ด`,
    testQueued: (n) => `✓ ยังไม่ได้เปิด Anki — เก็บการ์ดทดสอบลงคิวแล้ว (${n} การ์ด)`,
    testSent: (deck, id) => `✓ ส่งการ์ดทดสอบลง Deck "${deck}" สำเร็จ! (#${id})`,
    testFail: 'ส่งการ์ดทดสอบไม่สำเร็จ'
  }
};

let currentUiLang = 'en';
let lastBadgeState = 'idle';
let lastQueueCount = 0;

function t(key, ...args) {
  const dict = I18N[currentUiLang] || I18N.en;
  const val = dict[key];
  return typeof val === 'function' ? val(...args) : val || key;
}

function setBadge(state, customLabel = null) {
  lastBadgeState = state;
  ankiBadge.className = `badge badge-${state}`;
  const labelEl = ankiBadge.querySelector('.badge-label');
  const text =
    customLabel ||
    (state === 'ok' ? t('badgeConnected') : state === 'err' ? t('badgeOffline') : t('badgeIdle'));
  if (labelEl) labelEl.textContent = text;
}

function updateQueueUI(count) {
  lastQueueCount = count;
  queueText.textContent = t('queueLabel', count);
  queueText.classList.toggle('has-items', count > 0);
  btnSyncQueue.disabled = count === 0;
  btnExportQueue.disabled = count === 0;
  if (tabQueuePill) {
    tabQueuePill.hidden = count === 0;
    tabQueuePill.textContent = String(count);
  }
}

function applyUiLang(lang) {
  currentUiLang = lang === 'th' ? 'th' : 'en';
  const dict = I18N[currentUiLang];
  document.documentElement.lang = currentUiLang;
  if (btnUiLang) btnUiLang.textContent = currentUiLang.toUpperCase();
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (typeof dict[key] === 'string') el.textContent = dict[key];
  });
  setBadge(lastBadgeState);
  updateQueueUI(lastQueueCount);
}

function switchTab(tabName) {
  tabs.forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  paneModes.classList.toggle('is-active', tabName === 'modes');
  paneAnki.classList.toggle('is-active', tabName === 'anki');
}

tabs.forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

async function sendMessage(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(response || { ok: false, error: 'No response' });
    });
  });
}

function setStatus(text, type = '') {
  statusText.textContent = text;
  statusText.className = type ? `status is-${type}` : 'status';
}

function populateSelect(selectEl, items, selectedValue) {
  selectEl.textContent = '';
  const unique = Array.from(new Set(items.length ? items : [selectedValue || 'Default']));
  if (selectedValue && !unique.includes(selectedValue)) {
    unique.unshift(selectedValue);
  }
  for (const item of unique) {
    const opt = document.createElement('option');
    opt.value = item;
    opt.textContent = item;
    if (item === selectedValue) opt.selected = true;
    selectEl.appendChild(opt);
  }
}

async function saveCurrentSettings() {
  const imageMode = selectImageMode.value || 'word';
  await sendMessage({
    type: 'SAVE_SETTINGS',
    payload: {
      enabled: optEnabled.checked,
      readingEnabled: optReadingEnabled ? optReadingEnabled.checked : true,
      duolingoEnabled: optDuolingoEnabled ? optDuolingoEnabled.checked : true,
      autoPause: optAutoPause.checked,
      imageMode,
      includeScreenshot: imageMode === 'screenshot',
      ankiUrl: inputAnkiUrl.value.trim() || 'http://127.0.0.1:8765',
      uiLang: currentUiLang,
      deckName: selectDeck.value,
      modelName: selectModel.value
    }
  });
}

async function refreshQueueStatus() {
  const res = await sendMessage({ type: 'ANKI_QUEUE_STATUS' });
  const count = res.ok && res.data ? res.data.count : 0;
  updateQueueUI(count);
  return count;
}

async function syncQueueNow() {
  btnSyncQueue.disabled = true;
  setStatus(t('syncing'));
  try {
    const res = await sendMessage({ type: 'ANKI_SYNC_QUEUE' });
    if (res.ok && res.data) {
      if (res.data.offline) {
        setStatus(t('syncOffline', res.data.remaining), 'err');
      } else {
        setStatus(t('syncDone', res.data.synced, res.data.remaining), 'ok');
      }
    } else {
      setStatus(res.error || t('syncFail'), 'err');
    }
  } finally {
    await refreshQueueStatus();
  }
}

async function exportQueue() {
  const res = await sendMessage({ type: 'ANKI_EXPORT_QUEUE' });
  if (!res.ok || !res.data?.count) {
    setStatus(t('exportEmpty'), 'err');
    return;
  }
  const blob = new Blob([res.data.tsv], { type: 'text/tab-separated-values;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `cardpulse-anki-${new Date().toISOString().slice(0, 10)}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  setStatus(t('exportDone', res.data.count), 'ok');
}

async function checkAnki(currentSettings = null) {
  setBadge('idle');
  setStatus('');

  const ankiUrl = inputAnkiUrl.value.trim() || 'http://127.0.0.1:8765';
  await saveCurrentSettings();
  const res = await sendMessage({ type: 'ANKI_CHECK', ankiUrl });
  if (res.ok && res.data?.connected) {
    setBadge('ok');

    const preferredDeck = currentSettings?.deckName || selectDeck.value || 'Default';
    const preferredModel = currentSettings?.modelName || selectModel.value || 'Basic';

    populateSelect(selectDeck, res.data.decks || [], preferredDeck);
    populateSelect(selectModel, res.data.models || [], preferredModel);
    await saveCurrentSettings();
    if (res.data.syncedFromQueue > 0) {
      setStatus(t('ankiAutoSynced', res.data.syncedFromQueue), 'ok');
    }
    await refreshQueueStatus();
    return true;
  }

  setBadge('err');
  setStatus(t('ankiOfflineNote'), 'err');
  await refreshQueueStatus();
  return false;
}

async function sendTestCard() {
  btnTestCard.disabled = true;
  btnTestCard.textContent = t('sendingTest');
  setStatus('');

  try {
    const res = await sendMessage({
      type: 'ANKI_ADD_CARD',
      payload: {
        word: 'serendipity',
        phonetic: '/ˌsɛr.ənˈdɪp.ɪ.ti/',
        partOfSpeech: 'noun',
        thaiTranslation: 'ความบังเอิญที่โชคดี',
        englishDefinition: 'The occurrence of finding valuable or agreeable things not sought for.',
        sentence: 'Finding that little ramen shop in Tokyo was pure serendipity.',
        sentenceTranslation: 'การเจอร้านราเม็งเล็กๆ แห่งนั้นในโตเกียวเป็นความบังเอิญที่โชคดีจริงๆ',
        videoTitle: 'CardPulse Connection Test',
        videoUrl: 'https://www.youtube.com/',
        deckName: selectDeck.value,
        modelName: selectModel.value,
        tags: ['cardpulse', 'test']
      }
    });

    if (res.ok) {
      if (res.data?.queued) {
        setStatus(t('testQueued', res.data.queueLength), 'ok');
      } else {
        setStatus(t('testSent', res.data.deckName, res.data.noteId), 'ok');
      }
      await refreshQueueStatus();
    } else {
      setStatus(res.error || t('testFail'), 'err');
    }
  } finally {
    btnTestCard.disabled = false;
    btnTestCard.textContent = t('testCardBtn');
  }
}

async function init() {
  const res = await sendMessage({ type: 'GET_SETTINGS' });
  const settings = res.ok && res.data ? res.data : {};

  applyUiLang(settings.uiLang || 'en');
  optEnabled.checked = settings.enabled !== false;
  if (optReadingEnabled) optReadingEnabled.checked = settings.readingEnabled !== false;
  if (optDuolingoEnabled) optDuolingoEnabled.checked = settings.duolingoEnabled !== false;
  optAutoPause.checked = settings.autoPause !== false;
  selectImageMode.value =
    settings.imageMode || (settings.includeScreenshot === false ? 'none' : 'word');
  inputAnkiUrl.value = settings.ankiUrl || 'http://127.0.0.1:8765';

  populateSelect(selectDeck, [settings.deckName || 'Default'], settings.deckName || 'Default');
  populateSelect(selectModel, [settings.modelName || 'Basic'], settings.modelName || 'Basic');

  if (btnUiLang) {
    btnUiLang.addEventListener('click', () => {
      applyUiLang(currentUiLang === 'en' ? 'th' : 'en');
      saveCurrentSettings();
    });
  }
  optEnabled.addEventListener('change', saveCurrentSettings);
  if (optReadingEnabled) optReadingEnabled.addEventListener('change', saveCurrentSettings);
  if (optDuolingoEnabled) optDuolingoEnabled.addEventListener('change', saveCurrentSettings);
  optAutoPause.addEventListener('change', saveCurrentSettings);
  selectImageMode.addEventListener('change', saveCurrentSettings);
  inputAnkiUrl.addEventListener('change', () => checkAnki());
  selectDeck.addEventListener('change', saveCurrentSettings);
  selectModel.addEventListener('change', saveCurrentSettings);
  btnCheckAnki.addEventListener('click', () => checkAnki());
  btnTestCard.addEventListener('click', sendTestCard);
  btnSyncQueue.addEventListener('click', syncQueueNow);
  btnExportQueue.addEventListener('click', exportQueue);

  await refreshQueueStatus();
  await checkAnki(settings);
}

init();
