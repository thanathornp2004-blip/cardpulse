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
      this.onLyricsStateCallback = null;
      this.defaultLyricsOffset = -0.25;
      this.lyricsLines = [];
      this.lyricsTrackName = '';
      this.lyricsArtistName = '';
      this.lyricsOffset = this.defaultLyricsOffset;
      this.lyricsVideoId = '';
      this.lyricsChapterKey = '';
      this.lyricsChapterStart = 0;
      this.lyricsFetchState = 'idle'; // idle | loading | done
      this.hasSeenNativeCaption = false;
      this.usingLyrics = false;
      this.seekBoundVideo = null;
    }

    emitLyricsState() {
      if (typeof this.onLyricsStateCallback === 'function') {
        this.onLyricsStateCallback();
      }
    }

    getCurrentVideoId() {
      try {
        const u = new URL(window.location.href);
        return u.pathname === '/watch' ? (u.searchParams.get('v') || '') : '';
      } catch (_err) {
        return '';
      }
    }

    isDomSyncedToVideo(videoId) {
      if (!videoId) return false;
      const flexy = document.querySelector('ytd-watch-flexy');
      if (flexy) {
        const domId = flexy.getAttribute('video-id');
        if (domId && domId !== videoId) return false;
      }
      return true;
    }

    resetLyricsState() {
      this.lyricsLines = [];
      this.lyricsTrackName = '';
      this.lyricsArtistName = '';
      this.lyricsOffset = this.defaultLyricsOffset;
      this.lyricsVideoId = '';
      this.lyricsChapterKey = '';
      this.lyricsChapterStart = 0;
      this.lyricsFetchState = 'idle';
      this.hasSeenNativeCaption = false;
      this.usingLyrics = false;
      this.lastText = '';
      if (this.onSubtitleCallback) {
        this.onSubtitleCallback('');
      }
      this.emitLyricsState();
    }

    getChannelName() {
      const el =
        document.querySelector('ytd-watch-metadata ytd-channel-name a') ||
        document.querySelector('#owner #channel-name a') ||
        document.querySelector('#upload-info #channel-name a');
      return (el?.textContent || '').trim();
    }

    parseTimeString(str) {
      const m = String(str || '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
      if (!m) return null;
      if (m[3] !== undefined) {
        return parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseInt(m[3], 10);
      }
      return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
    }

    extractDescriptionTracklist(videoDuration) {
      const points = [];
      const descRoot =
        document.querySelector('ytd-watch-metadata #description') ||
        document.querySelector('#description-inner') ||
        document.querySelector('#description');
      if (!descRoot) return points;

      // Method A: timestamp links (?t= / &t=) paired with text on the same line
      const links = descRoot.querySelectorAll('a[href*="&t="], a[href*="?t="]');
      for (const a of links) {
        const m = (a.getAttribute('href') || '').match(/[?&]t=(\d+)/);
        if (!m) continue;
        const secs = parseInt(m[1], 10);
        if (!Number.isFinite(secs) || secs >= videoDuration) continue;

        // Read sibling text after or before the link on the same line
        let lineTitle = '';
        let sib = a.nextSibling;
        while (sib) {
          if (sib.nodeType === Node.ELEMENT_NODE && (sib.tagName === 'BR' || sib.tagName === 'A')) break;
          const txt = sib.textContent || '';
          const nlIdx = txt.indexOf('\n');
          if (nlIdx !== -1) {
            lineTitle += txt.slice(0, nlIdx);
            break;
          }
          lineTitle += txt;
          sib = sib.nextSibling;
        }
        lineTitle = lineTitle.replace(/^[\s\-–—:|•·.)\]]+/, '').trim();
        if (!lineTitle && a.previousSibling) {
          const prevTxt = (a.previousSibling.textContent || '').split('\n').pop() || '';
          lineTitle = prevTxt.replace(/[\s\-–—:|•·(\[]+$/, '').trim();
        }
        points.push({ secs, title: lineTitle });
      }

      // Method B: scan plain text lines like "00:00 Song Name" or "Song Name 03:20"
      if (points.length < 2) {
        const rawText = descRoot.innerText || descRoot.textContent || '';
        for (const rawLine of rawText.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line || line.length > 140) continue;
          const leadMatch = line.match(/^(?:\d+\s*[\.\)\-]\s*)?(\d{1,2}:\d{2}(?::\d{2})?)\s*[\-–—:|•·]?\s*(.+)$/);
          if (leadMatch) {
            const secs = this.parseTimeString(leadMatch[1]);
            const title = leadMatch[2].trim();
            if (secs !== null && secs < videoDuration && title.length >= 2) {
              points.push({ secs, title });
              continue;
            }
          }
          const trailMatch = line.match(/^(.+?)\s*[\-–—:|•·]?\s*(\d{1,2}:\d{2}(?::\d{2})?)$/);
          if (trailMatch) {
            const secs = this.parseTimeString(trailMatch[2]);
            const title = trailMatch[1].replace(/^\d+\s*[\.\)\-]\s*/, '').trim();
            if (secs !== null && secs < videoDuration && title.length >= 2) {
              points.push({ secs, title });
            }
          }
        }
      }

      // Deduplicate & sort ascending
      const sorted = [];
      const seen = new Set();
      for (const tp of points.sort((a, b) => a.secs - b.secs)) {
        if (!seen.has(tp.secs)) {
          seen.add(tp.secs);
          sorted.push(tp);
        }
      }
      return sorted;
    }

    getChapterInfo() {
      const video = this.getVideo();
      if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return null;

      const titleEl = document.querySelector('.ytp-chapter-title-content');
      const domChapterTitle = (titleEl?.textContent || '').trim();

      // 1. Exact timestamps from YouTube chapter panel (ytd-macro-markers-list-item-renderer)
      let timePoints = [];
      const markerEls = document.querySelectorAll('ytd-macro-markers-list-item-renderer');
      for (const el of markerEls) {
        const timeStr = el.querySelector('#time')?.textContent?.trim() || '';
        const titleStr = el.querySelector('h4')?.textContent?.trim() || '';
        const secs = this.parseTimeString(timeStr);
        if (secs !== null && secs < video.duration) {
          timePoints.push({ secs, title: titleStr });
        }
      }

      // 2. Description tracklist (works even when video has NO YouTube chapters on progress bar!)
      if (timePoints.length < 2) {
        const descPoints = this.extractDescriptionTracklist(video.duration);
        if (descPoints.length >= 2) {
          timePoints = descPoints;
        }
      }

      if (timePoints.length >= 2) {
        const sorted = [];
        const seen = new Set();
        for (const tp of timePoints.sort((a, b) => a.secs - b.secs)) {
          if (!seen.has(tp.secs)) {
            seen.add(tp.secs);
            sorted.push(tp);
          }
        }
        let idx = 0;
        for (let i = sorted.length - 1; i >= 0; i--) {
          if (sorted[i].secs <= video.currentTime + 0.5) {
            idx = i;
            break;
          }
        }
        const start = sorted[idx].secs;
        const nextSecs = idx + 1 < sorted.length ? sorted[idx + 1].secs : video.duration;
        const duration = Math.max(30, nextSecs - start);
        const title = domChapterTitle || sorted[idx].title || '';
        if (title) {
          return { title, start, duration };
        }
      }

      // If no tracklist and no YouTube chapter title on progress bar, not a playlist/chaptered video
      if (!domChapterTitle) return null;

      // 3. Fallback: YouTube progress bar chapter segment widths (direct children only)
      let start = null;
      let duration = video.duration;
      const container = document.querySelector('.ytp-chapters-container');
      const segs = container
        ? Array.from(container.children).filter(
            (el) => el.classList.contains('ytp-chapter-hover-container') || el.tagName === 'DIV'
          )
        : [];
      if (segs.length > 1) {
        const widths = segs.map((el) => {
          const w = parseFloat(el.style.width);
          return Number.isFinite(w) && w > 0 ? w : el.getBoundingClientRect().width;
        });
        const totalWidth = widths.reduce((a, b) => a + b, 0);
        if (totalWidth > 0) {
          const curRatio = Math.max(0, Math.min(1, video.currentTime / video.duration));
          let acc = 0;
          for (let i = 0; i < widths.length; i++) {
            const segRatio = widths[i] / totalWidth;
            if (curRatio <= acc + segRatio + 0.0005 || i === widths.length - 1) {
              start = acc * video.duration;
              duration = segRatio * video.duration;
              break;
            }
            acc += segRatio;
          }
        }
      }

      if (start === null) {
        const isFirstChapter = /^\s*1\b/.test(domChapterTitle) || video.currentTime < 30;
        start = isFirstChapter ? 0 : video.currentTime;
      }

      return { title: domChapterTitle, start, duration };
    }

    buildLyricsQuery(videoTitle, chapterTitle) {
      if (!chapterTitle) return videoTitle;
      const cleanedChapter = chapterTitle.replace(/^\s*\d+\s*[\.\)\-:]\s*/, '').trim();
      if (!cleanedChapter) return videoTitle;

      // If chapter has "Artist - Track" (not just "Track - Acoustic/Remix/Live/Ver."), use it directly
      const dashParts = cleanedChapter.match(/^(.+?)\s+[-–—]\s+(.+)$/);
      if (dashParts) {
        const right = dashParts[2].trim();
        const isVersionSuffix = /^(acoustic|live|remix|demo|instrumental|ver\.?|version|bonus|reprise|outro|intro|slowed|sped\s*up)/i.test(right);
        if (!isVersionSuffix) {
          return cleanedChapter;
        }
      }

      const artistMatch = (videoTitle || '').match(/^(.+?)\s+[-–—]\s+/);
      if (artistMatch && artistMatch[1].trim().length >= 2) {
        const candidateArtist = artistMatch[1].trim();
        if (!/^(playlist|mix|full\s*album|full\s*ep|best\s*of|top\s*\d+)/i.test(candidateArtist)) {
          return `${candidateArtist} - ${cleanedChapter}`;
        }
      }
      return cleanedChapter;
    }

    hasActiveLyrics() {
      return this.usingLyrics && this.lyricsLines.length > 0;
    }

    isLikelyMusicVideo(metaTitle, channelName, hasChapter) {
      if (hasChapter) return true;
      const title = String(metaTitle || '');
      const ch = String(channelName || '');
      if (/\s-\s*Topic$/i.test(ch) || /vevo$/i.test(ch)) return true;
      if (/\b(hybe|smtown|jyp|yg\s*entertainment|1thek|stone\s*music|kq\s*entertainment|starship|theblacklabel|genie\s*music|the\s*first\s*take|avex)\b/i.test(ch)) {
        return true;
      }
      if (/(official\s*(music\s*)?video|official\s*lyric\s*video|official\s*audio|lyric\s*video|offizielles\s*(musik)?video|musikvideo|\bmv\b|\bm\/v\b|visualizer|audio\s*only|songtext|color\s*coded|full\s*ep|full\s*album|playlist)/i.test(title)) {
        return true;
      }
      if (/^.{2,45}\s+[-–—]\s+.{2,60}$/.test(title)) return true;
      if (/[「『【].+[」』】]/.test(title)) return true;
      if (/[\u3040-\u30FF\uAC00-\uD7AF]/.test(title) && /['"‘’“”「『【]|mv|audio|live|ver/i.test(title)) return true;
      const descText = (document.querySelector('ytd-watch-metadata #description')?.textContent || '').slice(0, 400);
      if (/Provided to YouTube by|Auto-generated by YouTube/i.test(descText)) return true;
      return false;
    }

    hasLoadedLyrics() {
      return this.lyricsLines.length > 0;
    }

    getLyricsTrackLabel() {
      if (this.lyricsArtistName && this.lyricsTrackName) {
        return `${this.lyricsArtistName} — ${this.lyricsTrackName}`;
      }
      return this.lyricsTrackName || '';
    }

    getLyricsLines() {
      const out = [];
      for (let i = 0; i < this.lyricsLines.length; i++) {
        const l = this.lyricsLines[i];
        if (l.text && l.text.trim()) {
          out.push({ index: i, time: l.time, text: l.text.trim() });
        }
      }
      return out;
    }

    getActiveLyricIndex() {
      if (!this.lyricsLines.length) return -1;
      const video = this.getVideo();
      if (!video) return -1;
      const t = video.currentTime - this.lyricsChapterStart + this.lyricsOffset;
      for (let i = this.lyricsLines.length - 1; i >= 0; i--) {
        if (this.lyricsLines[i].time <= t) {
          return i;
        }
      }
      return -1;
    }

    getLyricsOffset() {
      return Math.round((this.lyricsOffset - this.defaultLyricsOffset) * 10) / 10;
    }

    persistLyricsOffset() {
      if (!this.lyricsChapterKey) return;
      try {
        localStorage.setItem(`cp_lrc_off_${this.lyricsChapterKey}`, String(this.lyricsOffset));
      } catch (_err) {}
    }

    adjustLyricsOffset(delta) {
      this.lyricsOffset = Math.round((this.lyricsOffset + delta) * 10) / 10;
      this.persistLyricsOffset();
      this.lastText = '';
      this.syncCaption();
      this.emitLyricsState();
      return this.getLyricsOffset();
    }

    // Sync ANY chosen lyric line to the exact current second of the video!
    syncLyricsToLine(lineIndex) {
      const video = this.getVideo();
      if (!video || !this.lyricsLines.length) return this.getLyricsOffset();
      const target = this.lyricsLines[lineIndex];
      if (!target || !target.text || !target.text.trim()) return this.getLyricsOffset();
      const songTime = video.currentTime - this.lyricsChapterStart;
      this.lyricsOffset = Math.round((target.time - songTime + 0.15) * 10) / 10;
      this.persistLyricsOffset();
      this.lastText = '';
      this.syncCaption();
      this.emitLyricsState();
      return this.getLyricsOffset();
    }

    syncLyricsStartHere() {
      const idx = this.lyricsLines.findIndex((l) => l.text && l.text.trim());
      if (idx === -1) return this.getLyricsOffset();
      return this.syncLyricsToLine(idx);
    }

    resetLyricsOffset() {
      this.lyricsOffset = this.defaultLyricsOffset;
      if (this.lyricsChapterKey) {
        try {
          localStorage.removeItem(`cp_lrc_off_${this.lyricsChapterKey}`);
        } catch (_err) {}
      }
      this.lastText = '';
      this.syncCaption();
      this.emitLyricsState();
      return this.getLyricsOffset();
    }

    maybeFetchLyrics() {
      const videoId = this.getCurrentVideoId();
      if (!videoId || !this.isDomSyncedToVideo(videoId)) return;

      if (this.lyricsVideoId !== videoId) {
        this.resetLyricsState();
        this.lyricsVideoId = videoId;
      }

      const chapter = this.getChapterInfo();
      const chapterKey = `${videoId}::${chapter ? chapter.title : ''}`;
      if (this.lyricsChapterKey && this.lyricsChapterKey !== chapterKey) {
        // Chapter/song changed in playlist -> completely reset previous song's lyrics & offset!
        this.lyricsLines = [];
        this.lyricsTrackName = '';
        this.lyricsArtistName = '';
        this.lyricsOffset = this.defaultLyricsOffset;
        this.lyricsFetchState = 'idle';
        this.usingLyrics = false;
        this.lastText = '';
        if (this.onSubtitleCallback) this.onSubtitleCallback('');
        this.emitLyricsState();
      }

      const meta = this.getVideoMeta();
      const video = this.getVideo();
      if (!meta.title || meta.title === 'YouTube' || !video || !Number.isFinite(video.duration)) {
        return;
      }

      const channelName = this.getChannelName();
      const isMusic = this.isLikelyMusicVideo(meta.title, channelName, Boolean(chapter));
      if (this.lyricsFetchState !== 'idle') return;
      if (this.hasSeenNativeCaption && !isMusic) return;

      const targetDuration = chapter ? chapter.duration : video.duration;
      const maxDuration = chapter ? 7200 : 900;
      if (video.duration < 30 || video.duration > maxDuration) {
        return;
      }

      const queryTitle = this.buildLyricsQuery(meta.title, chapter ? chapter.title : '');
      this.lyricsChapterKey = chapterKey;
      this.lyricsChapterStart = chapter ? chapter.start : 0;
      this.lyricsOffset = this.defaultLyricsOffset;
      try {
        const savedOff = parseFloat(localStorage.getItem(`cp_lrc_off_${chapterKey}`));
        if (Number.isFinite(savedOff) && savedOff >= -45 && savedOff <= 45) {
          this.lyricsOffset = savedOff;
        }
      } catch (_err) {}
      this.lyricsFetchState = 'loading';
      const reqKey = chapterKey;

      chrome.runtime.sendMessage(
        { type: 'FETCH_LYRICS', title: queryTitle, duration: targetDuration, channelName },
        (res) => {
          if (chrome.runtime.lastError) {
            this.lyricsFetchState = 'done';
            return;
          }
          if (this.lyricsChapterKey !== reqKey || this.getCurrentVideoId() !== videoId) return;
          this.lyricsFetchState = 'done';
          if (res?.ok && res.data?.found && Array.isArray(res.data.lines) && res.data.lines.length) {
            this.lyricsLines = res.data.lines;
            this.lyricsTrackName = res.data.trackName || '';
            this.lyricsArtistName = res.data.artistName || '';
            this.syncCaption();
            this.emitLyricsState();
          }
        }
      );
    }

    getLyricsFrameState() {
      if (!this.usingLyrics || !this.lyricsLines.length) return null;
      const video = this.getVideo();
      if (!video) return null;

      const t = video.currentTime - this.lyricsChapterStart + this.lyricsOffset;
      let activeIdx = -1;
      for (let i = this.lyricsLines.length - 1; i >= 0; i--) {
        if (this.lyricsLines[i].time <= t) {
          activeIdx = i;
          break;
        }
      }

      if (activeIdx === -1) return null;
      const line = this.lyricsLines[activeIdx];
      const activeText = (line.text || '').trim();
      if (!activeText) return null;

      const isLastLine = activeIdx === this.lyricsLines.length - 1;
      const maxHold = isLastLine ? 8 : 12;
      if (t - line.time > maxHold) return null;

      // Find next non-empty lyric line & its start time
      let nextText = '';
      let nextTime = line.time + Math.max(2.4, Math.min(6.5, activeText.length * 0.085));
      for (let j = activeIdx + 1; j < this.lyricsLines.length; j++) {
        if (j === activeIdx + 1) {
          // If the immediate next entry is an instrumental/empty marker, end sweep there
          if (!this.lyricsLines[j].text || !this.lyricsLines[j].text.trim()) {
            nextTime = this.lyricsLines[j].time;
          }
        }
        const cand = (this.lyricsLines[j].text || '').trim();
        if (cand) {
          nextText = cand;
          if (j === activeIdx + 1) {
            nextTime = this.lyricsLines[j].time;
          }
          break;
        }
      }

      // Clamp sweep duration so very long gaps don't make a short lyric crawl unnaturally
      const rawDur = Math.max(0.6, nextTime - line.time);
      const naturalMax = Math.max(2.2, Math.min(7.5, activeText.length * 0.11));
      const sweepDur = Math.min(rawDur, naturalMax);
      const progress = Math.max(0, Math.min(1, (t - line.time) / sweepDur));

      return {
        lineIndex: activeIdx,
        activeText,
        nextText,
        progress
      };
    }

    readCurrentLyricText() {
      if (!this.lyricsLines.length) return '';
      const video = this.getVideo();
      if (!video) return '';
      const t = video.currentTime - this.lyricsChapterStart + this.lyricsOffset;
      for (let i = this.lyricsLines.length - 1; i >= 0; i--) {
        const line = this.lyricsLines[i];
        if (line.time <= t) {
          const text = line.text || '';
          if (!text) return '';
          // Auto-clear stale line during long instrumental breaks or after final line
          const isLastLine = i === this.lyricsLines.length - 1;
          const maxHold = isLastLine ? 8 : 12;
          if (t - line.time > maxHold) return '';
          return text;
        }
      }
      return '';
    }

    isNonSpeechCaption(text) {
      const clean = String(text || '').trim();
      if (!clean) return true;
      return (
        /^[♪♫\s]+$/.test(clean) ||
        /^[\(\[（【](music|applause|laughter|cheering|singing|instrumental|ดนตรี|เสียงเพลง|เสียงปรบมือ|音楽|음악)[\)\]）】]$/i.test(clean)
      );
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
        .replace(/^\(\d+\)\s*/, '')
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

      // If the latest line is a backing vocal / chorus tag like "(OH OH) ♪" or music note,
      // keep the previous line as well so the lead vocal lyric isn't hidden.
      const lastLine = lines[lines.length - 1].trim();
      if (
        lines.length >= 2 &&
        (/^[\(\[（][^)\]）]+[\)\]）]\s*[♪♫]*$/.test(lastLine) || /^[♪♫\s]+$/.test(lastLine))
      ) {
        return `${lines[lines.length - 2].trim()}\n${lastLine}`;
      }

      // Show only the latest spoken line so previously spoken rolling boxes disappear immediately
      return lastLine;
    }

    syncCaption() {
      const videoId = this.getCurrentVideoId();
      if (this.lyricsVideoId && videoId !== this.lyricsVideoId) {
        this.resetLyricsState();
      }

      const video = this.getVideo();
      if (video && video !== this.seekBoundVideo) {
        this.seekBoundVideo = video;
        video.addEventListener('seeked', () => this.syncCaption());
      }

      const nativeText = this.readCurrentCaptionText();
      const ccBtn = document.querySelector('.ytp-subtitles-button');
      const ccTurnedOff = ccBtn && ccBtn.getAttribute('aria-pressed') === 'false';
      if (ccTurnedOff && this.hasSeenNativeCaption) {
        this.hasSeenNativeCaption = false;
        this.emitLyricsState();
      }

      const hasValidNative = Boolean(nativeText && !this.isNonSpeechCaption(nativeText));
      if (hasValidNative && !this.hasSeenNativeCaption) {
        this.hasSeenNativeCaption = true;
      }

      // Always try fetching lyrics for music videos (even if CC is on) or when no native CC exists
      this.maybeFetchLyrics();

      let text = '';
      if (this.lyricsLines.length) {
        // Music video with synced lyrics -> always prefer Apple Music Lyrics style
        this.usingLyrics = true;
        text = this.readCurrentLyricText();
      } else if (hasValidNative) {
        // Normal video (or song not found in LRCLIB) -> classic YouTube CC subtitle
        this.usingLyrics = false;
        text = nativeText;
      } else {
        this.usingLyrics = false;
      }

      if (text !== this.lastText) {
        this.lastText = text;
        if (this.onSubtitleCallback) {
          this.onSubtitleCallback(text);
        }
      }
    }

    setOnLyricsStateChange(cb) {
      this.onLyricsStateCallback = cb;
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

      // Lightweight fallback poll for YouTube dynamic caption swaps & crisp lyrics sync
      if (this.pollTimer) clearInterval(this.pollTimer);
      this.pollTimer = setInterval(() => {
        if (!this.observer || !this.getPlayerContainer()) {
          attachObserver();
        }
        this.syncCaption();
      }, 80);

      // Handle YouTube SPA navigation between videos (immediate reset before & after swap)
      window.addEventListener('yt-navigate-start', () => {
        this.resetLyricsState();
      });
      window.addEventListener('yt-navigate-finish', () => {
        this.resetLyricsState();
        setTimeout(() => {
          attachObserver();
          if (this.onNavigateCallback) this.onNavigateCallback();
        }, 350);
      });
    }
  }

  window.SubMineAdapter = new YouTubeAdapter();
})();
