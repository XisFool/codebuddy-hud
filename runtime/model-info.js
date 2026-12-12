'use strict';

const fs = require('fs');
const path = require('path');
const { getSettingsPath, getSessionEffortStatePath } = require('./paths');
const { parseSettingsJson } = require('./settings-file');

let _cachedSettingsEffort = null;
let _cachedSettingsEffortLoaded = false;
let _cachedSettingsEffortTime = 0;
let _cachedSettingsPath = null;

function getSettingsReasoningEffort() {
  let settingsPath;
  try {
    settingsPath = path.resolve(getSettingsPath());
  } catch {
    return null;
  }

  const now = Date.now();
  if (
    _cachedSettingsEffortLoaded
    && _cachedSettingsPath === settingsPath
    && now - _cachedSettingsEffortTime < 5000
  ) {
    return _cachedSettingsEffort;
  }

  let effort = null;
  try {
    if (fs.existsSync(settingsPath)) {
      const data = parseSettingsJson(fs.readFileSync(settingsPath, 'utf8'));
      effort = (data && typeof data === 'object' && data.reasoningEffort) ? data.reasoningEffort : null;
    }
  } catch {
    effort = null;
  }

  _cachedSettingsEffort = effort;
  _cachedSettingsEffortLoaded = true;
  _cachedSettingsEffortTime = now;
  _cachedSettingsPath = settingsPath;
  return effort;
}

const VALID_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode'];

const EFFORT_ALIASES = {
  med: 'medium',
  'extra-high': 'xhigh',
  extra_high: 'xhigh',
  'x-high': 'xhigh',
  maximum: 'max',
  ultra: 'ultracode',
  'ultra-code': 'ultracode',
  ultra_code: 'ultracode',
};

// Whitelist exit. The effort label reaches stdout essentially verbatim, and
// one of its sources — config.defaultEffortLevel — comes from a
// codebuddy-hud.config.json in the conversation cwd, i.e. from whatever repo
// the user happens to be in. A value outside the whitelist is treated as
// untrusted and the resolution chain falls through to the next source.
function normalizeEffort(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  if (VALID_EFFORT_LEVELS.includes(v)) return v;
  if (EFFORT_ALIASES[v]) return EFFORT_ALIASES[v];
  return null;
}

// --- Session effort signal from the conversation transcript -----------------
//
// `/effort ultracode` is stored ONLY in the host's in-memory session meta
// (workflowEffortLevel is not part of the persisted meta subset), while
// non-ultracode levels are also persisted to settings.json's reasoningEffort.
// The statusLine payload itself carries no effort field, so with ultracode
// active the stale settings value would win. The durable per-session source
// is the transcript, where the host persists two entry shapes, both as
// `type:'message'` / `role:'user'` records flagged `providerData.skipRun`:
//   1. the command record whose whole text is `<command-name>/effort
//      </command-name><command-args>LEVEL</command-args>`,
//   2. its stdout record, which may reject that attempt or carry an
//      ultra_effort_enter / ultra_effort_exit system reminder.
// Entries are parsed structurally and scanned newest-first. Raw text matching
// is NOT viable: reasoning / tool-call / assistant entries routinely echo
// these marker strings in agent sessions (measured on a real session: every
// tail marker was an echo, and the newest echo won with an arbitrary value).
// The active-mode reminder (`ultra_effort_active`) is never persisted and is
// therefore not a signal at all.

const EFFORT_SIGNAL_TAIL_BYTES = 256 * 1024;
const EFFORT_SIGNAL_HEAD_BYTES = 64 * 1024;
const EFFORT_SIGNAL_MAX_LINES = 400;

function readSessionEffortState(transcriptPath) {
  if (!transcriptPath) return { exists: false, effort: null };
  try {
    const statePath = getSessionEffortStatePath(transcriptPath);
    if (!fs.existsSync(statePath)) return { exists: false, effort: null };
    const data = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    if (!data || data.version !== 1) return { exists: false, effort: null };
    const effort = (typeof data.effort === 'string') ? data.effort : null;
    return { exists: true, effort };
  } catch {
    return { exists: false, effort: null };
  }
}

function writeSessionEffortState(transcriptPath, effort) {
  if (!transcriptPath) return;
  let tmpPath = null;
  try {
    const statePath = getSessionEffortStatePath(transcriptPath);
    const dir = path.dirname(statePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    tmpPath = `${statePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify({
      version: 1,
      effort: effort || null,
      updatedAt: Date.now(),
    }), 'utf8');
    fs.renameSync(tmpPath, statePath);
  } catch {
    if (tmpPath) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    }
    // 静默降级，绝不阻塞渲染
  }
}

const EFFORT_COMMAND_RE = /^<command-name>\/effort<\/command-name><command-args>([^<]{0,40})<\/command-args>$/;

function localCommandText(entry) {
  if (entry?.type !== 'message' || entry.role !== 'user' || entry.providerData?.skipRun !== true) return '';
  if (typeof entry.content === 'string') return entry.content;
  if (!Array.isArray(entry.content)) return '';
  let text = '';
  for (const block of entry.content) {
    if (block && typeof block.text === 'string') text += block.text;
  }
  return text;
}

// Only the command's own adjacent stdout can invalidate an otherwise valid
// argument. Older transcripts may have just the command and no result.
function isRejectedEffort(line, argument) {
  if (!line || !line.includes('<local-command-stdout>')) return false;
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return false;
  }
  const output = /^<local-command-stdout>([\s\S]*)<\/local-command-stdout>$/.exec(localCommandText(entry).trim());
  if (!output) return false;
  const text = output[1].trim().toLowerCase();
  const level = argument.trim().toLowerCase();
  return text.startsWith(`\`${level}\` is not supported by the current model.`)
    || text.startsWith(`invalid effort level: \`${level}\`.`)
    || (level === 'ultracode' && text.startsWith('`/effort ultracode` is unavailable:'));
}

// Returns { decisive, value }: value is a whitelisted effort level, or null
// when the newest record proves no session override (e.g. ultracode exited).
// Non-decisive results keep the scan going at older records.
function decideEffortFromEntry(entry, nextLine) {
  const text = localCommandText(entry);
  const command = EFFORT_COMMAND_RE.exec(text.trim());
  if (command) {
    // An empty or non-whitelisted argument (picker opened, a rejected level,
    // or the host's own unresolved `${level}` template) never changed the
    // session state, so older records still describe the current effort.
    const normalized = normalizeEffort(command[1]);
    if (!normalized) return { decisive: false, value: null };
    if (isRejectedEffort(nextLine, command[1])) return { decisive: false, rejected: true };
    return { decisive: true, value: normalized, provisional: !nextLine };
  }
  if (text.includes('ultra_effort_exit')) return { decisive: true, value: null };
  if (text.includes('ultra_effort_enter')) return { decisive: true, value: 'ultracode' };
  return { decisive: false, value: null };
}

function scanChunkForEffortSignal(fd, offset, length) {
  if (length <= 0) return { decisive: false, value: null };
  try {
    const buf = Buffer.alloc(length);
    const bytesRead = fs.readSync(fd, buf, 0, length, offset);
    if (!Number.isSafeInteger(bytesRead) || bytesRead <= 0) {
      return { decisive: false, value: null };
    }
    const lines = buf.toString('utf8', 0, bytesRead).split('\n');
    let scanned = 0;
    let followingLine;
    let sawRejection = false;
    for (let i = lines.length - 1; i >= 0 && scanned < EFFORT_SIGNAL_MAX_LINES; i--) {
      const line = lines[i].trim();
      if (!line) continue;
      scanned++;
      const nextLine = followingLine;
      followingLine = line;
      if (!line.includes('/effort') && !line.includes('ultra_effort') && !line.includes('reasoningEffort')) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue; // partial first line of the window or a corrupt line
      }
      const decision = decideEffortFromEntry(entry, nextLine);
      if (decision.decisive) return decision;
      if (decision.rejected) sawRejection = true;
    }
    // A complete scan can also clear a rejected value cached by older HUDs.
    if (sawRejection && offset === 0 && scanned < EFFORT_SIGNAL_MAX_LINES) {
      return { decisive: true, value: null };
    }
    return { decisive: false, value: null };
  } catch {
    return { decisive: false, value: null };
  }
}

function getTranscriptEffortSignal(transcriptPath, cwd) {
  if (!transcriptPath || typeof transcriptPath !== 'string' || transcriptPath.includes('\0')) return null;
  let resolved;
  try {
    resolved = path.isAbsolute(transcriptPath)
      ? transcriptPath
      : path.resolve(cwd || process.cwd(), transcriptPath);
  } catch {
    return null;
  }

  let size = 0;
  try {
    size = fs.statSync(resolved).size;
  } catch {
    return null;
  }
  if (size <= 0) return null;

  let fd = null;
  try {
    fd = fs.openSync(resolved, 'r');
    // 1. 尾部优先扫描（Tail First）：维持 256KB 尾扫
    const tailLen = Math.min(EFFORT_SIGNAL_TAIL_BYTES, size);
    const tailOffset = size - tailLen;
    const tailDecision = scanChunkForEffortSignal(fd, tailOffset, tailLen);
    if (tailDecision.decisive) {
      // A refresh can land between the command and its rejection. Keep the
      // previous cache until another record follows the command.
      if (!tailDecision.provisional) writeSessionEffortState(resolved, tailDecision.value);
      return tailDecision.value;
    }

    // 2. 会话缓存继承（Cache Fallback）：若尾部未见任何 effort 决策，读取 Session 缓存
    const cached = readSessionEffortState(resolved);
    if (cached.exists) {
      return cached.effort;
    }

    // 3. 首扫大文件正向冷启动兜底（Bounded Head Scan on Cache Miss）
    // 仅当 size > 256KB 且本地完全无 Session 缓存时，读取前 64KB
    if (size > EFFORT_SIGNAL_TAIL_BYTES) {
      const headLen = Math.min(EFFORT_SIGNAL_HEAD_BYTES, size);
      const headDecision = scanChunkForEffortSignal(fd, 0, headLen);
      if (headDecision.decisive) {
        writeSessionEffortState(resolved, headDecision.value);
        return headDecision.value;
      }
    }

    // 无论是否找到，记录空状态防止重复进行 head scan，并杜绝后续幽灵复活
    writeSessionEffortState(resolved, null);
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* already closed */ }
    }
  }
}

/**
 * Resolve model thinking/effort level (low, medium, high, xhigh, max, ultracode).
 * @param {object} cbData
 * @param {object} [config]
 * @returns {string|null}
 */
function resolveEffortLevel(cbData, config) {
  if (!cbData) return null;

  let effort = normalizeEffort(cbData.reasoning_effort);
  if (effort) return effort;

  if (cbData.model) {
    effort = normalizeEffort(cbData.model.effort) || normalizeEffort(cbData.model.reasoning_effort);
    if (effort) return effort;
  }

  // Prefer session evidence for modes like ultracode. The host omits the
  // level from /model confirmations, so a previous /effort can still be stale.
  effort = getTranscriptEffortSignal(
    cbData.transcript_path,
    cbData.cwd || (cbData.workspace && cbData.workspace.current_dir),
  );
  if (effort) return effort;

  effort = normalizeEffort(getSettingsReasoningEffort());
  if (effort) return effort;

  return normalizeEffort(config && config.defaultEffortLevel);
}

/**
 * Resolve an actual credit spend reported directly in the statusLine payload.
 * Model metadata contains a rate (for example, "x0.17 credits"), not what the
 * current conversation spent. Returning it here produced a misleading
 * "0.00x credits" fallback when the metadata was absent or encoded.
 * @param {object} cbData
 * @returns {number|null}
 */
function resolveCreditSpend(cbData) {
  const value = cbData && cbData.cost && cbData.cost.credits;
  if (value === undefined || value === null || value === '') return null;
  const credits = Number(value);
  return Number.isFinite(credits) && credits >= 0 ? credits : null;
}

function resetModelInfoCache() {
  _cachedSettingsEffort = null;
  _cachedSettingsEffortLoaded = false;
  _cachedSettingsEffortTime = 0;
  _cachedSettingsPath = null;
}

module.exports = {
  resolveEffortLevel,
  resolveCreditSpend,
  resetModelInfoCache,
};
