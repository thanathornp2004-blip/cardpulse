// Universal Streaming Platform Adapter for LingoSub (Cinejoy, Miruro, and HTML5/Vidstack/Artplayer sites)
// Implements the same window.SubMineAdapter interface as content/adapters/youtube.js.

(() => {
  const PLAYER_SELECTORS = [
    '.player-root', // Cinejoy (Svelte player)
    '[class*="vod-player_root"]', // Watched.cx (Next.js CSS Modules player)
    'media-player', // Vidstack (Miruro)
    '[data-media-player]', // Vidstack attr variant
    '.art-video-player', // Artplayer (Miruro / anime players)
    '.plyr', // Plyr
    '.video-js', // Video.js
    '.jwplayer', // JWPlayer
    '.dplayer', // DPlayer
    '.shaka-video-container' // Shaka Player
  ];

  // Ordered from most specific cue elements to container-level subtitle wrappers
  const DOM_CAPTION_SELECTORS = [
    '.lp-subtitle', // Cinejoy active cue
    'media-captions [data-part="cue"]', // Vidstack cue
    '.vds-captions [data-part="cue"]', // Vidstack default theme cue
    '[data-media-captions] [data-part="cue"]',
    'media-captions [part="cue"]',
    '.vds-captions [data-part="cue-display"]',
    '.vds-captions',
    'media-captions',
    '.art-subtitle', // Artplayer
    '.plyr__captions .plyr__caption', // Plyr
    '.plyr__captions',
    '.vjs-text-track-display .vjs-text-track-cue', // Video.js
    '.jw-captions .jw-text-track-cue', // JWPlayer
    '.jw-captions',
    '.dplayer-subtitle', // DPlayer
    '.shaka-text-container' // Shaka
  ];

  function decodeHtmlEntities(str) {
    return str
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'");
  }

  function cleanCaptionText(raw) {
    if (!raw) return '';
    const cleaned = decodeHtmlEntities(
      String(raw)
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/?(?:i|b|u|c|v|ruby|rt|span|font|div|p)\b[^>]*>/gi, '')
        .replace(/<[^>]+>/g, '')
        .replace(/\{\\[^}]*\}/g, '') // ASS/SSA override tags like {\an8}
    );

    const lines = cleaned
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    // Deduplicate consecutive identical lines
    const deduped = [];
    for (const line of lines) {
      if (deduped[deduped.length - 1] !== line) {
        deduped.push(line);
      }
    }
    return deduped.join('\n');
  }

  function getSourceTagFromHost() {
    const host = window.location.hostname.toLowerCase();
    if (host.includes('cinejoy')) return 'cinejoy';
    if (host.includes('miruro')) return 'miruro';
    if (host.includes('watched')) return 'watched';
    return host.replace(/^www\./, '').split('.')[0] || 'streaming';
  }

  class StreamingAdapter {
    constructor() {
      this.observer = null;
      this.pollTimer = null;
      this.rafId = null;
      this.lastText = '';
      this.lastUrl = window.location.href;
      this.observedContainer = null;
      this.boundVideo = null;
      this.boundTracks = new WeakSet();
      this.hiddenTracks = new Set();
      this.onSubtitleCallback = null;
      this.onNavigateCallback = null;
      this.handleCueChange = () => this.scheduleSync();
    }

    getSourceTag() {
      return getSourceTagFromHost();
    }

    getVideo() {
      for (const sel of PLAYER_SELECTORS) {
        const container = document.querySelector(sel);
        if (!container) continue;
        const vid = container.querySelector('video');
        if (vid) return vid;
        if (container.shadowRoot) {
          const shadowVid = container.shadowRoot.querySelector('video');
          if (shadowVid) return shadowVid;
        }
      }

      const videos = Array.from(document.querySelectorAll('video'));
      if (!videos.length) return null;
      if (videos.length === 1) return videos[0];

      // Pick the largest visible video on the page
      let best = videos[0];
      let bestArea = 0;
      for (const v of videos) {
        const r = v.getBoundingClientRect();
        const area = r.width * r.height;
        if (area > bestArea) {
          bestArea = area;
          best = v;
        }
      }
      return best;
    }

    ensurePositioned(el) {
      if (!el || el === document.body || el === document.documentElement) return el;
      const pos = window.getComputedStyle(el).position;
      if (pos === 'static') {
        el.style.position = 'relative';
      }
      return el;
    }

    getPlayerContainer() {
      // In fullscreen mode, mount directly inside the fullscreen element (unless it's the bare <video>)
      const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
      if (fsEl && fsEl.tagName !== 'VIDEO') {
        return this.ensurePositioned(fsEl);
      }

      for (const sel of PLAYER_SELECTORS) {
        const el = document.querySelector(sel);
        if (el) return this.ensurePositioned(el);
      }

      const video = this.getVideo();
      if (!video) return null;

      // Walk up a few levels for a positioned wrapper that frames the video
      const vRect = video.getBoundingClientRect();
      let candidate = video.parentElement;
      let fallback = video.parentElement;
      for (let depth = 0; depth < 4 && candidate && candidate !== document.body; depth++) {
        const style = window.getComputedStyle(candidate);
        const rect = candidate.getBoundingClientRect();
        const wrapsVideo =
          rect.width >= Math.max(200, vRect.width * 0.9) &&
          rect.height >= Math.max(120, vRect.height * 0.9);
        if (wrapsVideo && style.position !== 'static') {
          return candidate;
        }
        if (wrapsVideo && !fallback) {
          fallback = candidate;
        }
        candidate = candidate.parentElement;
      }

      return fallback ? this.ensurePositioned(fallback) : null;
    }

    getVideoMeta() {
      const video = this.getVideo();
      const currentTime = video ? Math.floor(video.currentTime) : 0;
      const heading =
        document.querySelector('h1') ||
        document.querySelector('[class*="title"] h2');
      const rawTitle = (document.title || heading?.textContent || this.getSourceTag())
        .replace(/\s*[-|·•]\s*(Miruro|Cinejoy|Watched).*$/i, '')
        .trim();

      return {
        title: rawTitle || this.getSourceTag(),
        url: window.location.href,
        currentTime,
        sourceTag: this.getSourceTag()
      };
    }

    captureScreenshot() {
      const video = this.getVideo();
      if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
        return null;
      }
      try {
        const maxWidth = 640;
        const scale = Math.min(1, maxWidth / video.videoWidth);
        const width = Math.round(video.videoWidth * scale);
        const height = Math.round(video.videoHeight * scale);
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0, width, height);
        return canvas.toDataURL('image/jpeg', 0.78);
      } catch (_err) {
        // Cross-origin video streams without CORS headers will taint canvas; fail silently.
        return null;
      }
    }

    pause() {
      const video = this.getVideo();
      if (video && !video.paused) {
        video.pause();
        return true;
      }
      return false;
    }

    play() {
      const video = this.getVideo();
      if (video && video.paused) {
        video.play().catch(() => {});
      }
    }

    getNativeFontSize() {
      const player = this.getPlayerContainer();
      if (player) {
        for (const sel of DOM_CAPTION_SELECTORS) {
          const el = player.querySelector(sel);
          if (!el) continue;
          const size = parseFloat(window.getComputedStyle(el).fontSize);
          if (Number.isFinite(size) && size >= 14 && size <= 44) {
            return Math.round(size);
          }
        }
        const rect = player.getBoundingClientRect();
        if (rect.width > 0) {
          return Math.round(Math.max(17, Math.min(28, rect.width * 0.022)));
        }
      }
      return 20;
    }

    isElementRendered(el) {
      if (!el) return false;
      // Ignore our own overlay host
      if (el.closest && el.closest('#submine-overlay-host')) return false;
      const style = window.getComputedStyle(el);
      // Note: Do NOT reject opacity:0 because streaming-hide.css hides native captions via opacity:0
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }

    extractDomElementText(el) {
      // Preserve <br> line breaks when extracting text from DOM caption elements
      const html = el.innerHTML || '';
      if (html && /<br\s*\/?>/i.test(html)) {
        return cleanCaptionText(html);
      }
      return cleanCaptionText(el.innerText || el.textContent || '');
    }

    readFromKnownDom(player) {
      if (!player) return '';

      const roots = [player];
      const mediaCaptions = player.querySelector('media-captions');
      if (mediaCaptions && mediaCaptions.shadowRoot) {
        roots.unshift(mediaCaptions.shadowRoot);
      }

      for (const root of roots) {
        for (const sel of DOM_CAPTION_SELECTORS) {
          const nodes = root.querySelectorAll(sel);
          if (!nodes.length) continue;

          const parts = [];
          for (const node of nodes) {
            if (node.closest && node.closest('[role="dialog"], [role="menu"], button')) continue;
            if (!this.isElementRendered(node)) continue;
            const txt = this.extractDomElementText(node);
            if (txt) parts.push(txt);
          }

          if (parts.length) {
            return cleanCaptionText(parts.join('\n'));
          }
        }
      }

      return '';
    }

    readFromFallbackDom(player) {
      if (!player) return '';
      const playerRect = player.getBoundingClientRect();
      if (playerRect.width <= 0 || playerRect.height <= 0) return '';

      // Generic CSS-module / custom-player subtitle overlay fallback (e.g. watched.cx)
      // Strictly require lower-half, horizontally-centered overlay elements so top-left
      // episode subtitles (e.g. "S1 E1 · Episode Name") are NEVER mistaken for captions.
      const ignoredAncestor =
        '[role="dialog"], [role="menu"], [role="listbox"], button, select, input, label, header, [class*="header" i], [class*="topbar" i], [class*="chrome" i], [class*="control" i], [class*="menu" i], [class*="setting" i], [class*="popover" i], [class*="modal" i], [class*="panel" i]';
      const fallbackNodes = player.querySelectorAll(
        '[class*="subtitle" i], [class*="caption" i], [class*="cue" i]'
      );
      const fallbackParts = [];
      const playerCenterX = playerRect.left + playerRect.width / 2;

      for (const node of fallbackNodes) {
        if (node.closest && node.closest(ignoredAncestor)) continue;
        if (!this.isElementRendered(node)) continue;
        // Skip wrapper nodes if a matching descendant holds the actual text
        if (node.querySelector('[class*="subtitle" i], [class*="caption" i], [class*="cue" i]')) {
          continue;
        }

        const rect = node.getBoundingClientRect();
        // Must be in the lower half of the video player (rejects top title/episode headers)
        if (rect.top < playerRect.top + playerRect.height * 0.45) continue;

        // Must be roughly horizontally centered in the player
        const nodeCenterX = rect.left + rect.width / 2;
        if (Math.abs(nodeCenterX - playerCenterX) > playerRect.width * 0.25) continue;

        const style = window.getComputedStyle(node);
        const isOverlay =
          style.pointerEvents === 'none' ||
          style.position === 'absolute' ||
          (node.parentElement && window.getComputedStyle(node.parentElement).pointerEvents === 'none');
        if (!isOverlay) continue;

        const txt = this.extractDomElementText(node);
        if (!txt || /^(subtitles?|captions?|cc|off|english)$/i.test(txt)) continue;

        if (!node.hasAttribute('data-submine-native-sub')) {
          node.setAttribute('data-submine-native-sub', '1');
        }
        fallbackParts.push(txt);
      }

      return fallbackParts.length ? cleanCaptionText(fallbackParts.join('\n')) : '';
    }

    bindTextTracks(video) {
      if (!video || !video.textTracks) return;
      const attachAll = () => {
        for (let i = 0; i < video.textTracks.length; i++) {
          const track = video.textTracks[i];
          if (!this.boundTracks.has(track)) {
            this.boundTracks.add(track);
            track.addEventListener('cuechange', this.handleCueChange);
          }
        }
      };

      attachAll();
      if (this.boundVideo !== video) {
        this.boundVideo = video;
        video.textTracks.addEventListener('addtrack', attachAll);
        video.textTracks.addEventListener('change', () => this.scheduleSync());
      }
    }

    readFromTextTracks() {
      const video = this.getVideo();
      if (!video || !video.textTracks || video.textTracks.length === 0) return '';

      this.bindTextTracks(video);

      const isActive = document.body.classList.contains('submine-active');
      const tracks = Array.from(video.textTracks).filter(
        (t) => !t.kind || t.kind === 'subtitles' || t.kind === 'captions'
      );

      // Hide browser-rendered native cues by switching showing -> hidden (activeCues & cuechange still fire!)
      for (const track of tracks) {
        if (isActive && track.mode === 'showing') {
          track.mode = 'hidden';
          this.hiddenTracks.add(track);
        } else if (!isActive && this.hiddenTracks.has(track)) {
          if (track.mode === 'hidden') track.mode = 'showing';
          this.hiddenTracks.delete(track);
        }
      }

      // Prefer tracks we hid or currently showing; only fall back to other hidden tracks if English
      const isEnglishTrack = (t) =>
        /^en\b/i.test(t.language || '') || /\benglish\b/i.test(t.label || '');
      const ordered = [
        ...tracks.filter((t) => t.mode === 'showing' || this.hiddenTracks.has(t)),
        ...tracks.filter((t) => t.mode === 'hidden' && !this.hiddenTracks.has(t) && isEnglishTrack(t))
      ];

      for (const track of ordered) {
        const cues = track.activeCues;
        if (!cues || cues.length === 0) continue;
        const texts = [];
        for (let i = 0; i < cues.length; i++) {
          const cue = cues[i];
          if (typeof cue.text === 'string' && cue.text.trim()) {
            texts.push(cue.text);
          }
        }
        if (texts.length) {
          return cleanCaptionText(texts.join('\n'));
        }
      }

      return '';
    }

    hideMatchingDomSubtitle(player, text) {
      if (!player || !text || !document.body.classList.contains('submine-active')) return;
      const normalizedTarget = text.replace(/\s+/g, ' ').trim();
      if (normalizedTarget.length < 2) return;

      const targetLines = new Set(
        text
          .split('\n')
          .map((l) => l.replace(/\s+/g, ' ').trim())
          .filter((l) => l.length >= 2)
      );

      const playerRect = player.getBoundingClientRect();
      const ignoredAncestor =
        '#submine-overlay-host, [role="dialog"], [role="menu"], [role="listbox"], button, select, input, label, header';

      const walker = document.createTreeWalker(player, NodeFilter.SHOW_ELEMENT);
      let node = walker.nextNode();
      while (node) {
        if (node.id === 'submine-overlay-host') {
          node = walker.nextSibling() || walker.nextNode();
          continue;
        }
        if (
          node.children.length <= 2 &&
          !node.hasAttribute('data-submine-native-sub') &&
          (!node.closest || !node.closest(ignoredAncestor))
        ) {
          const raw = (node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim();
          if (raw && (raw === normalizedTarget || targetLines.has(raw))) {
            const rect = node.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0 && rect.top >= playerRect.top + playerRect.height * 0.4) {
              node.setAttribute('data-submine-native-sub', '1');
            }
          }
        }
        node = walker.nextNode();
      }
    }

    readCurrentCaptionText() {
      const player = this.getPlayerContainer();
      const knownDomText = this.readFromKnownDom(player);
      if (knownDomText) return knownDomText;

      const trackText = this.readFromTextTracks();
      if (trackText) {
        this.hideMatchingDomSubtitle(player, trackText);
        return trackText;
      }

      const fallbackText = this.readFromFallbackDom(player);
      if (fallbackText) {
        this.hideMatchingDomSubtitle(player, fallbackText);
      }
      return fallbackText;
    }

    scheduleSync() {
      if (this.rafId) return;
      this.rafId = requestAnimationFrame(() => {
        this.rafId = null;
        this.syncCaption();
      });
    }

    syncCaption() {
      const text = this.readCurrentCaptionText();
      if (text !== this.lastText) {
        this.lastText = text;
        if (this.onSubtitleCallback) {
          this.onSubtitleCallback(text);
        }
      }
    }

    attachObserver() {
      const player = this.getPlayerContainer();
      if (!player) return false;

      const video = this.getVideo();
      if (video) this.bindTextTracks(video);

      if (this.observer && this.observedContainer === player) {
        return true;
      }

      if (this.observer) {
        this.observer.disconnect();
      }

      this.observedContainer = player;
      this.observer = new MutationObserver(() => this.scheduleSync());
      this.observer.observe(player, {
        childList: true,
        subtree: true,
        characterData: true
      });

      this.syncCaption();
      return true;
    }

    handleRouteOrFullscreenChange() {
      this.observedContainer = null;
      this.attachObserver();
      if (this.onNavigateCallback) {
        this.onNavigateCallback();
      }
      this.syncCaption();
    }

    startObserving(onSubtitleChange, onNavigate) {
      this.onSubtitleCallback = onSubtitleChange;
      this.onNavigateCallback = onNavigate;

      if (!this.attachObserver()) {
        const bootObserver = new MutationObserver(() => {
          if (this.attachObserver()) {
            bootObserver.disconnect();
            if (this.onNavigateCallback) this.onNavigateCallback();
          }
        });
        bootObserver.observe(document.documentElement, { childList: true, subtree: true });
      }

      // Re-mount cleanly when entering/exiting fullscreen
      const onFsChange = () => {
        setTimeout(() => this.handleRouteOrFullscreenChange(), 80);
      };
      document.addEventListener('fullscreenchange', onFsChange);
      document.addEventListener('webkitfullscreenchange', onFsChange);

      // Detect SPA route changes (SvelteKit on Cinejoy, React/SPA on Miruro)
      window.addEventListener('popstate', () => {
        this.lastText = '';
        if (this.onSubtitleCallback) this.onSubtitleCallback('');
        setTimeout(() => this.handleRouteOrFullscreenChange(), 300);
      });

      if (this.pollTimer) clearInterval(this.pollTimer);
      this.pollTimer = setInterval(() => {
        if (window.location.href !== this.lastUrl) {
          this.lastUrl = window.location.href;
          this.lastText = '';
          if (this.onSubtitleCallback) this.onSubtitleCallback('');
          this.handleRouteOrFullscreenChange();
          return;
        }

        const currentPlayer = this.getPlayerContainer();
        if (currentPlayer && currentPlayer !== this.observedContainer) {
          this.handleRouteOrFullscreenChange();
        } else if (currentPlayer) {
          const video = this.getVideo();
          if (video) this.bindTextTracks(video);
          this.syncCaption();
        }
      }, 150);
    }
  }

  window.SubMineAdapter = new StreamingAdapter();
})();
