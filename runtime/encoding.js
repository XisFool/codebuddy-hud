'use strict';

const fs = require('fs');
const path = require('path');
const { getCacheStatePath } = require('./paths');

let _unicodeSupported = null;

// The host spawns a fresh process for every statusLine refresh (~300ms), so a
// module-level cache never pays off. Probing chcp.com directly (no cmd.exe
// shell) costs ~23ms p50 on Windows — ~38ms via execSync's shell — so the
// probe result is persisted to a state file instead: the first run pays the
// spawn, every later run reads a ~50-byte JSON file. The console code page
// effectively never changes mid-session; CODEBUDDY_HUD_FORCE_ASCII /
// FORCE_UNICODE always override, and `--uninstall` (or deleting the file)
// resets the cache.
function readUnicodeSupportCache() {
  try {
    const data = JSON.parse(fs.readFileSync(getCacheStatePath(), 'utf8'));
    if (data && typeof data.unicodeSupported === 'boolean') {
      const savedAt = typeof data.savedAt === 'number' ? data.savedAt : (data.savedAt ? Date.parse(data.savedAt) : 0);
      // probeTtlMs shortens the retention of negative probe results (see
      // supportsUnicode): a probe failure is "no data", not a code-page answer.
      const ttl = typeof data.probeTtlMs === 'number' && data.probeTtlMs > 0 ? data.probeTtlMs : 3600000;
      if (!savedAt || (Date.now() - savedAt < ttl)) {
        return data.unicodeSupported;
      }
    }
  } catch {
    // no cache yet — caller probes
  }
  return null;
}

function writeUnicodeSupportCache(value, probeTtlMs) {
  const cachePath = getCacheStatePath();
  const tmpPath = `${cachePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    const dir = path.dirname(cachePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    let existing = {};
    try {
      if (fs.existsSync(cachePath)) existing = JSON.parse(fs.readFileSync(cachePath, 'utf8')) || {};
    } catch {}
    existing.unicodeSupported = value;
    existing.savedAt = Date.now();
    if (Number.isFinite(probeTtlMs) && probeTtlMs > 0) {
      existing.probeTtlMs = probeTtlMs;
    } else {
      delete existing.probeTtlMs;
    }
    fs.writeFileSync(tmpPath, JSON.stringify(existing));
    fs.renameSync(tmpPath, cachePath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
  }
}

/**
 * Pure Unicode-support detection. Reads only its arguments, never `process.*`,
 * and performs no caching — safe to call with arbitrary plain objects in tests.
 *
 * Non-win32 precedence:
 *   1. CODEBUDDY_HUD_FORCE_ASCII=1 -> false, CODEBUDDY_HUD_FORCE_UNICODE=1 -> true
 *   2. First non-empty of LC_ALL / LC_CTYPE / LANG -> whether it is a UTF-8 locale
 *   3. All three empty -> true, unless TERM is 'dumb' or 'linux'
 *
 * On win32 the FORCE vars still apply, then true; the authoritative answer there
 * comes from chcp.com inside supportsUnicode(), which is the only place allowed
 * to spawn a subprocess.
 *
 * @param {string} platform - process.platform-like value (e.g. 'linux', 'win32').
 * @param {Record<string, string|undefined>} env - process.env-like value.
 * @returns {boolean}
 */
function detectUnicodeSupport(platform, env) {
  if (env.CODEBUDDY_HUD_FORCE_ASCII === '1') return false;
  if (env.CODEBUDDY_HUD_FORCE_UNICODE === '1') return true;

  if (platform === 'win32') return true;

  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG || '';
  if (locale !== '') return /utf-?8/i.test(locale);

  // No locale set (containers, SSH): UTF-8 is the de-facto default, except on
  // terminals known not to render it.
  const term = env.TERM || '';
  if (term === 'dumb' || term === 'linux') return false;

  return true;
}

function supportsUnicode() {
  if (_unicodeSupported !== null) return _unicodeSupported;

  // FORCE vars short-circuit everything, including the Windows probe below.
  // Mirrored in detectUnicodeSupport() so that function stays total/testable.
  if (process.env.CODEBUDDY_HUD_FORCE_ASCII === '1') {
    _unicodeSupported = false;
  } else if (process.env.CODEBUDDY_HUD_FORCE_UNICODE === '1') {
    _unicodeSupported = true;
  } else if (process.platform === 'win32') {
    const cached = readUnicodeSupportCache();
    if (cached !== null) {
      _unicodeSupported = cached;
    } else {
      // Probe the console code page directly (no cmd.exe shell): measured
      // p50 ~23ms vs ~38ms through execSync's shell. The 300ms cap keeps an
      // AV/EDR interception spike far below the host's 5s statusLine kill
      // while leaving ~8x headroom over the healthy p50.
      let probed = null;
      try {
        const { spawnSync } = require('child_process');
        const res = spawnSync('chcp.com', [], {
          encoding: 'utf8',
          timeout: 300,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        const out = !res.error && res.status === 0 ? String(res.stdout || '') : '';
        const match = out.match(/(\d+)/);
        probed = match ? match[1] === '65001' : null;
      } catch {
        probed = null;
      }
      if (probed !== null) {
        // A real code-page answer (65001 or not) is stable for the console's
        // lifetime — cache it for the standard hour.
        _unicodeSupported = probed;
        writeUnicodeSupportCache(probed);
      } else {
        // No data this frame (spawn failure or 300ms timeout). Degrade to
        // ASCII now, but only remember the failure briefly: persisting a
        // timeout as a 1h "false" would keep Unicode glyphs off for an hour
        // after a single spike on an otherwise UTF-8 console.
        _unicodeSupported = false;
        writeUnicodeSupportCache(false, 60000);
      }
    }
  } else {
    _unicodeSupported = detectUnicodeSupport(process.platform, process.env);
  }

  return _unicodeSupported;
}

function selectGlyphs(useNerdFonts, unicodeSupported) {
  if (useNerdFonts && unicodeSupported) {
    return {
      bar: '\u2588', empty: '\u2591', vbar: '\u2502', hbar: '\u2500', ellipsis: '\u2026', dot: '\u00B7',
      agentIcon: '\uDB80\uDC8B ', taskIcon: '\uF00C ', diffIcon: '\uF440 ',
      tokenIcon: '\uDB82\uDEA9 ', ctxIcon: '\uDB83\uDD10 ', modelIcon: '',
      clockIcon: '\uDB81\uDD54 ', costIcon: '', updateIcon: '\u27F3 ',
      activeIcon: '\u25D0 ', queueIcon: '\u25B8 ', doneIcon: '\uF00C ',
      effortIcons: {
        low: '\u25CB ',
        medium: '\u25D4 ',
        high: '\u25D1 ',
        xhigh: '\u25D5 ',
        max: '\u25CF ',
        ultracode: '\u26A1 ',
      },
    };
  }
  if (unicodeSupported) {
    return {
      bar: '\u2588', empty: '\u2591', vbar: '\u2502', hbar: '\u2500', ellipsis: '\u2026', dot: '\u00B7',
      agentIcon: '\u25D0 ', taskIcon: '\u2713 ', diffIcon: '\u0394 ',
      tokenIcon: '', ctxIcon: '', modelIcon: '',
      clockIcon: '\u23F1 ', costIcon: '', updateIcon: '\u27F3 ',
      activeIcon: '\u25D0 ', queueIcon: '\u25B8 ', doneIcon: '\u2713 ',
      effortIcons: {
        low: '\u25CB ',
        medium: '\u25D4 ',
        high: '\u25D1 ',
        xhigh: '\u25D5 ',
        max: '\u25CF ',
        ultracode: '\u26A1 ',
      },
    };
  }
  return {
    bar: '#', empty: '-', vbar: '|', hbar: '-', ellipsis: '...', dot: '.',
    agentIcon: '[A] ', taskIcon: '[T] ', diffIcon: '[D] ',
    tokenIcon: '', ctxIcon: '', modelIcon: '',
    clockIcon: '[t] ', costIcon: '', updateIcon: '[UP] ',
    activeIcon: '[A] ', queueIcon: '[Q] ', doneIcon: '[T] ',
    effortIcons: {
      low: '',
      medium: '',
      high: '',
      xhigh: '',
      max: '',
      ultracode: '',
    },
  };
}

function resetCache() {
  _unicodeSupported = null;
}

module.exports = { supportsUnicode, detectUnicodeSupport, selectGlyphs, resetCache };
