# Chrome Web Store Listing — CardPulse

## Extension Name
`CardPulse — Instant Video & Reading Translator → Anki`

## Short Description (max 132 chars)
`Hover video subtitles or highlight any webpage text to translate instantly with Part of Speech and double-click to create Anki cards.`

## Category
`Education` / `Productivity`

## Detailed Description
Stop pausing videos and copy-pasting unknown words into Anki.

CardPulse combines two seamless immersion modes in one lightweight, zero-lag extension:

1. Video Subtitles Mode (YouTube & Streaming Sites)
- Hover any word in the subtitle to auto-pause and see instant translation, IPA, English definition, word image preview, and audio.
- Move your mouse away and playback resumes automatically.
- Double-click any word to send a rich flashcard straight to Anki.

2. Web Reading Mode (All Websites)
- Highlight any word or phrase while reading articles, docs, or news.
- A clean floating card appears at the upper-right of your selection with compact Part of Speech (e.g. Run (V)), IPA, audio, and quick TH/EN toggle.
- Double-click the card to save to Anki with the surrounding sentence automatically captured for context.

3. Works Even Without Anki Open
- Built-in offline queue automatically stores cards when Anki is closed and syncs when you open Anki — or export your words as .txt anytime.

Privacy-first: Zero tracking, zero ads, open source.

## Permission Justifications (for Chrome Web Store Review)
- `storage`: Stores user preferences (Video/Reading mode toggles, UI language, AnkiConnect URL, Deck/Note Type) and the local offline flashcard queue.
- `alarms`: Periodically checks and syncs queued offline flashcards to local AnkiConnect when Anki is open.
- `host_permissions`:
  - `translate.googleapis.com`, `api.mymemory.translated.net`, `api.dictionaryapi.dev`: Fetches translations, Part of Speech, IPA phonetics, and dictionary definitions for hovered/highlighted text.
  - `api.openverse.org`, `en.wikipedia.org`, `commons.wikimedia.org`, `upload.wikimedia.org`, `thumb.wikimedia.org`: Fetches optional word reference images for video flashcards.
  - `http://127.0.0.1/*`, `http://localhost/*`: Connects to the user's local AnkiConnect add-on (and optional local TTS server) to create Anki flashcards.
