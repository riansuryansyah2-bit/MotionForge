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

  async function exportWav(durationSeconds, sampleRate = 44100, onChunk) {
    const duration = Number(durationSeconds);
    if (!tracks.length || !Number.isFinite(duration) || duration <= 0) return null;
    if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 48000) {
      throw new Error("Sample rate audio harus antara 8.000 dan 48.000 Hz.");
    }
    if (typeof onChunk !== "function") {
      throw new Error("Ekspor audio memerlukan penerima data WAV bertahap.");
    }

    const frames = Math.ceil(duration * sampleRate);
    const dataBytes = frames * 4;
    if (!Number.isSafeInteger(frames) || frames < 1 ||
        !Number.isSafeInteger(dataBytes) || dataBytes > 0xffffffff - 36) {
      throw new Error("Durasi audio melebihi kapasitas format WAV PCM stereo 16-bit.");
    }

    const header = new Uint8Array(44);
    const headerView = new DataView(header.buffer);
    const write = (offset, value) => {
      for (let i = 0; i < value.length; i++) header[offset + i] = value.charCodeAt(i);
    };
    write(0, "RIFF"); headerView.setUint32(4, 36 + dataBytes, true); write(8, "WAVE");
    write(12, "fmt "); headerView.setUint32(16, 16, true); headerView.setUint16(20, 1, true);
    headerView.setUint16(22, 2, true); headerView.setUint32(24, sampleRate, true);
    headerView.setUint32(28, sampleRate * 4, true); headerView.setUint16(32, 4, true);
    headerView.setUint16(34, 16, true); write(36, "data"); headerView.setUint32(40, dataBytes, true);
    await onChunk(header, 0, frames);

    let decoder;
    try {
      decoder = new AudioContext({ sampleRate });
      const decodedTracks = [];
      for (const track of tracks) {
        if (track.muted || track.volume <= 0 || track.start >= duration) continue;
        const decoded = await decoder.decodeAudioData((await track.file.arrayBuffer()).slice(0));
        const trimStart = Math.max(0, Math.min(decoded.duration, track.trimIn || 0));
        const trimEnd = Math.max(trimStart, Math.min(decoded.duration,
          track.trimOut > 0 ? track.trimOut : decoded.duration));
        const segment = trimEnd - trimStart;
        if (segment > 0) decodedTracks.push({ track, decoded, trimStart, trimEnd, segment });
      }

      const chunkFrames = sampleRate * 5;
      for (let offset = 0; offset < frames; offset += chunkFrames) {
        const count = Math.min(chunkFrames, frames - offset);
        const chunkStart = offset / sampleRate;
        const chunkEnd = (offset + count) / sampleRate;
        let offline;
        try {
          offline = new OfflineAudioContext(2, count, sampleRate);
        } catch (error) {
          if (error && (error.name === "QuotaExceededError" || error.name === "RangeError" ||
              /memory|allocation/i.test(error.message || ""))) {
            throw new Error("Memori perangkat tidak cukup untuk merender segmen audio.");
          }
          throw error;
        }

        for (const item of decodedTracks) {
          const { track, decoded, trimStart, trimEnd, segment } = item;
          const startAt = Math.max(track.start, chunkStart);
          const stopAt = Math.min(duration, chunkEnd,
            track.loop ? duration : track.start + segment);
          if (stopAt <= startAt) continue;

          const elapsed = startAt - track.start;
          let sourceOffset = trimStart + elapsed;
          if (track.loop) sourceOffset = trimStart + (elapsed % segment);
          const source = offline.createBufferSource();
          source.buffer = decoded;
          source.loop = !!track.loop;
          source.loopStart = trimStart;
          source.loopEnd = trimEnd;

          const localStart = startAt - chunkStart;
          const localStop = stopAt - chunkStart;
          const gain = offline.createGain();
          const base = Math.max(0, Math.min(2, track.volume));
          gain.gain.setValueAtTime(0, localStart);
          if (track.fadeIn > 0) {
            const fadeEnd = Math.min(localStop, localStart + Math.max(0, track.fadeIn - elapsed));
            if (fadeEnd > localStart) gain.gain.linearRampToValueAtTime(base, fadeEnd);
            else gain.gain.setValueAtTime(base, localStart);
          } else {
            gain.gain.setValueAtTime(base, localStart);
          }
          if (!track.loop && track.fadeOut > 0) {
            const fadeStartAt = track.start + segment - track.fadeOut;
            if (stopAt > fadeStartAt) {
              if (startAt >= fadeStartAt) {
                const remainingFade = Math.max(0, Math.min(1,
                  (track.start + segment - startAt) / track.fadeOut));
                gain.gain.setValueAtTime(base * remainingFade, localStart);
              } else {
                gain.gain.setValueAtTime(base, fadeStartAt - chunkStart);
              }
              gain.gain.linearRampToValueAtTime(0, localStop);
            }
          }
          source.connect(gain).connect(offline.destination);
          source.start(localStart, sourceOffset);
          source.stop(localStop);
        }

        const rendered = await offline.startRendering();
        const left = rendered.getChannelData(0);
        const right = rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : left;
        const pcm = new Uint8Array(count * 4);
        const pcmView = new DataView(pcm.buffer);
        for (let i = 0, byte = 0; i < count; i++, byte += 4) {
          const l = Math.max(-1, Math.min(1, left[i]));
          const r = Math.max(-1, Math.min(1, right[i]));
          pcmView.setInt16(byte, l < 0 ? l * 32768 : l * 32767, true);
          pcmView.setInt16(byte + 2, r < 0 ? r * 32768 : r * 32767, true);
        }
        await onChunk(pcm, offset + count, frames);
      }
    } catch (error) {
      if (error && (error.name === "QuotaExceededError" || error.name === "RangeError" ||
          /out of memory|memory allocation|not enough memory/i.test(error.message || ""))) {
        throw new Error("Memori perangkat tidak cukup untuk merender audio proyek.");
      }
      throw error;
    } finally {
      if (decoder && decoder.state !== "closed") await decoder.close();
    }
    return { frames, dataBytes };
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