const countLabel = document.getElementById('countLabel');
const flashcardEl = document.getElementById('flashcard');
const controlsEl = document.getElementById('controls');
const btnPrev = document.getElementById('btnPrev');
const btnFlip = document.getElementById('btnFlip');
const btnNext = document.getElementById('btnNext');
const wordListEl = document.getElementById('wordList');

let words = [];
let idx = 0;
let flipped = false;

function esc(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderCard() {
  countLabel.textContent = `${words.length} saved word${words.length === 1 ? '' : 's'}`;
  if (!words.length) {
    controlsEl.hidden = true;
    flashcardEl.innerHTML = '<div class="muted">No saved words yet. Highlight any word and double-click to save!</div>';
    return;
  }
  controlsEl.hidden = false;
  if (idx >= words.length) idx = 0;
  if (idx < 0) idx = words.length - 1;
  const w = words[idx];
  const pos = w.posShort ? `<span class="pos">(${esc(w.posShort)})</span>` : '';
  const phonetic = w.phonetic ? `<div class="phonetic">${esc(w.phonetic)}</div>` : '';
  const sentence = w.sentence ? `<div class="sentence">${esc(w.sentence)}</div>` : '';
  const back = flipped
    ? `<div class="back">
         <div class="translation">${esc(w.translation || '—')}</div>
         ${w.definition ? `<div class="muted" style="margin-top:6px;">${esc(w.definition)}</div>` : ''}
       </div>`
    : `<div class="muted" style="margin-top:16px;font-size:12px;">Card ${idx + 1} / ${words.length} — tap to reveal</div>`;

  flashcardEl.innerHTML = `<div><span class="word">${esc(w.word)}</span>${pos}</div>${phonetic}${sentence}${back}`;
}

function renderList() {
  wordListEl.innerHTML = words
    .map(
      (w, i) => `
      <div class="item">
        <div>
          <span class="item-word">${esc(w.word)} ${w.posShort ? `(${esc(w.posShort)})` : ''}</span>
          <span class="item-tr"> · ${esc(w.translation)}</span>
        </div>
        <div style="display:flex;gap:6px;">
          <button data-jump="${i}" style="padding:4px 8px;font-size:11px;">Study</button>
          <button data-del="${esc(w.id)}" style="padding:4px 8px;font-size:11px;">Delete</button>
        </div>
      </div>`
    )
    .join('');

  wordListEl.querySelectorAll('[data-jump]').forEach((btn) => {
    btn.addEventListener('click', () => {
      idx = Number(btn.getAttribute('data-jump'));
      flipped = false;
      renderCard();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  wordListEl.querySelectorAll('[data-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-del');
      const res = await chrome.runtime.sendMessage({ type: 'WORD_BANK_DELETE', payload: { id } });
      if (res?.ok) {
        words = res.data || [];
        flipped = false;
        renderCard();
        renderList();
      }
    });
  });
}

flashcardEl.addEventListener('click', () => {
  if (!words.length) return;
  flipped = !flipped;
  renderCard();
});

btnFlip.addEventListener('click', () => {
  flipped = !flipped;
  renderCard();
});

btnNext.addEventListener('click', () => {
  idx = (idx + 1) % words.length;
  flipped = false;
  renderCard();
});

btnPrev.addEventListener('click', () => {
  idx = (idx - 1 + words.length) % words.length;
  flipped = false;
  renderCard();
});

document.addEventListener('keydown', (e) => {
  if (!words.length) return;
  if (e.code === 'Space') {
    e.preventDefault();
    flipped = !flipped;
    renderCard();
  } else if (e.key === 'ArrowRight') {
    idx = (idx + 1) % words.length;
    flipped = false;
    renderCard();
  } else if (e.key === 'ArrowLeft') {
    idx = (idx - 1 + words.length) % words.length;
    flipped = false;
    renderCard();
  }
});

(async () => {
  const res = await chrome.runtime.sendMessage({ type: 'WORD_BANK_LIST' });
  words = res?.ok && Array.isArray(res.data) ? res.data : [];
  renderCard();
  renderList();
})();
