(function (global) {
  'use strict';

  var DAY_SECONDS = 24 * 60 * 60;

  function normalizeSeconds(value) {
    var number = Math.trunc(Number(value) || 0);
    return ((number % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS;
  }

  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  function splitHMS(value) {
    var total = normalizeSeconds(value);
    var hours = Math.floor(total / 3600);
    var minutes = Math.floor((total % 3600) / 60);
    var seconds = total % 60;
    return { hours: hours, minutes: minutes, seconds: seconds };
  }

  function formatHMS(value) {
    var parts = splitHMS(value);
    return pad2(parts.hours) + ':' + pad2(parts.minutes) + ':' + pad2(parts.seconds);
  }

  function describeSpan(seconds) {
    var total = Math.max(0, Math.trunc(Number(seconds) || 0));
    if (total === 0) {
      return '一个固定时刻';
    }
    var hours = Math.floor(total / 3600);
    var minutes = Math.floor((total % 3600) / 60);
    var remainder = total % 60;
    var pieces = [];
    if (hours) pieces.push(hours + ' 小时');
    if (minutes) pieces.push(minutes + ' 分');
    if (remainder) pieces.push(remainder + ' 秒');
    return pieces.join(' ');
  }

  function intervalSpan(lower, upper) {
    var low = normalizeSeconds(lower);
    var high = normalizeSeconds(upper);
    return low > high ? (DAY_SECONDS - low) + high : high - low;
  }

  function wrapsMidnight(lower, upper) {
    return normalizeSeconds(lower) > normalizeSeconds(upper);
  }

  function secureRandomBelow(maxExclusive) {
    if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
      throw new RangeError('maxExclusive must be a positive integer');
    }
    if (global.crypto && typeof global.crypto.getRandomValues === 'function') {
      var bucket = new Uint32Array(1);
      var range = 0x100000000;
      var limit = range - (range % maxExclusive);
      do {
        global.crypto.getRandomValues(bucket);
      } while (bucket[0] >= limit);
      return bucket[0] % maxExclusive;
    }
    return Math.floor(Math.random() * maxExclusive);
  }

  /**
   * Pick a uniformly random second inside [lower, upper].
   * If lower is later than upper, the interval wraps across midnight.
   * The randBelow parameter is injectable so the logic can be tested.
   */
  function pickDuration(lower, upper, randBelow) {
    var low = normalizeSeconds(lower);
    var high = normalizeSeconds(upper);
    var span = low > high ? (DAY_SECONDS - low) + high : high - low;
    var random = typeof randBelow === 'function' ? randBelow : secureRandomBelow;
    var offset = random(span + 1);
    if (!Number.isInteger(offset) || offset < 0 || offset > span) {
      throw new RangeError('random pick was outside the interval');
    }
    return normalizeSeconds(low + offset);
  }

  function clampPart(value, maximum) {
    var numeric = Number.parseInt(String(value).replace(/\D/g, ''), 10);
    if (!Number.isFinite(numeric)) return 0;
    return Math.min(Math.max(numeric, 0), maximum);
  }

  function formatFileSize(bytes) {
    var size = Number(bytes) || 0;
    if (size < 1024) return size + ' B';
    if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB';
    return (size / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function spokenDuration(seconds) {
    var total = Math.max(0, Math.trunc(Number(seconds) || 0));
    if (total === 0) return '0 秒';
    var hours = Math.floor(total / 3600);
    var minutes = Math.floor((total % 3600) / 60);
    var remainder = total % 60;
    var bits = [];
    if (hours) bits.push(hours + '小时');
    if (minutes) bits.push(minutes + '分钟');
    if (remainder) bits.push(remainder + '秒');
    return bits.join(' ');
  }

  global.RandomClockCore = Object.freeze({
    DAY_SECONDS: DAY_SECONDS,
    normalizeSeconds: normalizeSeconds,
    splitHMS: splitHMS,
    formatHMS: formatHMS,
    describeSpan: describeSpan,
    intervalSpan: intervalSpan,
    wrapsMidnight: wrapsMidnight,
    secureRandomBelow: secureRandomBelow,
    pickDuration: pickDuration,
    clampPart: clampPart,
    formatFileSize: formatFileSize,
    spokenDuration: spokenDuration
  });
})(typeof window !== 'undefined' ? window : globalThis);
