<p align="center">
  <img src="icons/icon-128.png" alt="LingoSub Logo" width="88" height="88" />
</p>

<h1 align="center">LingoSub</h1>

<p align="center">
  <strong>Learn English naturally on YouTube — hover any subtitle word for instant translation, double-click to save it to Anki.</strong>
</p>

<p align="center">
  Chrome / Brave Extension (Manifest V3) • Zero Build Step • Free & Local-First
</p>

---

## The Problem

Watching YouTube in English is one of the best ways to build real-world vocabulary, but the workflow is broken:

1. **Constant context switching** — Every time you hear an unfamiliar word, you have to pause the video, open a dictionary tab, look it up, and lose track of what you were watching.
2. **High friction for Anki flashcards** — Manually copying the word, definition, example sentence, timestamp, and video screenshot into Anki takes so long that most people give up after a few cards.
3. **Cluttered existing tools** — Many subtitle extensions replace YouTube's clean captions with bulky, distracting boxes or lock Anki export behind monthly subscriptions.

## The Solution

**LingoSub** stays out of your way until you need it. It matches the exact look and size of native YouTube subtitles, and gives you a frictionless mining loop:

- **Hover a word** → Video auto-pauses and shows an instant hovercard with **Thai translation**, **English definition**, **IPA phonetics**, **audio pronunciation**, and on-demand **full-sentence translation**.
- **Move your mouse away** → Hovercard closes and the video resumes automatically.
- **Double-click a word** → Instantly creates a rich **Anki flashcard** containing the word, IPA, definitions, highlighted context sentence, a screenshot of the exact video frame, and a clickable YouTube timestamp link.

---

## Demo

> *Demo GIF / walkthrough video coming soon.*

<!--
When your recording is ready, save it as `assets/demo.gif` (or drag-and-drop a video directly into GitHub) and replace the line above with:
![LingoSub Demo](assets/demo.gif)
-->

---

## Features

- **Native-feeling subtitles** — Tight per-line styling that inherits YouTube's caption font size, plus a hover-only mini toolbar to drag position or resize (`A-` / `A+` / reset).
- **Instant Hover-to-Pause** — Auto-pauses on word hover and resumes when you move away.
- **Double-Click to Anki** — Zero accidental exports; sends word, IPA, Thai & English meaning, highlighted sentence, video frame screenshot, and timestamp link directly to Anki.
- **Audio Pronunciation** — Plays real dictionary/TTS audio directly inside YouTube (proxied via the background service worker to avoid YouTube CSP blocks) with browser speech fallback.
- **Customizable AnkiConnect Settings** — Configurable AnkiConnect URL/port (useful if default port `8765` is occupied), target Deck, Note Type, and a one-click test card button.
- **Adapter-Based Architecture** — YouTube logic is isolated in an adapter so other streaming platforms can be added without rewriting the UI or Anki engine.

---

## Installation

### 1. Set up Anki + AnkiConnect
1. Open **Anki** on your computer.
2. Go to **Tools → Add-ons → Get Add-ons...** (`Shift + Cmd + A` on macOS / `Ctrl + Shift + A` on Windows).
3. Enter the AnkiConnect code: `2055492159` and restart Anki.
4. *(Optional)* If port `8765` is already in use on your machine, change `webBindPort` in AnkiConnect's config (e.g., `8766`) and update the URL inside the LingoSub popup.

### 2. Load LingoSub in Chrome or Brave
1. Download or clone this repository.
2. Open `chrome://extensions` (or `brave://extensions`).
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the `lingosub` folder.
5. Open any YouTube video with English subtitles (`CC`) turned on, and hover over a word.

---

## Project Structure

```text
lingosub/
├── manifest.json              # Chrome Extension Manifest V3 config & permissions
├── background.js              # Service worker: translation APIs, audio proxy, AnkiConnect
├── content/
│   ├── adapters/
│   │   └── youtube.js         # YouTube caption observer, playback control & frame capture
│   ├── overlay.js             # Platform-agnostic Shadow DOM subtitle & hovercard UI
│   └── youtube-hide.css       # Visually hides native captions while keeping DOM updates live
├── popup/
│   ├── popup.html             # Extension settings popup
│   ├── popup.css
│   └── popup.js
└── icons/                     # Extension icons (16, 48, 128px)
```

---

## Roadmap

- [x] YouTube hover-to-pause & instant Thai/English dictionary
- [x] Double-click Anki flashcard export with video frame screenshot & timestamp
- [x] Draggable & resizable native-style subtitle overlay
- [ ] Add streaming platform adapters (Netflix, Crunchyroll)
- [ ] Support additional target languages beyond Thai
- [ ] Keyboard shortcuts for quick navigation & card saving

---

## License

MIT
