// YouTube Platform Adapter for SubMine
// Exposes window.SubMineAdapter with a clean interface so other streaming sites can plug in later.

(() => {
  class YouTubeAdapter {
    constructor() {
      this.observer = null;
      this.pollTimer = null;
      this.lastText = '';
      this.rafId = null;
      this.onSubtitleCallback = null;
      this.onNavigateCallback = null;
    }

    getPlayerContainer() {
      return document.querySelector('.html5-video-player');
    }

    getVideo() {
      return document.querySelector('video.html5-main-video') || document.querySelector('video');
    }

    getVideoMeta() {
      const video = this.getVideo();
      const currentTime = video ? Math.floor(video.currentTime) : 0;
      const urlObj = new URL(window.location.href);
      if (currentTime > 0 && urlObj.pathname === '/watch') {
        urlObj.searchParams.set('t', `${currentTime}s`);
      }
      const titleEl =
        document.querySelector('h1.ytd-watch-metadata yt-formatted-string') ||
        document.querySelector('h1.title');
      const title = (titleEl?.textContent || document.title || 'YouTube')
        .replace(/\s*-\s*YouTube$/, '')
        .trim();
      return {
        title,
        url: urlObj.toString(),
        currentTime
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
      if (!player) return 18;
      const seg = player.querySelector('.ytp-caption-segment');
      if (!seg) return 18;
      const size = parseFloat(window.getComputedStyle(seg).fontSize);
      return Number.isFinite(size) && size >= 12 ? Math.round(size) : 18;
    }

    isElementVisible(el) {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      if (parseFloat(style.opacity) === 0) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }

    extractLinesFromWindow(winEl) {
      const winRect = winEl.getBoundingClientRect();
      const visualLines = winEl.querySelectorAll('.caption-visual-line');
      const lines = [];

      if (visualLines.length) {
        for (const vLine of visualLines) {
          if (!this.isElementVisible(vLine)) continue;
          const vRect = vLine.getBoundingClientRect();
          // Skip lines that have rolled up/out of the visible caption window
          if (vRect.bottom <= winRect.top + 2 || vRect.top >= winRect.bottom - 2) continue;

          const segs = vLine.querySelectorAll('.ytp-caption-segment');
          const parts = [];
          for (const seg of segs) {
            if (!this.isElementVisible(seg)) continue;
            const text = (seg.textContent || '')
              .replace(/\s+/g, ' ')
              .trim()
              .replace(/^>>\s*/, '')
              .trim();
            if (text) parts.push(text);
          }
          if (parts.length) lines.push(parts.join(' '));
        }
      } else {
        const segments = winEl.querySelectorAll('.ytp-caption-segment');
        let currentLine = [];
        let lastTop = null;

        for (const seg of segments) {
          if (!this.isElementVisible(seg)) continue;
          const rect = seg.getBoundingClientRect();
          if (rect.bottom <= winRect.top + 2 || rect.top >= winRect.bottom - 2) continue;

          const text = (seg.textContent || '')
            .replace(/\s+/g, ' ')
            .trim()
            .replace(/^>>\s*/, '')
            .trim();
          if (!text) continue;

          if (lastTop !== null && Math.abs(rect.top - lastTop) > 10) {
            if (currentLine.length) lines.push(currentLine.join(' '));
            currentLine = [text];
          } else {
            currentLine.push(text);
          }
          lastTop = rect.top;
        }
        if (currentLine.length) lines.push(currentLine.join(' '));
      }

      return lines;
    }

    readCurrentCaptionText() {
      const player = this.getPlayerContainer();
      if (!player) return '';

      const container = player.querySelector('.ytp-caption-window-container');
      if (!container) return '';

      // Note: container has our opacity:0 hide rule, so check display/visibility/size on child .caption-window
      const windows = Array.from(container.querySelectorAll('.caption-window')).filter((w) =>
        this.isElementVisible(w)
      );

      let lines = [];
      // Pick the latest active caption window that has visible text
      for (let i = windows.length - 1; i >= 0; i--) {
        const candidate = this.extractLinesFromWindow(windows[i]);
        if (candidate.length) {
          lines = candidate;
          break;
        }
      }

      if (!lines.length) return '';

      // Show only the latest spoken line so previously spoken boxes disappear immediately
      return lines[lines.length - 1].trim();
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

    startObserving(onSubtitleChange, onNavigate) {
      this.onSubtitleCallback = onSubtitleChange;
      this.onNavigateCallback = onNavigate;

      const attachObserver = () => {
        if (this.observer) {
          this.observer.disconnect();
        }
        const player = this.getPlayerContainer();
        if (!player) return false;

        this.observer = new MutationObserver(() => {
          if (this.rafId) return;
          this.rafId = requestAnimationFrame(() => {
            this.rafId = null;
            this.syncCaption();
          });
        });

        this.observer.observe(player, {
          childList: true,
          subtree: true,
          characterData: true
        });

        this.syncCaption();
        return true;
      };

      if (!attachObserver()) {
        const bootObserver = new MutationObserver(() => {
          if (attachObserver()) {
            bootObserver.disconnect();
            if (this.onNavigateCallback) this.onNavigateCallback();
          }
        });
        bootObserver.observe(document.documentElement, { childList: true, subtree: true });
      }

      // Lightweight fallback poll for YouTube dynamic caption swaps & clears
      if (this.pollTimer) clearInterval(this.pollTimer);
      this.pollTimer = setInterval(() => {
        if (!this.observer || !this.getPlayerContainer()) {
          attachObserver();
        }
        this.syncCaption();
      }, 150);

      // Handle YouTube SPA navigation between videos
      window.addEventListener('yt-navigate-finish', () => {
        this.lastText = '';
        if (this.onSubtitleCallback) this.onSubtitleCallback('');
        setTimeout(() => {
          attachObserver();
          if (this.onNavigateCallback) this.onNavigateCallback();
        }, 350);
      });
    }
  }

  window.SubMineAdapter = new YouTubeAdapter();
})();
