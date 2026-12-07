/**
 * Curated SEA-LION (AI Singapore) catalog — the chat-served language models of
 * the hosted LiteLLM proxy at https://api.sea-lion.ai/v1.
 *
 * Data provenance — every number below was measured against the live gateway
 * on 2026-11-26 (research/providers/sea-lion/report.md + raw/probe-results*.json;
 * the verbatim GET /v1/models body is test/fixtures/models-listing.2026-11-26.json):
 *
 *   ids + windows   GET /v1/models (KEY1 and KEY2, byte-identical) → 13 ids;
 *                   contextWindow = the listing's max_input_tokens, which the
 *                   cap oracle (max_tokens=99999999 → 400 naming the ceiling)
 *                   confirms is the enforced max_model_len per model.
 *   maxTokens       ESTIMATE (†). The listing's max_output_tokens equals
 *                   max_input_tokens for every entry and answers a different
 *                   question (the cap oracle names a *total* max_model_len);
 *                   the true output ceiling was deliberately NOT generated
 *                   (cost rule — never measure an output limit by using it).
 *                   32768 is the conservative serving bound we publish.
 *   thinking        model_info.supports_reasoning=true for the Qwen/Nemotron
 *                   ids; the behavioural switch was measured on
 *                   Qwen-SEA-LION-v4.5-27B-IT (see ENABLE_THINKING below).
 *                   Gemma-SEA-LION-v4-27B-IT has supports_reasoning unset →
 *                   no thinking control (unprobed ⇒ none, house rule).
 *   prices          AI Singapore publishes NO per-token price page; the Trial
 *                   API key is free for POC at 10 req/min per user. The proxy
 *                   internally rates chat at 5e-6/1.5e-5 USD per token
 *                   (/model/info litellm_params, confirmed by the
 *                   x-litellm-response-cost headers) but bills $0 on the
 *                   trial, so we publish zeros + priceNote, never a guess.
 *
 * Deliberately NOT registered (SKIP_MODEL_IDS / EXCLUDED below): SEA-Guard
 * (alias safety classifier, not a chat model — research finding 9), the
 * Gemma-Guard-v2 decisions endpoint, and all embedding/rerank ids. The
 * documented aisingapore/Llama-SEA-LION-v3.5-70B-R is NOT in the live catalog
 * (403 key_model_access_denied on both keys, 2026-11-26) — do not add it back
 * without a key that can serve it.
 */

import type { ThinkingLevelMap } from "@earendil-works/pi-ai";

/** SEA-LION speaks the OpenAI chat-completions shape on /v1 (only registered surface). */
export type GatewayApi = "openai-completions";

/**
 * How the model exposes reasoning. Measured 2026-11-26 on
 * aisingapore/Qwen-SEA-LION-v4.5-27B-IT (max_tokens=8, "What is 17*23?"):
 *
 *   default                                   reasoning_tokens=8, content=null
 *   chat_template_kwargs.thinking_mode off/on  identical to default (no-op)
 *   reasoning_effort:"low"                     identical to default (no-op)
 *   chat_template_kwargs.enable_thinking:false  reasoning_tokens=0, content="391" (honoured)
 *
 * The effective switch is the vendor chat-template kwarg `enable_thinking`
 * (a boolean); OpenAI-style `reasoning_effort` is silently accepted but
 * inert, so `supportsReasoningEffort: false`. The kwarg is wired in
 * models.ts via compat `thinkingFormat: "chat-template"` +
 * `chatTemplateKwargs: { enable_thinking: { $var: "thinking.enabled" } }`,
 * which emits a real boolean: false for off, true otherwise — no pi-internal
 * level name ever reaches the wire. The map below exists for pi's picker
 * (which levels are selectable) and clamping; its string values are not sent.
 */
export type ThinkingControl = { kind: "none" } | { kind: "chat-template"; levels: ThinkingLevelMap };

/** USD per 1M tokens. Zero means UNPRICED (free POC trial), not free — see priceNote. */
export interface UsdPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface CatalogEntry {
  /** Exact gateway model id — an ungranted id answers 403, not 404. */
  id: string;
  name: string;
  /** Listing max_input_tokens == cap-oracle max_model_len (measured 2026-11-26). */
  contextWindow: number;
  /** ESTIMATE (†) — see header; pi's clamp ceiling for max_tokens. */
  maxTokens: number;
  input: ("text" | "image")[];
  thinking: ThinkingControl;
  usd: UsdPrice;
  /** Free-text caveat surfaced in the README; pi's Model has no notes field. */
  priceNote?: string;
  note?: string;
}

/**
 * pi levels for the picker. With `chat-template` + `$var: "thinking.enabled"`
 * the wire value is a boolean, so these strings only drive getSupportedThinkingLevels
 * (all seven levels stay selectable) and clampThinkingLevel. `off` must map to a
 * real disable, never null — `off: null` would clamp UP to the lowest supported
 * level and silently bill reasoning the user turned off.
 */
export const SEA_LION_THINKING_LEVELS: ThinkingLevelMap = {
  off: "off",
  minimal: "minimal",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};

export const UNPRICED_NOTE =
  "AI Singapore publishes no per-token price: the Trial API key is free for POC at " +
  "10 req/min per user (docs.sea-lion.ai, 2026-11-26). Zero means unpriced, not free. " +
  "The proxy internally rates chat at $5/$15 per 1M in/out (x-litellm-response-cost), " +
  "but bills $0 on the trial.";

const UNPRICED: UsdPrice = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

function thinking(): ThinkingControl {
  return { kind: "chat-template", levels: SEA_LION_THINKING_LEVELS };
}

function unpriced(): UsdPrice {
  return { ...UNPRICED };
}

/** † maxTokens estimate — the enforced output ceiling was deliberately not generated. */
const EST_MAX_TOKENS = 32_768;

export const CATALOG: readonly CatalogEntry[] = [
  {
    id: "aisingapore/Qwen-SEA-LION-v4-32B-IT",
    name: "Qwen SEA-LION v4 32B IT [→ v5-27B backend]",
    // measured: max_model_len=262144; /model/info shows litellm_params.model=…v5-27B
    // (silent alias — the requested id is echoed, tokenization differs, 53 vs 11
    // prompt tokens for the same prompt, 2026-11-26)
    contextWindow: 262_144,
    maxTokens: EST_MAX_TOKENS, // est †
    input: ["text"],
    thinking: thinking(), // supports_reasoning=true via the v5-27B backend
    usd: unpriced(),
    priceNote: UNPRICED_NOTE,
    note: "silent alias of aisingapore/Qwen-SEA-LION-v5-27B (measured 2026-11-26)",
  },
  {
    id: "aisingapore/Gemma-SEA-LION-v4-27B-IT",
    name: "Gemma SEA-LION v4 27B IT",
    contextWindow: 131_072, // measured: max_model_len=131072
    maxTokens: EST_MAX_TOKENS, // est †
    input: ["text"],
    // supports_reasoning unset in /model/info — thinking control unprobed ⇒ none
    thinking: { kind: "none" },
    usd: unpriced(),
    priceNote: UNPRICED_NOTE,
    note: "chat acceptance not separately probed; the cap oracle answered 400 naming the ceiling, which proves the id is granted and reaches validation",
  },
  {
    id: "aisingapore/Qwen-SEA-LION-v4.5-27B-IT",
    name: "Qwen SEA-LION v4.5 27B IT",
    contextWindow: 262_144, // measured: max_model_len=262144
    maxTokens: EST_MAX_TOKENS, // est †
    input: ["text"],
    thinking: thinking(), // enable_thinking behaviourally measured on this id, 2026-11-26
    usd: unpriced(),
    priceNote: UNPRICED_NOTE,
  },
  {
    id: "aisingapore/Qwen-SEA-LION-v5-27B",
    name: "Qwen SEA-LION v5 27B",
    contextWindow: 262_144, // measured: max_model_len=262144
    maxTokens: EST_MAX_TOKENS, // est †
    input: ["text"],
    thinking: thinking(), // supports_reasoning=true; same Qwen template family as v4.5
    usd: unpriced(),
    priceNote: UNPRICED_NOTE,
  },
  {
    id: "aisingapore/Qwen-SEA-LION-v5-397B-A17B-Plus-NVFP4",
    name: "Qwen SEA-LION v5 397B A17B Plus NVFP4",
    contextWindow: 262_144, // measured: max_model_len=262144
    maxTokens: EST_MAX_TOKENS, // est †
    input: ["text"],
    thinking: thinking(), // supports_reasoning=true, listing mode=chat
    usd: unpriced(),
    priceNote: UNPRICED_NOTE,
  },
  {
    id: "aisingapore/Nemotron-SEA-LION-v4.8-120B-A12B",
    name: "Nemotron SEA-LION v4.8 120B A12B",
    contextWindow: 262_144, // measured: max_model_len=262144
    maxTokens: EST_MAX_TOKENS, // est †
    input: ["text"],
    thinking: thinking(), // supports_reasoning=true, listing mode=chat
    usd: unpriced(),
    priceNote: UNPRICED_NOTE,
  },
];

export const CATALOG_BY_ID: ReadonlyMap<string, CatalogEntry> = new Map(
  CATALOG.map((entry) => [entry.id, entry]),
);

/** Alias-normalisation used by the known/excluded predicate. */
export function normalizeModelId(id: string): string {
  return id.trim().toLowerCase();
}

/**
 * Exact ids decided against for a reason no regex can express. Kept as a set so
 * a discovery refresh can never re-add them. SEA-Guard is an alias safety
 * classifier (binary safe/unsafe text out, no system prompt, no multi-turn) —
 * measured 2026-11-26 — not a coding model.
 */
export const SKIP_MODEL_IDS: ReadonlySet<string> = new Set(
  ["aisingapore/sea-guard"].map(normalizeModelId),
);

/** Listing `mode` values that are not chat-served language models. */
export const NON_CHAT_MODES: ReadonlySet<string> = new Set(["embedding", "rerank", "decisions"]);

/** Id-shape backstop for non-chat modalities (embeddings, rerankers, guards). */
export const EXCLUDED_RE = /(embed|rerank|guard)/i;

const REGISTERED: ReadonlySet<string> = new Set([...CATALOG_BY_ID.keys()].map(normalizeModelId));

/**
 * True when an id has already been decided about — registered (curated, keeps
 * its own metadata) or deliberately excluded. One predicate behind the
 * "known = registered ∪ excluded" rule, so a refresh can neither re-add a
 * decided-against id nor slip a retired id back in.
 */
export function isKnownId(id: string): boolean {
  const normalized = normalizeModelId(id);
  return REGISTERED.has(normalized) || SKIP_MODEL_IDS.has(normalized) || EXCLUDED_RE.test(normalized);
}

/**
 * Known-check for a listing entry, mode-aware: an entry whose `mode` is a
 * non-chat mode (embedding/rerank/decisions) is decided against even when its
 * id shape matches no regex (e.g. `BAAI/bge-m3`).
 */
export function isKnownListingEntry(entry: { id: string; mode?: unknown }): boolean {
  if (typeof entry.mode === "string" && NON_CHAT_MODES.has(entry.mode.toLowerCase())) return true;
  return isKnownId(entry.id);
}
