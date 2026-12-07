/**
 * Error-message clarification for the SEA-LION gateway (a hosted LiteLLM
 * proxy, v1.106.0). Its error envelope is OpenAI-shaped —
 * `{"error":{"message","type","param","code"}}` — so pi's flattening keeps
 * the status and the vendor `type`/`code` in the composed message
 * (`401: {"error":{"type":"auth_error",…}}`), and pi's classifiers already
 * get 429 (retryable via "rate limit"/the status token) and LiteLLM's
 * overflow wording right. The rewrites below exist for the three cases pi
 * cannot act on, each grounded in a recorded body (research/providers/
 * sea-lion/raw/probe-results.json, 2026-11-26):
 *
 *  1. Overflow. LiteLLM's pre-call ContextWindowExceededError wording
 *     ("…exceeds the model's maximum context length…", "maximum context
 *     length is N tokens") already matches pi-ai's OVERFLOW_PATTERNS, so
 *     `normalizeOverflowError` returns null for it — "no rewrite needed"
 *     is asserted against the real classifier in test/errors.test.ts. The
 *     marker is added only for overflow dialects pi would miss. Two vetoes
 *     run FIRST: a rate-limit veto (a 429 must never be laundered into a
 *     destructive compaction loop) and a cap-oracle veto — the recorded
 *     `max_tokens=99999999 cannot be greater than max_model_len=262144`
 *     400 is a bad-parameter rejection, NOT a prompt overflow, and must
 *     never trigger compaction.
 *
 *  2. Auth. 401 `auth_error` (no key) / `token_not_found_in_db` (bad key)
 *     are one gateway sentence; the rewrite names the Playground (key
 *     creation), `/login sea-lion` and `SEA_LION_API_KEY`.
 *
 *  3. Model access. 403 `key_model_access_denied` (KEY1) /
 *     `team_model_access_denied` (KEY2) conflate "unknown id" with "not
 *     granted" — measured with an impossible id on both keys, 2026-11-26.
 *     The rewrite says to pair the id with the live `GET /v1/models`
 *     listing / this catalog (a documented id can be unserved, e.g.
 *     Llama-SEA-LION-v3.5-70B-R answers exactly this 403).
 *
 * Every rewrite appends the original message, keeping the substrings pi's
 * classifiers key on (the status token, the vendor type/code), so a rewrite
 * can change classification in neither direction — the negative-safety
 * tests in test/errors.test.ts assert exactly that against pi's real
 * `isRetryableAssistantError` / `isContextOverflow` / `getOverflowPatterns`.
 */

import { getOverflowPatterns } from "@earendil-works/pi-ai";
import { API_KEY_ENV_VAR, DOCS_URL, PROVIDER_ID, TRY_URL } from "./models.ts";

/** pi's compaction marker — the literal `isContextOverflow` fires on. */
export const OVERFLOW_MARKER = "context_length_exceeded: ";

/** Never treat a throttle as an overflow (the team limit is 10 req/min, measured). */
const RATE_LIMIT_VETO_RE =
  /rate.?limit|too many requests|\b429\b|\bRPM\b|\bTPM\b|\bRPD\b|\bTPD\b|x-ratelimit/i;

/**
 * The cap-oracle rejection is a bad max_tokens PARAMETER, not a prompt
 * overflow: "max_tokens=99999999 cannot be greater than max_model_len=…
 * (parameter=max_tokens …)". Must never trigger compaction.
 */
const CAP_ORACLE_VETO_RE = /parameter=max_tokens|cannot be greater than max_(?:model_len|total_tokens)/i;

/** Overflow signals for dialects pi's own patterns might miss. */
const OVERFLOW_RE =
  /context window exceeded|exceeds? (?:the )?(?:model'?s )?maximum context length|maximum context length is \d+|exceeds (?:the )?context capacity|input \(\d+ tokens\) is longer than|input is too long|prompt (?:is )?too long|too many tokens|token limit exceeded|context[_ ]length[_ ]exceeded/i;

/** Recorded 401 family: no key (`auth_error`) or bad key (`token_not_found_in_db`). */
const AUTH_RE =
  /\b401\b|"type"\s*:\s*"(?:auth_error|token_not_found_in_db)"|authentication error/i;

/** Recorded 403 family: model not available for this key (unknown id OR not granted). */
const MODEL_ACCESS_RE =
  /\b403\b|"type"\s*:\s*"(?:key_model_access_denied|team_model_access_denied)"|not available for this api key/i;

/**
 * Map a SEA-LION overflow onto pi's `context_length_exceeded` marker — but
 * only when pi's own patterns would miss it (LiteLLM's standard wording is
 * already covered). Returns the rewritten text, or null when the error is
 * not a genuine overflow (or already rewritten — idempotent).
 */
export function normalizeOverflowError(errorMessage: string): string | null {
  if (!errorMessage) return null;
  if (errorMessage.startsWith(OVERFLOW_MARKER)) return null;
  if (RATE_LIMIT_VETO_RE.test(errorMessage)) return null;
  if (CAP_ORACLE_VETO_RE.test(errorMessage)) return null;
  if (!OVERFLOW_RE.test(errorMessage)) return null;
  if (getOverflowPatterns().some((pattern) => pattern.test(errorMessage))) return null;
  return `${OVERFLOW_MARKER}${errorMessage}`;
}

/**
 * A readable auth failure, or undefined when the message is not that case.
 * Keeps the original text (the bad-key body carries the masked key hash,
 * not the key itself).
 */
export function clarifyAuthError(errorMessage: string): string | undefined {
  const trimmed = errorMessage.trim();
  if (!AUTH_RE.test(trimmed)) return undefined;
  return (
    `${PROVIDER_ID}: authentication failed (HTTP 401). The Trial API key is missing, ` +
    "invalid or revoked — create/verify it in the SEA-LION Playground (Google sign-in, " +
    `one key per user, shown once) at ${TRY_URL} (see ${DOCS_URL}), then run ` +
    `\`/login ${PROVIDER_ID}\` or set ${API_KEY_ENV_VAR}. ` +
    `Original message: ${errorMessage}`
  );
}

/**
 * A readable model-access failure, or undefined when the message is not
 * that case. The 403 conflates "unknown id" with "not granted for this key",
 * so the rewrite points at the live listing instead of claiming the id is
 * invalid.
 */
export function clarifyModelAccessError(errorMessage: string): string | undefined {
  const trimmed = errorMessage.trim();
  if (!MODEL_ACCESS_RE.test(trimmed)) return undefined;
  return (
    `${PROVIDER_ID}: the requested model is not available for this API key (HTTP 403, ` +
    "key/team_model_access_denied). The proxy conflates “unknown id” with “not granted”: " +
    "compare the id against the live `GET /v1/models` listing / this plugin's catalog — " +
    "a documented id can be unserved (aisingapore/Llama-SEA-LION-v3.5-70B-R answers " +
    `exactly this 403, measured 2026-11-26). Pick a listed model, or run \`/login ${PROVIDER_ID}\` ` +
    `with a key that has the model granted. ` +
    `Original message: ${errorMessage}`
  );
}

/** True when an assistant message is a SEA-LION auth failure worth clarifying. */
export function shouldClarifyAuth(message: {
  role: string;
  stopReason?: string;
  provider?: string;
  errorMessage?: string;
}): boolean {
  return (
    message.role === "assistant" &&
    message.stopReason === "error" &&
    message.provider === PROVIDER_ID &&
    typeof message.errorMessage === "string" &&
    AUTH_RE.test(message.errorMessage.trim())
  );
}

/** True when an assistant message is a SEA-LION model-access failure. */
export function shouldClarifyModelAccess(message: {
  role: string;
  stopReason?: string;
  provider?: string;
  errorMessage?: string;
}): boolean {
  return (
    message.role === "assistant" &&
    message.stopReason === "error" &&
    message.provider === PROVIDER_ID &&
    typeof message.errorMessage === "string" &&
    MODEL_ACCESS_RE.test(message.errorMessage.trim())
  );
}
