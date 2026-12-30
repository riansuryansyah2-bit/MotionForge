(function () {
  "use strict";
  const tracks = [];
  let nextId = 1;
  let globalTime = 0;
  let isPlaying = false;

  const $ = id => document.getElementById(id);
  const container = $("audioTracks");

  function num(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function safeTime(track, projectTime) {
    return projectTime - track.start;
  }

  function effectiveEnd(track) {
    if (track.loop) return Number.POSITIVE_INFINITY;
    const sourceDuration = Number.isFinite(track.audio.duration) ? track.audio.duration : 0;
    const out = track.trimOut > 0 ? Math.min(track.trimOut, sourceDuration || track.trimOut) : sourceDuration;
    return track.start + Math.max(0, out - track.trimIn);
  }

  function gainAt(track, sourceTime) {
    if (track.muted) return 0;
    let gain = track.volume;
    if (track.fadeIn > 0) gain *= Math.max(0, Math.min(1, sourceTime / track.fadeIn));
    const end = track.trimOut > 0 ? track.trimOut : track.audio.duration;
    if (track.fadeOut > 0 && Number.isFinite(end)) {
      gain *= Math.max(0, Math.min(1, (end - sourceTime) / track.fadeOut));
    }
    return gain;
  }

  function syncTrack(track, shouldPlay) {
    let sourceTime = safeTime(track, globalTime) + track.trimIn;
    const end = effectiveEnd(track);
    const active = globalTime >= track.start && globalTime < end;
    if (!active) {
      if (!track.audio.paused) track.audio.pause();
      return;
    }
    const sourceEnd = track.trimOut > 0 ? track.trimOut : track.audio.duration;
    if (track.loop && Number.isFinite(sourceEnd) && sourceEnd > track.trimIn && sourceTime >= sourceEnd) {
      const span = sourceEnd - track.trimIn;
      sourceTime = track.trimIn + ((sourceTime - track.trimIn) % span);
    }
    const target = Math.max(track.trimIn, Math.min(sourceTime, track.audio.duration || sourceTime));
    if (Math.abs(track.audio.currentTime - target) > 0.28) {
      try { track.audio.currentTime = target; } catch (_) {}
    }
    track.audio.volume = Math.max(0, Math.min(1, gainAt(track, target)));
    track.audio.loop = false;
    if (shouldPlay && track.audio.paused) {
      const promise = track.audio.play();
      if (promise && promise.catch) promise.catch(() => {
        $("audioStatus").textContent = "Browser menolak pemutaran audio. Coba tekan PLAY lagi atau gunakan format audio umum seperti MP3/M4A.";
      });
    } else if (!shouldPlay && !track.audio.paused) {
      track.audio.pause();
    }
  }

  function syncAll(shouldPlay) {
    isPlaying = !!shouldPlay;
    tracks.forEach(track => syncTrack(track, isPlaying));
  }

  function createTrack(file) {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    audio.preload = "metadata";
    audio.src = url;
    const track = {
      id: nextId++, file, url, audio,
      type: "Music", start: 0, trimIn: 0, trimOut: 0,
      volume: 1, fadeIn: 0, fadeOut: 0, muted: false, loop: false
    };
    tracks.push(track);
    audio.addEventListener("loadedmetadata", () => {
      if (!track.trimOut || track.trimOut > audio.duration) track.trimOut = audio.duration;
      renderTracks();
      $("audioStatus").textContent = "Audio dimuat: " + file.name;
    });
    audio.addEventListener("error", () => {
      $("audioStatus").textContent = "Format audio tidak dapat dibaca: " + file.name;
    });
    renderTracks();
  }

  function field(label, value, key, step, min, max) {
    return '<label class="track-field">' + label +
      '<input type="number" data-key="' + key + '" value="' + value +
      '" step="' + step + '" min="' + min + '"' +
      (max === undefined ? "" : ' max="' + max + '"') + '></label>';
  }

  function renderTracks() {
    $("audioCount").textContent = tracks.length + (tracks.length === 1 ? " track" : " track");
    if (!tracks.length) {
      container.innerHTML = '<div class="empty-audio">Belum ada audio. Pilih file untuk menambahkan track.</div>';
      return;
    }
    container.innerHTML = tracks.map(track => {
      const duration = Number.isFinite(track.audio.duration) ? track.audio.duration : 0;
      return '<article class="audio-track" data-track="' + track.id + '">' +
        '<div class="track-head"><div class="track-file"><strong>' + escapeHtml(track.file.name) +
        '</strong><small>' + (duration ? duration.toFixed(2) + ' detik' : 'Membaca metadata…') +
        '</small></div><button type="button" class="remove-track secondary" data-action="remove">HAPUS</button></div>' +
        '<div class="track-grid">' +
        '<label class="track-field">Jenis<select data-key="type">' +
        ['Music','Voice','SFX','Ambience'].map(v => '<option' + (track.type === v ? ' selected' : '') + '>' + v + '</option>').join('') +
        '</select></label>' +
        field('Mulai (detik)', track.start, 'start', '.1', 0) +
        field('Trim masuk', track.trimIn, 'trimIn', '.1', 0) +
        field('Trim keluar', track.trimOut, 'trimOut', '.1', 0) +
        field('Volume %', Math.round(track.volume * 100), 'volume', '1', 0, 200) +
        field('Fade in (detik)', track.fadeIn, 'fadeIn', '.1', 0) +
        field('Fade out (detik)', track.fadeOut, 'fadeOut', '.1', 0) +
        '</div><div class="track-options">' +
        '<label><input type="checkbox" data-key="loop"' + (track.loop ? ' checked' : '') + '> Loop</label>' +
        '<label><input type="checkbox" data-key="muted"' + (track.muted ? ' checked' : '') + '> Mute</label>' +
        '</div></article>';
    }).join('');
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, c => ({
      "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
    })[c]);
  }

  container.addEventListener("change", event => {
    const element = event.target;
    const card = element.closest("[data-track]");
    if (!card) return;
    const track = tracks.find(item => item.id === Number(card.dataset.track));
    if (!track) return;
    const key = element.dataset.key;
    if (!key) return;
    if (element.type === "checkbox") track[key] = element.checked;
    else if (key === "type") track.type = element.value;
    else {
      let value = num(element.value, 0);
      if (key === "volume") value = Math.max(0, Math.min(200, value)) / 100;
      else value = Math.max(0, value);
      track[key] = value;
      element.value = key === "volume" ? Math.round(value * 100) : value;
    }
    if (track.trimOut && track.trimOut < track.trimIn) {
      track.trimOut = track.trimIn;
      renderTracks();
    }
    syncTrack(track, isPlaying);
  });

  container.addEventListener("click", event => {
    const button = event.target.closest('[data-action="remove"]');
    if (!button) return;
    const card = button.closest("[data-track]");
    const index = tracks.findIndex(item => item.id === Number(card.dataset.track));
    if (index < 0) return;
    const track = tracks[index];
    track.audio.pause();
    URL.revokeObjectURL(track.url);
    tracks.splice(index, 1);
    renderTracks();
  });

  $("audioFiles").addEventListener("change", event => {
    Array.from(event.target.files || []).forEach(createTrack);
    event.target.value = "";
  });

  async function exportWav(durationSeconds, sampleRate = 44100) {
    const duration = Math.max(0, Math.min(120, Number(durationSeconds) || 0));
    if (!tracks.length || duration <= 0) return null;
    const frames = Math.ceil(duration * sampleRate);
    const offline = new OfflineAudioContext(2, frames, sampleRate);
    const decoder = new AudioContext({ sampleRate });
    for (const track of tracks) {
      if (track.muted || track.volume <= 0 || track.start >= duration) continue;
      const sourceBytes = await track.file.arrayBuffer();
      const decoded = await decoder.decodeAudioData(sourceBytes.slice(0));
      const trimStart = Math.max(0, Math.min(decoded.duration, track.trimIn || 0));
      const trimEnd = Math.max(trimStart, Math.min(decoded.duration,
        track.trimOut > 0 ? track.trimOut : decoded.duration));
      const segment = trimEnd - trimStart;
      if (segment <= 0) continue;
      const source = offline.createBufferSource();
      source.buffer = decoded;
      source.loop = !!track.loop;
      source.loopStart = trimStart;
      source.loopEnd = trimEnd;
      const gain = offline.createGain();
      const startAt = Math.max(0, track.start);
      const stopAt = Math.min(duration, startAt + (track.loop ? duration : segment));
      const base = Math.max(0, Math.min(2, track.volume));
      gain.gain.setValueAtTime(0, startAt);
      if (track.fadeIn > 0) {
        gain.gain.linearRampToValueAtTime(base, Math.min(stopAt, startAt + track.fadeIn));
      } else {
        gain.gain.setValueAtTime(base, startAt);
      }
      if (!track.loop && track.fadeOut > 0) {
        const fadeStart = Math.max(startAt, stopAt - track.fadeOut);
        gain.gain.setValueAtTime(base, fadeStart);
        gain.gain.linearRampToValueAtTime(0, stopAt);
      }
      source.connect(gain).connect(offline.destination);
      source.start(startAt, trimStart);
      source.stop(stopAt);
    }
    await decoder.close();
    const rendered = await offline.startRendering();
    const left = rendered.getChannelData(0);
    const right = rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : left;
    const dataBytes = frames * 4;
    const wav = new ArrayBuffer(44 + dataBytes);
    const view = new DataView(wav);
    const write = (offset, value) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
    write(0, 'RIFF'); view.setUint32(4, 36 + dataBytes, true); write(8, 'WAVE');
    write(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
    view.setUint16(22, 2, true); view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 4, true); view.setUint16(32, 4, true);
    view.setUint16(34, 16, true); write(36, 'data'); view.setUint32(40, dataBytes, true);
    let offset = 44;
    for (let i = 0; i < frames; i++) {
      const l = Math.max(-1, Math.min(1, left[i]));
      const r = Math.max(-1, Math.min(1, right[i]));
      view.setInt16(offset, l < 0 ? l * 32768 : l * 32767, true); offset += 2;
      view.setInt16(offset, r < 0 ? r * 32768 : r * 32767, true); offset += 2;
    }
    return new Uint8Array(wav);
  }

  window.MotionAudio = {
    setTime(time) {
      globalTime = Math.max(0, num(time, 0));
      syncAll(isPlaying);
    },
    play() { syncAll(true); },
    pause() { syncAll(false); },
    stop() { globalTime = 0; syncAll(false); },
    getTrackCount() { return tracks.length; },
    exportWav,
    dispose() {
      tracks.forEach(track => {
        track.audio.pause();
        URL.revokeObjectURL(track.url);
      });
      tracks.length = 0;
      renderTracks();
    }
  };
})();