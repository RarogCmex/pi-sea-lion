/**
 * errors.ts tests — Layer 3 (negative-safety against pi's REAL classifiers)
 * plus the recorded-body chain: recorded gateway body → pi-ai's real adapter
 * (stub fetch) → the exact `errorMessage` pi composes → our rewrites →
 * `isRetryableAssistantError` / `isContextOverflow` before and after.
 *
 * The bodies below are verbatim from research/providers/sea-lion/raw/
 * probe-results.json (2026-11-26). The LiteLLM overflow wording and a 429
 * body were NOT captured live (an accepted oversized prompt could be billed
 * in full; no 429 was provoked during paced probing) — the two synthetic
 * fixtures are clearly labelled.
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import {
  getOverflowPatterns,
  isContextOverflow,
  isRetryableAssistantError,
  normalizeContext,
  type AssistantMessage,
  type Model,
} from "@earendil-works/pi-ai";
import { CATALOG_BY_ID } from "../catalog.ts";
import {
  clarifyAuthError,
  clarifyModelAccessError,
  normalizeOverflowError,
  shouldClarifyAuth,
  shouldClarifyModelAccess,
} from "../errors.ts";
import { DEFAULT_BASE_URL, PROVIDER_ID, entryToModel } from "../models.ts";

const api = openAICompletionsApi();

function model(): Model<"openai-completions"> {
  return entryToModel(CATALOG_BY_ID.get("aisingapore/Qwen-SEA-LION-v4.5-27B-IT")!, DEFAULT_BASE_URL);
}

function assistant(errorMessage: string): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: "openai-completions",
    provider: PROVIDER_ID,
    model: "aisingapore/Qwen-SEA-LION-v4.5-27B-IT",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "error",
    errorMessage,
    timestamp: Date.now(),
  } as AssistantMessage;
}

/**
 * Drive pi's real adapter with a stub fetch returning the recorded body and
 * capture the exact errorMessage pi composes (the SDK unwrap + flattening).
 */
async function composedErrorMessage(status: number, body: unknown): Promise<string> {
  const fetchImpl = (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
  const stream = api.streamSimple(model(), normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: Date.now() }] }), {
    apiKey: "sk_test",
    fetch: fetchImpl,
  });
  for await (const event of stream) {
    if (event.type === "error") return event.error.errorMessage ?? "";
    if (event.type === "done") return "";
  }
  return "";
}

// --- recorded bodies (verbatim envelopes, 2026-11-26) ----------------------

const RECORDED_401_NOAUTH = {
  error: {
    message: "Authentication Error, No api key passed in.",
    type: "auth_error",
    param: "None",
    code: "401",
  },
};

const RECORDED_401_FAKE_KEY = {
  error: {
    message:
      "Authentication Error, Invalid proxy server token passed. Received API Key = sk-...-key, " +
      "Key Hash (Token) =b5687b6e552e7fb3c9e1d23a09a71bf4e1d8971eb814f9d1cfc627e75545e50a. " +
      "Unable to find token in cache or `LiteLLM_VerificationTokenTable`",
    type: "token_not_found_in_db",
    param: "key",
    code: "401",
  },
};

const RECORDED_403_MODEL_ACCESS_KEY1 = {
  error: {
    message:
      "The requested model 'aisingapore/__no_such_model__' is not available for this API key, " +
      "or the model name is invalid. Check the models available to you and try again.",
    type: "key_model_access_denied",
    param: "model",
    code: "403",
  },
};

const RECORDED_403_MODEL_ACCESS_KEY2 = {
  error: {
    message:
      "The requested model 'aisingapore/__no_such_model__' is not available for this API key, " +
      "or the model name is invalid. Check the models available to you and try again.",
    type: "team_model_access_denied",
    param: "model",
    code: "403",
  },
};

const RECORDED_400_MISSING_PARAM = {
  error: {
    message: "/chat/completions: Missing required parameter: 'messages'.",
    type: "invalid_request_error",
    param: "messages",
    code: "400",
  },
};

// Recorded 400 cap-oracle rejection (probe cap_aisingapore_Qwen-SEA-LION-v4.5-27B-IT):
// a bad max_tokens PARAMETER, not a prompt overflow.
const RECORDED_400_CAP_ORACLE = {
  error: {
    message:
      "litellm.BadRequestError: OpenAIException - max_tokens=99999999 cannot be greater than " +
      "max_model_len=262144. Please request fewer output tokens. (parameter=max_tokens, value=99999999)\n\n" +
      "LiteLLM: model group 'aisingapore/Qwen-SEA-LION-v4.5-27B-IT' failed with the error above. No fallback was attempted.",
    type: "BadRequestError",
    param: "max_tokens",
    code: "400",
  },
};

// Synthetic-documented, never captured live (labelled): LiteLLM pre-call
// overflow wording — pi's own patterns already match this one.
const SYNTHETIC_LITELLM_OVERFLOW = {
  error: {
    message:
      "litellm.ContextWindowExceededError: This model's maximum context length is 262144 tokens. " +
      "However, your messages resulted in 300000 tokens.",
    type: "ContextWindowExceededError",
    param: null,
    code: "400",
  },
};

// Synthetic, labelled: an overflow dialect pi's patterns miss — used to prove
// the marker path fires.
const SYNTHETIC_MISSED_OVERFLOW_DIALECT =
  '400: {"error":{"message":"Input validation: request exceeds the context capacity of 262144 tokens","type":"invalid_request_error","code":"400"}}';

// Synthetic, labelled: a 429 (not provoked during paced probing; the team
// limit is 10 req/min, x-ratelimit-team-limit-requests header, measured).
const SYNTHETIC_429_RATE_LIMIT = {
  error: {
    message: "litellm.RateLimitError: Rate limit exceeded for team: 10 requests per minute.",
    type: "rate_limit_error",
    param: null,
    code: "429",
  },
};

describe("pi composes the recorded bodies with status + vendor type/code intact", () => {
  test("a recorded 401 keeps its type through the adapter", async () => {
    const composed = await composedErrorMessage(401, RECORDED_401_NOAUTH);
    assert.match(composed, /^401/);
    assert.match(composed, /auth_error/);
  });

  test("a recorded 403 keeps key_model_access_denied through the adapter", async () => {
    const composed = await composedErrorMessage(403, RECORDED_403_MODEL_ACCESS_KEY1);
    assert.match(composed, /^403/);
    assert.match(composed, /key_model_access_denied/);
  });
});

describe("negative safety: rewrites never change pi's classification the wrong way", () => {
  test("401 no-auth: non-retryable, non-overflow before AND after the rewrite", async () => {
    const raw = await composedErrorMessage(401, RECORDED_401_NOAUTH);
    assert.equal(isRetryableAssistantError(assistant(raw)), false, "raw 401 must not be retryable");
    assert.equal(isContextOverflow(assistant(raw), 262_144), false, "raw 401 must not compact");
    const rewritten = clarifyAuthError(raw);
    assert.ok(rewritten, "401 must be clarified");
    assert.equal(isRetryableAssistantError(assistant(rewritten!)), false, "rewrite must stay non-retryable");
    for (const pattern of getOverflowPatterns()) {
      assert.equal(pattern.test(rewritten!), false, "auth rewrite must not trip any overflow pattern");
    }
    assert.match(rewritten!, /sea-lion\.ai\/try-sea-lion/);
    assert.match(rewritten!, /SEA_LION_API_KEY/);
    assert.match(rewritten!, /Original message:/, "original kept");
  });

  test("401 bad key (token_not_found_in_db) is clarified too", async () => {
    const raw = await composedErrorMessage(401, RECORDED_401_FAKE_KEY);
    const rewritten = clarifyAuthError(raw);
    assert.ok(rewritten);
    assert.equal(isRetryableAssistantError(assistant(rewritten!)), false);
    assert.match(rewritten!, /token_not_found_in_db/, "vendor code kept for pi's classifiers");
  });

  test("403 model access: clarified, non-retryable, never an overflow", async () => {
    for (const body of [RECORDED_403_MODEL_ACCESS_KEY1, RECORDED_403_MODEL_ACCESS_KEY2]) {
      const raw = await composedErrorMessage(403, body);
      const rewritten = clarifyModelAccessError(raw);
      assert.ok(rewritten, "403 must be clarified");
      assert.equal(isRetryableAssistantError(assistant(raw)), false, "raw 403 not retryable");
      assert.equal(isRetryableAssistantError(assistant(rewritten!)), false, "stays non-retryable");
      assert.equal(isContextOverflow(assistant(rewritten!), 262_144), false);
      assert.match(rewritten!, /GET \/v1\/models/);
      assert.match(rewritten!, /Original message:/);
    }
  });

  test("400 missing-param: untouched by every rewrite, non-retryable", async () => {
    const raw = await composedErrorMessage(400, RECORDED_400_MISSING_PARAM);
    assert.equal(normalizeOverflowError(raw), null);
    assert.equal(clarifyAuthError(raw), undefined);
    assert.equal(clarifyModelAccessError(raw), undefined);
    assert.equal(isRetryableAssistantError(assistant(raw)), false);
  });

  test("the cap-oracle 400 (bad max_tokens parameter) is NEVER an overflow — veto fires", async () => {
    const raw = await composedErrorMessage(400, RECORDED_400_CAP_ORACLE);
    assert.equal(normalizeOverflowError(raw), null, "cap oracle must not compact");
    assert.equal(isContextOverflow(assistant(raw), 262_144), false, "pi must not compact on it either");
    assert.equal(clarifyAuthError(raw), undefined);
    assert.equal(clarifyModelAccessError(raw), undefined);
  });

  test("LiteLLM overflow wording: pi already compacts, our rewrite is a no-op (measured result)", async () => {
    const raw = await composedErrorMessage(400, SYNTHETIC_LITELLM_OVERFLOW);
    assert.equal(isContextOverflow(assistant(raw), 262_144), true, "pi's own patterns match LiteLLM wording");
    assert.equal(normalizeOverflowError(raw), null, "no marker needed when pi already fires");
    assert.equal(isRetryableAssistantError(assistant(raw)), false, "overflow is not retried");
  });

  test("a missed overflow dialect gets the marker — and only then does pi compact", () => {
    const before = isContextOverflow(assistant(SYNTHETIC_MISSED_OVERFLOW_DIALECT), 262_144);
    assert.equal(before, false, "pi's patterns miss this dialect");
    const rewritten = normalizeOverflowError(SYNTHETIC_MISSED_OVERFLOW_DIALECT);
    assert.ok(rewritten, "dialect must be normalized");
    assert.ok(rewritten!.startsWith("context_length_exceeded: "));
    assert.equal(isContextOverflow(assistant(rewritten!), 262_144), true, "marker makes pi compact");
    assert.equal(isRetryableAssistantError(assistant(rewritten!)), false);
    assert.equal(normalizeOverflowError(rewritten!), null, "idempotent");
  });

  test("429 rate limit stays retryable and is never laundered into compaction", async () => {
    const raw = await composedErrorMessage(429, SYNTHETIC_429_RATE_LIMIT);
    assert.equal(isRetryableAssistantError(assistant(raw)), true, "429 must stay retryable");
    assert.equal(normalizeOverflowError(raw), null, "rate-limit veto fires");
    assert.equal(clarifyAuthError(raw), undefined);
    assert.equal(clarifyModelAccessError(raw), undefined);
  });
});

describe("shouldClarify* guards", () => {
  const base = { role: "assistant", stopReason: "error", provider: PROVIDER_ID };

  test("auth guard matches only this provider's 401 errors", () => {
    assert.equal(shouldClarifyAuth({ ...base, errorMessage: '401: {"error":{"type":"auth_error"}}' }), true);
    assert.equal(shouldClarifyAuth({ ...base, provider: "openai", errorMessage: '401: {"error":{"type":"auth_error"}}' }), false);
    assert.equal(shouldClarifyAuth({ ...base, stopReason: "stop", errorMessage: "401: …" }), false);
    assert.equal(shouldClarifyAuth({ ...base, errorMessage: "429 rate limit" }), false);
  });

  test("model-access guard matches only this provider's 403 errors", () => {
    assert.equal(shouldClarifyModelAccess({ ...base, errorMessage: '403: {"error":{"type":"key_model_access_denied"}}' }), true);
    assert.equal(shouldClarifyModelAccess({ ...base, errorMessage: '403: {"error":{"type":"team_model_access_denied"}}' }), true);
    assert.equal(shouldClarifyModelAccess({ ...base, provider: "anthropic", errorMessage: "403: …" }), false);
    assert.equal(shouldClarifyModelAccess({ ...base, errorMessage: '401: {"error":{"type":"auth_error"}}' }), false);
  });
});
