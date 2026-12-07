# pi-sea-lion

A provider plugin for [pi](https://github.com/earendil-works/pi)
(`@earendil-works/pi-coding-agent`) targeting **SEA-LION (AI Singapore)** —
the family of open Southeast-Asian-language models served through a hosted
**LiteLLM proxy** (v1.106.0) at `https://api.sea-lion.ai/v1`. Registers the
`sea-lion` provider with a curated 6-model chat catalog measured on the live
gateway 2026-11-26, bearer Trial-key auth with zero-inference key validation
in `/login`, the vendor chat-template thinking toggle
(`chat_template_kwargs.enable_thinking`), a live `/v1/models` overlay, and a
narrow overflow/auth/model-access error layer.

Everything below rests on measured facts: the live probe of 2026-11-26
(`research/providers/sea-lion/report.md`, `raw/probe-results*.json`,
`raw/ledger.json` — 56 records, 26 billed generations, provider-reported spend
$0.00686504 on the free POC trial), the verbatim `GET /v1/models` body in
`test/fixtures/models-listing.2026-11-26.json`, and the offline suite
(`npm run check`: typecheck + 88 tests). pi ships no built-in `sea-lion`
(`KnownProvider` union, pi-ai 1.6.1), so there is no id collision. Vendor
docs were treated as hypotheses; where docs and the gateway disagreed, the
gateway won and the disagreement is recorded.

## Install / use

```
pi install git:github.com/RarogCmex/pi-sea-lion@main
# or one-shot:  pi -e ./index.ts
/login sea-lion                           # or export SEA_LION_API_KEY=sk-...
pi --provider sea-lion --model sea-lion/aisingapore/Qwen-SEA-LION-v5-27B -p "hello"
```

Environment:

| Variable | Meaning |
|---|---|
| `SEA_LION_API_KEY` | Trial API key (`sk-…`). The stored credential from `/login` wins over it. |
| `SEA_LION_BASE_URL` | Endpoint override (proxy/mirror); wins over the default. Trailing slashes stripped. |

`/login sea-lion` validates the entered key with a zero-inference
`GET /v1/models` (200 = valid; 401 `auth_error` = no key, 401
`token_not_found_in_db` = invalid/revoked) before saving — rejections are not
billed. Keys are created in the SEA-LION Playground (Google sign-in, one key
per user, shown once — https://sea-lion.ai/try-sea-lion/, API docs
https://docs.sea-lion.ai/guides/inferencing/api.md).

## The catalog

`GET https://api.sea-lion.ai/v1/models` (KEY1 and KEY2, byte-identical,
2026-11-26) returns 13 ids. `contextWindow` below is the listing's
`max_input_tokens`, which the cap oracle (`max_tokens=99999999` → 400 naming
`max_model_len`) confirms is the enforced total context per model. `max output`
is an **estimate (†)**: the listing's `max_output_tokens` equals
`max_input_tokens` for every id and answers a different question — the true
output ceiling was deliberately not generated (never measure an output limit
by using it), so we publish a conservative 32,768.

Prices: AI Singapore publishes **no per-token price page**; the Trial API key
is free for POC at **10 requests/min per user** (headers
`x-ratelimit-team-limit-requests: 10`, measured 2026-11-26). The proxy
internally rates chat at $5/$15 per 1M tokens in/out (`/model/info`
`litellm_params`, confirmed by the `x-litellm-response-cost` headers), but
bills $0 on the trial — so pi is given **zeros + a priceNote** ("unpriced, not
free"), never an invented number.

| Model id | Name | Context | max output | Input | Thinking | Price |
|---|---|---|---|---|---|---|
| `aisingapore/Qwen-SEA-LION-v4-32B-IT` | Qwen SEA-LION v4 32B IT [→ v5-27B backend] | 262,144 | 32,768 † | text | enable_thinking | unpriced† |
| `aisingapore/Gemma-SEA-LION-v4-27B-IT` | Gemma SEA-LION v4 27B IT | 131,072 | 32,768 † | text | — | unpriced† |
| `aisingapore/Qwen-SEA-LION-v4.5-27B-IT` | Qwen SEA-LION v4.5 27B IT | 262,144 | 32,768 † | text | enable_thinking | unpriced† |
| `aisingapore/Qwen-SEA-LION-v5-27B` | Qwen SEA-LION v5 27B | 262,144 | 32,768 † | text | enable_thinking | unpriced† |
| `aisingapore/Qwen-SEA-LION-v5-397B-A17B-Plus-NVFP4` | Qwen SEA-LION v5 397B A17B Plus NVFP4 | 262,144 | 32,768 † | text | enable_thinking | unpriced† |
| `aisingapore/Nemotron-SEA-LION-v4.8-120B-A12B` | Nemotron SEA-LION v4.8 120B A12B | 262,144 | 32,768 † | text | enable_thinking | unpriced† |

† `unpriced` means **zero + a note, not free**. `max output †` is the
conservative estimate, not a measured ceiling.

Measured quirks baked into the entries:

- `Qwen-SEA-LION-v4-32B-IT` is a **silent alias** of the v5-27B backend
  (`/model/info` `litellm_params.model=…v5-27B`; the requested id is echoed but
  tokenization differs — 53 vs 11 prompt tokens for the same prompt,
  2026-11-26). The display name carries the `[→ v5-27B backend]` marker.
- Thinking: `supports_reasoning=true` in `/model/info` for the five
  Qwen/Nemotron ids; unset for Gemma v4 27B IT, so Gemma gets **no** thinking
  control (unprobed ⇒ none).

### Not registered (with reasons)

- `aisingapore/SEA-Guard` — an **alias safety classifier** (binary
  safe/unsafe text, no system prompt, no multi-turn; research finding 9,
  measured 2026-11-26). Kept in `SKIP_MODEL_IDS` so discovery can never
  re-add it.
- `aisingapore/Gemma-SEA-LION-Guard-v2-31B` — `mode:"decisions"` endpoint,
  not chat.
- All `mode:"embedding"` / `mode:"rerank"` ids (`BAAI/bge-m3`,
  `BAAI/bge-reranker-v2-m3`, `SEA-LION-E5-Embedding-600M`,
  `SEA-LION-ModernBERT-Embedding-300M/600M`) — not chat models; excluded by
  the discovery predicate (`NON_CHAT_MODES` + `EXCLUDED_RE`).
- `aisingapore/Llama-SEA-LION-v3.5-70B-R` — **documented but not served**:
  403 `key_model_access_denied` on both research keys (2026-11-26). Do not
  re-add without a key that can serve it.

## Design decisions

### Wire protocol — three states, dated

1. **`/v1/chat/completions` — registered (the only surface)**. Probed 200 on
   every probed chat id and the only surface that honoured the requested cap
   exactly (`max_tokens=1` → `completion_tokens=1`, probes `surf_chat_*`,
   2026-11-26). Measured priority deviation from the Responses-first house
   rule.
2. **`/v1/responses` and `/v1/messages` — exist but deliberately not added**
   (route sweep + `surf_responses_*`/`surf_messages_*`, 2026-11-26): both
   accepted requests but ignored a sub-16-token client cap — `max_tokens=1`
   came back as `output_tokens=16` (`reasoning_tokens=16`, empty visible
   content) — which would let pi's clamp turn a probe into a billed one.
   `/v1/completions` also answered 200 on SEA-Guard; not registered for the
   same reason (legacy surface, no advantage).
3. **Media routes — checked and absent as of 2026-11-26**: `/v1/images/generations`,
   `/v1/audio/speech`, `/v1/moderations` → 404; `/v1/rerank` → 500
   (`Unsupported provider: openai`); `/v1/embeddings` → 200 (embeddings are
   deliberately out of scope for a chat provider plugin).
   Deliberately not investigated: `/decisions` on Gemma-Guard-v2,
   `BAAI/bge-reranker-v2-m3` via `/v1/rerank`, KEY2's `/key/info`.

### Thinking — the measured switch

Behavioral probe on `Qwen-SEA-LION-v4.5-27B-IT` (max_tokens=8,
"What is 17*23?", 2026-11-26):

| variant | result |
|---|---|
| default | `reasoning_content` present, `reasoning_tokens=8` |
| `chat_template_kwargs.thinking_mode` off/on | identical to default — **no-op** |
| `reasoning_effort:"low"` | identical to default — **no-op** |
| `chat_template_kwargs.enable_thinking:false` | `reasoning_tokens=0`, `content="391"` — **honoured** |

So the plugin wires `compat.thinkingFormat: "chat-template"` +
`chatTemplateKwargs: { enable_thinking: { $var: "thinking.enabled" } }`:
off → `{"chat_template_kwargs":{"enable_thinking":false}}`, every other
level → `true` (server default is ON). `supportsReasoningEffort: false` —
`reasoning_effort` is silently accepted but inert. The wire-format test
asserts the exact bytes across the whole catalog × all seven levels, and that
no pi-internal level name ever reaches the wire.

### Compat flags (pinned, not auto-detected)

`maxTokensField: "max_tokens"` (both `max_tokens` and `max_completion_tokens`
are range-checked against `max_model_len` — probes `cap_*`/`cap_mct_*`,
2026-11-26; chat honoured `max_tokens=1` exactly), `supportsDeveloperRole:
false` (`developer` never probed — pi sends `system`, which every probed model
accepts), `supportsStore`/`supportsStrictMode`/`supportsLongCacheRetention:
false` (none probed; `prompt_cache_retention` defaults to true on completions,
so it is pinned off), `supportsUsageInStreaming`/`supportsFinishReason` left
at pi's defaults (usage incl. `completion_tokens_details.reasoning_tokens` and
`finish_reason` observed, 2026-11-26).

### Errors

The LiteLLM envelope `{"error":{"message","type","param","code"}}` survives
pi's flattening, so pi's own classifiers already handle 429 (retryable) and
LiteLLM's overflow wording (`isContextOverflow` fires). The plugin adds:
overflow marker only for dialects pi would miss (with a rate-limit veto AND a
cap-oracle veto — the recorded `max_tokens=… cannot be greater than
max_model_len=…` 400 is a bad parameter, never a compaction trigger); a 401
auth clarification (Playground + `/login sea-lion` + `SEA_LION_API_KEY`); a
403 model-access clarification ("unknown id" vs "not granted" are conflated —
pair with the live listing). Negative-safety tests run the recorded bodies
through pi's real adapter and assert classification is unchanged by the
rewrites.

### Auth & rate limit

Bearer Trial key; `/login` validates via zero-inference `GET /v1/models`.
Hard client-side constraint: **10 req/min per team** (documented + headers,
2026-11-26) — no 429 was observed during paced probing, and a 429 stays
retryable (asserted in tests).

### Discovery overlay

`fetchModels` = `GET {base}/models` (auth-gated, both research keys saw
identical bytes) → additive, unknowns-only overlay: a candidate needs numeric
`max_input_tokens` + `max_output_tokens`, a non-chat `mode` absent, and must
not be known (registered ∪ `SKIP_MODEL_IDS` ∪ `EXCLUDED_RE`). Failed/empty
listing → `[]` → the curated baseline survives. Unknown ids get zero cost and
the Qwen/Nemotron reasoning heuristic.

## Verification log (dated)

- 2026-11-26 — research live probe: 56 records (26 billed generations bounded
  at max_tokens ≤ 8/1, 30 free rejections/GETs), provider-reported spend
  $0.00686504, no 429. Raw: `research/providers/sea-lion/raw/`.
- 2026-11-27 — this build: `npm run typecheck` exit 0; `npm test` 88/88 pass
  (node --test with the no-network preload — global fetch throws, so the
  suite cannot dial out). Wire-format tests drive pi-ai's real
  `openai-completions` adapter with a stub fetch across the catalog × all
  thinking levels. Build spend: **$0** (no live calls this run; ledger:
  `research/providers/sea-lion/raw/build-ledger.json`).

## What is NOT verified (verify with a live key — `npm run live`)

- pi's **full payload shapes against the live gateway** (tools + parts
  arrays + reasoning replay over the wire): pinned offline in
  `test/wire-format.test.ts`, but acceptance by the gateway was only probed
  for minimal bodies (2026-11-26); this build spent $0 and probed nothing.
  `live/check.ts` check F covers the tool shape bounded at max_tokens=1.
- Streaming end-to-end (`stream:true` + `stream_options.include_usage`):
  all research probes were non-streaming; usage/finish_reason were observed in
  non-stream responses only.
- The true **output ceiling** per model (deliberately not generated — cost
  rule); `maxTokens` 32,768 is an estimate.
- KEY2's `/key/info` (budget/expiry), `/decisions`, `/v1/rerank` on
  bge-reranker-v2-m3, and any generation above the client bounds.
- `enable_thinking` behavior on the v5-27B/v5-397B/Nemotron backends
  individually (measured on v4.5-27B-IT; the others are `supports_reasoning=
  true` in `/model/info` and share the Qwen/Nemotron template family).
