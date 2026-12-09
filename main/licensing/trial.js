// ============================================================
// SmartPDF - Trial / licence date maths (pure functions)
// ------------------------------------------------------------
// Kept dependency-free so it can be unit tested in plain Node.
// ============================================================
'use strict';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Compute trial progress.
 *
 * `maxSeenMs` is the newest wall-clock time the app has ever
 * observed. Using max(now, maxSeen) means moving the clock
 * backwards cannot extend the trial.
 *
 * @param {{firstRunMs: number, nowMs: number, maxSeenMs?: number,
 *          trialDays?: number}} input
 */
function computeTrial(input) {
  const trialDays = Number.isFinite(input.trialDays) ? input.trialDays : 30;
  const firstRunMs = Number.isFinite(input.firstRunMs) ? input.firstRunMs : input.nowMs;
  const maxSeenMs = Number.isFinite(input.maxSeenMs) ? input.maxSeenMs : 0;
  const effectiveNow = Math.max(input.nowMs, maxSeenMs, firstRunMs);

  const durationMs = trialDays * DAY_MS;
  const expiresAtMs = firstRunMs + durationMs;
  const elapsedMs = Math.max(0, effectiveNow - firstRunMs);
  const remainingMs = Math.max(0, expiresAtMs - effectiveNow);

  const daysUsed = Math.floor(elapsedMs / DAY_MS);
  const daysLeft = Math.max(0, Math.ceil(remainingMs / DAY_MS));

  return {
    trialDays,
    firstRunMs,
    expiresAtMs,
    daysUsed,
    daysLeft,
    expired: effectiveNow >= expiresAtMs,
    effectiveNowMs: effectiveNow,
  };
}

/**
 * Detect a backwards clock jump. A small tolerance absorbs NTP
 * corrections and timezone quirks; anything bigger is suspicious.
 */
function detectClockRollback(input) {
  const toleranceMs = Number.isFinite(input.toleranceMs)
    ? input.toleranceMs
    : 60 * 60 * 1000; // 1 hour
  if (!Number.isFinite(input.maxSeenMs) || input.maxSeenMs <= 0) return false;
  return input.nowMs < input.maxSeenMs - toleranceMs;
}

/**
 * Remaining days on a licence (null expiry = perpetual).
 * @param {{expiresAtMs: number|null, nowMs: number}} input
 */
function computeLicenseRemaining(input) {
  if (!Number.isFinite(input.expiresAtMs)) {
    return { daysLeft: null, expired: false };
  }
  const remaining = input.expiresAtMs - input.nowMs;
  return {
    daysLeft: Math.max(0, Math.ceil(remaining / DAY_MS)),
    expired: remaining <= 0,
  };
}

module.exports = { DAY_MS, computeTrial, detectClockRollback, computeLicenseRemaining };
