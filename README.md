# ⚡ CardPulse — Instant Video & Web Reading Translator → Anki

> **English** | [ภาษาไทย](README.th.md)

![CardPulse Preview](assets/demo-preview.svg)

**CardPulse** is a fast, zero-lag Chrome/Brave Extension (Manifest V3, zero build step) for effortless language immersion. Whether you're **watching YouTube/anime** or **reading articles on the web**, hover or highlight any unknown word to see its instant translation, Part of Speech (`Run (V)`), IPA, and audio — then **double-click** to turn it into an Anki flashcard with full sentence context.

---

## ✨ Features

- **🎬 Video Subtitles Mode (YouTube, Miruro, Cinejoy, Watched):**
  - Hover any subtitle word → auto-pauses video + shows translation, IPA, English definition, word image preview, and audio. Move cursor away → resumes playback automatically.
  - Draggable & resizable native-feel subtitle bar.
- **📖 Web Reading Mode (Any Website):**
  - Highlight any word or phrase → instant floating translation card at the upper-right of your selection (auto light/dark theme in isolated Shadow DOM).
  - Compact Part of Speech badge (`Run (V)`), IPA, audio pronunciation, and quick `TH / EN` switcher.
  - Hovering the card keeps it open; **double-click** saves straight to Anki (or `Option/Alt + T` shortcut).
- **🃏 Unified AnkiConnect + Offline Queue:**
  - Works out of the box with AnkiConnect (`http://127.0.0.1:8765`).
  - **Works even when Anki is closed:** Automatically saves cards to an offline queue and syncs later — or export as `.txt` anytime.
- **⚡ Zero-Lag Architecture:**
  - In-memory LRU caching for repeated lookups & audio, lazy Shadow DOM creation, and site-scoped video adapters.
- **🌐 Bilingual Popup (`EN / TH`):**
  - English by default with a 1-click `EN / TH` toggle in the popup header.

---

## 🚀 Quick Install

### Option 1: Chrome Web Store *(Coming Soon)*
> Ready-to-upload package is generated at `dist/cardpulse-v1.0.0.zip`.

### Option 2: Load Unpacked (Chrome / Brave / Edge)
1. Download or clone this repository:
   ```bash
   git clone https://github.com/thanathornp2004-blip/cardpulse.git
   ```
2. Open `chrome://extensions` (or `brave://extensions`) and enable **Developer mode**.
3. Click **Load unpacked** and select the `cardpulse/` folder.

### AnkiConnect Setup (Optional)
1. In Anki, install **AnkiConnect** (add-on code: `2055492159`) and restart Anki.
2. Open the **CardPulse** popup → click **Check** → select your Deck & Note Type.

### Optional: Free Local Neural AI Voice (`edge-tts`)
CardPulse uses your browser's built-in voice by default. For an ultra-natural free Neural AI female voice (`en-US-AvaNeural`, no API key required):
```bash
pip install edge-tts
python3 tts_server.py
```

---

## 🔒 Privacy
CardPulse does not collect, track, or sell any user data. See [PRIVACY.md](PRIVACY.md) for full details.

## 📄 License
MIT License — free to use, modify, and share.
