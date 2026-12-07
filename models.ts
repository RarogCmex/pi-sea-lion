/**
 * Catalog → pi `Model` conversion for SEA-LION (AI Singapore).
 *
 * Three things pi cannot infer for this gateway:
 *
 *  1. Base URL. The gateway is https://api.sea-lion.ai/v1 (docs,
 *     2026-11-26); `SEA_LION_BASE_URL` overrides it for a proxy/mirror.
 *
 *  2. Request shape. `api.sea-lion.ai` matches none of pi's auto-detection
 *     branches, so every compat flag below is set deliberately (CHAT_COMPAT).
 *
 *  3. Thinking. The vendor switch is the chat-template kwarg
 *     `chat_template_kwargs.enable_thinking` (boolean), behaviourally
 *     measured on Qwen-SEA-LION-v4.5-27B-IT 2026-11-26 — NOT the OpenAI
 *     `reasoning_effort`, which the gateway accepts but ignores.
 */

import type { Model, ModelCost, OpenAICompletionsCompat } from "@earendil-works/pi-ai";
import {
  CATALOG,
  SEA_LION_THINKING_LEVELS,
  type CatalogEntry,
  type GatewayApi,
} from "./catalog.ts";

export type { GatewayApi } from "./catalog.ts";

export const PROVIDER_ID = "sea-lion";

/** OpenAI-compatible inference endpoint (docs.sea-lion.ai, measured 2026-11-26). */
export const DEFAULT_BASE_URL = "https://api.sea-lion.ai/v1";

export const API_KEY_ENV_VAR = "SEA_LION_API_KEY";
export const BASE_URL_ENV_VAR = "SEA_LION_BASE_URL";

/** Where a Trial API key is created (Google sign-in, one key per user, shown once). */
export const TRY_URL = "https://sea-lion.ai/try-sea-lion/";
/** API docs: base URL, auth, rate limits (10 req/min per user, POC trial). */
export const DOCS_URL = "https://docs.sea-lion.ai/guides/inferencing/api.md";

type EnvReader = (name: string) => string | undefined;

const processEnv: EnvReader = (name) =>
  typeof process !== "undefined" ? process.env?.[name] : undefined;

/**
 * Resolve the endpoint: `SEA_LION_BASE_URL` wins (proxy/mirror escape hatch).
 * Trailing slashes are stripped so `${baseUrl}/models` never double-slashes.
 */
export function resolveBaseUrl(env: EnvReader = processEnv): string {
  const override = env(BASE_URL_ENV_VAR)?.trim().replace(/\/+$/, "");
  return override || DEFAULT_BASE_URL;
}

/**
 * Compatibility flags for the /v1 chat-completions surface — the ONLY
 * registered surface (measured 2026-11-26: /v1/responses and /v1/messages
 * accept requests but ignore a sub-16-token client cap — max_tokens=1 came
 * back as output_tokens=16 — while chat honoured 1 exactly; see README
 * "three states").
 *
 *  - maxTokensField        "max_tokens": the cap oracle enforces both
 *                          max_tokens and max_completion_tokens against
 *                          max_model_len (probes cap_* and cap_mct_*,
 *                          2026-11-26); chat honoured max_tokens=1 exactly.
 *  - thinkingFormat "chat-template" + chatTemplateKwargs
 *                          routes {$var:"thinking.enabled"} into a nested
 *                          `chat_template_kwargs.enable_thinking` boolean —
 *                          the measured switch (off → false; any other level
 *                          → true = server default on).
 *  - supportsReasoningEffort
 *                          false — `reasoning_effort:"low"` was behaviourally
 *                          a no-op on 2026-11-26; sending it would be a
 *                          silent claim.
 *  - supportsDeveloperRole false — `developer` was never probed; pi sends
 *                          `system`, which every probed model accepts.
 *  - supportsStore / supportsStrictMode / supportsLongCacheRetention
 *                          false — none probed; `prompt_cache_retention`
 *                          defaults to true on completions, so it is pinned
 *                          off explicitly.
 *  - supportsUsageInStreaming / supportsFinishReason
 *                          left at pi's defaults (true): usage with
 *                          completion_tokens_details.reasoning_tokens and
 *                          finish_reason were observed on the gateway
 *                          (probes t_* / surf_chat_*, 2026-11-26).
 */
export const CHAT_COMPAT: OpenAICompletionsCompat = {
  maxTokensField: "max_tokens",
  thinkingFormat: "chat-template",
  chatTemplateKwargs: {
    enable_thinking: { $var: "thinking.enabled" },
  },
  supportsReasoningEffort: false,
  supportsDeveloperRole: false,
  supportsStore: false,
  supportsStrictMode: false,
  supportsLongCacheRetention: false,
  supportsUsageInStreaming: true,
  supportsFinishReason: true,
};

const ZERO_COST: ModelCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export type SeaLionModel = Model<GatewayApi>;

export function entryToModel(entry: CatalogEntry, baseUrl: string): SeaLionModel {
  const chatTemplate = entry.thinking.kind === "chat-template" ? entry.thinking : undefined;
  const model: Model<"openai-completions"> = {
    id: entry.id,
    name: entry.name,
    api: "openai-completions",
    provider: PROVIDER_ID,
    baseUrl,
    // A thinking map shipped next to `reasoning: false` contradicts itself;
    // gate it so only chat-template entries carry one.
    reasoning: chatTemplate !== undefined,
    thinkingLevelMap: chatTemplate?.levels,
    input: [...entry.input],
    cost: { ...entry.usd },
    contextWindow: entry.contextWindow,
    maxTokens: entry.maxTokens,
    compat: { ...CHAT_COMPAT },
  };
  return model;
}

export function buildModels(baseUrl: string): SeaLionModel[] {
  return CATALOG.map((entry) => entryToModel(entry, baseUrl));
}

/**
 * Conservative shape for a model id this build has never seen (a future id
 * surfaced by the live overlay). Cost stays zero so pi reports $0.00 rather
 * than an invented number (unpriced, not free). Caps come from the listing
 * when numeric; the window floor is small enough that compaction fires early.
 */
export const UNKNOWN_MODEL_DEFAULTS = {
  contextWindow: 32_768,
  maxTokens: 4_096,
} as const;

/** Reasoning families: /model/info supports_reasoning=true, 2026-11-26. */
export const REASONING_RE = /(qwen|nemotron)-sea-lion/i;

export function guessThinking(id: string): CatalogEntry["thinking"] {
  return REASONING_RE.test(id)
    ? { kind: "chat-template", levels: { ...SEA_LION_THINKING_LEVELS } }
    : { kind: "none" };
}

export function unknownModelToModel(
  id: string,
  baseUrl: string,
  contextWindow: number = UNKNOWN_MODEL_DEFAULTS.contextWindow,
  maxTokens: number = UNKNOWN_MODEL_DEFAULTS.maxTokens,
): SeaLionModel {
  const entry: CatalogEntry = {
    id,
    name: id,
    contextWindow,
    maxTokens,
    input: ["text"], // no SEA-LION id accepts image input (surf_images 404, 2026-11-26)
    thinking: guessThinking(id),
    usd: { ...ZERO_COST },
    priceNote: "discovered live; unpriced in this build (Trial key is free POC, no published price)",
  };
  const model = entryToModel(entry, baseUrl);
  // Unknown ids must not invent a price: pin the object so tests can
  // identity-compare against ZERO_COST.
  model.cost = { ...ZERO_COST };
  return model;
}
