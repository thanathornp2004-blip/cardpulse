// CardPulse Popup Script — EN/TH i18n, AnkiConnect verification, offline queue & settings.

const optEnabled = document.getElementById('optEnabled');
const optReadingEnabled = document.getElementById('optReadingEnabled');
const optAutoPause = document.getElementById('optAutoPause');
const btnUiLang = document.getElementById('btnUiLang');
const btnOpenReview = document.getElementById('btnOpenReview');
const selectAiProvider = document.getElementById('selectAiProvider');
const inputAiKey = document.getElementById('inputAiKey');
const selectImageMode = document.getElementById('selectImageMode');

const I18N = {
  en: {
    subtitle: 'Video & Reading → Anki',
    badgeIdle: 'Checking',
    videoTitle: 'Video Subtitles Mode',
    videoDesc: 'Hover subtitles to pause & translate',
    readingTitle: 'Web Reading Mode',
    readingDesc: 'Highlight any text to translate & save',
    autoPauseTitle: 'Auto-pause video on hover',
    autoPauseDesc: 'Resumes automatically when cursor leaves',
    imageModeLabel: 'Anki Card Image (Video)',
    imgWord: 'Word Image (Recommended)',
    imgScreenshot: 'Video Frame Screenshot',
    imgNone: 'No Image',
    checkBtn: 'Check',
    testCardBtn: 'Send Test Card',
    syncBtn: 'Sync',
    exportBtn: 'Export .txt',
    footerLeft: 'Hover / Highlight = Translate',
    footerRight: 'Double-click = Save to Anki'
  },
  th: {
    subtitle: 'ดูคลิป & อ่านเว็บ → Anki',
    badgeIdle: 'รอตรวจสอบ',
    videoTitle: 'โหมดซับวิดีโอ',
    videoDesc: 'ชี้คำบนซับเพื่อหยุดและแปลทันที',
    readingTitle: 'โหมดอ่านเว็บ (ไฮไลต์แปล)',
    readingDesc: 'ไฮไลต์ข้อความเพื่อแปล + ดับเบิลคลิกเก็บคำ',
    autoPauseTitle: 'หยุดวิดีโออัตโนมัติเมื่อชี้คำ',
    autoPauseDesc: 'เล่นต่อทันทีเมื่อเลื่อนเมาส์ออก',
    imageModeLabel: 'รูปภาพในการ์ด Anki (วิดีโอ)',
    imgWord: 'หารูปจากคำศัพท์ (แนะนำ)',
    imgScreenshot: 'แคปฉากจากวิดีโอ',
    imgNone: 'ไม่แนบรูป',
    checkBtn: 'เช็กการเชื่อมต่อ',
    testCardBtn: 'ทดสอบส่งการ์ดตัวอย่าง',
    syncBtn: 'ซิงก์เลย',
    exportBtn: 'Export .txt',
    footerLeft: 'ชี้ / ไฮไลต์ = แปล',
    footerRight: 'Double-click = ส่งเข้า Anki'
  }
};

let currentUiLang = 'en';

function applyUiLang(lang) {
  currentUiLang = lang === 'th' ? 'th' : 'en';
  const dict = I18N[currentUiLang];
  document.documentElement.lang = currentUiLang;
  if (btnUiLang) btnUiLang.textContent = currentUiLang.toUpperCase();
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (dict[key]) el.textContent = dict[key];
  });
}
const inputAnkiUrl = document.getElementById('inputAnkiUrl');
const selectDeck = document.getElementById('selectDeck');
const selectModel = document.getElementById('selectModel');
const ankiBadge = document.getElementById('ankiBadge');
const btnCheckAnki = document.getElementById('btnCheckAnki');
const btnTestCard = document.getElementById('btnTestCard');
const queueText = document.getElementById('queueText');
const btnSyncQueue = document.getElementById('btnSyncQueue');
const btnExportQueue = document.getElementById('btnExportQueue');
const statusText = document.getElementById('statusText');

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
      autoPause: optAutoPause.checked,
      imageMode,
      includeScreenshot: imageMode === 'screenshot',
      ankiUrl: inputAnkiUrl.value.trim() || 'http://127.0.0.1:8765',
      uiLang: currentUiLang,
      aiProvider: selectAiProvider ? selectAiProvider.value : 'gemini',
      aiApiKey: inputAiKey ? inputAiKey.value.trim() : '',
      deckName: selectDeck.value,
      modelName: selectModel.value
    }
  });
}

function setBadge(state, label) {
  ankiBadge.className = `badge badge-${state}`;
  const labelEl = ankiBadge.querySelector('.badge-label');
  if (labelEl) {
    labelEl.textContent = label;
  } else {
    ankiBadge.textContent = label;
  }
}

async function refreshQueueStatus() {
  const res = await sendMessage({ type: 'ANKI_QUEUE_STATUS' });
  const count = res.ok && res.data ? res.data.count : 0;
  queueText.textContent = count > 0 ? `คิวรอซิงก์: ${count} การ์ด` : 'คิวรอซิงก์: 0 การ์ด';
  queueText.classList.toggle('has-items', count > 0);
  btnSyncQueue.disabled = count === 0;
  btnExportQueue.disabled = count === 0;
  return count;
}

async function syncQueueNow() {
  btnSyncQueue.disabled = true;
  setStatus('กำลังซิงก์คิวเข้า Anki...');
  try {
    const res = await sendMessage({ type: 'ANKI_SYNC_QUEUE' });
    if (res.ok && res.data) {
      if (res.data.offline) {
        setStatus(`ยังไม่ได้เปิด Anki — คงเหลือในคิว ${res.data.remaining} การ์ด`, 'err');
      } else {
        setStatus(
          `✓ ซิงก์เข้า Anki สำเร็จ ${res.data.synced} การ์ด (คงเหลือ ${res.data.remaining})`,
          'ok'
        );
      }
    } else {
      setStatus(res.error || 'ซิงก์ไม่สำเร็จ', 'err');
    }
  } finally {
    await refreshQueueStatus();
  }
}

async function exportQueue() {
  const res = await sendMessage({ type: 'ANKI_EXPORT_QUEUE' });
  if (!res.ok || !res.data?.count) {
    setStatus('ไม่มีการ์ดในคิวสำหรับ Export', 'err');
    return;
  }
  const blob = new Blob([res.data.tsv], { type: 'text/tab-separated-values;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `lingosub-anki-${new Date().toISOString().slice(0, 10)}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  setStatus(`✓ Export ${res.data.count} การ์ดเป็นไฟล์ .txt แล้ว (นำเข้าใน Anki ได้ทันที)`, 'ok');
}

async function checkAnki(currentSettings = null) {
  setBadge('idle', 'กำลังเชื่อมต่อ...');
  setStatus('');

  const ankiUrl = inputAnkiUrl.value.trim() || 'http://127.0.0.1:8765';
  await saveCurrentSettings();
  const res = await sendMessage({ type: 'ANKI_CHECK', ankiUrl });
  if (res.ok && res.data?.connected) {
    setBadge('ok', `พร้อมใช้งาน v${res.data.version}`);

    const preferredDeck = currentSettings?.deckName || selectDeck.value || 'Default';
    const preferredModel = currentSettings?.modelName || selectModel.value || 'Basic';

    populateSelect(selectDeck, res.data.decks || [], preferredDeck);
    populateSelect(selectModel, res.data.models || [], preferredModel);
    await saveCurrentSettings();
    if (res.data.syncedFromQueue > 0) {
      setStatus(`✓ ซิงก์การ์ดค้างส่งเข้า Anki อัตโนมัติ ${res.data.syncedFromQueue} การ์ด`, 'ok');
    }
    await refreshQueueStatus();
    return true;
  }

  setBadge('err', 'โหมดออฟไลน์ (เก็บคิว)');
  setStatus('ยังไม่เปิด Anki — กดส่งการ์ดได้ปกติ ระบบจะเก็บคิวรอซิงก์ให้อัตโนมัติ', 'err');
  await refreshQueueStatus();
  return false;
}

async function sendTestCard() {
  btnTestCard.disabled = true;
  btnTestCard.textContent = 'กำลังส่งการ์ดตัวอย่าง...';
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
        videoTitle: 'LingoSub Connection Test',
        videoUrl: 'https://www.youtube.com/',
        deckName: selectDeck.value,
        modelName: selectModel.value,
        tags: ['lingosub', 'test']
      }
    });

    if (res.ok) {
      if (res.data?.queued) {
        setStatus(
          `✓ ยังไม่ได้เปิด Anki — เก็บการ์ดทดสอบลงคิวรอซิงก์แล้ว (${res.data.queueLength} การ์ด)`,
          'ok'
        );
      } else {
        setStatus(
          `✓ ส่งการ์ดทดสอบลง Deck "${res.data.deckName}" สำเร็จ! (Note #${res.data.noteId})`,
          'ok'
        );
      }
      await refreshQueueStatus();
    } else {
      setStatus(res.error || 'ส่งการ์ดทดสอบไม่สำเร็จ', 'err');
    }
  } finally {
    btnTestCard.disabled = false;
    btnTestCard.textContent = 'ทดสอบส่งการ์ดตัวอย่างเข้า Anki';
  }
}

async function init() {
  const res = await sendMessage({ type: 'GET_SETTINGS' });
  const settings = res.ok && res.data ? res.data : {};

  applyUiLang(settings.uiLang || 'en');
  optEnabled.checked = settings.enabled !== false;
  if (optReadingEnabled) optReadingEnabled.checked = settings.readingEnabled !== false;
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
  if (selectAiProvider) selectAiProvider.value = settings.aiProvider || 'gemini';
  if (inputAiKey) inputAiKey.value = settings.aiApiKey || '';
  if (selectAiProvider) selectAiProvider.addEventListener('change', saveCurrentSettings);
  if (inputAiKey) inputAiKey.addEventListener('change', saveCurrentSettings);
  if (btnOpenReview) {
    btnOpenReview.addEventListener('click', () => {
      chrome.tabs.create({ url: chrome.runtime.getURL('review/review.html') });
    });
  }

  optEnabled.addEventListener('change', saveCurrentSettings);
  if (optReadingEnabled) optReadingEnabled.addEventListener('change', saveCurrentSettings);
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
