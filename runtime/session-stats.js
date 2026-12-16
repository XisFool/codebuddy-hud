'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getSessionStatsStatePath, normalizePlatformPath } = require('./paths');
const { resolveContextInputTokens } = require('./parser');

const SESSION_STATS_VERSION = 1;
// Adaptive /clear detection thresholds: balance long initial prompts (3-4k tokens
// with Rules/Skills) against normal conversation fluctuations to prevent false
// positives while catching genuine session resets across all conversation sizes.
const CLEAR_INITIAL_MAX_TOKENS = 4096;  // Tolerate long system prompts
const CLIFF_DROP_MIN_TOKENS = 3000;     // Absolute drop floor (prevent trim misdetection)
const CLIFF_DROP_RATIO = 0.5;           // Cliff threshold: 50% relative drop
const MID_SESSION_MIN_TOKENS = 6000;    // Mid-size session accumulation floor
const MID_SESSION_RATIO = 0.65;         // Mid-size session relative drop threshold

function finiteNonNegative(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function hashValue(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function resolveTranscriptPath(transcriptPath, cwd) {
  if (typeof transcriptPath !== 'string' || !transcriptPath || transcriptPath.includes('\0')) return null;
  try {
    return path.isAbsolute(transcriptPath)
      ? path.resolve(transcriptPath)
      : path.resolve(typeof cwd === 'string' && cwd ? cwd : process.cwd(), transcriptPath);
  } catch {
    return null;
  }
}

// `session_id` is deliberately not used as the primary file name. Some hosts
// retain a transcript while changing its session id after a clear; retaining
// one checkpoint lets us spot that transition and reset the visible counters.
function getSessionIdentity(cbData, cwd) {
  const transcriptPath = resolveTranscriptPath(cbData && cbData.transcript_path, cwd);
  if (transcriptPath) return `transcript:${normalizePlatformPath(transcriptPath)}`;
  if (cbData && typeof cbData.session_id === 'string' && cbData.session_id && !cbData.session_id.includes('\0')) {
    return `session:${cbData.session_id}`;
  }
  return null;
}

function getResetSignal(cbData) {
  const context = cbData && cbData.context_window;
  const usage = context && typeof context === 'object' ? context.current_usage : null;
  const rawInput = finiteNonNegative(usage && typeof usage === 'object' ? usage.input_tokens : null);
  // A zero counter is not usable cache telemetry. Treating it as "cache data
  // exists" would resolve the occupancy to 0 when input_tokens is absent and
  // fabricate a cliff for a frame that simply has no usable figure.
  const cacheRead = finiteNonNegative(usage && typeof usage === 'object' ? usage.cache_read_input_tokens : null);
  const cacheWrite = finiteNonNegative(usage && typeof usage === 'object' ? usage.cache_creation_input_tokens : null);
  const hasCacheData = (cacheRead !== null && cacheRead > 0)
    || (cacheWrite !== null && cacheWrite > 0);
  // Compare the same occupied-context figure the HUD renders (see
  // parser.resolveContextInputTokens): a warm-cache call usually arrives with
  // the served cache deducted, so the raw residual reads as a cliff and the
  // heuristics below would mislabel it /clear. The arbitration keeps a
  // genuinely un-deducted payload intact and restores a deducted one.
  // null means "no usable figure" and must never be compared as zero.
  return {
    totalInputTokens: finiteNonNegative(context && typeof context === 'object' ? context.total_input_tokens : null),
    currentInputTokens: (rawInput === null && !hasCacheData) ? null : resolveContextInputTokens(context),
  };
}

function normalizeCost(costData) {
  const cost = costData || {};
  return {
    linesAdded: finiteNonNegative(cost.linesAdded) || 0,
    linesRemoved: finiteNonNegative(cost.linesRemoved) || 0,
    totalDurationMs: finiteNonNegative(cost.totalDurationMs) || 0,
    apiDurationMs: finiteNonNegative(cost.apiDurationMs) || 0,
  };
}

function createBaseline(cost) {
  return {
    linesAdded: cost.linesAdded,
    linesRemoved: cost.linesRemoved,
    totalDurationMs: cost.totalDurationMs,
    apiDurationMs: cost.apiDurationMs,
  };
}

function normalizeBaseline(value) {
  if (!value || typeof value !== 'object') return null;
  const values = ['linesAdded', 'linesRemoved', 'totalDurationMs', 'apiDurationMs'];
  if (values.some(key => finiteNonNegative(value[key]) === null)) return null;
  return createBaseline(value);
}

function readState(statePath, identityHash, transcriptSize) {
  try {
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    if (!state || state.version !== SESSION_STATS_VERSION || state.identityHash !== identityHash) return null;
    const baseline = normalizeBaseline(state.baseline);
    if (!baseline || !state.signal || typeof state.signal !== 'object') return null;

    // Transcript physical truncation detection: if the current transcript file is
    // smaller than the last recorded size, the host truncated or rewrote it during
    // /clear. This is an OS-level hard signal with zero false-positive risk.
    let truncated = false;
    if (Number.isSafeInteger(state.transcriptSize) && state.transcriptSize > 0
        && Number.isSafeInteger(transcriptSize) && transcriptSize > 0
        && transcriptSize < state.transcriptSize) {
      truncated = true;
    }

    return {
      baseline,
      sessionIdHash: typeof state.sessionIdHash === 'string' ? state.sessionIdHash : null,
      signal: {
        totalInputTokens: finiteNonNegative(state.signal.totalInputTokens),
        currentInputTokens: finiteNonNegative(state.signal.currentInputTokens),
      },
      updatedAt: finiteNonNegative(state.updatedAt) || 0,
      transcriptSize: Number.isSafeInteger(state.transcriptSize) ? state.transcriptSize : 0,
      truncated,
    };
  } catch {
    return null;
  }
}

function writeState(statePath, state) {
  let tmpPath = null;
  try {
    const dir = path.dirname(statePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    tmpPath = `${statePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify(state));
    fs.renameSync(tmpPath, statePath);
  } catch {
    if (tmpPath) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    }
    // State persistence is optional. Rendering must never fail because a home
    // directory is read-only or another HUD process is replacing this file.
  }
}

function counterDropped(current, previous) {
  return current !== null && previous !== null && current < previous;
}

// Cliff drop: detects dramatic conversation resets where context plummets by both
// a large relative percentage (50%+) AND an absolute floor (3000+ tokens). This
// catches long sessions (e.g. 25k -> 3.5k) while ignoring normal context window
// trimming or small fluctuations that would otherwise false-positive.
function isCliffDrop(current, previous) {
  if (current === null || previous === null || current >= previous) return false;
  const relativeDrop = current <= previous * CLIFF_DROP_RATIO;
  const absoluteDrop = (previous - current) >= CLIFF_DROP_MIN_TOKENS;
  return relativeDrop && absoluteDrop;
}

// Return to initial: detects mid-size session clears where context returns to the
// initial prompt region (<= 4096) from an accumulated conversation (>= 6000),
// with a significant relative drop (35%+). This avoids false positives on:
//   - Normal 5200 -> 4800 fluctuations (neither crosses the initial threshold)
//   - Long initial prompts at 3800 tokens (no previous accumulation to compare)
function isReturnedToInitial(current, previous) {
  if (current === null || previous === null || current >= previous) return false;
  return (current <= CLEAR_INITIAL_MAX_TOKENS)
    && (previous >= MID_SESSION_MIN_TOKENS)
    && (current <= previous * MID_SESSION_RATIO);
}

// Integrated context reset detector: combines cliff-drop and return-to-initial
// strategies to reliably identify /clear across all conversation sizes without
// false positives on normal context window management.
function isContextReset(current, previous) {
  return isCliffDrop(current, previous) || isReturnedToInitial(current, previous);
}

function costCounterDropped(cost, baseline) {
  return cost.linesAdded < baseline.linesAdded
    || cost.linesRemoved < baseline.linesRemoved
    || cost.totalDurationMs < baseline.totalDurationMs
    || cost.apiDurationMs < baseline.apiDurationMs;
}

function subtractBaseline(cost, baseline) {
  return {
    linesAdded: Math.max(0, cost.linesAdded - baseline.linesAdded),
    linesRemoved: Math.max(0, cost.linesRemoved - baseline.linesRemoved),
    totalDurationMs: Math.max(0, cost.totalDurationMs - baseline.totalDurationMs),
    apiDurationMs: Math.max(0, cost.apiDurationMs - baseline.apiDurationMs),
  };
}

// The host's cost fields are process-cumulative. `/clear` may preserve those
// fields even though it starts a new conversation, so retain a per-transcript
// baseline and subtract it only after a reliable reset signal.
function getLogicalSessionCostData(cbData, costData, opts) {
  const options = opts || {};
  const cost = normalizeCost(costData);
  const identity = getSessionIdentity(cbData, options.cwd);
  if (!identity) return cost;

  const identityHash = hashValue(identity);
  let statePath;
  try {
    statePath = typeof options.statePath === 'string' && options.statePath
      ? options.statePath
      : getSessionStatsStatePath(identity);
  } catch {
    return cost;
  }

  // Get transcript size for physical truncation detection (hard signal)
  let transcriptSize = 0;
  const transcriptPath = resolveTranscriptPath(cbData && cbData.transcript_path, options.cwd);
  if (transcriptPath) {
    try {
      transcriptSize = fs.statSync(transcriptPath).size;
    } catch { /* file missing or inaccessible */ }
  }

  const sessionIdHash = cbData && typeof cbData.session_id === 'string' && cbData.session_id
    ? hashValue(cbData.session_id)
    : null;
  const signal = getResetSignal(cbData);
  const previous = readState(statePath, identityHash, transcriptSize);
  let baseline = previous ? previous.baseline : createBaseline({
    linesAdded: 0,
    linesRemoved: 0,
    totalDurationMs: 0,
    apiDurationMs: 0,
  });

  // Identity miss = a new conversation (the host swaps the transcript on /clear)
  // or a fresh window/process. The payload's cost fields are already the exact
  // cumulative figures of whatever is starting now — anchor the baseline there
  // so visible Δ/⏱ restart at zero. No shared state can be stale, expired, or
  // cross-contaminated by sibling windows.
  if (!previous) {
    baseline = createBaseline(cost);
  }

  // Multi-layer /clear detection with forward compatibility for explicit signals
  const explicitClearSignal = Boolean(cbData && (cbData.clear_signal || cbData.is_clear));
  const transcriptTruncated = Boolean(previous && previous.truncated);
  const sessionIdChanged = Boolean(previous && sessionIdHash && previous.sessionIdHash
    && sessionIdHash !== previous.sessionIdHash);
  // Compaction can shrink the current prompt while cumulative input keeps growing.
  const inputGrew = previous && previous.signal.totalInputTokens !== null
    && signal.totalInputTokens > previous.signal.totalInputTokens;
  const inputCountersReset = Boolean(previous && (
    counterDropped(signal.totalInputTokens, previous.signal.totalInputTokens)
    || (!inputGrew && isContextReset(signal.currentInputTokens, previous.signal.currentInputTokens))
  ));
  const hostCostCountersReset = Boolean(previous && costCounterDropped(cost, baseline));
  const reset = explicitClearSignal || transcriptTruncated || sessionIdChanged
    || inputCountersReset || hostCostCountersReset;
  // If only host cost counters fell, they already describe a new session and
  // should remain visible. If the context/session reset while cumulative cost
  // remains high, use that high value as the new baseline instead.
  if (explicitClearSignal || transcriptTruncated || sessionIdChanged || inputCountersReset) {
    baseline = createBaseline(cost);
  } else if (hostCostCountersReset) {
    baseline = createBaseline({
      linesAdded: 0,
      linesRemoved: 0,
      totalDurationMs: 0,
      apiDurationMs: 0,
    });
  }

  const baselineChanged = Boolean(
    !previous ||
    baseline.linesAdded !== previous.baseline.linesAdded ||
    baseline.linesRemoved !== previous.baseline.linesRemoved ||
    baseline.totalDurationMs !== previous.baseline.totalDurationMs ||
    baseline.apiDurationMs !== previous.baseline.apiDurationMs
  );
  const signalChanged = Boolean(
    !previous ||
    signal.totalInputTokens !== previous.signal.totalInputTokens ||
    signal.currentInputTokens !== previous.signal.currentInputTokens
  );
  // A failed stat must not erase the last usable size when other fields change.
  const nextTranscriptSize = Number.isSafeInteger(transcriptSize) && transcriptSize > 0
    ? transcriptSize : (previous ? previous.transcriptSize : 0);
  const transcriptSizeChanged = Boolean(previous && nextTranscriptSize !== previous.transcriptSize);
  const isDirty = !previous || reset || sessionIdChanged || baselineChanged || signalChanged || transcriptSizeChanged;

  if (isDirty) {
    writeState(statePath, {
      version: SESSION_STATS_VERSION,
      identityHash,
      sessionIdHash,
      baseline,
      signal,
      transcriptSize: nextTranscriptSize,
      updatedAt: Date.now(),
    });
  }

  return subtractBaseline(cost, baseline);
}

module.exports = {
  getLogicalSessionCostData,
  getSessionIdentity,
  getResetSignal,
  SESSION_STATS_VERSION,
};
