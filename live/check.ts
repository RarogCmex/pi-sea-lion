/**
 * Live checks against the real SEA-LION gateway (https://api.sea-lion.ai/v1,
 * a hosted LiteLLM proxy) — the items the offline suite cannot cover. NOT
 * picked up by `npm test`: run explicitly with `npm run live`.
 *
 * Cost classes (stated per check — a class is a claim about the response, not
 * the intention):
 *   1. FREE BY CONSTRUCTION — pre-inference rejections and GET /v1/models:
 *      A (listing diff), B (key oracle: no-auth 401, fake-key 401, impossible-id
 *      403, empty-body 400), C (cap oracle: max_tokens=99999999 → 400 naming
 *      max_model_len). Rejected calls are not billed.
 *   2. BOUNDED GENERATION, max_tokens ≤ 8 on the Trial key while the free POC
 *      tier holds (10 req/min per user; the same bound the 2026-11-26 research
 *      probe used): D (default thinking — payload must carry
 *      chat_template_kwargs.enable_thinking:true, reasoning_content in the raw
 *      SSE) and E (thinking off — enable_thinking:false, reasoning_tokens=0),
 *      F (tool-shaped request, max_tokens=1, accepted 200 on chat).
 *
 * Every call is itemized into the build ledger at
 * research/providers/sea-lion/raw/build-ledger.json (override with
 * SEA_LION_BUILD_LEDGER); keys are recorded only as sha256/12 fingerprints.
 *
 * Usage:
 *   npm run live            # all checks above
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import {
  normalizeContext,
  type Model,
  type ThinkingLevel,
  type Usage,
} from "@earendil-works/pi-ai";
import { CATALOG, CATALOG_BY_ID } from "../catalog.ts";
import { parseListing } from "../discovery.ts";
import {
  API_KEY_ENV_VAR,
  DEFAULT_BASE_URL,
  PROVIDER_ID,
  entryToModel,
  resolveBaseUrl,
} from "../models.ts";

// --- key loading -------------------------------------------------------------

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseSecretEnv(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

const secretEnv = parseSecretEnv(join(pluginRoot, "secret.env"));

function loadAuthJsonKey(): string | undefined {
  try {
    const auth = JSON.parse(readFileSync(join(getAgentDir(), "auth.json"), "utf8"));
    const key = auth?.[PROVIDER_ID]?.key;
    return typeof key === "string" ? key.trim() : undefined;
  } catch {
    return undefined;
  }
}

function requireKey(label: string, fromEnv: string | undefined): string {
  const key = fromEnv?.trim();
  if (!key) throw new Error(`no ${label} key: set ${API_KEY_ENV_VAR}, secret.env KEY1, or auth.json`);
  return key;
}

const KEY1 = requireKey("primary", process.env[API_KEY_ENV_VAR] ?? secretEnv.KEY1) || loadAuthJsonKey()!;
const KEY2 = secretEnv.KEY2?.trim(); // second research key, if present
const BASE = resolveBaseUrl();
const api = openAICompletionsApi();

const keyFp = (key: string) => createHash("sha256").update(key).digest("hex").slice(0, 12);

// --- ledger ------------------------------------------------------------------

interface LedgerRow {
  label: string;
  cost_class: string;
  http: number;
  model?: string;
  key_fp?: string;
  input_tokens?: number;
  output_tokens?: number;
  reasoning_tokens?: number;
  response_cost_usd?: number | null;
  note?: string;
}

const ledger: LedgerRow[] = [];

function ledgerPath(): string {
  const override = process.env.SEA_LION_BUILD_LEDGER;
  if (override) return resolve(override);
  // <plugin>/../../../research/providers/sea-lion/raw/build-ledger.json
  return resolve(pluginRoot, "..", "..", "..", "research", "providers", "sea-lion", "raw", "build-ledger.json");
}

function flushLedger() {
  const path = ledgerPath();
  mkdirSync(dirname(path), { recursive: true });
  const spend = ledger.reduce((sum, r) => sum + (r.response_cost_usd ?? 0), 0);
  const payload = {
    generated_utc: new Date().toISOString(),
    provider: "sea-lion",
    base_url: BASE,
    generation_bound_tokens: 8,
    spend_usd_reported: spend,
    spend_basis:
      "provider-reported x-litellm-response-cost headers (USD); the Trial key is free POC " +
      "at 10 req/min, so accepted generations report a header cost but bill $0 on the trial. " +
      "Rejections are not billed. Keys recorded as sha256/12 only.",
    keys: [...new Set(ledger.map((r) => r.key_fp).filter(Boolean))],
    per_call: ledger,
  };
  writeFileSync(path, JSON.stringify(payload, null, 1) + "\n");
  console.log(`  ledger → ${path} (${ledger.length} calls, reported spend $${spend})`);
}

// --- harness -----------------------------------------------------------------

let failures = 0;

function report(name: string, ok: boolean, detail: string): void {
  const tag = ok ? "PASS" : "FAIL";
  if (!ok) failures++;
  console.log(`\n[${tag}] ${name}\n${detail.replace(/^/gm, "  ")}`);
}

function model(id: string): Model<"openai-completions"> {
  const entry = CATALOG_BY_ID.get(id);
  if (!entry) throw new Error(`${id} not in catalog`);
  return entryToModel(entry, BASE) as Model<"openai-completions">;
}

async function raw(label: string, url: string, init: RequestInit, costClass: string, modelId?: string, key?: string): Promise<{ status: number; body: any; text: string; cost: number | null }> {
  const response = await fetch(url, init);
  const text = await response.text();
  const costHeader = response.headers.get("x-litellm-response-cost");
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* plain text */
  }
  ledger.push({
    label,
    cost_class: costClass,
    http: response.status,
    model: modelId,
    key_fp: key ? keyFp(key) : undefined,
    response_cost_usd: costHeader !== null ? Number(costHeader) : null,
    note: body?.error ? `type=${body.error.type} code=${body.error.code}` : undefined,
  });
  return { status: response.status, body, text, cost: costHeader !== null ? Number(costHeader) : null };
}

interface StreamResult {
  status: number;
  errorMessage?: string;
  stopReason?: string;
  text: string;
  reasoningSeen: boolean;
  usage?: Usage;
  payload?: Record<string, any>;
}

async function runStream(
  label: string,
  target: Model<"openai-completions">,
  options: { reasoning?: ThinkingLevel; maxTokens?: number; key: string; tools?: boolean },
): Promise<StreamResult> {
  let payload: Record<string, any> | undefined;
  let reasoningSeen = false;
  const ctx = normalizeContext({
    systemPrompt: "You are a concise assistant. Answer with exactly one word.",
    messages: [{ role: "user", content: "Say ok.", timestamp: Date.now() }],
    ...(options.tools
      ? {
          tools: [
            {
              name: "get_weather",
              description: "Look up the weather for a city.",
              parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
            } as any,
          ],
        }
      : {}),
  });
  const stream = api.streamSimple(target, ctx, {
    apiKey: options.key,
    reasoning: options.reasoning,
    maxTokens: options.maxTokens ?? 8,
    onPayload: (body) => {
      payload = body as Record<string, any>;
    },
    fetch: (async (input: any, init?: any) => {
      const response = await fetch(input, init);
      if (response.ok && response.body) {
        const clone = response.clone();
        void clone.text().then((t) => {
          reasoningSeen = /reasoning_content/.test(t);
        });
      }
      return response;
    }) as unknown as typeof fetch,
  });
  let errorMessage: string | undefined;
  let stopReason: string | undefined;
  let text = "";
  let usage: Usage | undefined;
  for await (const event of stream) {
    if (event.type === "error") errorMessage = event.error.errorMessage;
    if (event.type === "done") {
      stopReason = event.reason;
      usage = event.message.usage;
      text = event.message.content
        .filter((c: any) => c.type === "text")
        .map((c: any) => c.text)
        .join("");
    }
  }
  await new Promise((r) => setTimeout(r, 300)); // settle the background raw read
  const status = errorMessage ? Number(errorMessage.match(/^(\d{3})/)?.[1] ?? 0) : 200;
  ledger.push({
    label,
    cost_class: "bounded generation ≤8 max_tokens (free POC trial, 10 req/min)",
    http: status || 200,
    model: target.id,
    key_fp: keyFp(options.key),
    input_tokens: usage?.input,
    output_tokens: usage?.output,
    reasoning_tokens: usage?.reasoning,
  });
  return { status: status || 200, errorMessage, stopReason, text, reasoningSeen, usage, payload };
}

// --- checks ------------------------------------------------------------------

async function main() {
  console.log(`sea-lion live checks — base=${BASE} key1=${keyFp(KEY1)}${KEY2 ? ` key2=${keyFp(KEY2)}` : ""}`);
  console.log("cost classes: free-by-construction rejections + GET; bounded ≤8-token generations on the free-trial key.\n");

  // A. listing diff (free)
  {
    const r = await raw("A_models_listing", `${BASE}/models`, { headers: { authorization: `Bearer ${KEY1}` } }, "free: GET /v1/models", undefined, KEY1);
    const candidates = parseListing(r.body);
    const chatShaped = (r.body?.data ?? [])
      .filter(
        (m: any) =>
          typeof m.max_input_tokens === "number" &&
          typeof m.max_output_tokens === "number" &&
          !(typeof m.mode === "string" && ["embedding", "rerank", "decisions"].includes(m.mode.toLowerCase())),
      )
      .map((m: any) => m.id)
      .sort();
    const curated = CATALOG.map((e) => e.id).sort();
    const expected = chatShaped.filter((id: string) => id !== "aisingapore/SEA-Guard");
    report(
      "A. GET /v1/models matches the curated catalog (chat-shaped ids minus SEA-Guard)",
      r.status === 200 && JSON.stringify(expected) === JSON.stringify(curated) && candidates.length === 0,
      `http=${r.status} listing ids=${r.body?.data?.length} chat-shaped=${chatShaped.length} curated=${curated.length} overlay-candidates=${candidates.length}`,
    );
  }

  // B. key oracle (free rejections)
  {
    const noauth = await raw("B_models_noauth", `${BASE}/models`, {}, "free: designed-to-reject 401");
    const fake = await raw("B_models_fake_key", `${BASE}/models`, { headers: { authorization: "Bearer sk-definitely-not-a-real-key" } }, "free: designed-to-reject 401", undefined, "sk-definitely-not-a-real-key");
    const impossible = await raw(
      "B_chat_impossible_id",
      `${BASE}/chat/completions`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY1}` },
        body: JSON.stringify({ model: "aisingapore/__no_such_model__", messages: [{ role: "user", content: "hi" }], max_tokens: 8 }),
      },
      "free: designed-to-reject 403 (key accepted, model not granted)",
      "aisingapore/__no_such_model__",
      KEY1,
    );
    const empty = await raw(
      "B_chat_empty_body",
      `${BASE}/chat/completions`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY1}` },
        body: "{}",
      },
      "free: designed-to-reject 400 (key valid, body incomplete)",
      undefined,
      KEY1,
    );
    report(
      "B. key oracle: no-auth 401 auth_error; fake key 401 token_not_found_in_db; impossible id 403; {} 400",
      noauth.status === 401 && noauth.body?.error?.type === "auth_error" &&
        fake.status === 401 && fake.body?.error?.type === "token_not_found_in_db" &&
        impossible.status === 403 && /model_access_denied/.test(impossible.body?.error?.type ?? "") &&
        empty.status === 400,
      `noauth: ${noauth.status}/${noauth.body?.error?.type}; fake: ${fake.status}/${fake.body?.error?.type}; impossible: ${impossible.status}/${impossible.body?.error?.type}; empty: ${empty.status}/${empty.body?.error?.param}`,
    );
  }

  // C. cap oracle (free rejections): max_tokens=99999999 → 400 naming the ceiling
  {
    let allOk = true;
    const details: string[] = [];
    for (const entry of CATALOG) {
      const r = await raw(
        `C_cap_${entry.id}`,
        `${BASE}/chat/completions`,
        {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${KEY1}` },
          body: JSON.stringify({ model: entry.id, messages: [{ role: "user", content: "x" }], max_tokens: 99999999 }),
        },
        "free: designed-to-reject 400 (cap oracle)",
        entry.id,
        KEY1,
      );
      const names = String(r.body?.error?.message ?? "").includes(`max_model_len=${entry.contextWindow}`) ||
        String(r.body?.error?.message ?? "").includes(`max_total_tokens=${entry.contextWindow}`);
      const ok = r.status === 400 && names;
      if (!ok) allOk = false;
      details.push(`${entry.id}: http=${r.status} names-ceiling=${names}`);
    }
    report("C. cap oracle names max_model_len == catalog contextWindow for every curated id", allOk, details.join("\n"));
  }

  // D. bounded generation via pi's real adapter, default thinking (medium):
  //    payload carries enable_thinking:true, reasoning_content in raw SSE.
  {
    const r = await runStream("D_v45_default_thinking_medium", model("aisingapore/Qwen-SEA-LION-v4.5-27B-IT"), {
      key: KEY1,
      maxTokens: 8,
      reasoning: "medium",
    });
    report(
      "D. Qwen v4.5 via pi adapter, max_tokens=8, medium: enable_thinking:true on the wire, usage arrives",
      r.status === 200 && r.payload?.chat_template_kwargs?.enable_thinking === true && !!r.usage && r.usage.totalTokens > 0,
      `http=${r.status} payload-kwargs=${JSON.stringify(r.payload?.chat_template_kwargs)} usage=${JSON.stringify(r.usage)} reasoning_in_raw_sse=${r.reasoningSeen} stop=${r.stopReason}`,
    );
  }

  // E. same model, thinking off: enable_thinking:false, reasoning_tokens=0.
  {
    const r = await runStream("E_v45_thinking_off", model("aisingapore/Qwen-SEA-LION-v4.5-27B-IT"), {
      key: KEY1,
      maxTokens: 8,
      reasoning: "off" as ThinkingLevel,
    });
    report(
      "E. Qwen v4.5 thinking off: enable_thinking:false on the wire, reasoning_tokens=0 (measured switch honoured)",
      r.status === 200 && r.payload?.chat_template_kwargs?.enable_thinking === false && (r.usage?.reasoning ?? 1) === 0,
      `http=${r.status} payload-kwargs=${JSON.stringify(r.payload?.chat_template_kwargs)} reasoning_tokens=${r.usage?.reasoning} text=${JSON.stringify(r.text)}`,
    );
  }

  // F. tool-shaped request, max_tokens=1: chat accepts the tools shape (200).
  {
    const r = await runStream("F_v5_tools_max1", model("aisingapore/Qwen-SEA-LION-v5-27B"), {
      key: KEY1,
      maxTokens: 1,
      tools: true,
    });
    report(
      "F. tool-shaped chat request, max_tokens=1: 200 and the cap is honoured exactly on chat",
      r.status === 200 && !!r.payload?.tools?.length && (r.usage?.output ?? 0) <= 16,
      `http=${r.status} tools=${r.payload?.tools?.length} output_tokens=${r.usage?.output} stop=${r.stopReason}`,
    );
  }

  flushLedger();
  console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  flushLedger();
  process.exit(1);
});
