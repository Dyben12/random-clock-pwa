(function () {
  'use strict';

  var Core = window.RandomClockCore;
  if (!Core) {
    document.body.innerHTML = '<p style="padding:24px;color:#fff">核心脚本加载失败，请刷新页面。</p>';
    return;
  }

  var DEFAULT_BOUNDS = { lower: 5 * 60, upper: 15 * 60 };
  var SETTINGS_KEY = 'randomClock.settings.v1';
  var DB_NAME = 'randomClock.audio.v1';
  var DB_STORE = 'sounds';
  var DB_KEY = 'current';
  var MAX_AUDIO_BYTES = 30 * 1024 * 1024;
  var DEFAULT_HOME_STATUS = '倒计时全程隐藏 · 到点响铃一次';
  var DEFAULT_SOUND_NAME = '暮光风铃';

  var $ = function (selector, root) {
    return (root || document).querySelector(selector);
  };
  var $$ = function (selector, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(selector));
  };
  var pad2 = function (value) {
    return String(value).padStart(2, '0');
  };
  var isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var isStandalone = window.navigator.standalone === true ||
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);

  var el = {
    homeView: $('#homeView'),
    runView: $('#runView'),
    ringView: $('#ringView'),
    statePillText: $('#statePillText'),
    lowerH: $('#lowerH'),
    lowerM: $('#lowerM'),
    lowerS: $('#lowerS'),
    upperH: $('#upperH'),
    upperM: $('#upperM'),
    upperS: $('#upperS'),
    rangeSummary: $('#rangeSummary'),
    wrapBadge: $('#wrapBadge'),
    restoreSoundBtn: $('#restoreSoundBtn'),
    soundName: $('#soundName'),
    soundMeta: $('#soundMeta'),
    previewBtn: $('#previewBtn'),
    changeSoundBtn: $('#changeSoundBtn'),
    soundFile: $('#soundFile'),
    startBtn: $('#startBtn'),
    homeStatus: $('#homeStatus'),
    installTip: $('#installTip'),
    cancelBtn: $('#cancelBtn'),
    finalDuration: $('#finalDuration'),
    ringStatus: $('#ringStatus'),
    againBtn: $('#againBtn'),
    stopRingBtn: $('#stopRingBtn'),
    footerHint: $('#footerHint'),
    toast: $('#toast'),
    announcer: $('#a11yAnnouncer')
  };

  var timeInputs = {
    lower: {
      h: el.lowerH,
      m: el.lowerM,
      s: el.lowerS
    },
    upper: {
      h: el.upperH,
      m: el.upperM,
      s: el.upperS
    }
  };
  var timeParts = ['h', 'm', 's'];
  var partMaximum = { h: 23, m: 59, s: 59 };

  var bounds = { lower: DEFAULT_BOUNDS.lower, upper: DEFAULT_BOUNDS.upper };
  var screen = 'home';
  var secretDuration = 0;
  var countdownTimer = null;
  var deadlinePerf = 0;
  var deadlineWall = 0;
  var homeStatusTimer = null;
  var saveTimer = null;
  var toastTimer = null;
  var wakeLock = null;

  var audioContext = null;
  var masterGain = null;
  var audioPrimed = false;
  var defaultBuffer = null;
  var defaultLoadPromise = null;
  var customBuffer = null;
  var customRecord = null;
  var customLoadPromise = null;
  var customLoading = false;
  var soundMode = 'default';
  var soundBusy = false;

  var previewSource = null;
  var previewToken = 0;
  var previewBusy = false;

  var ringSource = null;
  var ringSession = 0;
  var ringSoundStarted = false;
  var ringAttempting = false;
  var ringAudioPending = false;
  var ringFinished = false;

  var dbPromise = null;

  // ------------------------------------------------------------------ utils
  function announce(message) {
    if (!el.announcer) return;
    el.announcer.textContent = '';
    window.setTimeout(function () {
      el.announcer.textContent = message;
    }, 30);
  }

  function showToast(message, duration) {
    if (!el.toast) return;
    window.clearTimeout(toastTimer);
    el.toast.textContent = message;
    el.toast.classList.add('is-visible');
    toastTimer = window.setTimeout(function () {
      el.toast.classList.remove('is-visible');
    }, duration || 2600);
  }

  function setHomeStatus(message, kind, timeout) {
    window.clearTimeout(homeStatusTimer);
    el.homeStatus.textContent = message;
    el.homeStatus.className = 'status-note' +
      (kind === 'error' ? ' is-error' : kind === 'success' ? ' is-success' : '');
    if (timeout) {
      homeStatusTimer = window.setTimeout(function () {
        el.homeStatus.textContent = DEFAULT_HOME_STATUS;
        el.homeStatus.className = 'status-note';
      }, timeout);
    }
  }

  function resetHomeStatus() {
    window.clearTimeout(homeStatusTimer);
    el.homeStatus.textContent = DEFAULT_HOME_STATUS;
    el.homeStatus.className = 'status-note';
  }

  function displaySoundName(name) {
    if (!name) return '自定义铃声';
    return String(name).replace(/\.[^.]+$/, '') || '自定义铃声';
  }

  function activateAudioOnGesture() {
    primeAudioForGesture();
  }

  function updateStatePill(text) {
    el.statePillText.textContent = text;
  }

  function setScreen(next) {
    screen = next;
    document.body.dataset.state = next;
    el.homeView.hidden = next !== 'home';
    el.runView.hidden = next !== 'run';
    el.ringView.hidden = next !== 'ring';
    el.footerHint.textContent =
      next === 'run' ? '计时中 · 请保持前台' :
      next === 'ring' ? '按 Esc 关闭提醒' : '设置会自动保存';
    document.title =
      next === 'run' ? '随机时钟 · 计时中' :
      next === 'ring' ? '随机时钟 · 时间到' : '随机时钟';
    if (next === 'home') updateStatePill('就绪');
    if (next === 'run') updateStatePill('计时中');
    if (next === 'ring') updateStatePill('正在响铃');
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    try {
      window.scrollTo(0, 0);
    } catch (error) {
      // Older browsers may not support the options object; ignored.
    }
  }

  // --------------------------------------------------------------- settings
  function loadBounds() {
    var loaded = null;
    try {
      loaded = JSON.parse(window.localStorage.getItem(SETTINGS_KEY) || 'null');
    } catch (error) {
      loaded = null;
    }
    if (loaded && Number.isFinite(Number(loaded.lower)) && Number.isFinite(Number(loaded.upper))) {
      bounds.lower = Core.normalizeSeconds(Number(loaded.lower));
      bounds.upper = Core.normalizeSeconds(Number(loaded.upper));
    } else {
      bounds.lower = DEFAULT_BOUNDS.lower;
      bounds.upper = DEFAULT_BOUNDS.upper;
    }
    writeBoundsToInputs();
    updateRangeUI();
  }

  function saveBoundsNow() {
    if (saveTimer) {
      window.clearTimeout(saveTimer);
      saveTimer = null;
    }
    try {
      window.localStorage.setItem(SETTINGS_KEY, JSON.stringify({
        lower: bounds.lower,
        upper: bounds.upper
      }));
    } catch (error) {
      // A full/disabled localStorage should not break the timer.
    }
  }

  function scheduleSave() {
    // Do not reset an already pending save on every keystroke; otherwise a
    // burst of input/focus events can starve the write indefinitely.
    if (saveTimer) return;
    saveTimer = window.setTimeout(saveBoundsNow, 260);
  }

  function writeBoundsToInputs() {
    ['lower', 'upper'].forEach(function (key) {
      var split = Core.splitHMS(bounds[key]);
      timeInputs[key].h.value = pad2(split.hours);
      timeInputs[key].m.value = pad2(split.minutes);
      timeInputs[key].s.value = pad2(split.seconds);
    });
  }

  function writeBoundToInputs(key) {
    var split = Core.splitHMS(bounds[key]);
    timeInputs[key].h.value = pad2(split.hours);
    timeInputs[key].m.value = pad2(split.minutes);
    timeInputs[key].s.value = pad2(split.seconds);
  }

  function readBoundsFromInputs(normalizeFields) {
    ['lower', 'upper'].forEach(function (key) {
      var parts = timeInputs[key];
      var hours = Core.clampPart(parts.h.value, 23);
      var minutes = Core.clampPart(parts.m.value, 59);
      var seconds = Core.clampPart(parts.s.value, 59);
      if (normalizeFields) {
        parts.h.value = pad2(hours);
        parts.m.value = pad2(minutes);
        parts.s.value = pad2(seconds);
      }
      bounds[key] = Core.normalizeSeconds(hours * 3600 + minutes * 60 + seconds);
    });
    updateRangeUI();
  }

  function updateRangeUI() {
    var span = Core.intervalSpan(bounds.lower, bounds.upper);
    var summary;
    if (span === 0) {
      summary = '固定时长 ' + Core.formatHMS(bounds.lower);
    } else {
      summary = '范围约 ' + Core.describeSpan(span) + ' · 每一秒等概率';
    }
    el.rangeSummary.textContent = summary;
    el.wrapBadge.hidden = !Core.wrapsMidnight(bounds.lower, bounds.upper);
  }

  function setBound(key, seconds) {
    bounds[key] = Core.normalizeSeconds(seconds);
    writeBoundToInputs(key);
    updateRangeUI();
    scheduleSave();
  }

  function nudgeBound(key, delta) {
    readBoundsFromInputs(true);
    setBound(key, bounds[key] + delta);
  }

  function commitTimes() {
    readBoundsFromInputs(true);
    scheduleSave();
  }

  function handleTimeInput(event) {
    var input = event.currentTarget;
    var boundKey = input.dataset.bound;
    var part = input.dataset.part;
    var digits = String(input.value || '').replace(/\D+/g, '').slice(0, 2);
    if (input.value !== digits) {
      input.value = digits;
    }
    readBoundsFromInputs(false);
    scheduleSave();

    var inserted = !event.inputType || event.inputType.indexOf('insert') === 0 || event.inputType === 'insertFromPaste';
    if (inserted && digits.length === 2 && part !== 's') {
      var nextIndex = timeParts.indexOf(part) + 1;
      var next = timeInputs[boundKey][timeParts[nextIndex]];
      if (next) {
        window.requestAnimationFrame(function () {
          if (document.activeElement !== input) return;
          next.focus();
          try {
            next.select();
          } catch (error) {
            // Selecting is a convenience only.
          }
        });
      }
    }
  }

  function normalizeOneInput(input) {
    var max = partMaximum[input.dataset.part] || 59;
    var value = Core.clampPart(input.value, max);
    input.value = pad2(value);
  }

  function bindTimeInputs() {
    $$('.time-part').forEach(function (input) {
      input.addEventListener('focus', function () {
        try {
          input.select();
        } catch (error) {
          // Selection is a convenience; ignore unsupported states.
        }
      });
      input.addEventListener('input', handleTimeInput);
      input.addEventListener('blur', function () {
        normalizeOneInput(input);
        readBoundsFromInputs(false);
        scheduleSave();
      });
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') {
          input.blur();
        }
      });
    });

    $$('.step-btn').forEach(function (button) {
      button.addEventListener('click', function () {
        if (screen !== 'home') return;
        var key = button.dataset.adjust;
        var delta = Number(button.dataset.delta) || 0;
        if (document.activeElement && document.activeElement.blur) {
          document.activeElement.blur();
        }
        nudgeBound(key, delta);
      });
    });
  }

  // --------------------------------------------------------------- database
  function openDatabase() {
    if (!('indexedDB' in window)) {
      return Promise.reject(new Error('IndexedDB unavailable'));
    }
    return new Promise(function (resolve, reject) {
      var request;
      try {
        request = window.indexedDB.open(DB_NAME, 1);
      } catch (error) {
        reject(error);
        return;
      }
      request.onupgradeneeded = function () {
        var database = request.result;
        if (!database.objectStoreNames.contains(DB_STORE)) {
          database.createObjectStore(DB_STORE);
        }
      };
      request.onsuccess = function () {
        resolve(request.result);
      };
      request.onerror = function () {
        reject(request.error || new Error('IndexedDB open failed'));
      };
    });
  }

  function getDatabase() {
    if (!dbPromise) {
      dbPromise = openDatabase().catch(function (error) {
        dbPromise = null;
        throw error;
      });
    }
    return dbPromise;
  }

  function idbGetRecord() {
    return getDatabase().then(function (database) {
      return new Promise(function (resolve, reject) {
        var request = database.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(DB_KEY);
        request.onsuccess = function () { resolve(request.result || null); };
        request.onerror = function () { reject(request.error || new Error('Unable to read sound')); };
      });
    });
  }

  function idbPutRecord(record) {
    return getDatabase().then(function (database) {
      return new Promise(function (resolve, reject) {
        var transaction = database.transaction(DB_STORE, 'readwrite');
        transaction.objectStore(DB_STORE).put(record, DB_KEY);
        transaction.oncomplete = function () { resolve(); };
        transaction.onerror = function () { reject(transaction.error || new Error('Unable to save sound')); };
        transaction.onabort = function () { reject(transaction.error || new Error('Unable to save sound')); };
      });
    });
  }

  function idbDeleteRecord() {
    return getDatabase().then(function (database) {
      return new Promise(function (resolve, reject) {
        var transaction = database.transaction(DB_STORE, 'readwrite');
        transaction.objectStore(DB_STORE).delete(DB_KEY);
        transaction.oncomplete = function () { resolve(); };
        transaction.onerror = function () { reject(transaction.error || new Error('Unable to clear sound')); };
        transaction.onabort = function () { reject(transaction.error || new Error('Unable to clear sound')); };
      });
    });
  }

  // ------------------------------------------------------------------ audio
  function getAudioContext() {
    if (audioContext) return audioContext;
    var AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;
    try {
      audioContext = new AudioContextClass();
      masterGain = audioContext.createGain();
      masterGain.gain.value = 0.96;
      masterGain.connect(audioContext.destination);
      return audioContext;
    } catch (error) {
      return null;
    }
  }

  function primeAudioForGesture() {
    var ctx = getAudioContext();
    if (!ctx) return;
    try {
      if (ctx.state !== 'running' && typeof ctx.resume === 'function') {
        var resume = ctx.resume();
        if (resume && typeof resume.catch === 'function') {
          resume.catch(function () {});
        }
      }
      if (!audioPrimed) {
        var samples = Math.max(1, Math.floor(ctx.sampleRate * 0.035));
        var silent = ctx.createBuffer(1, samples, ctx.sampleRate);
        var source = ctx.createBufferSource();
        source.buffer = silent;
        source.connect(masterGain);
        source.start(0);
        audioPrimed = true;
      }
    } catch (error) {
      // Audio can be unlocked again on the next gesture.
    }
  }

  function unlockAudio() {
    var ctx = getAudioContext();
    if (!ctx) return Promise.resolve(null);
    if (ctx.state === 'running') return Promise.resolve(ctx);
    return Promise.resolve(ctx.resume()).then(function () {
      return ctx;
    }).catch(function () {
      return ctx;
    });
  }

  function decodeAudioBuffer(ctx, arrayBuffer) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      function succeed(buffer) {
        if (settled) return;
        settled = true;
        resolve(buffer);
      }
      function fail(error) {
        if (settled) return;
        settled = true;
        reject(error || new Error('音频解码失败'));
      }
      try {
        var result = ctx.decodeAudioData(arrayBuffer.slice(0), succeed, fail);
        if (result && typeof result.then === 'function') {
          result.then(succeed, fail);
        }
      } catch (error) {
        fail(error);
      }
    });
  }

  function synthesizeFallbackChime(ctx) {
    try {
      var sampleRate = ctx.sampleRate;
      var seconds = 5.8;
      var length = Math.floor(seconds * sampleRate);
      var buffer = ctx.createBuffer(2, length, sampleRate);
      var left = buffer.getChannelData(0);
      var right = buffer.getChannelData(1);
      var notes = [
        { start: 0.0, frequency: 440.0, pan: -0.18, gain: 0.52 },
        { start: 0.52, frequency: 554.365, pan: 0.14, gain: 0.46 },
        { start: 1.04, frequency: 659.255, pan: -0.04, gain: 0.45 },
        { start: 1.62, frequency: 880.0, pan: 0.2, gain: 0.4 }
      ];
      var twoPi = Math.PI * 2;
      notes.forEach(function (note) {
        var offset = Math.floor(note.start * sampleRate);
        var duration = Math.min(Math.floor(4.7 * sampleRate), length - offset);
        var leftGain = Math.cos((note.pan + 1) * Math.PI / 4);
        var rightGain = Math.sin((note.pan + 1) * Math.PI / 4);
        for (var index = 0; index < duration; index += 1) {
          var time = index / sampleRate;
          var envelope = Math.min(1, time / 0.007) * Math.exp(-time / 1.9);
          var sample =
            Math.sin(twoPi * note.frequency * time) +
            Math.sin(twoPi * note.frequency * 2.001 * time) * 0.32 * Math.exp(-time / 1.3) +
            Math.sin(twoPi * note.frequency * 3.003 * time) * 0.11 * Math.exp(-time / 0.85);
          var value = sample * envelope * note.gain * 0.3;
          left[offset + index] += value * leftGain;
          right[offset + index] += value * rightGain;
        }
      });
      var peak = 0;
      for (var i = 0; i < length; i += 1) {
        peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
      }
      var scale = peak > 0 ? Math.min(1 / peak, 1.4) : 1;
      var fadeSamples = Math.floor(0.4 * sampleRate);
      for (var j = 0; j < length; j += 1) {
        var fade = 1;
        if (j < 80) fade = j / 80;
        if (j > length - fadeSamples) fade *= (length - j) / fadeSamples;
        left[j] = left[j] * scale * fade;
        right[j] = right[j] * scale * fade;
      }
      return buffer;
    } catch (error) {
      return null;
    }
  }

  function loadDefaultSound() {
    if (defaultBuffer) return Promise.resolve(defaultBuffer);
    if (defaultLoadPromise) return defaultLoadPromise;
    var ctx = getAudioContext();
    if (!ctx) return Promise.resolve(null);
    defaultLoadPromise = (function () {
      return fetch('./assets/default_chime.mp3', { cache: 'force-cache' })
        .then(function (response) {
          if (!response.ok) throw new Error('HTTP ' + response.status);
          return response.arrayBuffer();
        })
        .then(function (data) {
          return decodeAudioBuffer(ctx, data);
        })
        .then(function (buffer) {
          defaultBuffer = buffer;
          updateSoundCard();
          return buffer;
        })
        .catch(function (error) {
          console.warn('Default chime could not be loaded; using local synthesis.', error);
          defaultBuffer = synthesizeFallbackChime(ctx);
          updateSoundCard();
          return defaultBuffer;
        });
    })();
    return defaultLoadPromise;
  }

  function hydrateStoredSound() {
    return idbGetRecord().then(function (record) {
      if (!record || !record.blob) return null;
      customRecord = record;
      soundMode = 'custom';
      customLoading = true;
      updateSoundCard();
      customLoadPromise = (function () {
        var ctx = getAudioContext();
        if (!ctx) throw new Error('当前浏览器不支持音频');
        return record.blob.arrayBuffer().then(function (data) {
          return decodeAudioBuffer(ctx, data);
        }).then(function (buffer) {
          customBuffer = buffer;
          updateSoundCard();
          return buffer;
        });
      })();
      return customLoadPromise.catch(function (error) {
        console.warn('Stored custom sound could not be decoded.', error);
        customBuffer = null;
        customRecord = null;
        soundMode = 'default';
        idbDeleteRecord().catch(function () {});
        if (screen === 'home') {
          setHomeStatus('之前保存的铃声无法使用，已恢复默认铃声。', 'error', 5200);
        } else {
          showToast('自定义铃声载入失败，已恢复默认铃声。', 3600);
        }
        return null;
      }).then(function (result) {
        customLoading = false;
        customLoadPromise = null;
        updateSoundCard();
        return result;
      });
    }).catch(function (error) {
      console.warn('Unable to read stored sound.', error);
      return null;
    });
  }

  function ensureDefaultSound() {
    if (defaultBuffer) return Promise.resolve(defaultBuffer);
    return loadDefaultSound().then(function (buffer) {
      return buffer || null;
    });
  }

  function ensureActiveSound() {
    if (soundMode === 'custom') {
      if (customBuffer) return Promise.resolve(customBuffer);
      if (customLoadPromise) {
        return customLoadPromise.then(function () {
          return customBuffer || ensureDefaultSound();
        }).catch(function () {
          return ensureDefaultSound();
        });
      }
      if (customRecord) {
        customLoading = true;
        updateSoundCard();
        customLoadPromise = (function () {
          var ctx = getAudioContext();
          if (!ctx) throw new Error('当前浏览器不支持音频');
          return customRecord.blob.arrayBuffer().then(function (data) {
            return decodeAudioBuffer(ctx, data);
          }).then(function (buffer) {
            customBuffer = buffer;
            return buffer;
          });
        })();
        return customLoadPromise.catch(function () {
          soundMode = 'default';
          customBuffer = null;
          customRecord = null;
          customLoading = false;
          customLoadPromise = null;
          updateSoundCard();
          return ensureDefaultSound();
        }).then(function (buffer) {
          customLoading = false;
          customLoadPromise = null;
          updateSoundCard();
          return buffer || ensureDefaultSound();
        });
      }
    }
    return ensureDefaultSound();
  }

  function updateSoundCard() {
    var custom = soundMode === 'custom' && customRecord;
    if (custom) {
      var name = displaySoundName(customRecord.name);
      el.soundName.textContent = name;
      el.soundName.title = customRecord.name || name;
      el.soundMeta.textContent = customLoading
        ? '自定义铃声 · 正在载入…'
        : '自定义 · ' + Core.formatFileSize(customRecord.size || (customRecord.blob && customRecord.blob.size) || 0);
      el.restoreSoundBtn.hidden = false;
    } else {
      el.soundName.textContent = DEFAULT_SOUND_NAME;
      el.soundName.title = DEFAULT_SOUND_NAME;
      el.soundMeta.textContent = '内置铃声 · MP3';
      el.restoreSoundBtn.hidden = true;
    }
    el.previewBtn.disabled = soundBusy || customLoading;
    el.changeSoundBtn.disabled = soundBusy;
  }

  function stopPreview() {
    previewToken += 1;
    if (previewSource) {
      try {
        previewSource.onended = null;
        previewSource.stop(0);
      } catch (error) {
        // Already ended.
      }
      previewSource = null;
    }
    el.previewBtn.textContent = '试听';
    el.previewBtn.disabled = soundBusy || customLoading;
  }

  function togglePreview() {
    if (previewSource) {
      stopPreview();
      return;
    }
    if (previewBusy || soundBusy || customLoading) return;
    activateAudioOnGesture();
    previewBusy = true;
    el.previewBtn.textContent = '准备…';
    el.previewBtn.disabled = true;
    unlockAudio().then(function (ctx) {
      if (!ctx) throw new Error('当前浏览器不支持音频播放');
      return ensureActiveSound().then(function (buffer) {
        if (!buffer) throw new Error('铃声尚未准备好');
        if (ctx.state !== 'running') {
          return ctx.resume().then(function () { return buffer; });
        }
        return buffer;
      }).then(function (buffer) {
        if (ctx.state !== 'running') throw new Error('音频未能启动');
        stopPreview();
        var token = ++previewToken;
        var source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(masterGain);
        source.onended = function () {
          if (token !== previewToken) return;
          previewSource = null;
          el.previewBtn.textContent = '试听';
          el.previewBtn.disabled = soundBusy || customLoading;
        };
        source.start(0);
        previewSource = source;
        el.previewBtn.textContent = '停止';
        el.previewBtn.disabled = false;
      });
    }).catch(function (error) {
      stopPreview();
      setHomeStatus('无法试听：' + (error && error.message ? error.message : '音频不可用'), 'error', 4600);
    }).then(function () {
      previewBusy = false;
      updateSoundCard();
    });
  }

  function handleSoundFile(event) {
    var file = event.target.files && event.target.files[0];
    if (!file) return;
    if (soundBusy) return;
    var extension = (file.name.split('.').pop() || '').toLowerCase();
    if (extension !== 'mp3' && extension !== 'wav') {
      setHomeStatus('铃声只支持 .mp3 或 .wav 文件。', 'error', 4600);
      event.target.value = '';
      return;
    }
    if (file.size > MAX_AUDIO_BYTES) {
      setHomeStatus('铃声文件超过 30 MB，请换一个更小的文件。', 'error', 4600);
      event.target.value = '';
      return;
    }
    stopPreview();
    soundBusy = true;
    updateSoundCard();
    setHomeStatus('正在载入铃声…', 'hint', 0);
    var ctx = getAudioContext();
    var record = {
      blob: file,
      name: file.name,
      size: file.size,
      type: file.type || '',
      updated: Date.now()
    };
    Promise.resolve(ctx)
      .then(function (context) {
        if (!context) throw new Error('当前浏览器不支持音频播放');
        return file.arrayBuffer().then(function (data) {
          return decodeAudioBuffer(context, data);
        });
      })
      .then(function (buffer) {
        soundMode = 'custom';
        customBuffer = buffer;
        customRecord = record;
        customLoading = false;
        customLoadPromise = null;
        return idbPutRecord(record).then(function () {
          setHomeStatus('已导入铃声：' + displaySoundName(file.name), 'success', 4300);
        }).catch(function (error) {
          console.warn('Unable to persist custom sound.', error);
          setHomeStatus('铃声已载入，但浏览器未能保存；刷新后会恢复默认。', 'error', 5400);
        });
      })
      .catch(function (error) {
        setHomeStatus('导入失败：' + (error && error.message ? error.message : '无法解码音频'), 'error', 5200);
      })
      .then(function () {
        soundBusy = false;
        updateSoundCard();
        event.target.value = '';
      });
  }

  function restoreDefaultSound() {
    if (soundBusy) return;
    stopPreview();
    soundMode = 'default';
    customBuffer = null;
    customRecord = null;
    customLoading = false;
    customLoadPromise = null;
    updateSoundCard();
    idbDeleteRecord().catch(function () {});
    setHomeStatus('已恢复内置铃声「暮光风铃」。', 'success', 3600);
    ensureDefaultSound();
  }

  // ------------------------------------------------------------- countdown
  function requestWakeLock() {
    if (!('wakeLock' in navigator) || screen !== 'run') return;
    if (wakeLock && !wakeLock.released) return;
    try {
      navigator.wakeLock.request('screen').then(function (sentinel) {
        if (screen !== 'run') {
          sentinel.release().catch(function () {});
          return;
        }
        wakeLock = sentinel;
        sentinel.addEventListener('release', function () {
          if (wakeLock === sentinel) wakeLock = null;
        });
      }).catch(function () {
        // Wake Lock is an optional enhancement; timers still work while visible.
      });
    } catch (error) {
      // Unsupported implementation.
    }
  }

  function releaseWakeLock() {
    if (wakeLock) {
      try {
        wakeLock.release().catch(function () {});
      } catch (error) {
        // Ignore a lock released by the browser.
      }
      wakeLock = null;
    }
  }

  function beginCountdown() {
    stopPreview();
    activateAudioOnGesture();
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    releaseWakeLock();
    window.clearInterval(countdownTimer);
    readBoundsFromInputs(true);
    saveBoundsNow();
    secretDuration = Core.pickDuration(bounds.lower, bounds.upper);
    deadlinePerf = window.performance.now() + secretDuration * 1000;
    deadlineWall = Date.now() + secretDuration * 1000;
    ringSession += 1;
    stopRingSource();
    ringSoundStarted = false;
    ringAttempting = false;
    ringAudioPending = false;
    ringFinished = false;
    el.finalDuration.textContent = '00:00:00';
    setScreen('run');
    updateStatePill('计时中');
    void ensureActiveSound().catch(function () {});
    requestWakeLock();
    countdownTimer = window.setInterval(checkCountdown, 180);
    announce('随机倒计时开始。');
    window.setTimeout(checkCountdown, 30);
  }

  function checkCountdown() {
    if (screen !== 'run') return;
    var remainingPerf = deadlinePerf - window.performance.now();
    var remainingWall = deadlineWall - Date.now();
    var remaining = Math.min(remainingPerf, remainingWall);
    if (remaining > 0) return;
    finishCountdown();
  }

  function finishCountdown() {
    if (screen !== 'run') return;
    window.clearInterval(countdownTimer);
    countdownTimer = null;
    releaseWakeLock();
    ringSession += 1;
    var session = ringSession;
    ringSoundStarted = false;
    ringAttempting = false;
    ringAudioPending = false;
    ringFinished = false;
    stopPreview();
    el.finalDuration.textContent = Core.formatHMS(secretDuration);
    el.ringStatus.textContent = '铃声播放中（仅一次）';
    el.ringStatus.classList.remove('is-error');
    el.stopRingBtn.textContent = '停止响铃';
    setScreen('ring');
    updateStatePill('正在响铃');
    try {
      el.stopRingBtn.focus({ preventScroll: true });
    } catch (error) {
      // Focus management is optional on older browsers.
    }
    announce('时间到。本次随机时长 ' + Core.spokenDuration(secretDuration) + '。铃声播放一次。');
    attemptRingSound(session);
  }

  function stopRingSource() {
    if (ringSource) {
      try {
        ringSource.onended = null;
        ringSource.stop(0);
      } catch (error) {
        // It already ended.
      }
      ringSource = null;
    }
  }

  function setRingFinished(message, isError) {
    ringFinished = true;
    updateStatePill(isError ? '已到点' : '已响铃');
    el.ringStatus.textContent = message;
    el.ringStatus.classList.toggle('is-error', !!isError);
    el.stopRingBtn.textContent = '关闭提醒';
    el.footerHint.textContent = '按 Esc 关闭提醒';
  }

  function attemptRingSound(session) {
    if (screen !== 'ring' || session !== ringSession || ringSoundStarted || ringAttempting) {
      return;
    }
    if (document.hidden) {
      ringAudioPending = true;
      el.ringStatus.textContent = '回到页面后会播放一次铃声';
      return;
    }
    ringAudioPending = false;
    ringAttempting = true;
    var ctx = getAudioContext();
    var sessionAtStart = session;
    el.ringStatus.textContent = '正在准备铃声…';
    unlockAudio()
      .then(function (context) {
        if (!context) throw new Error('当前浏览器不支持音频播放');
        ctx = context;
        return ensureActiveSound();
      })
      .then(function (buffer) {
        if (!buffer) throw new Error('铃声尚未准备好');
        if (screen !== 'ring' || sessionAtStart !== ringSession) return null;
        return Promise.resolve(ctx.resume()).then(function () {
          if (ctx.state !== 'running') throw new Error('音频未能启动');
          if (screen !== 'ring' || sessionAtStart !== ringSession) return null;
          var source = ctx.createBufferSource();
          source.buffer = buffer;
          source.loop = false;
          source.connect(masterGain);
          source.onended = function () {
            if (sessionAtStart !== ringSession) return;
            ringSource = null;
            ringSoundStarted = false;
            setRingFinished('铃声已播放完毕 · 按 Esc 关闭', false);
          };
          source.start(0);
          ringSource = source;
          ringSoundStarted = true;
          updateStatePill('正在响铃');
          el.ringStatus.textContent = '铃声播放中（仅一次）';
          el.ringStatus.classList.remove('is-error');
          el.stopRingBtn.textContent = '停止响铃';
          return true;
        });
      })
      .catch(function (error) {
        if (sessionAtStart !== ringSession) return;
        console.warn('Unable to play the alarm sound.', error);
        setRingFinished('铃声无法自动播放，请检查音量或更换铃声。', true);
      })
      .then(function (result) {
        ringAttempting = false;
        if (result === null) {
          // The ring screen was dismissed while audio preparation was running.
          return;
        }
      });
  }

  function cancelCountdown() {
    if (screen !== 'run') return;
    window.clearInterval(countdownTimer);
    countdownTimer = null;
    releaseWakeLock();
    setScreen('home');
    updateStatePill('就绪');
    setHomeStatus('已取消本次计时。', 'hint', 3200);
    announce('已取消计时。');
  }

  function closeRingAlarm() {
    releaseWakeLock();
    ringSession += 1;
    stopRingSource();
    ringSoundStarted = false;
    ringAttempting = false;
    ringAudioPending = false;
    setScreen('home');
    updateStatePill('就绪');
    setHomeStatus('已关闭提醒。', 'hint', 3000);
    announce('已关闭提醒。');
  }

  function againFromRing() {
    if (screen !== 'ring') return;
    ringSession += 1;
    stopRingSource();
    ringSoundStarted = false;
    ringAttempting = false;
    ringAudioPending = false;
    beginCountdown();
  }

  // ----------------------------------------------------------------- events
  function handleEscapeKey(event) {
    if (event.key !== 'Escape') return;
    if (screen === 'ring') {
      event.preventDefault();
      closeRingAlarm();
    }
  }

  function handleVisibilityChange() {
    if (document.hidden) return;
    if (screen === 'run') {
      checkCountdown();
      requestWakeLock();
    }
    if (screen === 'ring' && ringAudioPending && !ringSoundStarted && !ringAttempting) {
      attemptRingSound(ringSession);
    }
  }

  function bindEvents() {
    bindTimeInputs();

    el.startBtn.addEventListener('click', function () {
      if (screen !== 'home' || soundBusy) return;
      commitTimes();
      beginCountdown();
    });

    el.cancelBtn.addEventListener('click', cancelCountdown);
    el.stopRingBtn.addEventListener('click', closeRingAlarm);
    el.againBtn.addEventListener('click', againFromRing);
    el.previewBtn.addEventListener('click', togglePreview);

    el.changeSoundBtn.addEventListener('click', function () {
      if (!soundBusy) el.soundFile.click();
    });
    el.soundFile.addEventListener('change', handleSoundFile);
    el.restoreSoundBtn.addEventListener('click', restoreDefaultSound);

    document.addEventListener('keydown', handleEscapeKey);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    document.addEventListener('pointerdown', function () {
      activateAudioOnGesture();
    }, { once: true, passive: true });

    window.addEventListener('beforeunload', function (event) {
      if (screen === 'run') {
        event.preventDefault();
        event.returnValue = '';
        return '';
      }
      return undefined;
    });
  }

  // -------------------------------------------------------------------- init
  function initInstallHint() {
    if (isIOS && !isStandalone) {
      el.installTip.hidden = false;
    } else {
      el.installTip.hidden = true;
    }
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
      return;
    }
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./service-worker.js').catch(function (error) {
        console.warn('Service worker registration failed.', error);
      });
    });
  }

  function init() {
    loadBounds();
    bindEvents();
    updateSoundCard();
    initInstallHint();
    resetHomeStatus();
    setScreen('home');
    getAudioContext();
    loadDefaultSound().catch(function () {});
    hydrateStoredSound();
    registerServiceWorker();
  }

  init();
})();
