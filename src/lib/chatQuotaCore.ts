/** Pure daily-quota policy shared by the Firestore adapter and deterministic tests. */
export const DAILY_CHAT_LIMIT = 55;
export const CHAT_QUOTA_WINDOW_MS = 24 * 60 * 60 * 1000;
/**
 * Safety cap on questions from ALL guests together per rolling 24h. Without
 * accounts one person can mint many guest ids, so this keeps the shared Gemini
 * key pool (108 free keys) from being drained. Keep in sync with firestore.rules.
 */
export const GLOBAL_DAILY_CHAT_LIMIT = 1500;

export type ChatQuotaRecord = { count: number; windowStartMs: number };
export type ChatQuotaDecision = {
  allowed: boolean;
  bypassed: boolean;
  next: ChatQuotaRecord | null;
  remaining: number | null;
  resetAtMs: number | null;
};

export function decideChatQuota(options: {
  current: ChatQuotaRecord | null;
  nowMs: number;
  owner: boolean;
  /** Cap for this counter; defaults to the per-user limit. */
  limit?: number;
}): ChatQuotaDecision {
  const { current, nowMs, owner, limit = DAILY_CHAT_LIMIT } = options;
  if (owner) return { allowed: true, bypassed: true, next: current, remaining: null, resetAtMs: null };
  const validCurrent = current && Number.isInteger(current.count) && current.count >= 0 && Number.isFinite(current.windowStartMs)
    ? current : null;
  const expired = !validCurrent || nowMs - validCurrent.windowStartMs >= CHAT_QUOTA_WINDOW_MS;
  const count = expired ? 0 : validCurrent.count;
  const windowStartMs = expired ? nowMs : validCurrent.windowStartMs;
  if (count >= limit) {
    return { allowed: false, bypassed: false, next: validCurrent, remaining: 0, resetAtMs: windowStartMs + CHAT_QUOTA_WINDOW_MS };
  }
  const next = { count: count + 1, windowStartMs };
  return {
    allowed: true,
    bypassed: false,
    next,
    remaining: limit - next.count,
    resetAtMs: windowStartMs + CHAT_QUOTA_WINDOW_MS,
  };
}
