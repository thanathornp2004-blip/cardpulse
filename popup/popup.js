// SubMine Popup Script — manages settings, AnkiConnect verification, and test card creation.

const optEnabled = document.getElementById('optEnabled');
const optAutoPause = document.getElementById('optAutoPause');
const optScreenshot = document.getElementById('optScreenshot');
const inputAnkiUrl = document.getElementById('inputAnkiUrl');
const selectDeck = document.getElementById('selectDeck');
const selectModel = document.getElementById('selectModel');
const ankiBadge = document.getElementById('ankiBadge');
const btnCheckAnki = document.getElementById('btnCheckAnki');
const btnTestCard = document.getElementById('btnTestCard');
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
  await sendMessage({
    type: 'SAVE_SETTINGS',
    payload: {
      enabled: optEnabled.checked,
      autoPause: optAutoPause.checked,
      includeScreenshot: optScreenshot.checked,
      ankiUrl: inputAnkiUrl.value.trim() || 'http://127.0.0.1:8765',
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
    return true;
  }

  setBadge('err', 'ยังไม่เชื่อมต่อ');
  setStatus(res.error || 'เชื่อมต่อ AnkiConnect ไม่ได้', 'err');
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
      setStatus(
        `✓ ส่งการ์ดทดสอบลง Deck "${res.data.deckName}" สำเร็จ! (Note #${res.data.noteId})`,
        'ok'
      );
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

  optEnabled.checked = settings.enabled !== false;
  optAutoPause.checked = settings.autoPause !== false;
  optScreenshot.checked = settings.includeScreenshot !== false;
  inputAnkiUrl.value = settings.ankiUrl || 'http://127.0.0.1:8765';

  populateSelect(selectDeck, [settings.deckName || 'Default'], settings.deckName || 'Default');
  populateSelect(selectModel, [settings.modelName || 'Basic'], settings.modelName || 'Basic');

  optEnabled.addEventListener('change', saveCurrentSettings);
  optAutoPause.addEventListener('change', saveCurrentSettings);
  optScreenshot.addEventListener('change', saveCurrentSettings);
  inputAnkiUrl.addEventListener('change', () => checkAnki());
  selectDeck.addEventListener('change', saveCurrentSettings);
  selectModel.addEventListener('change', saveCurrentSettings);
  btnCheckAnki.addEventListener('click', () => checkAnki());
  btnTestCard.addEventListener('click', sendTestCard);

  await checkAnki(settings);
}

init();
